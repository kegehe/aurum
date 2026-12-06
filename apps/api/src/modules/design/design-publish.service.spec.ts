import { describe, expect, it, vi } from 'vitest';
import { canonicalJson, contentHash } from './design-content';
import { DesignDocumentService } from './design-document.service';
import { DesignPublishService } from './design-publish.service';

/**
 * 发布路径的特征化测试。
 *
 * 这一段此前完全没有覆盖，而 `publishDraft` 是设计运营台里最不能出错的地方：
 * 版本号、乐观并发守卫与状态机转移。拆 `design.service.ts` 之前必须先把这些行为锁住。
 */

const DOCUMENT_ID = '0e0c21c4-44f1-4e53-8daa-ff796d722049';
const BASE_VERSION_ID = '1e0c21c4-44f1-4e53-8daa-ff796d722049';
const CANDIDATE_ID = '4e0c21c4-44f1-4e53-8daa-ff796d722049';
const DRAFT_ID = '5e0c21c4-44f1-4e53-8daa-ff796d722049';

function componentContent() {
  return {
    schemaVersion: 'aurum.component.v2',
    componentType: 'glass-card',
    appliesTo: 'container',
    dependencies: [
      {
        documentId: '2e0c21c4-44f1-4e53-8daa-ff796d722049',
        versionId: '3e0c21c4-44f1-4e53-8daa-ff796d722049',
      },
    ],
    variants: { default: { declarations: { color: '#1769aa' } } },
  };
}

function serializedPatch(content: unknown) {
  return JSON.stringify({
    schema: 'aurum.domain-patch.v1',
    operations: [{ op: 'replace_document_content', documentKind: 'component', value: content }],
  });
}

function buildPublishHarness(draftOverrides: Record<string, unknown> = {}) {
  const draft = {
    id: DRAFT_ID,
    documentId: DOCUMENT_ID,
    baseVersionId: BASE_VERSION_ID,
    status: 'ready',
    document: {
      id: DOCUMENT_ID,
      kind: 'component',
      status: 'published',
      currentPublishedVersionId: BASE_VERSION_ID,
    },
    candidates: [
      {
        id: CANDIDATE_ID,
        label: '方案 A',
        rationale: '',
        patch: serializedPatch(componentContent()),
        validationRuns: [{ status: 'succeeded' }],
      },
    ],
    ...draftOverrides,
  };

  const tx = {
    designVersion: {
      aggregate: vi.fn().mockResolvedValue({ _max: { versionNumber: 3 } }),
      create: vi
        .fn()
        .mockResolvedValue({ id: '6e0c21c4-44f1-4e53-8daa-ff796d722049', versionNumber: 4 }),
      findFirst: vi.fn().mockResolvedValue({ id: '3e0c21c4-44f1-4e53-8daa-ff796d722049' }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ id: BASE_VERSION_ID, versionNumber: 1 }),
    },
    designDocument: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    candidateProposal: { update: vi.fn().mockResolvedValue({}) },
    designDraft: { update: vi.fn().mockResolvedValue({}) },
    designDependency: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
  };

  const prisma = {
    designDraft: { findUnique: vi.fn().mockResolvedValue(draft) },
    designVersion: {
      findFirst: vi.fn().mockResolvedValue({ id: '3e0c21c4-44f1-4e53-8daa-ff796d722049' }),
    },
    designDocument: {
      findUnique: vi.fn().mockResolvedValue({ id: DOCUMENT_ID, versions: [] }),
    },
    $transaction: vi.fn(async (fn: (client: unknown) => unknown) => fn(tx)),
  };

  const media = { assertAvailable: vi.fn().mockResolvedValue(undefined) };
  const service = new DesignPublishService(
    prisma as never,
    new DesignDocumentService(prisma as never),
    media as never,
  );
  return { service, prisma, tx, media };
}

describe('DesignService.publishDraft', () => {
  it('草稿不存在时抛 NotFound', async () => {
    const { service, prisma } = buildPublishHarness();
    prisma.designDraft.findUnique.mockResolvedValue(null);

    await expect(service.publishDraft(DRAFT_ID)).rejects.toThrow('不存在');
  });

  it('已发布的草稿幂等返回，不重复建版本', async () => {
    const { service, tx } = buildPublishHarness({ status: 'published' });

    await service.publishDraft(DRAFT_ID);

    expect(tx.designVersion.create).not.toHaveBeenCalled();
    expect(tx.designDocument.updateMany).not.toHaveBeenCalled();
  });

  it('草稿未就绪时拒绝发布', async () => {
    const { service } = buildPublishHarness({ status: 'editing' });

    await expect(service.publishDraft(DRAFT_ID)).rejects.toThrow('请先选择一个通过校验的候选方案');
  });

  it('已归档的资产拒绝发布', async () => {
    const { service } = buildPublishHarness({
      document: {
        id: DOCUMENT_ID,
        kind: 'component',
        status: 'archived',
        currentPublishedVersionId: BASE_VERSION_ID,
      },
    });

    await expect(service.publishDraft(DRAFT_ID)).rejects.toThrow('资产已归档');
  });

  it('没有通过校验的候选时拒绝发布', async () => {
    const { service } = buildPublishHarness({
      candidates: [
        {
          id: CANDIDATE_ID,
          label: '方案 A',
          rationale: '',
          patch: serializedPatch(componentContent()),
          validationRuns: [{ status: 'failed' }],
        },
      ],
    });

    await expect(service.publishDraft(DRAFT_ID)).rejects.toThrow('没有可发布的已校验候选方案');
  });

  it('最近一次校验失败时拒绝发布，旧的成功记录不能兜底', async () => {
    const { service, prisma } = buildPublishHarness({
      candidates: [
        {
          id: CANDIDATE_ID,
          label: '方案 A',
          rationale: '',
          patch: serializedPatch(componentContent()),
          // 查询已按 createdAt desc + take 1；这里模拟最新一条是 failed
          validationRuns: [{ status: 'failed' }, { status: 'succeeded' }],
        },
      ],
    });

    await expect(service.publishDraft(DRAFT_ID)).rejects.toThrow('没有可发布的已校验候选方案');
    expect(prisma.designDraft.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          candidates: expect.objectContaining({
            include: {
              validationRuns: {
                where: { status: { in: ['succeeded', 'failed'] } },
                orderBy: { createdAt: 'desc' },
                take: 1,
              },
            },
          }),
        }),
      }),
    );
  });

  it('草稿基准版本已过期时拒绝发布', async () => {
    const { service } = buildPublishHarness({
      document: {
        id: DOCUMENT_ID,
        kind: 'component',
        currentPublishedVersionId: 'ae0c21c4-44f1-4e53-8daa-ff796d722049',
      },
    });

    await expect(service.publishDraft(DRAFT_ID)).rejects.toThrow('草稿基准版本已过期');
  });

  it('乐观并发：正式版本在事务中被改走时抛 Conflict', async () => {
    const { service, tx } = buildPublishHarness();
    tx.designDocument.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.publishDraft(DRAFT_ID)).rejects.toThrow('正式版本已变化');
  });

  it('发布用条件更新认领版本，避免与并发发布互相覆盖', async () => {
    const { service, tx } = buildPublishHarness();

    await service.publishDraft(DRAFT_ID);

    expect(tx.designDocument.updateMany).toHaveBeenCalledWith({
      where: {
        id: DOCUMENT_ID,
        currentPublishedVersionId: BASE_VERSION_ID,
        status: { not: 'archived' },
      },
      data: {
        currentPublishedVersionId: '6e0c21c4-44f1-4e53-8daa-ff796d722049',
        status: 'published',
      },
    });
  });

  it('发布前校验素材仍可读，缺失时拒绝发布且不建版本', async () => {
    const { service, media, tx } = buildPublishHarness();
    media.assertAvailable.mockRejectedValue(new Error('素材不可用'));

    await expect(service.publishDraft(DRAFT_ID)).rejects.toThrow('素材不可用');
    expect(tx.designVersion.create).not.toHaveBeenCalled();
  });

  it('版本号取 max+1，changeKind 为 update', async () => {
    const { service, tx } = buildPublishHarness();

    const version = await service.publishDraft(DRAFT_ID);

    expect(tx.designVersion.aggregate).toHaveBeenCalledWith({
      where: { documentId: DOCUMENT_ID },
      _max: { versionNumber: true },
    });
    const created = tx.designVersion.create.mock.calls[0][0].data;
    expect(created.versionNumber).toBe(4);
    expect(created.changeKind).toBe('update');
    expect(created.baseVersionId).toBe(BASE_VERSION_ID);
    expect(created.publishedAt).toBeInstanceOf(Date);
    expect(version).toEqual({ id: '6e0c21c4-44f1-4e53-8daa-ff796d722049', versionNumber: 4 });
  });

  it('候选转为 published，草稿转为 published 并递增锁版本', async () => {
    const { service, tx } = buildPublishHarness();

    await service.publishDraft(DRAFT_ID);

    expect(tx.candidateProposal.update).toHaveBeenCalledWith({
      where: { id: CANDIDATE_ID },
      data: { status: 'published' },
    });
    expect(tx.designDraft.update).toHaveBeenCalledWith({
      where: { id: DRAFT_ID },
      data: { status: 'published', lockVersion: { increment: 1 } },
    });
  });

  it('内容与当前正式版本相同时不另建版本', async () => {
    const encoded = canonicalJson(componentContent());
    const { service, tx } = buildPublishHarness({
      baseVersion: {
        id: BASE_VERSION_ID,
        content: encoded,
        contentHash: contentHash(encoded),
      },
    });

    const version = await service.publishDraft(DRAFT_ID);

    expect(tx.designVersion.create).not.toHaveBeenCalled();
    expect(version).toEqual({ id: BASE_VERSION_ID, versionNumber: 1 });
    expect(tx.designDocument.updateMany).toHaveBeenCalledWith({
      where: {
        id: DOCUMENT_ID,
        currentPublishedVersionId: BASE_VERSION_ID,
        status: { not: 'archived' },
      },
      data: { status: 'published' },
    });
    expect(tx.candidateProposal.update).toHaveBeenCalledWith({
      where: { id: CANDIDATE_ID },
      data: { status: 'published' },
    });
  });
});
