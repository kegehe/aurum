import { describe, expect, it, vi } from 'vitest';
import { DesignAssetService } from './design-asset.service';
import { canonicalJson, contentHash } from './design-content';

function makeService(overrides: Record<string, unknown> = {}) {
  const prisma = {
    designDocument: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    designVersion: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
    },
    designAssetFile: { createMany: vi.fn() },
    ...(overrides.prisma as Record<string, unknown> | undefined),
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(prisma));
  const preview = { compile: vi.fn().mockResolvedValue({}) };
  const snapshots = {
    getCover: vi.fn().mockResolvedValue(null),
  };
  return {
    prisma,
    preview,
    snapshots,
    service: new DesignAssetService(
      prisma as never,
      preview as never,
      snapshots as never,
      {} as never,
      { enqueue: vi.fn(), enqueueForVersion: vi.fn() } as never,
    ),
  };
}

/** saveVersion 的最小资产：manifest 只要能让 validateFiles 通过即可 */
function makeSaveHarness(head: unknown) {
  const harness = makeService();
  const manifest = {
    preview: { entry: 'index.tsx' },
    files: [{ path: 'index.tsx', type: 'registry:ui', language: 'tsx' }],
  };
  const asset = {
    id: 'doc-1',
    format: 'package',
    manifest,
    status: 'published',
    version: { id: 'v1' },
  };
  vi.spyOn(harness.service, 'get').mockResolvedValue(asset as never);
  harness.prisma.designVersion.findFirst.mockResolvedValue({
    id: 'v1',
    versionNumber: 1,
    contentHash: 'hash-v1',
  });
  harness.prisma.designVersion.create.mockResolvedValue({ id: 'v2', versionNumber: 2 });
  harness.prisma.designDocument.findUnique.mockResolvedValue(head);
  harness.prisma.designDocument.updateMany.mockResolvedValue({ count: 1 });
  return harness;
}

/** 合法且不触发对比度门禁的 Token 内容（没有语义色对，检查结果是 undeterminable） */
const TOKEN_CONTENT = {
  tokenSchemaVersion: 'aurum.tokens.v1',
  tokens: { color: { primary: { $type: 'color', $value: '#112233' } } },
};

/** saveTokenVersion 的最小 Token 资产：页面打开时看到的是 v1 */
function makeTokenSaveHarness(head: unknown) {
  const harness = makeService();
  const asset = {
    id: 'doc-1',
    kind: 'theme',
    format: 'token',
    status: 'published',
    version: { id: 'v1' },
  };
  vi.spyOn(harness.service, 'get').mockResolvedValue(asset as never);
  harness.prisma.designVersion.findFirst.mockResolvedValue({
    id: 'v1',
    versionNumber: 1,
    contentHash: 'hash-v1',
  });
  harness.prisma.designVersion.create.mockResolvedValue({ id: 'v2', versionNumber: 2 });
  harness.prisma.designDocument.findUnique.mockResolvedValue(head);
  harness.prisma.designDocument.updateMany.mockResolvedValue({ count: 1 });
  return harness;
}

describe('DesignAssetService', () => {
  it('reads cover status for the given ids without loading version content', async () => {
    const { prisma, service } = makeService();
    prisma.designDocument.findMany.mockResolvedValue([
      {
        id: 'doc-1',
        currentPublishedVersion: {
          previewSnapshots: [{ id: 'snap-1' }],
          previewSnapshotJobs: [{ status: 'succeeded', error: null }],
        },
      },
      {
        id: 'doc-2',
        currentPublishedVersion: {
          previewSnapshots: [],
          previewSnapshotJobs: [{ status: 'running', error: 'still going' }],
        },
      },
    ]);

    const result = await service.coverStatuses(' doc-1 ,doc-2,doc-1,');

    expect(prisma.designDocument.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['doc-1', 'doc-2'] } },
      select: {
        id: true,
        currentPublishedVersion: {
          select: {
            previewSnapshots: {
              where: { viewport: 'desktop', state: 'default', kind: 'full' },
              select: { id: true },
              take: 1,
            },
            previewSnapshotJobs: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { status: true, error: true },
            },
          },
        },
        versions: {
          orderBy: { versionNumber: 'desc' },
          take: 1,
          select: {
            previewSnapshots: {
              where: { viewport: 'desktop', state: 'default', kind: 'full' },
              select: { id: true },
              take: 1,
            },
            previewSnapshotJobs: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { status: true, error: true },
            },
          },
        },
      },
    });
    expect(result.items).toEqual([
      { id: 'doc-1', hasCover: true, coverStatus: 'succeeded', coverError: null },
      { id: 'doc-2', hasCover: false, coverStatus: 'running', coverError: 'still going' },
    ]);
  });

  it('never-published documents fall back to their latest version for cover status', async () => {
    const { prisma, service } = makeService();
    prisma.designDocument.findMany.mockResolvedValue([
      {
        id: 'doc-draft',
        currentPublishedVersion: null,
        versions: [
          {
            previewSnapshots: [{ id: 'snap-draft' }],
            previewSnapshotJobs: [{ status: 'succeeded', error: null }],
          },
        ],
      },
    ]);

    const result = await service.coverStatuses('doc-draft');

    expect(result.items).toEqual([
      { id: 'doc-draft', hasCover: true, coverStatus: 'succeeded', coverError: null },
    ]);
  });

  it('动效筛选同时匹配 animation 与微交互组件', async () => {
    const { prisma, service } = makeService();
    prisma.designDocument.findMany.mockResolvedValue([]);

    await service.list({ animated: 'true', limit: '24' });

    expect(prisma.designDocument.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: [
            { OR: [{ kind: 'animation' }, { kind: 'component', subtype: 'micro-interaction' }] },
          ],
        }),
      }),
    );
  });

  it('still reads cover ids when qs turns a long repeated query into an object', async () => {
    const { prisma, service } = makeService();
    prisma.designDocument.findMany.mockResolvedValue([]);
    const ids = Object.fromEntries(
      Array.from({ length: 21 }, (_, index) => [String(index), `doc-${index}`]),
    );

    await service.coverStatuses(ids);

    expect(prisma.designDocument.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: Array.from({ length: 21 }, (_, index) => `doc-${index}`) } },
      }),
    );
  });

  it('rejects a cover status query larger than 100 ids', async () => {
    const { prisma, service } = makeService();
    await expect(
      service.coverStatuses(Array.from({ length: 101 }, (_, index) => `doc-${index}`)),
    ).rejects.toThrow('一次最多查询 100 个封面状态');
    expect(prisma.designDocument.findMany).not.toHaveBeenCalled();
  });

  it('rejects a create request without manifest or files', async () => {
    const { service } = makeService();
    await expect(service.create({ manifest: undefined as never, files: [] })).rejects.toThrow(
      /必须包含 manifest 和 files/,
    );
  });

  it('diffs two versions by file path', async () => {
    const { prisma, service } = makeService();
    prisma.designDocument.findFirst.mockResolvedValue({ id: 'doc-1' });
    prisma.designVersion.findFirst.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve(
        where.id === 'v2'
          ? {
              id: 'v2',
              versionNumber: 2,
              contentHash: 'hash-2',
              files: [
                { path: 'button.tsx', content: 'new' },
                { path: 'extra.css', content: 'body{}' },
              ],
            }
          : {
              id: 'v1',
              versionNumber: 1,
              contentHash: 'hash-1',
              files: [
                { path: 'button.tsx', content: 'old' },
                { path: 'removed.css', content: 'x' },
              ],
            },
      ),
    );

    const diff = await service.diffVersions('doc-1', 'v2', 'v1');
    expect(diff.summary).toEqual({ added: 1, removed: 1, changed: 1 });
    expect(diff.files.find((file) => file.path === 'button.tsx')?.status).toBe('changed');
    expect(diff.files.find((file) => file.path === 'extra.css')?.status).toBe('added');
    expect(diff.files.find((file) => file.path === 'removed.css')?.status).toBe('removed');
  });

  it('基于过期的正式版本保存会被拒绝', async () => {
    const { service, prisma } = makeSaveHarness({
      currentPublishedVersionId: 'v2',
      versions: [{ id: 'v2' }],
    });

    await expect(
      service.saveVersion('doc-1', {
        files: [{ path: 'index.tsx', content: 'new' }],
        expectedBaseVersionId: 'v1',
      }),
    ).rejects.toThrow('正式版本已发生变化');
    expect(prisma.designDocument.updateMany).not.toHaveBeenCalled();
  });

  it('从未发布过的资产以最新版本作为 HEAD，保存不会被误判过期', async () => {
    const { service, prisma } = makeSaveHarness({
      currentPublishedVersionId: null,
      versions: [{ id: 'v1' }],
    });

    await service.saveVersion('doc-1', {
      files: [{ path: 'index.tsx', content: 'new' }],
      expectedBaseVersionId: 'v1',
    });

    expect(prisma.designDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-1', currentPublishedVersionId: null },
      data: { currentPublishedVersionId: 'v2', status: 'published' },
    });
  });

  it('指针在检查后、认领前被并发改动时保存失败', async () => {
    const { service, prisma } = makeSaveHarness({
      currentPublishedVersionId: 'v1',
      versions: [{ id: 'v1' }],
    });
    prisma.designDocument.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.saveVersion('doc-1', {
        files: [{ path: 'index.tsx', content: 'new' }],
        expectedBaseVersionId: 'v1',
      }),
    ).rejects.toThrow('正式版本已发生变化');
  });

  it('Token 基于过期的版本保存会被拒绝，且不落库', async () => {
    // 页面基于 v1 打开，另一个标签页已保存出 v2
    const { service, prisma } = makeTokenSaveHarness({
      currentPublishedVersionId: 'v2',
      versions: [{ id: 'v2' }],
    });

    await expect(
      service.saveTokenVersion('doc-1', {
        content: TOKEN_CONTENT,
        expectedBaseVersionId: 'v1',
      }),
    ).rejects.toThrow('Token 版本已发生变化');
    expect(prisma.designVersion.create).not.toHaveBeenCalled();
    expect(prisma.designDocument.updateMany).not.toHaveBeenCalled();
  });

  it('Token 基准已过期时，即使内容与最新版相同也拒绝', async () => {
    // 不拒绝的话会把旧内容当成保存结果返回，编辑器随后又基于旧版本继续保存
    const { service, prisma } = makeTokenSaveHarness({
      currentPublishedVersionId: 'v2',
      versions: [{ id: 'v2' }],
    });
    prisma.designVersion.findFirst.mockResolvedValue({
      id: 'v2',
      versionNumber: 2,
      contentHash: contentHash(canonicalJson(TOKEN_CONTENT)),
    });
    vi.spyOn(service, 'get').mockResolvedValue({
      id: 'doc-1',
      kind: 'theme',
      format: 'token',
      status: 'published',
      version: { id: 'v2' },
    } as never);

    await expect(
      service.saveTokenVersion('doc-1', {
        content: TOKEN_CONTENT,
        expectedBaseVersionId: 'v1',
      }),
    ).rejects.toThrow('Token 版本已发生变化');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('Token 基准版本仍是 HEAD 时保存成功，并用条件更新认领指针', async () => {
    const { service, prisma } = makeTokenSaveHarness({
      currentPublishedVersionId: 'v1',
      versions: [{ id: 'v1' }],
    });

    await service.saveTokenVersion('doc-1', {
      content: TOKEN_CONTENT,
      expectedBaseVersionId: 'v1',
    });

    expect(prisma.designVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        documentId: 'doc-1',
        versionNumber: 2,
        baseVersionId: 'v1',
        format: 'token',
      }),
    });
    expect(prisma.designDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-1', currentPublishedVersionId: 'v1' },
      data: { currentPublishedVersionId: 'v2', status: 'published' },
    });
  });

  it('从未发布过的 Token 以最新版本作为 HEAD，保存不会被误判过期', async () => {
    const { service, prisma } = makeTokenSaveHarness({
      currentPublishedVersionId: null,
      versions: [{ id: 'v1' }],
    });

    await service.saveTokenVersion('doc-1', {
      content: TOKEN_CONTENT,
      expectedBaseVersionId: 'v1',
    });

    expect(prisma.designDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-1', currentPublishedVersionId: null },
      data: { currentPublishedVersionId: 'v2', status: 'published' },
    });
  });

  it('Token 指针在检查后、认领前被并发改动时保存失败', async () => {
    const { service, prisma } = makeTokenSaveHarness({
      currentPublishedVersionId: 'v1',
      versions: [{ id: 'v1' }],
    });
    prisma.designDocument.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.saveTokenVersion('doc-1', {
        content: TOKEN_CONTENT,
        expectedBaseVersionId: 'v1',
      }),
    ).rejects.toThrow('Token 版本已发生变化');
  });

  it('不传基准版本时 Token 保存保持原有行为', async () => {
    const { service, prisma } = makeTokenSaveHarness({
      currentPublishedVersionId: 'v1',
      versions: [{ id: 'v1' }],
    });

    await service.saveTokenVersion('doc-1', { content: TOKEN_CONTENT });

    expect(prisma.designDocument.findUnique).not.toHaveBeenCalled();
    expect(prisma.designDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      data: { currentPublishedVersionId: 'v2', status: 'published' },
    });
  });

  it('有 motion 声明的组件在列表里标记为可播放动效', () => {
    const { service } = makeService();
    const toSummary = service as unknown as {
      toSummary: (document: unknown) => { animated: boolean };
    };
    const makeDocument = (kind: string, content: Record<string, unknown>) => ({
      id: 'doc-1',
      slug: 'doc-1',
      name: 'Doc',
      kind,
      subtype: null,
      description: null,
      format: 'package',
      status: 'published',
      favorite: false,
      updatedAt: new Date(),
      tags: [],
      currentPublishedVersion: {
        id: 'v1',
        versionNumber: 1,
        publishedAt: null,
        content: JSON.stringify({
          schemaVersion: 'aurum.asset.v1',
          slug: 'doc-1',
          name: 'Doc',
          kind,
          preview: { entry: 'index.tsx' },
          files: [{ path: 'index.tsx' }],
          ...content,
        }),
        previewSnapshots: [],
        previewSnapshotJobs: [],
      },
    });

    expect(toSummary.toSummary(makeDocument('animation', {})).animated).toBe(true);
    expect(
      toSummary.toSummary(makeDocument('component', { motion: { trigger: 'continuous' } }))
        .animated,
    ).toBe(true);
    expect(toSummary.toSummary(makeDocument('component', {})).animated).toBe(false);
  });

  it('同版本的预览只编译一次，版本变化后重新编译', async () => {
    const { service, preview } = makeService();
    const get = vi.spyOn(service, 'get');
    const previewResult = {
      html: '<!doctype html><html></html>',
      css: '',
      js: '',
      classes: [],
      contentHash: 'hash',
      cssBytes: 0,
      jsBytes: 0,
    };
    preview.compile.mockResolvedValue(previewResult);
    const asset = {
      id: 'doc-1',
      kind: 'component',
      format: 'package',
      manifest: {
        schemaVersion: 'aurum.asset.v1',
        slug: 'doc-1',
        name: 'Doc',
        kind: 'component',
        preview: { entry: 'index.tsx' },
        files: [{ path: 'index.tsx' }],
      },
      files: [],
      content: null,
      version: { id: 'v1', contentHash: 'hash' },
    };
    get.mockResolvedValue(asset as never);

    expect(await service.previewAsset('doc-1')).toEqual(previewResult);
    expect(await service.previewAsset('doc-1')).toEqual(previewResult);
    expect(preview.compile).toHaveBeenCalledTimes(1);

    get.mockResolvedValue({
      ...asset,
      version: { id: 'v2', contentHash: 'hash-2' },
    } as never);
    await service.previewAsset('doc-1');
    expect(preview.compile).toHaveBeenCalledTimes(2);

    get.mockResolvedValue({
      ...asset,
      version: { id: 'v3', contentHash: 'hash-3' },
    } as never);
    await Promise.all([service.previewAsset('doc-1'), service.previewAsset('doc-1')]);
    expect(preview.compile).toHaveBeenCalledTimes(3);
  });

  it('编译失败会清掉 in-flight，同一版本仍可重试', async () => {
    const { service, preview } = makeService();
    const asset = {
      id: 'doc-2',
      kind: 'component',
      format: 'package',
      manifest: {
        schemaVersion: 'aurum.asset.v1',
        slug: 'doc-2',
        name: 'Doc 2',
        kind: 'component',
        preview: { entry: 'index.tsx' },
        files: [{ path: 'index.tsx' }],
      },
      files: [],
      content: null,
      version: { id: 'v1', contentHash: 'hash' },
    };
    vi.spyOn(service, 'get').mockResolvedValue(asset as never);
    const previewResult = {
      html: '<!doctype html><html></html>',
      css: '',
      js: '',
      classes: [],
      contentHash: 'hash',
      cssBytes: 0,
      jsBytes: 0,
    };
    preview.compile.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(previewResult);

    await expect(service.previewAsset('doc-2')).rejects.toThrow('boom');
    expect(await service.previewAsset('doc-2')).toEqual(previewResult);
    expect(preview.compile).toHaveBeenCalledTimes(2);
  });

  it('缓存命中只用轻量版本查询，不再拉整份详情', async () => {
    const { service, preview, prisma } = makeService();
    prisma.designDocument.findFirst.mockResolvedValue({
      id: 'doc-head',
      currentPublishedVersionId: 'v-head',
      versions: [{ id: 'v-head' }],
    });
    const get = vi.spyOn(service, 'get').mockResolvedValue({
      id: 'doc-head',
      kind: 'component',
      format: 'package',
      manifest: {
        schemaVersion: 'aurum.asset.v1',
        slug: 'doc-head',
        name: 'Doc Head',
        kind: 'component',
        preview: { entry: 'index.tsx' },
        files: [{ path: 'index.tsx' }],
      },
      files: [],
      content: null,
      version: { id: 'v-head', contentHash: 'hash' },
    } as never);
    preview.compile.mockResolvedValue({
      html: '<!doctype html><html></html>',
      css: '',
      js: '',
      classes: [],
      contentHash: 'hash',
      cssBytes: 0,
      jsBytes: 0,
    });

    await service.previewAsset('doc-head');
    await service.previewAsset('doc-head');

    expect(get).toHaveBeenCalledTimes(1);
    expect(preview.compile).toHaveBeenCalledTimes(1);
  });
});
