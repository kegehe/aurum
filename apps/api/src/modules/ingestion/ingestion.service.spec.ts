import { BadRequestException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { SafeUrlService } from '../../common/security/safe-url.service';
import { DirectDownloadConnector } from './connectors/direct-download.connector';
import { IngestionJobStatus, IngestionJobType, SourceType } from '../../common/constants/enums';
import { IngestionService, MAX_BATCH_MIRROR_RESOURCES } from './ingestion.service';

// 保留 undici 的 Agent/ProxyAgent 等真实导出（SafeUrlService 依赖），仅 mock fetch，避免下载路径真实联网
vi.mock('undici', async (importOriginal) => {
  const actual = await importOriginal<typeof import('undici')>();
  return { ...actual, fetch: vi.fn() };
});
// file-type 默认导出 fromFile 用于魔数识别，替换为可控 mock
vi.mock('file-type', async (importOriginal) => {
  const actual = await importOriginal<typeof import('file-type')>();
  return { ...actual, default: { fromFile: vi.fn() } };
});

import { fetch } from 'undici';
import fileType from 'file-type';

const mockFetch = vi.mocked(fetch);
const mockFileTypeFromFile = vi.mocked(fileType.fromFile);

/**
 * storage.put 替身，按真实驱动（LocalStorageDriver.put）的契约消费入参。
 *
 * 若收下 Readable 却不读：连接器 download() 的 finally 会紧接着 unlink 临时文件，
 * 而 ReadStream 的 open 排在下一 tick，落地时文件已没了 —— 错误无人接收，
 * 冒成 unhandled 'error'（ENOENT/EPERM），vitest 会把全绿的一次运行判成退出码 1。
 */
function storagePutSpy() {
  return vi.fn(async (key: string, data: Buffer | NodeJS.ReadableStream) => {
    if (!Buffer.isBuffer(data)) {
      for await (const _chunk of data as NodeJS.ReadableStream) {
        // drain
      }
    }
    return key;
  });
}

/** 构造 IngestionService，可用 overrides 覆盖任意依赖 */
function createService(
  options: {
    prisma?: object;
    jobRepo?: object;
    sourceRepo?: object;
    resourceRepo?: object;
    linkMetadataConnector?: object;
    locatorHealthChecker?: object;
    civitaiConnector?: object;
    githubConnector?: object;
    feedConnector?: object;
    directDownload?: object;
    safeUrl?: object;
    storage?: object;
    fileRepo?: object;
    scheduler?: object;
    config?: object;
    resourceService?: object;
  } = {},
) {
  const safeUrl = (options.safeUrl ?? new SafeUrlService()) as never;
  const storage = (options.storage ?? {}) as never;
  const config = (options.config ?? { get: vi.fn().mockReturnValue(100) }) as never;
  const service = new IngestionService(
    (options.prisma ?? {}) as never,
    (options.jobRepo ?? {}) as never,
    (options.sourceRepo ?? {}) as never,
    (options.resourceRepo ?? {}) as never,
    safeUrl,
    (options.linkMetadataConnector ?? {}) as never,
    (options.locatorHealthChecker ?? {}) as never,
    (options.civitaiConnector ?? {}) as never,
    (options.githubConnector ?? {}) as never,
    (options.feedConnector ?? {}) as never,
    // 下载路径用真实连接器：既有测试通过 mock undici/file-type 覆盖端到端行为
    (options.directDownload ?? new DirectDownloadConnector(safeUrl, storage, config)) as never,
    storage,
    (options.fileRepo ?? {}) as never,
    (options.scheduler ?? { enqueue: vi.fn().mockResolvedValue(undefined) }) as never,
    config,
    (options.resourceService ?? { invalidateTrashStats: vi.fn() }) as never,
  );
  return service;
}

/**
 * sync_source 测试共用的 prisma mock。
 * 默认：所有资源都是新建（无 existing locator），下载路径因网络错误失败。
 */
function makeSyncPrisma() {
  const prisma = {
    rssFeedIdentity: { upsert: vi.fn() },
    resourceLocator: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue({ downloadAttempts: 0 }),
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({ downloadAttempts: 1 }),
    },
    resource: {
      findFirst: vi.fn().mockResolvedValue(null), // 查重
      create: vi.fn().mockImplementation(async () => ({
        id: 'new-resource-id',
        locators: [{ id: 'download-loc-1', locatorType: 'download' }],
      })),
    },
    resourceFile: {
      findUnique: vi.fn().mockResolvedValue(null), // 无原文件
    },
    // 远端条目台账：默认未命中（该条目没下载过）→ 走正常下载流程
    sourceItemLedger: {
      findUnique: vi.fn().mockResolvedValue(null),
      upsert: vi.fn().mockResolvedValue({}),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    ingestionJob: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }), // touchJob 心跳
    },
    $transaction: vi.fn().mockImplementation(async (callback) => callback(prisma)),
  };
  return prisma;
}

/** 构造同步测试使用的来源仓储 */
function makeSourceRepo(overrides: Record<string, unknown> = {}) {
  return {
    findById: vi.fn().mockResolvedValue({
      id: 'source-1',
      name: 'Test',
      enabled: true,
      sourceType: 'civitai',
      allowedModes: 'link_only, mirror_file',
      requiresReview: false,
      syncHistoryRevision: 0,
      config: JSON.stringify({ sort: 'Newest', period: 'Day', nsfw: false }),
    }),
    update: vi.fn().mockResolvedValue({}),
    ...overrides,
  };
}

/**
 * 后台同步（fire-and-forget）会让 runNextJob 先返回，实际的 upsert/下载/完成
 * 在事件循环的后续轮次执行。此函数等待后台链路收敛：
 * - 纯 mock 链路（fetch 直接 reject）只需数个事件循环轮次
 * - 下载成功路径涉及真实文件流（createWriteStream + fs flush），需要真实计时让出 I/O
 * 用 setTimeout 让出宏任务，比 setImmediate 更能覆盖文件 I/O 完成回调。
 */
async function settleAsync(rounds = 60): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 2));
  }
}

describe('IngestionService log URL redaction', () => {
  it('logs only the origin so signed URL parameters are not exposed', () => {
    const service = createService() as unknown as {
      remoteUrlForLog: (url: string) => string;
    };

    expect(
      service.remoteUrlForLog('https://cdn.example.com/private/path?token=fixture-secret#fragment'),
    ).toBe('https://cdn.example.com');
    expect(service.remoteUrlForLog('not a url')).toBe('[invalid URL]');
  });
});

describe('IngestionService source URL policy', () => {
  it('accepts a URL under the configured source base URL', async () => {
    const prisma = { source: { findUnique: vi.fn() } };
    const sourceRepo = {
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        enabled: true,
        allowedModes: 'link_only,metadata_only',
        baseUrl: 'https://example.com/assets',
      }),
    };
    const service = createService({ prisma, sourceRepo });

    await expect(
      (
        service as unknown as {
          assertLinkImportAllowed: (sourceId: string, url: string) => Promise<void>;
        }
      ).assertLinkImportAllowed('source-1', 'https://example.com/assets/icons/logo.svg'),
    ).resolves.toBeUndefined();
  });

  it('treats a trailing slash on the source base URL as equivalent', async () => {
    const sourceRepo = {
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        enabled: true,
        allowedModes: 'link_only,metadata_only',
        baseUrl: 'https://example.com/assets/',
      }),
    };
    const service = createService({ sourceRepo });

    await expect(
      (
        service as unknown as {
          assertLinkImportAllowed: (sourceId: string, url: string) => Promise<void>;
        }
      ).assertLinkImportAllowed('source-1', 'https://example.com/assets'),
    ).resolves.toBeUndefined();
  });

  it('does not treat an RSS feed URL as a path scope', async () => {
    const sourceRepo = {
      findById: vi.fn().mockResolvedValue({
        id: 'source-rss',
        enabled: true,
        sourceType: SourceType.rss,
        allowedModes: 'link_only,metadata_only',
        baseUrl: 'https://example.com/feed.xml',
      }),
    };
    const service = createService({ sourceRepo });
    const internalService = service as unknown as {
      assertLinkImportAllowed: (sourceId: string, url: string) => Promise<void>;
    };

    // 站内文章页不在 /feed.xml 之下，但对 RSS 来源是合法的导入目标
    await expect(
      internalService.assertLinkImportAllowed('source-rss', 'https://example.com/post/1'),
    ).resolves.toBeUndefined();
    // Feed 由第三方托管时，条目链接也可能在别的域名
    await expect(
      internalService.assertLinkImportAllowed('source-rss', 'https://mirror.example/post/1'),
    ).resolves.toBeUndefined();
  });

  it('rejects a URL from a different origin or path', async () => {
    const sourceRepo = {
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        enabled: true,
        allowedModes: 'link_only,metadata_only',
        baseUrl: 'https://example.com/assets',
      }),
    };
    const service = createService({ sourceRepo });
    const internalService = service as unknown as {
      assertLinkImportAllowed: (sourceId: string, url: string) => Promise<void>;
    };

    await expect(
      internalService.assertLinkImportAllowed('source-1', 'https://other.example/assets/logo.svg'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      internalService.assertLinkImportAllowed('source-1', 'https://example.com/articles/post'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rechecks the final redirect URL before creating a resource', async () => {
    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'job-1',
        leaseToken: 'lease-1',
        jobType: IngestionJobType.import_url,
        request: JSON.stringify({
          url: 'https://example.com/assets/redirect',
          sourceId: 'source-1',
        }),
      }),
      fail: vi.fn().mockResolvedValue(true),
    };
    const sourceRepo = {
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        enabled: true,
        allowedModes: 'link_only',
        baseUrl: 'https://example.com/assets',
      }),
    };
    const resourceRepo = { findByIdentityUrl: vi.fn() };
    const connector = {
      type: 'link_metadata',
      inspect: vi.fn().mockResolvedValue({
        requestedUrl: 'https://example.com/assets/redirect',
        finalUrl: 'https://outside.example/resource',
        canonicalUrl: 'https://outside.example/resource',
      }),
    };
    const service = createService({
      jobRepo,
      sourceRepo,
      resourceRepo,
      linkMetadataConnector: connector,
    });

    await service.runNextJob();

    expect(resourceRepo.findByIdentityUrl).not.toHaveBeenCalled();
    expect(jobRepo.fail).toHaveBeenCalledWith(
      'job-1',
      'lease-1',
      'invalid_remote_resource',
      'URL is outside the configured source base URL',
    );
  });
});

describe('IngestionService background download jobs', () => {
  it('continues polling other jobs while a download is still running', async () => {
    let finishDownload!: () => void;
    let notifyDownloadStarted!: () => void;
    const downloadStarted = new Promise<void>((resolve) => {
      notifyDownloadStarted = resolve;
    });
    const downloadPending = new Promise<void>((resolve) => {
      finishDownload = resolve;
    });
    const downloadJob = {
      id: 'download-job',
      leaseToken: 'download-lease',
      jobType: IngestionJobType.download_file,
      request: JSON.stringify({ resourceId: 'resource-1' }),
    };
    const healthJob = {
      id: 'health-job',
      leaseToken: 'health-lease',
      jobType: IngestionJobType.check_locator,
      request: '{}',
    };
    const jobRepo = {
      claimNext: vi.fn().mockResolvedValueOnce(downloadJob).mockResolvedValueOnce(healthJob),
      fail: vi.fn(),
    };
    const service = createService({ jobRepo });
    const internals = service as unknown as {
      runDownloadResourceJob: ReturnType<typeof vi.fn>;
      runLocatorCheck: ReturnType<typeof vi.fn>;
    };
    internals.runDownloadResourceJob = vi.fn(() => {
      notifyDownloadStarted();
      return downloadPending;
    });
    internals.runLocatorCheck = vi.fn().mockResolvedValue(undefined);

    await expect(service.runNextJob()).resolves.toBe(true);
    await downloadStarted;
    await expect(service.runNextJob()).resolves.toBe(true);

    expect(internals.runLocatorCheck).toHaveBeenCalledWith(healthJob, 'health-lease');
    finishDownload();
    await settleAsync();
    expect(jobRepo.fail).not.toHaveBeenCalled();
  });
});

describe('IngestionService retryJob', () => {
  it('returns the existing active job instead of violating active idempotency', async () => {
    const activeJob = { id: 'active-job', status: IngestionJobStatus.pending };
    const jobRepo = {
      findById: vi.fn().mockResolvedValue({
        id: 'failed-job',
        status: IngestionJobStatus.failed,
        idempotencyKey: 'same-request',
      }),
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue(activeJob),
      retryIfRetryable: vi.fn(),
    };
    const service = createService({ jobRepo });

    await expect(service.retryJob('failed-job')).resolves.toEqual(activeJob);
    expect(jobRepo.retryIfRetryable).not.toHaveBeenCalled();
  });

  it('returns the concurrent active job when its conditional retry loses the race', async () => {
    const activeJob = { id: 'failed-job', status: IngestionJobStatus.pending };
    const jobRepo = {
      findById: vi.fn().mockResolvedValue({
        id: 'failed-job',
        status: IngestionJobStatus.failed,
        idempotencyKey: 'same-request',
      }),
      findActiveByIdempotencyKey: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(activeJob),
      retryIfRetryable: vi.fn().mockResolvedValue(null),
    };
    const service = createService({ jobRepo });

    await expect(service.retryJob('failed-job')).resolves.toEqual(activeJob);
    expect(jobRepo.retryIfRetryable).toHaveBeenCalledWith('failed-job');
  });
});

describe('IngestionService deleteJob', () => {
  it('deletes a terminal job record', async () => {
    const jobRepo = {
      findById: vi.fn().mockResolvedValue({ id: 'job-1', status: IngestionJobStatus.completed }),
      deleteTerminal: vi.fn().mockResolvedValue(true),
    };
    const service = createService({ jobRepo });

    await expect(service.deleteJob('job-1')).resolves.toEqual({ id: 'job-1', deleted: true });
    expect(jobRepo.deleteTerminal).toHaveBeenCalledWith('job-1');
  });

  it('rejects deleting a missing job', async () => {
    const jobRepo = { findById: vi.fn().mockResolvedValue(null), deleteTerminal: vi.fn() };
    const service = createService({ jobRepo });

    await expect(service.deleteJob('missing')).rejects.toBeInstanceOf(NotFoundException);
    expect(jobRepo.deleteTerminal).not.toHaveBeenCalled();
  });

  it('rejects deleting an active (pending/processing) job', async () => {
    const jobRepo = { findById: vi.fn(), deleteTerminal: vi.fn() };
    const service = createService({ jobRepo });

    jobRepo.findById.mockResolvedValueOnce({ id: 'pending', status: IngestionJobStatus.pending });
    await expect(service.deleteJob('pending')).rejects.toBeInstanceOf(BadRequestException);

    jobRepo.findById.mockResolvedValueOnce({
      id: 'running',
      status: IngestionJobStatus.processing,
    });
    await expect(service.deleteJob('running')).rejects.toBeInstanceOf(BadRequestException);
    expect(jobRepo.deleteTerminal).not.toHaveBeenCalled();
  });
});

describe('IngestionService clearJobs', () => {
  it('deletes all terminal job records and returns the count', async () => {
    const jobRepo = { clearTerminal: vi.fn().mockResolvedValue(7) };
    const service = createService({ jobRepo });

    await expect(service.clearJobs()).resolves.toEqual({ deleted: 7 });
    expect(jobRepo.clearTerminal).toHaveBeenCalledTimes(1);
  });
});

describe('IngestionService clearSyncHistory', () => {
  function makePrisma(count: number, config?: string) {
    const tx = {
      sourceItemLedger: { deleteMany: vi.fn().mockResolvedValue({ count }) },
      source: {
        findUnique: vi.fn().mockResolvedValue(config === undefined ? null : { config }),
        update: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    return { ...tx, $transaction: vi.fn(async (work) => work(tx)) };
  }

  it('clears the whole ledger when no source is given', async () => {
    const prisma = makePrisma(12);
    const service = createService({ prisma });

    await expect(service.clearSyncHistory()).resolves.toEqual({
      deleted: 12,
      cursorReset: false,
    });
    expect(prisma.sourceItemLedger.deleteMany).toHaveBeenCalledWith({ where: {} });
    expect(prisma.source.updateMany).toHaveBeenCalledWith({
      where: {},
      data: { syncHistoryRevision: { increment: 1 } },
    });
    expect(prisma.source.findUnique).not.toHaveBeenCalled();
  });

  it('scopes deletion to a single source and resets its cursor', async () => {
    const prisma = makePrisma(
      3,
      JSON.stringify({ sort: 'Newest', period: 'Day', cursor: 'page-42' }),
    );
    const service = createService({ prisma });

    await expect(service.clearSyncHistory('source-9')).resolves.toEqual({
      deleted: 3,
      cursorReset: true,
    });
    expect(prisma.sourceItemLedger.deleteMany).toHaveBeenCalledWith({
      where: { sourceId: 'source-9' },
    });
    // 游标被移除、其余筛选条件原样保留：否则清完台账也翻不回已抓过的页
    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(prisma.source.update).toHaveBeenCalledWith({
      where: { id: 'source-9' },
      data: { config: JSON.stringify({ sort: 'Newest', period: 'Day' }) },
    });
  });

  it('leaves the config untouched when the source has no cursor', async () => {
    const prisma = makePrisma(0, '{"sort":"Newest"}');
    const service = createService({ prisma });

    await expect(service.clearSyncHistory('source-9')).resolves.toEqual({
      deleted: 0,
      cursorReset: false,
    });
    expect(prisma.source.update).not.toHaveBeenCalled();
    expect(prisma.source.updateMany).toHaveBeenCalledWith({
      where: { id: 'source-9' },
      data: { syncHistoryRevision: { increment: 1 } },
    });
  });

  it('keeps an unparsable config instead of overwriting it', async () => {
    const prisma = makePrisma(1, '{not json');
    const service = createService({ prisma });

    await expect(service.clearSyncHistory('source-9')).resolves.toEqual({
      deleted: 1,
      cursorReset: false,
    });
    expect(prisma.source.update).not.toHaveBeenCalled();
  });
});

describe('IngestionService getStats', () => {
  it('delegates status counts to the repository', async () => {
    const stats = {
      pending: 3,
      processing: 1,
      completed: 10,
      failed: 2,
      canceled: 0,
    };
    const jobRepo = { stats: vi.fn().mockResolvedValue(stats) };
    const service = createService({ jobRepo });

    await expect(service.getStats()).resolves.toEqual(stats);
    expect(jobRepo.stats).toHaveBeenCalledTimes(1);
  });
});

describe('IngestionService createLinkImport', () => {
  it('rejects an unknown category before creating an ingestion task', async () => {
    const jobRepo = {
      findActiveByIdempotencyKey: vi.fn(),
      create: vi.fn(),
    };
    const prisma = {
      category: { findUnique: vi.fn().mockResolvedValue(null) },
    };
    const service = createService({ prisma, jobRepo });

    await expect(
      service.createLinkImport({
        url: 'https://example.com/resource',
        categoryId: '0d21f2f2-1fa0-4db0-a8b7-f31d23f220b0',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(jobRepo.create).not.toHaveBeenCalled();
  });
});

describe('IngestionService existing link reuse', () => {
  it('merges explicit title and category into an existing link resource', async () => {
    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'job-1',
        leaseToken: 'lease-1',
        jobType: IngestionJobType.import_url,
        request: JSON.stringify({
          url: 'https://example.com/resource',
          title: 'Updated title',
          categoryId: 'category-1',
        }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn(),
    };
    const resourceRepo = {
      findByIdentityUrl: vi.fn().mockResolvedValue({
        resourceId: 'resource-1',
        resource: { deletedAt: new Date('2026-07-01T00:00:00.000Z') },
      }),
    };
    const prisma = {
      resource: { update: vi.fn().mockResolvedValue({ id: 'resource-1' }) },
    };
    const connector = {
      type: 'link_metadata',
      inspect: vi.fn().mockResolvedValue({
        finalUrl: 'https://example.com/resource',
        canonicalUrl: 'https://example.com/resource',
      }),
    };
    const resourceServiceStub = { invalidateTrashStats: vi.fn() };
    const service = createService({
      prisma,
      jobRepo,
      resourceRepo,
      linkMetadataConnector: connector,
      resourceService: resourceServiceStub,
    });

    await service.runNextJob();

    expect(prisma.resource.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'resource-1' },
        data: expect.objectContaining({
          deletedAt: null,
          title: 'Updated title',
          category: { connect: { id: 'category-1' } },
        }),
      }),
    );
    expect(jobRepo.complete).toHaveBeenCalledWith(
      'job-1',
      'lease-1',
      'resource-1',
      JSON.stringify({ canonicalUrl: 'https://example.com/resource' }),
    );
    // 这条路径直接复活了回收站资源，统计缓存必须同步失效
    expect(resourceServiceStub.invalidateTrashStats).toHaveBeenCalledOnce();
  });
});

describe('IngestionService uses SourceRepository', () => {
  it('delegates source lookup to SourceRepository instead of Prisma directly', async () => {
    const sourceRepo = {
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        enabled: true,
        allowedModes: 'link_only',
        baseUrl: 'https://example.com',
      }),
    };
    const service = createService({ sourceRepo });

    await expect(
      (
        service as unknown as {
          assertLinkImportAllowed: (sourceId: string, url: string) => Promise<void>;
        }
      ).assertLinkImportAllowed('source-1', 'https://example.com/page'),
    ).resolves.toBeUndefined();

    expect(sourceRepo.findById).toHaveBeenCalledWith('source-1');
  });
});

describe('IngestionService sync_source', () => {
  it('queues a continuation after reaching the per-job page limit', async () => {
    let source = {
      id: 'source-continuation',
      name: 'Continuation source',
      enabled: true,
      sourceType: 'civitai',
      allowedModes: 'link_only,metadata_only',
      requiresReview: false,
      syncHistoryRevision: 0,
      baseUrl: null,
      config: JSON.stringify({ maxPages: 1 }),
    };
    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockImplementation(async () => source),
    });
    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-latest',
        leaseToken: 'lease-latest',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: source.id, cursor: null }),
      }),
      complete: vi.fn().mockImplementation(
        async (
          _id: string,
          _leaseToken: string,
          _resourceId: string | null,
          _result: string,
          sync: { nextConfig: string },
        ) => {
          source = { ...source, config: sync.nextConfig };
          return true;
        },
      ),
      findActiveSyncBySource: vi.fn().mockResolvedValue(null),
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'sync-job-continuation' }),
      fail: vi.fn(),
    };
    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({ items: [], nextCursor: 'cursor-page-2', totalItems: 100 }),
    };
    // 心跳走 prisma.ingestionJob.updateMany（touchJob），没有它任务会在完成前失败。
    const service = createService({
      prisma: makeSyncPrisma(),
      sourceRepo,
      jobRepo,
      civitaiConnector,
    });

    await service.runNextJob();
    await settleAsync();

    expect(jobRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: source.id,
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: source.id, cursor: 'cursor-page-2' }),
      }),
    );
    expect(JSON.parse(jobRepo.complete.mock.calls[0][3] as string)).toMatchObject({
      hasMore: true,
      nextCursor: 'cursor-page-2',
    });
  });

  it('reuses the running chain instead of starting a second one from the first page', async () => {
    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        name: 'Test',
        enabled: true,
        sourceType: 'civitai',
        config: JSON.stringify({ sort: 'Newest', period: 'Day', nsfw: false }),
      }),
    });
    // 链已经跑到第 57 页：活跃任务带着非 null 游标，幂等键与手动同步（cursor=null）不同。
    const chainJob = {
      id: 'sync-job-page-57',
      request: JSON.stringify({ sourceId: 'source-1', cursor: 'cursor-57' }),
    };
    const jobRepo = {
      findActiveSyncBySource: vi.fn().mockResolvedValue(chainJob),
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue(null),
      create: vi.fn(),
    };
    const service = createService({ sourceRepo, jobRepo });

    await expect(service.createSourceSync('source-1')).resolves.toBe(chainJob);
    expect(jobRepo.findActiveSyncBySource).toHaveBeenCalledWith('source-1');
    expect(jobRepo.create).not.toHaveBeenCalled();
  });

  it('skips the continuation when a fresh sync for the same source was just created', async () => {
    let source = {
      id: 'source-continuation',
      name: 'Continuation source',
      enabled: true,
      sourceType: 'civitai',
      allowedModes: 'link_only,metadata_only',
      requiresReview: false,
      syncHistoryRevision: 0,
      baseUrl: null,
      config: JSON.stringify({ maxPages: 1 }),
    };
    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockImplementation(async () => source),
    });
    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-latest',
        leaseToken: 'lease-latest',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: source.id, cursor: null }),
      }),
      complete: vi.fn().mockImplementation(
        async (
          _id: string,
          _leaseToken: string,
          _resourceId: string | null,
          _result: string,
          sync: { nextConfig: string },
        ) => {
          source = { ...source, config: sync.nextConfig };
          return true;
        },
      ),
      // 上一任务完成到续排之间，手动同步刚好建了首任务。
      findActiveSyncBySource: vi
        .fn()
        .mockResolvedValue({ id: 'sync-job-manual', request: JSON.stringify({ sourceId: source.id, cursor: null }) }),
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue(null),
      create: vi.fn(),
      fail: vi.fn(),
    };
    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({ items: [], nextCursor: 'cursor-page-2', totalItems: 100 }),
    };
    const service = createService({
      prisma: makeSyncPrisma(),
      sourceRepo,
      jobRepo,
      civitaiConnector,
    });

    await service.runNextJob();
    await settleAsync();

    // 新链会从第 1 页一路覆盖到结尾，不需要再建一条并行的续排链。
    expect(jobRepo.create).not.toHaveBeenCalled();
  });

  it('stops without a continuation when the connector does not advance the cursor', async () => {
    const source = {
      id: 'source-stuck',
      name: 'Stuck source',
      enabled: true,
      sourceType: 'civitai',
      allowedModes: 'link_only,metadata_only',
      requiresReview: false,
      syncHistoryRevision: 0,
      baseUrl: null,
      config: JSON.stringify({ maxPages: 3 }),
    };
    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockImplementation(async () => source),
    });
    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-page-5',
        leaseToken: 'lease-page-5',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: source.id, cursor: 'cursor-5' }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      findActiveSyncBySource: vi.fn().mockResolvedValue(null),
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue(null),
      create: vi.fn(),
      fail: vi.fn(),
    };
    // 连接器一直返回同一个游标：hasMore 为 false，再排续排就是死循环。
    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({ items: [], nextCursor: 'cursor-5', totalItems: 0 }),
    };
    const service = createService({
      prisma: makeSyncPrisma(),
      sourceRepo,
      jobRepo,
      civitaiConnector,
    });

    await service.runNextJob();
    await settleAsync();

    expect(jobRepo.create).not.toHaveBeenCalled();
    // nextCursor 仍是非空值，但 hasMore=false：前端只认 hasMore，不会误报"后台继续同步"。
    expect(JSON.parse(jobRepo.complete.mock.calls[0][3] as string)).toMatchObject({
      hasMore: false,
      nextCursor: 'cursor-5',
    });
  });

  beforeEach(() => {
    // 默认让下载路径网络失败 → 单项标记 failed，但整页同步仍完成
    mockFetch.mockRejectedValue(new Error('network error'));
    mockFileTypeFromFile.mockReset();
    // 下载路径的逐跳 SSRF 校验依赖真实 DNS（SafeUrlService.resolvePublicHost），
    // mock 掉保证测试在离线环境也确定性通过
    vi.spyOn(SafeUrlService.prototype, 'resolvePublicHost').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ]);
  });

  it('does not start a remote file download after its job was canceled', async () => {
    const jobRepo = { isProcessing: vi.fn().mockResolvedValue(false) };
    const prisma = { resourceLocator: { update: vi.fn() } };
    const service = createService({ prisma, jobRepo });
    const internalService = service as unknown as {
      downloadRemoteFile: (
        resourceId: string,
        locatorId: string,
        remote: object,
        jobControl: { id: string; leaseToken: string },
      ) => Promise<'downloaded' | 'failed'>;
    };

    await expect(
      internalService.downloadRemoteFile(
        'resource-1',
        'locator-1',
        {
          externalId: 'remote-1',
          url: 'https://example.com/file.jpg',
          resourceType: 'image',
          mimeType: 'image/jpeg',
        },
        { id: 'job-1', leaseToken: 'lease-1' },
      ),
    ).rejects.toThrow();

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects media content that only pretends to be an image through its response header', async () => {
    const prisma = makeSyncPrisma();
    const storage = { generateKey: vi.fn(), put: storagePutSpy() };
    const service = createService({ prisma, storage });
    const internalService = service as unknown as {
      downloadRemoteFile: (
        resourceId: string,
        locatorId: string,
        remote: object,
      ) => Promise<'downloaded' | 'failed'>;
    };
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({ done: false, value: Buffer.from('<html>not an image</html>') })
        .mockResolvedValueOnce({ done: true }),
    };
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Map([['content-type', 'image/jpeg']]),
      body: { getReader: () => reader },
    } as unknown as Response);
    mockFileTypeFromFile.mockResolvedValue(null);

    await expect(
      internalService.downloadRemoteFile('resource-1', 'locator-1', {
        externalId: 'remote-1',
        url: 'https://example.com/file.jpg',
        resourceType: 'image',
        mimeType: 'image/jpeg',
      }),
    ).resolves.toBe('failed');

    expect(storage.put).not.toHaveBeenCalled();
    expect(prisma.resourceLocator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lastError: expect.stringContaining('not a recognizable image file'),
        }),
      }),
    );
  });

  it('runs a complete sync_source job – fetches page, upserts resources, persists cursor', async () => {
    const remoteItems = [
      {
        externalId: '12345',
        url: 'https://image.civitai.com/abc.jpeg',
        canonicalUrl: 'https://civitai.com/posts/67890',
        resourceType: 'image',
        mimeType: 'image/jpeg',
        title: 'SDXL - #12345',
        description: 'a beautiful landscape',
        authorName: 'testartist',
        authorUrl: 'https://civitai.com/user/testartist',
        publisher: 'Civitai',
        width: 1024,
        height: 768,
        externalCreatedAt: new Date('2024-01-15T10:30:00Z'),
        rawMetadata: { id: 12345, nsfwLevel: 0 },
        additionalLocators: [
          { locatorType: 'page', url: 'https://civitai.com/posts/67890' },
          { locatorType: 'api', url: 'https://civitai.com/api/v1/images/12345' },
        ],
      },
      {
        externalId: '67890',
        url: 'https://image.civitai.com/def.png',
        canonicalUrl: 'https://civitai.com/posts/11111',
        resourceType: 'image',
        mimeType: 'image/png',
        title: 'Civitai Image #67890',
        description: null,
        authorName: null,
        authorUrl: null,
        publisher: 'Civitai',
        width: null,
        height: null,
        externalCreatedAt: null,
        rawMetadata: { id: 67890 },
        additionalLocators: [],
      },
    ];

    const prisma = makeSyncPrisma();
    // item 1 (12345): 新建；item 2 (67890): 已存在
    (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        resourceId: 'existing-resource-id',
        id: 'existing-loc-id',
        resource: { sourceId: 'source-civitai' },
      })
      .mockResolvedValue(null); // 已存在资源的 download locator 查找

    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-1',
        leaseToken: 'lease-sync-1',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-civitai', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn().mockResolvedValue(true),
    };

    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-civitai',
        name: 'Civitai Source',
        enabled: true,
        sourceType: 'civitai',
        allowedModes: 'link_only,mirror_file',
        config: JSON.stringify({ sort: 'Newest', period: 'Day', nsfw: false }),
      }),
    });

    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({
        items: remoteItems,
        nextCursor: 'cursor-page-2',
        totalItems: 2000,
      }),
    };

    const service = createService({ prisma, jobRepo, sourceRepo, civitaiConnector });

    const result = await service.runNextJob();
    await settleAsync();

    expect(result).toBe(true);
    expect(civitaiConnector.sync).toHaveBeenCalledWith({
      cursor: null,
      limit: undefined,
      filters: { sort: 'Newest', period: 'Day', nsfw: false },
    });

    // 只应为新条目创建资源
    expect(prisma.resource.create).toHaveBeenCalledTimes(1);
    const createCall = (prisma.resource.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(createCall.data.title).toBe('SDXL - #12345');
    expect(createCall.data.acquisitionMode).toBe('metadata_only');
    expect(createCall.data.mimeType).toBe('image/jpeg');
    expect(createCall.data.extension).toBe('jpeg');
    expect(createCall.data.width).toBe(1024);
    expect(createCall.data.height).toBe(768);
    expect(createCall.data.author).toBe('testartist');
    expect(createCall.data.locators.create).toHaveLength(3); // download + page + api
    expect(createCall.data.locators.create[0].externalId).toBe('12345');
    expect(createCall.data.locators.create[0].identityUrl).toBe('civitai://image/12345');
    expect(createCall.data.locators.create[0].isPrimary).toBe(true);
    expect(createCall.data.locators.create[1].locatorType).toBe('page');
    expect(createCall.data.locators.create[2].locatorType).toBe('api');
    expect(createCall.data.provenance.create.connectorType).toBe('civitai');
    expect(createCall.data.provenance.create.authorName).toBe('testartist');
    expect(createCall.data.provenance.create.authorUrl).toBe('https://civitai.com/user/testartist');

    // cursor 写回 config，同步结果标记为 completed
    expect(jobRepo.complete.mock.calls[0][4]).toMatchObject({
      sourceId: 'source-civitai',
      nextConfig: JSON.stringify({
        sort: 'Newest',
        period: 'Day',
        nsfw: false,
        cursor: null,
      }),
    });

    // 任务完成，且下载失败被记录到 locator
    expect(jobRepo.complete).toHaveBeenCalledWith(
      'sync-job-1',
      'lease-sync-1',
      null,
      expect.stringContaining('"failedCount":2'),
      expect.any(Object),
    );
    expect(prisma.resourceLocator.update).toHaveBeenCalled();
  });

  it('retries a transient fetch failure before failing the sync', async () => {
    const service = createService();
    const internalService = service as unknown as {
      syncPageWithRetry: (
        connector: unknown,
        options: unknown,
        jobId: string,
        leaseToken: string,
      ) => Promise<{ items: unknown[]; nextCursor: string | null; totalItems?: number | null }>;
      touchJob: (jobId: string, leaseToken: string) => Promise<void>;
      assertSyncJobActive: (jobId: string, leaseToken: string) => Promise<void>;
    };
    const touchJob = vi.spyOn(internalService, 'touchJob').mockResolvedValue(undefined);
    vi.spyOn(internalService, 'assertSyncJobActive').mockResolvedValue(undefined);

    // 与 undici 的真实错误形状一致：顶层 fetch failed，原因在 cause 链
    const connectTimeout = Object.assign(new Error('Connect Timeout Error'), {
      code: 'UND_ERR_CONNECT_TIMEOUT',
    });
    const fetchFailed = Object.assign(new TypeError('fetch failed'), { cause: connectTimeout });
    const connector = {
      type: 'civitai',
      sync: vi
        .fn()
        .mockRejectedValueOnce(fetchFailed)
        .mockResolvedValueOnce({ items: [], nextCursor: null, totalItems: 0 }),
    };

    vi.useFakeTimers();
    try {
      const pending = internalService.syncPageWithRetry(
        connector,
        { cursor: null },
        'sync-job-1',
        'lease-1',
      );
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(pending).resolves.toEqual({ items: [], nextCursor: null, totalItems: 0 });
    } finally {
      vi.useRealTimers();
    }

    expect(connector.sync).toHaveBeenCalledTimes(2);
    expect(touchJob).toHaveBeenCalledWith('sync-job-1', 'lease-1');
  });

  it('stops retrying when the job is canceled during the retry backoff', async () => {
    const service = createService();
    const internalService = service as unknown as {
      syncPageWithRetry: (
        connector: unknown,
        options: unknown,
        jobId: string,
        leaseToken: string,
      ) => Promise<unknown>;
      touchJob: (jobId: string, leaseToken: string) => Promise<void>;
      assertSyncJobActive: (jobId: string, leaseToken: string) => Promise<void>;
    };
    vi.spyOn(internalService, 'touchJob').mockResolvedValue(undefined);
    const canceled = new Error('job canceled');
    vi.spyOn(internalService, 'assertSyncJobActive')
      .mockResolvedValueOnce(undefined) // 第一次重试前仍是活跃任务
      .mockRejectedValueOnce(canceled); // 退避结束前被取消

    const fetchFailed = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('Connect Timeout Error'), {
        code: 'UND_ERR_CONNECT_TIMEOUT',
      }),
    });
    const connector = { type: 'civitai', sync: vi.fn().mockRejectedValue(fetchFailed) };

    vi.useFakeTimers();
    try {
      const pending = internalService.syncPageWithRetry(
        connector,
        { cursor: null },
        'sync-job-canceled',
        'lease-canceled',
      );
      // 立即挂上 rejection 处理，避免 fake timer 触发时被判为 unhandled rejection
      const rejection = pending.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(rejection).resolves.toBe(canceled);
    } finally {
      vi.useRealTimers();
    }

    expect(connector.sync).toHaveBeenCalledTimes(1);
  });

  it('does not retry an HTTP/validation error during sync', async () => {
    const service = createService();
    const internalService = service as unknown as {
      syncPageWithRetry: (
        connector: unknown,
        options: unknown,
        jobId: string,
        leaseToken: string,
      ) => Promise<unknown>;
    };
    const error = new BadRequestException('Civitai API returned HTTP 404: not found');
    const connector = { type: 'civitai', sync: vi.fn().mockRejectedValue(error) };

    await expect(
      internalService.syncPageWithRetry(connector, { cursor: null }, 'sync-job-2', 'lease-2'),
    ).rejects.toBe(error);
    expect(connector.sync).toHaveBeenCalledTimes(1);
  });

  it('records the undici cause code in the job failure message', async () => {
    const jobRepo = { fail: vi.fn().mockResolvedValue(true) };
    const service = createService({ jobRepo });
    const internalService = service as unknown as {
      failIngestionJob: (jobId: string, leaseToken: string, error: unknown) => Promise<void>;
    };
    const connectTimeout = Object.assign(new Error('Connect Timeout Error'), {
      code: 'UND_ERR_CONNECT_TIMEOUT',
    });
    const fetchFailed = Object.assign(new TypeError('fetch failed'), { cause: connectTimeout });

    await internalService.failIngestionJob('sync-job-3', 'lease-3', fetchFailed);

    expect(jobRepo.fail).toHaveBeenCalledWith(
      'sync-job-3',
      'lease-3',
      'import_failed',
      expect.stringContaining('UND_ERR_CONNECT_TIMEOUT'),
    );
  });

  it('starts from the latest page when config contains a previous cursor', async () => {
    const prisma = makeSyncPrisma();
    (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      resourceId: 'existing',
      id: 'loc-existing',
    });

    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-2',
        leaseToken: 'lease-2',
        jobType: IngestionJobType.sync_source,
        // createSourceSync 不再把 config.cursor 写进任务请求：手动/定时同步恒为 null。
        request: JSON.stringify({ sourceId: 'source-1', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn(),
    };

    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        name: 'Test',
        enabled: true,
        sourceType: 'civitai',
        config: JSON.stringify({
          sort: 'Most Reactions',
          period: 'Month',
          nsfw: true,
          cursor: 'cursor-5',
        }),
      }),
    });

    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({ items: [], nextCursor: null, totalItems: 0 }),
    };

    const service = createService({ prisma, jobRepo, sourceRepo, civitaiConnector });

    await service.runNextJob();
    await settleAsync();

    expect(civitaiConnector.sync).toHaveBeenCalledWith({
      cursor: null,
      limit: undefined,
      filters: { sort: 'Most Reactions', period: 'Month', nsfw: true },
    });
  });

  it('starts a continuation job from the cursor carried in its request', async () => {
    const prisma = makeSyncPrisma();
    (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      resourceId: 'existing',
      id: 'loc-existing',
    });

    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-continuation',
        leaseToken: 'lease-continuation',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-1', cursor: 'cursor-5' }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn(),
    };

    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        name: 'Test',
        enabled: true,
        sourceType: 'civitai',
        config: JSON.stringify({ sort: 'Newest', period: 'Day', nsfw: false }),
      }),
    });

    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({ items: [], nextCursor: null, totalItems: 0 }),
    };

    const service = createService({ prisma, jobRepo, sourceRepo, civitaiConnector });

    await service.runNextJob();
    await settleAsync();

    expect(civitaiConnector.sync).toHaveBeenCalledWith({
      cursor: 'cursor-5',
      limit: undefined,
      filters: { sort: 'Newest', period: 'Day', nsfw: false },
    });
  });

  it('falls back to config.filters when nested format is used', async () => {
    const prisma = makeSyncPrisma();
    (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      resourceId: 'existing',
      id: 'loc-existing',
    });

    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-3',
        leaseToken: 'lease-3',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-1', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn(),
    };

    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        name: 'Test',
        enabled: true,
        sourceType: 'civitai',
        config: JSON.stringify({
          filters: { sort: 'Newest', period: 'AllTime', nsfw: false },
          limit: 50,
        }),
      }),
    });

    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({ items: [], nextCursor: null, totalItems: 0 }),
    };

    const service = createService({ prisma, jobRepo, sourceRepo, civitaiConnector });

    await service.runNextJob();
    await settleAsync();

    expect(civitaiConnector.sync).toHaveBeenCalledWith({
      cursor: null,
      limit: 50,
      filters: { sort: 'Newest', period: 'AllTime', nsfw: false },
    });
  });

  it('ignores a non-numeric config.limit instead of passing NaN to the connector', async () => {
    const prisma = makeSyncPrisma();
    (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      resourceId: 'existing',
      id: 'loc-existing',
    });

    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-limitstring',
        leaseToken: 'lease-limitstring',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-1', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn(),
    };

    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        name: 'Test',
        enabled: true,
        sourceType: 'civitai',
        // 历史/手工编辑的 config 可能是字符串值
        config: JSON.stringify({ sort: 'Newest', period: 'Day', nsfw: false, limit: '50' }),
      }),
    });

    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({ items: [], nextCursor: null, totalItems: 0 }),
    };

    const service = createService({ prisma, jobRepo, sourceRepo, civitaiConnector });

    await service.runNextJob();
    await settleAsync();

    expect(civitaiConnector.sync).toHaveBeenCalledWith({
      cursor: null,
      limit: undefined,
      filters: { sort: 'Newest', period: 'Day', nsfw: false },
    });
  });

  it('rejects sync for non-sync source type', async () => {
    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        enabled: true,
        sourceType: 'link_metadata',
        config: null,
      }),
    });
    const service = createService({ sourceRepo });

    await expect(service.createSourceSync('source-1')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('continues syncing remaining items when one upsert fails', async () => {
    const prisma = makeSyncPrisma();
    (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(null) // item 1: new（create 将 P2002）
      .mockResolvedValueOnce(null); // item 2: new（create 成功）
    (prisma.resource.create as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: '5.0',
        }),
      )
      .mockResolvedValueOnce({
        id: 'resource-2',
        locators: [{ id: 'loc-2', locatorType: 'download' }],
      });

    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-4',
        leaseToken: 'lease-4',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-1', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn().mockResolvedValue(true),
    };

    const sourceRepo = makeSourceRepo();

    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({
        items: [
          {
            externalId: '1',
            url: 'https://example.com/1.jpg',
            canonicalUrl: 'https://example.com/posts/1',
            resourceType: 'image',
            mimeType: 'image/jpeg',
            title: 'Item 1',
            description: null,
            authorName: null,
            authorUrl: null,
            publisher: 'Test',
            width: null,
            height: null,
            externalCreatedAt: null,
            rawMetadata: {},
            additionalLocators: [],
          },
          {
            externalId: '2',
            url: 'https://example.com/2.jpg',
            canonicalUrl: 'https://example.com/posts/2',
            resourceType: 'image',
            mimeType: 'image/jpeg',
            title: 'Item 2',
            description: null,
            authorName: null,
            authorUrl: null,
            publisher: 'Test',
            width: null,
            height: null,
            externalCreatedAt: null,
            rawMetadata: {},
            additionalLocators: [],
          },
        ],
        nextCursor: 'cursor-next',
        totalItems: 2,
      }),
    };

    const service = createService({ prisma, jobRepo, sourceRepo, civitaiConnector });

    await service.runNextJob();
    await settleAsync();

    // 两条都尝试过（P2002 后重查 locator 也算一次 findFirst）
    expect(prisma.resource.create).toHaveBeenCalledTimes(2);
    // 任务仍应完成并保留 filters，分页 cursor 不跨任务持久化
    expect(jobRepo.complete).toHaveBeenCalled();
    expect(jobRepo.fail).not.toHaveBeenCalled();
    expect(jobRepo.complete.mock.calls[0][4]).toMatchObject({
      nextConfig: JSON.stringify({
        sort: 'Newest',
        period: 'Day',
        nsfw: false,
        cursor: null,
      }),
    });
  });

  it.each([
    { allowedModes: 'link_only, mirror_file', requiresReview: true },
    { allowedModes: 'link_only,metadata_only', requiresReview: false },
  ])('keeps metadata for $allowedModes (review: $requiresReview)', async (policy) => {
    const prisma = makeSyncPrisma();
    (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (prisma.resource.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'new-resource-id',
      locators: [{ id: 'loc-download', locatorType: 'download' }],
    });

    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-review',
        leaseToken: 'lease-review',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-1', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn().mockResolvedValue(true),
    };

    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        name: 'Policy Source',
        enabled: true,
        sourceType: 'civitai',
        ...policy,
        config: JSON.stringify({}),
      }),
    });

    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({
        items: [
          {
            externalId: '1',
            url: 'https://example.com/1.jpg',
            canonicalUrl: 'https://example.com/posts/1',
            resourceType: 'image',
            mimeType: 'image/jpeg',
            title: 'Item',
            description: null,
            authorName: null,
            authorUrl: null,
            publisher: 'Test',
            width: null,
            height: null,
            externalCreatedAt: null,
            rawMetadata: {},
            additionalLocators: [],
          },
        ],
        nextCursor: 'next',
        totalItems: 1,
      }),
    };

    const storage = { generateKey: vi.fn(), put: storagePutSpy() };
    const scheduler = { enqueue: vi.fn() };
    const directDownload = { download: vi.fn() };

    const service = createService({
      prisma,
      jobRepo,
      sourceRepo,
      civitaiConnector,
      storage,
      scheduler,
      directDownload,
    });

    await service.runNextJob();
    await settleAsync();

    expect(directDownload.download).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(scheduler.enqueue).not.toHaveBeenCalled();
    // 未配置下载文件夹时不写 category
    const createCall = (prisma.resource.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(createCall.data.acquisitionMode).toBe('metadata_only');
    expect(createCall.data.category).toBeUndefined();
    expect(jobRepo.complete).toHaveBeenCalledWith(
      'sync-job-review',
      'lease-review',
      null,
      expect.any(String),
      expect.any(Object),
    );
    expect(JSON.parse(jobRepo.complete.mock.calls[0][3])).toMatchObject({
      itemsProcessed: 1,
      downloadedCount: 0,
      failedCount: 0,
      skippedCount: 1,
    });
  });

  it('puts synced resources into the configured resource-library folder', async () => {
    const prisma = makeSyncPrisma();
    (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (prisma.resource.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'new-resource-id',
      locators: [{ id: 'loc-download', locatorType: 'download' }],
    });

    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-folder',
        leaseToken: 'lease-folder',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-1', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn().mockResolvedValue(true),
    };

    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        name: 'Folder Source',
        enabled: true,
        sourceType: 'civitai',
        allowedModes: 'link_only,metadata_only',
        requiresReview: true,
        downloadCategoryId: 'folder-1',
        config: JSON.stringify({}),
      }),
    });

    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({
        items: [
          {
            externalId: '1',
            url: 'https://example.com/1.jpg',
            canonicalUrl: 'https://example.com/posts/1',
            resourceType: 'image',
            mimeType: 'image/jpeg',
            title: 'Item',
            description: null,
            authorName: null,
            authorUrl: null,
            publisher: 'Test',
            width: null,
            height: null,
            externalCreatedAt: null,
            rawMetadata: {},
            additionalLocators: [],
          },
        ],
        nextCursor: null,
        totalItems: 1,
      }),
    };

    const storage = { generateKey: vi.fn(), put: storagePutSpy() };
    const scheduler = { enqueue: vi.fn() };

    const service = createService({
      prisma,
      jobRepo,
      sourceRepo,
      civitaiConnector,
      storage,
      scheduler,
    });

    await service.runNextJob();
    await settleAsync();

    const createCall = (prisma.resource.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(createCall.data.category).toEqual({ connect: { id: 'folder-1' } });
  });

  it('reuses a resource when the same content was synced by another source (identityUrl)', async () => {
    const prisma = makeSyncPrisma();
    // 第一次 findFirst: 本来源无该 externalId → null；第二次 findFirst: identityUrl 已存在（其它来源）
    (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        resourceId: 'existing-global-resource',
        id: 'global-loc-id',
        resource: { sourceId: 'source-a' },
      });
    // 已有原文件 → 跳过，不重复下载
    (prisma.resourceFile.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'file-1',
    });

    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-global',
        leaseToken: 'lease-global',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-b', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn().mockResolvedValue(true),
    };

    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-b',
        name: 'Source B',
        enabled: true,
        sourceType: 'civitai',
        allowedModes: 'link_only,mirror_file',
        config: JSON.stringify({ sort: 'Newest', period: 'Day', nsfw: false }),
      }),
    });

    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({
        items: [
          {
            externalId: '77777',
            url: 'https://example.com/7.jpg',
            canonicalUrl: 'https://example.com/posts/7',
            resourceType: 'image',
            mimeType: 'image/jpeg',
            title: 'Shared Image',
            description: null,
            authorName: null,
            authorUrl: null,
            publisher: 'Civitai',
            width: null,
            height: null,
            externalCreatedAt: null,
            rawMetadata: {},
            additionalLocators: [],
          },
        ],
        nextCursor: 'next',
        totalItems: 1,
      }),
    };

    const storage = { generateKey: vi.fn(), put: storagePutSpy() };
    const scheduler = { enqueue: vi.fn() };

    const service = createService({
      prisma,
      jobRepo,
      sourceRepo,
      civitaiConnector,
      storage,
      scheduler,
    });

    await service.runNextJob();
    await settleAsync();

    // 不应创建新资源，也不应下载
    expect(prisma.resource.create).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
    // 复用现有资源 → skipped
    expect(jobRepo.complete).toHaveBeenCalledWith(
      'sync-job-global',
      'lease-global',
      null,
      expect.stringContaining('"skippedCount":1'),
      expect.any(Object),
    );
  });

  it('downloads files successfully when the remote is reachable', async () => {
    const remote = {
      externalId: '88888',
      url: 'https://image.civitai.com/real.jpeg',
      canonicalUrl: 'https://civitai.com/posts/1',
      resourceType: 'image',
      mimeType: 'image/jpeg',
      title: 'Real Image',
      description: null,
      authorName: 'artist',
      authorUrl: null,
      publisher: 'Civitai',
      width: 512,
      height: 512,
      externalCreatedAt: null,
      rawMetadata: { id: 88888 },
      additionalLocators: [],
    };

    const prisma = makeSyncPrisma();
    (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    // 事务内 mock：查重、更新资源、建原文件、更新 locator
    const tx = {
      source: {
        findUnique: vi.fn().mockResolvedValue({
          enabled: true,
          allowedModes: 'mirror_file',
          requiresReview: false,
          syncHistoryRevision: 0,
        }),
      },
      resource: {
        findUnique: vi.fn().mockResolvedValue({ deletedAt: null }),
        findFirst: vi.fn().mockResolvedValue(null),
        update: vi.fn().mockResolvedValue({}),
      },
      resourceFile: { create: vi.fn().mockResolvedValue({}) },
      resourceLocator: {
        findMany: vi.fn().mockResolvedValue([]),
        update: vi.fn().mockResolvedValue({}),
      },
      sourceItemLedger: { upsert: vi.fn().mockResolvedValue({}) },
      ingestionJob: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    prisma.$transaction = vi
      .fn()
      .mockImplementation(async (callback: (t: object) => Promise<unknown>) => callback(tx));

    // 流式响应：4 字节后结束
    const bodyReader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({ done: false, value: Buffer.from([0xff, 0xd8, 0xff, 0xe0]) })
        .mockResolvedValueOnce({ done: true }),
    };
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Map([['content-length', '4']]),
      body: { getReader: () => bodyReader },
    } as unknown as Response);
    mockFileTypeFromFile.mockResolvedValue({ mime: 'image/jpeg', ext: 'jpg' });

    const storage = {
      generateKey: vi.fn().mockReturnValue('originals/ab/cd/hash.original.jpg'),
      put: storagePutSpy(),
    };
    const scheduler = { enqueue: vi.fn().mockResolvedValue(undefined) };

    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-5',
        leaseToken: 'lease-5',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-1', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn().mockResolvedValue(true),
    };

    const sourceRepo = makeSourceRepo();

    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({ items: [remote], nextCursor: 'next', totalItems: 1 }),
    };

    const service = createService({
      prisma,
      jobRepo,
      sourceRepo,
      civitaiConnector,
      storage,
      scheduler,
    });

    await service.runNextJob();
    await settleAsync();

    // 文件写入存储
    expect(storage.put).toHaveBeenCalledTimes(1);
    // 资源更新为 mirror_file + 原文件记录 + locator 状态
    expect(tx.resource.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          acquisitionMode: 'mirror_file',
          sha256: expect.any(String),
          originalFilename: expect.stringMatching(/\.jpg$/),
        }),
      }),
    );
    expect(tx.resourceFile.create).toHaveBeenCalledTimes(1);
    expect(tx.resourceLocator.update).toHaveBeenCalledTimes(1);
    // 台账与文件记录同事务落库：之后即使资源被彻底删除，同步也不会重复下载
    expect(tx.sourceItemLedger.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          connectorType_externalId: { connectorType: 'civitai', externalId: '88888' },
        },
        create: expect.objectContaining({
          state: 'downloaded',
          sha256: expect.any(String),
          resourceId: 'new-resource-id',
          sourceId: 'source-1',
        }),
      }),
    );
    // 入队元数据检测（链式生成缩略图）
    expect(scheduler.enqueue).toHaveBeenCalledWith('detect_metadata', 'new-resource-id');
    // 同步完成，下载数 = 1、失败数 = 0
    expect(jobRepo.complete).toHaveBeenCalledWith(
      'sync-job-5',
      'lease-5',
      null,
      expect.stringContaining('"downloadedCount":1'),
      expect.any(Object),
    );
    expect(jobRepo.complete).toHaveBeenCalledWith(
      'sync-job-5',
      'lease-5',
      null,
      expect.stringContaining('"failedCount":0'),
      expect.any(Object),
    );
  });

  /** 构造一条可同步的远端条目（Civitai 图片） */
  function ledgerRemote(externalId: string, previewUrl: string | null = null) {
    return {
      externalId,
      url: `https://image.civitai.com/${externalId}.jpeg`,
      canonicalUrl: `https://civitai.com/images/${externalId}`,
      resourceType: 'image',
      mimeType: 'image/jpeg',
      title: `Civitai Image #${externalId}`,
      description: null,
      authorName: null,
      authorUrl: null,
      publisher: 'Civitai',
      previewUrl,
      width: null,
      height: null,
      externalCreatedAt: null,
      rawMetadata: { id: Number(externalId) },
      additionalLocators: [],
    };
  }

  /** 构造跑完一次 sync_source 所需的最小 jobRepo + connector */
  function makeLedgerSync(remoteItems: ReturnType<typeof ledgerRemote>[], suffix: string) {
    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: `sync-job-${suffix}`,
        leaseToken: `lease-${suffix}`,
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-1', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn().mockResolvedValue(true),
    };
    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({
        items: remoteItems,
        nextCursor: null,
        totalItems: remoteItems.length,
      }),
    };
    return { jobRepo, civitaiConnector };
  }

  it('finds newly published items on the next sync after a previous page cursor was saved', async () => {
    const prisma = makeSyncPrisma();
    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        name: 'Test',
        enabled: true,
        sourceType: 'civitai',
        allowedModes: 'link_only',
        syncHistoryRevision: 0,
        config: JSON.stringify({
          sort: 'Newest',
          period: 'Day',
          nsfw: false,
          maxPages: 1,
          cursor: 'p2',
        }),
      }),
    });
    const jobRepo = {
      claimNext: vi
        .fn()
        .mockResolvedValueOnce({
          id: 'sync-job-first',
          leaseToken: 'lease-first',
          jobType: IngestionJobType.sync_source,
          request: JSON.stringify({ sourceId: 'source-1', cursor: null }),
        })
        .mockResolvedValueOnce({
          id: 'sync-job-second',
          leaseToken: 'lease-second',
          jobType: IngestionJobType.sync_source,
          request: JSON.stringify({ sourceId: 'source-1', cursor: null }),
        }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn().mockResolvedValue(true),
    };
    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi
        .fn()
        .mockResolvedValueOnce({
          items: Array.from({ length: 50 }, (_, index) => ledgerRemote(String(index + 1))),
          nextCursor: 'p2',
          totalItems: 1000,
        })
        .mockResolvedValueOnce({
          items: [ledgerRemote('new-post')],
          nextCursor: 'p2',
          totalItems: 1001,
        }),
    };
    const service = createService({ prisma, jobRepo, sourceRepo, civitaiConnector });

    await service.runNextJob();
    await settleAsync();
    await service.runNextJob();
    await settleAsync();

    expect(civitaiConnector.sync).toHaveBeenNthCalledWith(1, {
      cursor: null,
      limit: undefined,
      filters: { sort: 'Newest', period: 'Day', nsfw: false },
    });
    expect(civitaiConnector.sync).toHaveBeenNthCalledWith(2, {
      cursor: null,
      limit: undefined,
      filters: { sort: 'Newest', period: 'Day', nsfw: false },
    });
    expect(prisma.resource.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          locators: expect.objectContaining({
            create: expect.arrayContaining([
              expect.objectContaining({ externalId: 'new-post' }),
            ]),
          }),
        }),
      }),
    );
    expect(JSON.parse(jobRepo.complete.mock.calls[1][3])).toMatchObject({
      pagesProcessed: 1,
      itemsProcessed: 1,
    });
    expect(JSON.parse(jobRepo.complete.mock.calls[1][4].nextConfig)).toMatchObject({
      cursor: null,
    });
  });

  it('uses an opaque feed ID for RSS ledger lookups and resource locators', async () => {
    const prisma = makeSyncPrisma();
    const feedUrl = 'https://example.com/feed?token=fixture-token';
    prisma.rssFeedIdentity.upsert.mockResolvedValue({ id: 'feed-uuid' });
    const { jobRepo, civitaiConnector } = makeLedgerSync([], 'rss-identity');
    const feedConnector = {
      ...civitaiConnector,
      type: 'rss' as const,
      sync: vi.fn().mockResolvedValue({
        items: [
          {
            ...ledgerRemote('same-guid'),
            rawMetadata: { feedUrl, feedItemId: 'same-guid' },
            additionalLocators: [{ locatorType: 'api', url: feedUrl }],
          },
        ],
        nextCursor: null,
      }),
    };
    const sourceRepo = makeSourceRepo();
    const source = await sourceRepo.findById();
    sourceRepo.findById.mockResolvedValue({
      ...source,
      sourceType: 'rss',
      allowedModes: 'metadata_only',
    });
    const service = createService({ prisma, jobRepo, sourceRepo, feedConnector });

    await service.runNextJob();
    await settleAsync();

    expect(prisma.rssFeedIdentity.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { url: feedUrl } }),
    );
    expect(prisma.sourceItemLedger.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          connectorType_externalId: { connectorType: 'rss', externalId: 'feed-uuid:same-guid' },
        },
      }),
    );
    expect(prisma.resource.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          provenance: {
            create: expect.objectContaining({
              rawMetadata: expect.not.stringContaining('fixture-token'),
            }),
          },
          locators: {
            create: expect.arrayContaining([
              expect.objectContaining({ identityUrl: 'rss://image/feed-uuid:same-guid' }),
            ]),
          },
        }),
      }),
    );
    const createdResource = prisma.resource.create.mock.calls[0][0].data;
    expect(createdResource.provenance.create.rawMetadata).toContain('feedIdentityId');
    expect(createdResource.locators.create).not.toContainEqual(
      expect.objectContaining({ url: feedUrl }),
    );
  });

  it('skips a paused resource when the source encounters it again', async () => {
    const prisma = makeSyncPrisma();
    prisma.resourceLocator.findFirst.mockResolvedValueOnce({
      id: 'locator',
      resourceId: 'paused-resource',
      resource: { sourceId: 'source-1' },
    });
    prisma.resourceLocator.findMany.mockImplementation(async ({ where }) =>
      where.automaticDownloadRetryPaused ? [{ id: 'locator' }] : [],
    );
    const { jobRepo, civitaiConnector } = makeLedgerSync([ledgerRemote('789')], 'paused');
    const directDownload = { download: vi.fn() };
    const service = createService({
      prisma,
      jobRepo,
      sourceRepo: makeSourceRepo(),
      civitaiConnector,
      directDownload,
    });

    await service.runNextJob();
    await settleAsync();

    expect(directDownload.download).not.toHaveBeenCalled();
    expect(JSON.parse(jobRepo.complete.mock.calls[0][3])).toMatchObject({
      skippedCount: 1,
      failedCount: 0,
      downloadedCount: 0,
    });
  });

  it('skips a matching resource already in the trash without calling the download connector', async () => {
    const prisma = makeSyncPrisma();
    prisma.resourceLocator.findFirst.mockResolvedValueOnce({
      id: 'locator',
      resourceId: 'trashed',
      resource: { sourceId: 'source-1', deletedAt: new Date() },
    });
    const { jobRepo, civitaiConnector } = makeLedgerSync([ledgerRemote('789')], 'trash');
    const directDownload = { download: vi.fn() };
    const service = createService({
      prisma,
      jobRepo,
      sourceRepo: makeSourceRepo(),
      civitaiConnector,
      directDownload,
    });

    await service.runNextJob();
    await settleAsync();

    expect(directDownload.download).not.toHaveBeenCalled();
    expect(JSON.parse(jobRepo.complete.mock.calls[0][3])).toMatchObject({
      downloadedCount: 0,
      failedCount: 0,
      skippedCount: 1,
    });
  });

  it('skips the download when mirror permission is revoked during the rate-limit wait', async () => {
    const prisma = makeSyncPrisma();
    const sourceRepo = makeSourceRepo();
    const source = await sourceRepo.findById();
    const { jobRepo, civitaiConnector } = makeLedgerSync([ledgerRemote('123')], 'revoked');
    const directDownload = { download: vi.fn() };
    const service = createService({
      prisma,
      sourceRepo,
      jobRepo,
      civitaiConnector,
      directDownload,
    });
    vi.spyOn(
      service as unknown as { waitForSourceDownloadSlot: () => Promise<void> },
      'waitForSourceDownloadSlot',
    ).mockImplementation(async () => {
      sourceRepo.findById.mockResolvedValue({ ...source, allowedModes: 'link_only,metadata_only' });
    });

    await service.runNextJob();
    await settleAsync();

    expect(directDownload.download).not.toHaveBeenCalled();
    expect(prisma.resource.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ acquisitionMode: 'metadata_only' }),
      }),
    );
    expect(JSON.parse(jobRepo.complete.mock.calls[0][3])).toMatchObject({
      downloadedCount: 0,
      failedCount: 0,
      skippedCount: 1,
    });
  });

  it('honors the original resource source when sync reuses a resource from another source', async () => {
    const prisma = makeSyncPrisma();
    prisma.resourceLocator.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: 'locator-a',
      resourceId: 'resource-a',
      resource: { sourceId: 'source-a' },
    });
    const sourceRepo = makeSourceRepo();
    const source = await sourceRepo.findById();
    sourceRepo.findById.mockImplementation(async (id?: string) =>
      id === 'source-a' ? { ...source, id, allowedModes: 'link_only,metadata_only' } : source,
    );
    const { jobRepo, civitaiConnector } = makeLedgerSync([ledgerRemote('123')], 'cross-source');
    const directDownload = { download: vi.fn() };
    const service = createService({
      prisma,
      sourceRepo,
      jobRepo,
      civitaiConnector,
      directDownload,
    });

    await service.runNextJob();
    await settleAsync();

    expect(prisma.resource.create).not.toHaveBeenCalled();
    expect(directDownload.download).not.toHaveBeenCalled();
    expect(JSON.parse(jobRepo.complete.mock.calls[0][3])).toMatchObject({
      downloadedCount: 0,
      failedCount: 0,
      skippedCount: 1,
    });
  });

  it('skips a remote item that the ledger already recorded as downloaded', async () => {
    const prisma = makeSyncPrisma();
    (prisma.sourceItemLedger.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      state: 'downloaded',
    });
    const { jobRepo, civitaiConnector } = makeLedgerSync([ledgerRemote('77777')], 'ledger');

    const service = createService({
      prisma,
      jobRepo,
      sourceRepo: makeSourceRepo(),
      civitaiConnector,
    });
    await service.runNextJob();
    await settleAsync();

    expect(prisma.sourceItemLedger.findUnique).toHaveBeenCalledWith({
      where: { connectorType_externalId: { connectorType: 'civitai', externalId: '77777' } },
      select: { state: true },
    });
    // 台账命中 → 既不重建元数据资源，也不重新下载
    expect(prisma.resource.create).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(jobRepo.complete).toHaveBeenCalledWith(
      'sync-job-ledger',
      'lease-ledger',
      null,
      expect.stringContaining('"skippedCount":1'),
      expect.any(Object),
    );
  });

  it('still downloads when the ledger only recorded metadata', async () => {
    const prisma = makeSyncPrisma();
    // metadata_only 表示上次只存了元数据（如来源开了人工审核），不能拦下载
    (prisma.sourceItemLedger.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      state: 'metadata_only',
    });
    const { jobRepo, civitaiConnector } = makeLedgerSync([ledgerRemote('66666')], 'meta');

    const service = createService({
      prisma,
      jobRepo,
      sourceRepo: makeSourceRepo(),
      civitaiConnector,
    });
    await service.runNextJob();
    await settleAsync();

    expect(prisma.resource.create).toHaveBeenCalledTimes(1);
    // 下载被发起（本用例网络失败，但不影响「没有被台账拦下」这一断言）
    expect(mockFetch).toHaveBeenCalled();
  });

  it('stores the connector preview URL as a preview locator on newly synced resources', async () => {
    const prisma = makeSyncPrisma();
    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-preview',
        leaseToken: 'lease-preview',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-rss', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn().mockResolvedValue(true),
    };
    const feedConnector = {
      type: 'rss' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({
        items: [
          {
            externalId: 'https://example.com/episodes/1',
            url: 'https://cdn.example.com/episodes/1.mp4',
            canonicalUrl: 'https://example.com/episodes/1',
            resourceType: 'video',
            mimeType: 'video/mp4',
            title: 'Episode 1',
            description: null,
            authorName: null,
            publisher: 'Example',
            previewUrl: 'https://cdn.example.com/episodes/1-thumb.jpg',
            rawMetadata: { kind: 'feed_item' },
            additionalLocators: [{ locatorType: 'page', url: 'https://example.com/episodes/1' }],
          },
        ],
        nextCursor: null,
        totalItems: 1,
      }),
    };
    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-rss',
        name: 'RSS Source',
        enabled: true,
        sourceType: 'rss',
        allowedModes: 'link_only,mirror_file',
        config: JSON.stringify({}),
        baseUrl: 'https://example.com/feed.xml',
      }),
    });

    const service = createService({ prisma, jobRepo, sourceRepo, feedConnector });
    await service.runNextJob();
    await settleAsync();

    expect(prisma.resource.create).toHaveBeenCalledTimes(1);
    const createCall = (prisma.resource.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    const locators = createCall.data.locators.create;
    expect(locators).toHaveLength(3); // download + preview + page
    expect(locators[1]).toMatchObject({
      locatorType: 'preview',
      url: 'https://cdn.example.com/episodes/1-thumb.jpg',
      isPrimary: false,
    });
  });

  it('absolutizes relative preview URLs and drops non-HTTP preview URLs', async () => {
    const prisma = makeSyncPrisma();
    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-preview-urls',
        leaseToken: 'lease-preview-urls',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-rss', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn().mockResolvedValue(true),
    };
    const baseItem = {
      resourceType: 'audio',
      mimeType: 'audio/mpeg',
      description: null,
      authorName: null,
      publisher: 'Example',
      rawMetadata: { kind: 'feed_item' },
      additionalLocators: [],
    };
    const feedConnector = {
      type: 'rss' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({
        items: [
          {
            ...baseItem,
            externalId: 'relative-1',
            url: 'https://cdn.example.com/e1.mp3',
            canonicalUrl: 'https://example.com/episodes/1',
            title: 'Relative preview',
            previewUrl: '/thumbs/e1.jpg',
          },
          {
            ...baseItem,
            externalId: 'data-1',
            url: 'https://cdn.example.com/e2.mp3',
            canonicalUrl: 'https://example.com/episodes/2',
            title: 'Data URI preview',
            previewUrl: 'data:image/png;base64,AAAA',
          },
        ],
        nextCursor: null,
        totalItems: 2,
      }),
    };
    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-rss',
        name: 'RSS Source',
        enabled: true,
        sourceType: 'rss',
        allowedModes: 'link_only,mirror_file',
        config: JSON.stringify({}),
        baseUrl: 'https://example.com/feed.xml',
      }),
    });

    const service = createService({ prisma, jobRepo, sourceRepo, feedConnector });
    await service.runNextJob();
    await settleAsync();

    const createCalls = (prisma.resource.create as ReturnType<typeof vi.fn>).mock.calls.map(
      (call) => call[0],
    );
    const relative = createCalls.find((call) => call.data.title === 'Relative preview');
    expect(
      relative.data.locators.create.find(
        (locator: { locatorType: string }) => locator.locatorType === 'preview',
      ),
    ).toMatchObject({ url: 'https://example.com/thumbs/e1.jpg' });

    const dataUri = createCalls.find((call) => call.data.title === 'Data URI preview');
    expect(
      dataUri.data.locators.create.some(
        (locator: { locatorType: string }) => locator.locatorType === 'preview',
      ),
    ).toBe(false);
  });

  it('backfills the preview locator for an already-downloaded ledger item', async () => {
    const prisma = makeSyncPrisma();
    (prisma.sourceItemLedger.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      state: 'downloaded',
    });
    (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      resourceId: 'existing-resource-id',
      resource: { locators: [] },
    });
    const { jobRepo, civitaiConnector } = makeLedgerSync(
      [ledgerRemote('88888', 'https://image.civitai.com/88888-thumb.jpg')],
      'preview-backfill',
    );

    const service = createService({
      prisma,
      jobRepo,
      sourceRepo: makeSourceRepo(),
      civitaiConnector,
    });
    await service.runNextJob();
    await settleAsync();

    // 台账命中 → 不重建资源、不下载，但仍要补上缩略图
    expect(prisma.resource.create).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
    // 按来源+externalId 或全局 identityUrl 都能定位到同一资源
    expect(prisma.resourceLocator.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [
            { sourceId: 'source-1', externalId: '88888' },
            { identityUrl: 'civitai://image/88888' },
          ],
        },
      }),
    );
    expect(prisma.resourceLocator.create).toHaveBeenCalledWith({
      data: {
        resourceId: 'existing-resource-id',
        sourceId: 'source-1',
        locatorType: 'preview',
        url: 'https://image.civitai.com/88888-thumb.jpg',
        isPrimary: false,
      },
    });
  });

  it('batches the preview lookup and skips items that already have one', async () => {
    const prisma = makeSyncPrisma();
    (prisma.sourceItemLedger.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      state: 'downloaded',
    });
    (prisma.resourceLocator.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        externalId: '99999',
        identityUrl: 'civitai://image/99999',
        resource: { locators: [{ id: 'preview-1' }] },
      },
    ]);
    const { jobRepo, civitaiConnector } = makeLedgerSync(
      [ledgerRemote('99999', 'https://image.civitai.com/99999-thumb.jpg')],
      'preview-ready',
    );

    const service = createService({
      prisma,
      jobRepo,
      sourceRepo: makeSourceRepo(),
      civitaiConnector,
    });
    await service.runNextJob();
    await settleAsync();

    // 整页一次 IN 查询，而不是逐条 findFirst
    expect(prisma.resourceLocator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            { sourceId: 'source-1', externalId: { in: ['99999'] } },
            { identityUrl: { in: ['civitai://image/99999'] } },
          ]),
        }),
      }),
    );
    // 预取已确认有预览 → 不再逐条回填，也不重复插入
    expect(prisma.resourceLocator.findFirst).not.toHaveBeenCalled();
    expect(prisma.resourceLocator.create).not.toHaveBeenCalled();
  });

  it('does not duplicate a preview locator when the preview URL equals the download URL', async () => {
    const prisma = makeSyncPrisma();
    (prisma.sourceItemLedger.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      state: 'downloaded',
    });
    const remote = ledgerRemote('99999');
    const { jobRepo, civitaiConnector } = makeLedgerSync(
      [{ ...remote, previewUrl: remote.url }],
      'preview-same-url',
    );

    const service = createService({
      prisma,
      jobRepo,
      sourceRepo: makeSourceRepo(),
      civitaiConnector,
    });
    await service.runNextJob();
    await settleAsync();

    expect(prisma.resourceLocator.findFirst).not.toHaveBeenCalled();
    expect(prisma.resourceLocator.create).not.toHaveBeenCalled();
  });

  it('syncs multiple pages when config.maxPages is set, advancing cursor and aggregating counts', async () => {
    const prisma = makeSyncPrisma();
    (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-multipage',
        leaseToken: 'lease-multipage',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-1', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn().mockResolvedValue(true),
    };

    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        name: 'Test',
        enabled: true,
        sourceType: 'civitai',
        allowedModes: 'link_only,mirror_file',
        maxConcurrency: 2,
        config: JSON.stringify({
          sort: 'Newest',
          period: 'Day',
          nsfw: false,
          limit: 50,
          maxPages: 2,
        }),
      }),
    });

    const pageItem = (externalId: string) => ({
      externalId,
      url: `https://example.com/${externalId}.jpg`,
      canonicalUrl: `https://example.com/posts/${externalId}`,
      resourceType: 'image',
      mimeType: 'image/jpeg',
      title: `Item ${externalId}`,
      description: null,
      authorName: null,
      authorUrl: null,
      publisher: 'Test',
      width: null,
      height: null,
      externalCreatedAt: null,
      rawMetadata: {},
      additionalLocators: [],
    });

    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi
        .fn()
        .mockResolvedValueOnce({
          items: [pageItem('p1')],
          nextCursor: 'cursor-page-2',
          totalItems: 2,
        })
        .mockResolvedValueOnce({ items: [pageItem('p2')], nextCursor: null, totalItems: 2 }),
    };

    const service = createService({ prisma, jobRepo, sourceRepo, civitaiConnector });
    // 捕获每页传入 mapWithConcurrency 的并发数
    const concurrencySpy = vi.spyOn(
      service as unknown as { mapWithConcurrency: (...args: unknown[]) => Promise<unknown> },
      'mapWithConcurrency',
    );

    await service.runNextJob();
    await settleAsync();

    // 连续抓取两页，第 2 页的 cursor 取第 1 页的 nextCursor
    expect(civitaiConnector.sync).toHaveBeenCalledTimes(2);
    expect(civitaiConnector.sync).toHaveBeenNthCalledWith(1, {
      cursor: null,
      limit: 50,
      filters: { sort: 'Newest', period: 'Day', nsfw: false },
    });
    expect(civitaiConnector.sync).toHaveBeenNthCalledWith(2, {
      cursor: 'cursor-page-2',
      limit: 50,
      filters: { sort: 'Newest', period: 'Day', nsfw: false },
    });

    // 两页各新建一条资源，共 2 条
    expect(prisma.resource.create).toHaveBeenCalledTimes(2);

    // 下载并发来自来源 maxConcurrency（2），而不是默认 4
    const concurrencyArgs = concurrencySpy.mock.calls.map((call) => call[1]);
    expect(concurrencyArgs).toEqual([2, 2]);

    // cursor 写回最终值（最后一页 nextCursor = null → 已到结尾）
    expect(jobRepo.complete.mock.calls[0][4]).toMatchObject({
      nextConfig: JSON.stringify({
        sort: 'Newest',
        period: 'Day',
        nsfw: false,
        limit: 50,
        maxPages: 2,
        cursor: null,
      }),
    });
    expect(jobRepo.complete).toHaveBeenCalledWith(
      'sync-job-multipage',
      'lease-multipage',
      null,
      expect.stringContaining('"pagesProcessed":2'),
      expect.any(Object),
    );
    expect(jobRepo.complete).toHaveBeenCalledWith(
      'sync-job-multipage',
      'lease-multipage',
      null,
      expect.stringContaining('"itemsProcessed":2'),
      expect.any(Object),
    );
  });

  it('runs sync downloads serially when the source maxConcurrency is explicitly 1', async () => {
    const prisma = makeSyncPrisma();
    const { jobRepo, civitaiConnector } = makeLedgerSync(
      [ledgerRemote('1001'), ledgerRemote('1002'), ledgerRemote('1003')],
      'serial',
    );

    const service = createService({
      prisma,
      jobRepo,
      sourceRepo: makeSourceRepo({
        findById: vi.fn().mockResolvedValue({
          id: 'source-1',
          name: 'Test',
          enabled: true,
          sourceType: 'civitai',
          allowedModes: 'link_only,mirror_file',
          maxConcurrency: 1,
          config: JSON.stringify({ sort: 'Newest', period: 'Day', nsfw: false }),
        }),
      }),
      civitaiConnector,
    });
    const concurrencySpy = vi.spyOn(
      service as unknown as { mapWithConcurrency: (...args: unknown[]) => Promise<unknown> },
      'mapWithConcurrency',
    );

    await service.runNextJob();
    await settleAsync();

    // 显式 1 不再被当作"未配置"回退到默认 4
    expect(concurrencySpy).toHaveBeenCalledWith(expect.any(Array), 1, expect.any(Function));
  });

  it('passes the original source configuration to the completion transaction', async () => {
    const prisma = makeSyncPrisma();
    (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job-configrace',
        leaseToken: 'lease-configrace',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-1', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn().mockResolvedValue(true),
    };

    const initialConfig = { sort: 'Newest', period: 'Day', nsfw: false };
    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValueOnce({
        id: 'source-1',
        name: 'Test',
        enabled: true,
        sourceType: 'civitai',
        config: JSON.stringify(initialConfig),
      }),
    });

    const civitaiConnector = {
      type: 'civitai' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({ items: [], nextCursor: 'cursor-next', totalItems: 0 }),
    };

    const service = createService({ prisma, jobRepo, sourceRepo, civitaiConnector });

    await service.runNextJob();
    await settleAsync();

    expect(jobRepo.complete.mock.calls[0][4]).toMatchObject({
      config: JSON.stringify(initialConfig),
      nextConfig: JSON.stringify({ ...initialConfig, cursor: null }),
    });
    expect(sourceRepo.update).not.toHaveBeenCalled();
  });

  it.each(['offset:50', null])(
    'starts an RSS sync from the latest feed entries when config cursor is %s',
    async (cursor) => {
      const prisma = makeSyncPrisma();
      (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
        resourceId: 'existing',
        id: 'loc-existing',
      });

      const jobRepo = {
        claimNext: vi.fn().mockResolvedValue({
          id: 'sync-rss-1',
          leaseToken: 'lease-rss-1',
          jobType: IngestionJobType.sync_source,
          // 手动/定时同步的任务请求恒为 null；config 里的旧游标不再作为起始位置。
          request: JSON.stringify({ sourceId: 'source-rss', cursor: null }),
        }),
        complete: vi.fn().mockResolvedValue(true),
        fail: vi.fn(),
      };

      const sourceRepo = makeSourceRepo({
        findById: vi.fn().mockResolvedValue({
          id: 'source-rss',
          name: 'RSS Source',
          enabled: true,
          sourceType: 'rss',
          baseUrl: 'https://example.com/feed.xml',
          config: JSON.stringify({ cursor }),
        }),
      });

      const feedConnector = {
        type: 'rss' as const,
        inspect: vi.fn(),
        sync: vi.fn().mockResolvedValue({ items: [], nextCursor: null, totalItems: 0 }),
      };

      const service = createService({ prisma, jobRepo, sourceRepo, feedConnector });
      await service.runNextJob();
      await settleAsync();

      expect(feedConnector.sync).toHaveBeenCalledWith({
        cursor: null,
        limit: undefined,
        filters: { feedUrl: 'https://example.com/feed.xml' },
      });
      expect(jobRepo.complete).toHaveBeenCalled();
    },
  );

  it('keeps an explicit feedUrl from config.filters over the source baseUrl', async () => {
    const prisma = makeSyncPrisma();
    (prisma.resourceLocator.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      resourceId: 'existing',
      id: 'loc-existing',
    });

    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-rss-2',
        leaseToken: 'lease-rss-2',
        jobType: IngestionJobType.sync_source,
        request: JSON.stringify({ sourceId: 'source-rss', cursor: null }),
      }),
      complete: vi.fn().mockResolvedValue(true),
      fail: vi.fn(),
    };

    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'source-rss',
        name: 'RSS Source',
        enabled: true,
        sourceType: 'rss',
        baseUrl: 'https://example.com/feed.xml',
        config: JSON.stringify({ filters: { feedUrl: 'https://cdn.example.com/atom.xml' } }),
      }),
    });

    const feedConnector = {
      type: 'rss' as const,
      inspect: vi.fn(),
      sync: vi.fn().mockResolvedValue({ items: [], nextCursor: null, totalItems: 0 }),
    };

    const service = createService({ prisma, jobRepo, sourceRepo, feedConnector });
    await service.runNextJob();
    await settleAsync();

    expect(feedConnector.sync).toHaveBeenCalledWith({
      cursor: null,
      limit: undefined,
      filters: { feedUrl: 'https://cdn.example.com/atom.xml' },
    });
  });

  it('clamps sync maxPages to a safe ceiling', () => {
    const service = createService();
    const svc = service as unknown as { clampSyncMaxPages: (v: unknown) => number };
    expect(svc.clampSyncMaxPages(undefined)).toBe(1);
    expect(svc.clampSyncMaxPages('5')).toBe(5);
    expect(svc.clampSyncMaxPages(0)).toBe(1);
    expect(svc.clampSyncMaxPages(200)).toBe(50);
  });

  it('resolves download concurrency from source config, defaulting and capping it', () => {
    const service = createService();
    const svc = service as unknown as {
      resolveDownloadConcurrency: (v: number | null | undefined) => number;
    };
    expect(svc.resolveDownloadConcurrency(undefined)).toBe(4);
    expect(svc.resolveDownloadConcurrency(null)).toBe(4);
    expect(svc.resolveDownloadConcurrency(0)).toBe(4);
    expect(svc.resolveDownloadConcurrency(Number.NaN)).toBe(4);
    // 显式配置 1 表示真的只跑 1 路；存量的历史默认值 1 已由迁移回填为 4
    expect(svc.resolveDownloadConcurrency(1)).toBe(1);
    expect(svc.resolveDownloadConcurrency(3)).toBe(3);
    expect(svc.resolveDownloadConcurrency(999)).toBe(20);
  });
});

describe('IngestionService scheduleAutoSyncs', () => {
  const HOUR = 3_600_000;

  /** 构造一组可被 findById 按 id 命中的来源（默认启用且为 civitai，可覆盖） */
  function makeSourceSet(
    sources: Array<{
      id: string;
      enabled?: boolean;
      sourceType?: string;
      autoSyncIntervalHours?: number | null;
      lastSyncedAt?: Date | null;
      config?: string | null;
    }>,
  ) {
    const normalized = sources.map((s) => ({
      enabled: true,
      sourceType: 'civitai',
      config: null,
      ...s,
    }));
    return makeSourceRepo({
      findAutoSyncEnabled: vi.fn().mockResolvedValue(normalized),
      findById: vi
        .fn()
        .mockImplementation((id: string) =>
          Promise.resolve(normalized.find((s) => s.id === id) ?? null),
        ),
    });
  }

  it('creates sync jobs only for due and enabled sources', async () => {
    const now = Date.now();
    const sourceRepo = makeSourceSet([
      // 从未同步 → 立即到期
      { id: 's-never', autoSyncIntervalHours: 6, lastSyncedAt: null },
      // 7 小时前同步过，间隔 6 小时 → 到期
      { id: 's-due', autoSyncIntervalHours: 6, lastSyncedAt: new Date(now - 7 * HOUR) },
      // 1 小时前同步过，间隔 6 小时 → 未到期
      { id: 's-fresh', autoSyncIntervalHours: 6, lastSyncedAt: new Date(now - 1 * HOUR) },
      // 禁用 → 跳过
      { id: 's-disabled', enabled: false, autoSyncIntervalHours: 6, lastSyncedAt: null },
      // 未配置间隔 → 跳过
      { id: 's-no-interval', autoSyncIntervalHours: null, lastSyncedAt: null },
    ]);
    const jobRepo = {
      findActiveSyncBySource: vi.fn().mockResolvedValue(null),
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'job-1' }),
    };
    const service = createService({ sourceRepo, jobRepo });

    const created = await service.scheduleAutoSyncs();

    expect(created).toBe(2);
    expect(jobRepo.create).toHaveBeenCalledTimes(2);
    const createdSourceIds = jobRepo.create.mock.calls
      .map((c) => (c[0] as { sourceId: string }).sourceId)
      .sort();
    expect(createdSourceIds).toEqual(['s-due', 's-never']);
  });

  it('respects batchSize', async () => {
    const sourceRepo = makeSourceSet([
      { id: 's-1', autoSyncIntervalHours: 1, lastSyncedAt: null },
      { id: 's-2', autoSyncIntervalHours: 1, lastSyncedAt: null },
      { id: 's-3', autoSyncIntervalHours: 1, lastSyncedAt: null },
    ]);
    const jobRepo = {
      findActiveSyncBySource: vi.fn().mockResolvedValue(null),
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'job' }),
    };
    const service = createService({ sourceRepo, jobRepo });

    const created = await service.scheduleAutoSyncs(2);
    expect(created).toBe(2);
    expect(jobRepo.create).toHaveBeenCalledTimes(2);
  });

  it('keeps sweeping when one source fails to schedule', async () => {
    const sourceRepo = makeSourceSet([
      { id: 's-bad', autoSyncIntervalHours: 1, lastSyncedAt: null },
      { id: 's-good', autoSyncIntervalHours: 1, lastSyncedAt: null },
    ]);
    // 覆盖 findById：s-bad 在创建任务时已被禁用 → createSourceSync 抛 BadRequest
    sourceRepo.findById.mockImplementation((id: string) =>
      Promise.resolve(
        id === 's-bad'
          ? {
              id: 's-bad',
              enabled: false,
              sourceType: 'civitai',
              autoSyncIntervalHours: 1,
              lastSyncedAt: null,
              config: null,
            }
          : id === 's-good'
            ? {
                id: 's-good',
                enabled: true,
                sourceType: 'civitai',
                autoSyncIntervalHours: 1,
                lastSyncedAt: null,
                config: null,
              }
            : null,
      ),
    );
    const jobRepo = {
      findActiveSyncBySource: vi.fn().mockResolvedValue(null),
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'job' }),
    };
    const service = createService({ sourceRepo, jobRepo });

    const created = await service.scheduleAutoSyncs();
    expect(created).toBe(1);
    expect(jobRepo.create).toHaveBeenCalledTimes(1);
    expect((jobRepo.create.mock.calls[0][0] as { sourceId: string }).sourceId).toBe('s-good');
  });
});

describe('IngestionService scheduleLocatorHealthChecks', () => {
  /**
   * 模拟真实仓储 findLocatorsNeedingCheck 的语义：
   * - 按 lastCheckedAt 升序、createdAt 升序排序（从未检查的排最前）
   * - 先取 limit*2 条，再剔除已有活跃 check 任务的 locator（真实实现即如此）
   *
   * completeChecks() 模拟摄入队列把已排队的检查跑完：写入 lastCheckedAt 并释放任务。
   * 续排只在队列空闲时触发，所以生产链路中每轮调度时活跃任务都是空的。
   */
  function makeLocatorJobRepo(count: number) {
    const base = Date.now() - count * 1000;
    const locators = Array.from({ length: count }, (_, i) => ({
      id: `locator-${i}`,
      url: `https://example.com/item/${i}`,
      sourceId: null,
      resourceId: `resource-${i}`,
      lastCheckedAt: null as Date | null,
      httpStatus: null,
      lastError: null,
      createdAt: new Date(base + i * 1000),
    }));
    const activeKeys = new Set<string>();
    const keyOf = (id: string) => `check_locator:${id}`;
    const jobRepo = {
      findLocatorsNeedingCheck: vi.fn(async (staleBefore: Date, limit: number) => {
        const stale = locators
          .filter((l) => l.lastCheckedAt === null || l.lastCheckedAt < staleBefore)
          .sort(
            (a, b) =>
              (a.lastCheckedAt?.getTime() ?? 0) - (b.lastCheckedAt?.getTime() ?? 0) ||
              a.createdAt.getTime() - b.createdAt.getTime(),
          );
        return stale
          .slice(0, limit * 2)
          .filter((l) => !activeKeys.has(keyOf(l.id)))
          .slice(0, limit);
      }),
      findActiveByIdempotencyKey: vi.fn(async (key: string) =>
        activeKeys.has(key) ? { id: key } : null,
      ),
      create: vi.fn(async (data: { idempotencyKey: string }) => {
        activeKeys.add(data.idempotencyKey);
        return { id: `job-${activeKeys.size}`, ...data };
      }),
    };
    /** 队列跑完当前这批检查 */
    async function completeChecks() {
      for (const key of activeKeys) {
        const locator = locators.find((l) => keyOf(l.id) === key);
        if (locator) locator.lastCheckedAt = new Date();
      }
      activeKeys.clear();
    }
    return { jobRepo, completeChecks };
  }

  it('每批只排 batchSize 个任务，不把整个 backlog 一次性灌进 FIFO 队列', async () => {
    const { jobRepo } = makeLocatorJobRepo(100);
    const service = createService({ jobRepo });

    const created = await service.scheduleLocatorHealthChecks(10);

    expect(created).toBe(10);
    expect(jobRepo.create).toHaveBeenCalledTimes(10);
  });

  it('队列每跑完一批就续排下一批，10 轮排空 100 个且不重复', async () => {
    const { jobRepo, completeChecks } = makeLocatorJobRepo(100);
    const service = createService({ jobRepo });

    const perRound: number[] = [];
    for (let round = 0; round < 11; round++) {
      perRound.push(await service.scheduleLocatorHealthChecks(10));
      await completeChecks();
    }

    expect(perRound).toEqual([10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 0]);
    expect(jobRepo.create).toHaveBeenCalledTimes(100);
    // 每个 locator 只被排一次：idempotencyKey 不重复
    const keys = jobRepo.create.mock.calls.map(
      (call) => (call[0] as { idempotencyKey: string }).idempotencyKey,
    );
    expect(new Set(keys).size).toBe(100);
  });
});

/** capture_page 测试共用的依赖 mock */
function makeSnapshotMocks(
  options: {
    resource?: object | null;
    existingSnapshot?: { id: string; storagePath: string } | null;
    html?: string;
  } = {},
) {
  const html = options.html ?? '<html><body>page</body></html>';
  const resource =
    options.resource === undefined
      ? {
          id: 'res-1',
          deletedAt: null,
          sourceId: null,
          originalFilename: 'page.html',
          locators: [
            {
              id: 'loc-page',
              locatorType: 'page',
              url: 'https://example.com/posts/1',
              canonicalUrl: 'https://example.com/posts/one',
              identityUrl: null,
              isPrimary: true,
            },
          ],
        }
      : options.resource;

  const prisma = {
    resource: { findUnique: vi.fn().mockResolvedValue(resource) },
    resourceFile: {
      findUnique: vi.fn().mockResolvedValue(options.existingSnapshot ?? null),
      upsert: vi.fn().mockResolvedValue({ id: 'file-snapshot' }),
    },
    resourceLocator: { update: vi.fn().mockResolvedValue({}) },
    ingestionJob: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
  };

  const storage = {
    generateKey: vi.fn(
      (role: string, hash: string, _variant?: string, ext?: string) =>
        `${role}s/ab/cd/${hash}.${ext ?? 'bin'}`,
    ),
    put: storagePutSpy(),
    delete: vi.fn().mockResolvedValue(undefined),
  };
  const sha256 = createHash('sha256').update(html, 'utf-8').digest('hex');
  const safeUrl = {
    normalize: vi.fn((value: string) => new URL(value)),
    fetchHtml: vi.fn().mockResolvedValue({
      url: 'https://example.com/posts/one',
      status: 200,
      body: html,
    }),
  };
  const fileRepo = {
    findStoragePathReferences: vi.fn().mockResolvedValue(new Map()),
  };
  return { prisma, storage, safeUrl, fileRepo, sha256, html };
}

function createSnapshotJobService(
  mocks: ReturnType<typeof makeSnapshotMocks>,
  jobId: string,
  url = 'https://example.com/posts/one',
) {
  const jobRepo = {
    claimNext: vi.fn().mockResolvedValue({
      id: jobId,
      leaseToken: `lease-${jobId}`,
      jobType: IngestionJobType.capture_page,
      request: JSON.stringify({ resourceId: 'res-1', url }),
    }),
    complete: vi.fn().mockResolvedValue(true),
    fail: vi.fn().mockResolvedValue(true),
  };
  const service = createService({
    prisma: mocks.prisma,
    storage: mocks.storage,
    safeUrl: mocks.safeUrl,
    fileRepo: mocks.fileRepo,
    jobRepo,
  });
  return { service, jobRepo };
}

describe('IngestionService page snapshots', () => {
  it('queues a capture_page job for the resource page URL', async () => {
    const mocks = makeSnapshotMocks();
    const jobRepo = {
      create: vi.fn().mockImplementation(async (data) => ({ id: 'job-1', ...data })),
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue(null),
    };
    const service = createService({
      prisma: mocks.prisma,
      storage: mocks.storage,
      safeUrl: mocks.safeUrl,
      jobRepo,
    });

    const job = await service.createPageSnapshot('res-1');

    expect(job).toMatchObject({ jobType: 'capture_page', resourceId: 'res-1' });
    expect(JSON.parse((jobRepo.create.mock.calls[0][0] as { request: string }).request)).toEqual({
      resourceId: 'res-1',
      url: 'https://example.com/posts/one',
    });
  });

  it('reuses the active snapshot job instead of queueing a second one', async () => {
    const mocks = makeSnapshotMocks();
    const active = { id: 'job-active', status: 'pending' };
    const jobRepo = {
      create: vi.fn(),
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue(active),
    };
    const service = createService({
      prisma: mocks.prisma,
      storage: mocks.storage,
      safeUrl: mocks.safeUrl,
      jobRepo,
    });

    await expect(service.createPageSnapshot('res-1')).resolves.toBe(active);
    expect(jobRepo.create).not.toHaveBeenCalled();
  });

  it('refuses to snapshot a deleted resource', async () => {
    const mocks = makeSnapshotMocks({
      resource: { id: 'r', deletedAt: new Date(), locators: [] },
    });
    const service = createService({
      prisma: mocks.prisma,
      storage: mocks.storage,
      safeUrl: mocks.safeUrl,
    });

    await expect(service.createPageSnapshot('r')).rejects.toThrow(/deleted/);
  });

  it('refuses a resource without any usable URL', async () => {
    const mocks = makeSnapshotMocks({
      resource: { id: 'r', deletedAt: null, locators: [] },
    });
    const service = createService({
      prisma: mocks.prisma,
      storage: mocks.storage,
      safeUrl: mocks.safeUrl,
    });

    await expect(service.createPageSnapshot('r')).rejects.toThrow(/page URL/);
  });

  it('enforces the archive_snapshot source policy for sourced resources', async () => {
    const mocks = makeSnapshotMocks({
      resource: {
        id: 'res-1',
        deletedAt: null,
        sourceId: 'src-1',
        locators: [
          { id: 'l', locatorType: 'page', url: 'https://example.com/a', canonicalUrl: null },
        ],
      },
    });
    const sourceRepo = makeSourceRepo({
      findById: vi.fn().mockResolvedValue({
        id: 'src-1',
        enabled: true,
        allowedModes: 'link_only,mirror_file',
        requiresReview: false,
      }),
    });
    const service = createService({
      prisma: mocks.prisma,
      sourceRepo,
      storage: mocks.storage,
      safeUrl: mocks.safeUrl,
      jobRepo: { create: vi.fn(), findActiveByIdempotencyKey: vi.fn().mockResolvedValue(null) },
    });

    await expect(service.createPageSnapshot('res-1')).rejects.toThrow(/archive_snapshot/);
  });

  it('stores the fetched HTML as a snapshot file and refreshes the page locator', async () => {
    const mocks = makeSnapshotMocks();
    const { service, jobRepo } = createSnapshotJobService(mocks, 'snap-job-1');

    await service.runNextJob();
    await settleAsync();

    const key = `snapshots/ab/cd/${mocks.sha256}.html`;
    expect(mocks.storage.put).toHaveBeenCalledWith(key, Buffer.from(mocks.html, 'utf-8'));
    expect(mocks.prisma.resourceFile.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          resourceId: 'res-1',
          fileRole: 'snapshot',
          storagePath: key,
          mimeType: 'text/html',
          extension: 'html',
        }),
      }),
    );
    expect(mocks.prisma.resourceLocator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'loc-page' },
        data: expect.objectContaining({ httpStatus: 200, contentType: 'text/html' }),
      }),
    );
    expect(jobRepo.complete).toHaveBeenCalledWith(
      'snap-job-1',
      'lease-snap-job-1',
      'res-1',
      expect.stringContaining('"status":"captured"'),
    );
  });

  it('keeps the existing snapshot object when the page content is unchanged', async () => {
    const sha = createHash('sha256')
      .update('<html><body>page</body></html>', 'utf-8')
      .digest('hex');
    const mocks = makeSnapshotMocks({
      existingSnapshot: { id: 'f-1', storagePath: `snapshots/ab/cd/${sha}.html` },
    });
    const { service, jobRepo } = createSnapshotJobService(mocks, 'snap-job-2');

    await service.runNextJob();
    await settleAsync();

    expect(mocks.storage.put).not.toHaveBeenCalled();
    expect(mocks.prisma.resourceFile.upsert).not.toHaveBeenCalled();
    expect(jobRepo.complete).toHaveBeenCalledWith(
      'snap-job-2',
      'lease-snap-job-2',
      'res-1',
      expect.stringContaining('"status":"unchanged"'),
    );
  });

  it('replaces the record and removes the previous object when the page changed', async () => {
    const mocks = makeSnapshotMocks({
      existingSnapshot: { id: 'f-old', storagePath: 'snapshots/ab/cd/stale.html' },
    });
    const { service, jobRepo } = createSnapshotJobService(mocks, 'snap-job-3');

    await service.runNextJob();
    await settleAsync();

    expect(mocks.storage.delete).toHaveBeenCalledWith('snapshots/ab/cd/stale.html');
    expect(jobRepo.complete).toHaveBeenCalledWith(
      'snap-job-3',
      'lease-snap-job-3',
      'res-1',
      expect.stringContaining('"status":"updated"'),
    );
  });

  it('keeps the previous snapshot object when another resource still references it', async () => {
    const mocks = makeSnapshotMocks({
      existingSnapshot: { id: 'f-old', storagePath: 'snapshots/ab/cd/shared.html' },
    });
    // 内容相同的快照被另一条资源共用 → 旧对象不能删
    mocks.fileRepo.findStoragePathReferences.mockResolvedValue(
      new Map([['snapshots/ab/cd/shared.html', new Set(['res-2'])]]),
    );
    const { service, jobRepo } = createSnapshotJobService(mocks, 'snap-job-4b');

    await service.runNextJob();
    await settleAsync();

    expect(mocks.fileRepo.findStoragePathReferences).toHaveBeenCalledWith([
      'snapshots/ab/cd/shared.html',
    ]);
    expect(mocks.storage.delete).not.toHaveBeenCalled();
    expect(jobRepo.complete).toHaveBeenCalledWith(
      'snap-job-4b',
      'lease-snap-job-4b',
      'res-1',
      expect.stringContaining('"status":"updated"'),
    );
  });

  it('keeps the previous snapshot object when the reference check fails', async () => {
    const mocks = makeSnapshotMocks({
      existingSnapshot: { id: 'f-old', storagePath: 'snapshots/ab/cd/stale.html' },
    });
    mocks.fileRepo.findStoragePathReferences.mockRejectedValue(new Error('db unavailable'));
    const { service, jobRepo } = createSnapshotJobService(mocks, 'snap-job-4c');

    await service.runNextJob();
    await settleAsync();

    // 无法确认是否共用时保守保留，避免误删其它资源的快照
    expect(mocks.storage.delete).not.toHaveBeenCalled();
    expect(jobRepo.complete).toHaveBeenCalledWith(
      'snap-job-4c',
      'lease-snap-job-4c',
      'res-1',
      expect.stringContaining('"status":"updated"'),
    );
  });

  it('reports the offending URL when the page cannot be fetched', async () => {
    const mocks = makeSnapshotMocks();
    mocks.safeUrl.fetchHtml.mockRejectedValue(new Error('Remote HTML exceeds 2097152 byte limit'));
    const { service, jobRepo } = createSnapshotJobService(mocks, 'snap-job-5');

    await service.runNextJob();
    await settleAsync();

    expect(mocks.storage.put).not.toHaveBeenCalled();
    const [errorCode, errorMessage] = jobRepo.fail.mock.calls[0].slice(2) as [string, string];
    expect(errorCode).toBe('invalid_remote_resource');
    expect(errorMessage).toContain('https://example.com/posts/one');
    expect(errorMessage).toContain('byte limit');
  });

  it('fails the job when the fetched page is empty', async () => {
    const mocks = makeSnapshotMocks({ html: '   ' });
    const { service, jobRepo } = createSnapshotJobService(mocks, 'snap-job-4');

    await service.runNextJob();
    await settleAsync();

    expect(mocks.storage.put).not.toHaveBeenCalled();
    expect(jobRepo.fail).toHaveBeenCalled();
  });
});

describe('IngestionService download retries', () => {
  beforeEach(() => {
    vi.spyOn(SafeUrlService.prototype, 'resolvePublicHost').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ]);
  });

  it('retries a transient failure inline and commits the successful attempt', async () => {
    const tx = {
      resource: {
        findUnique: vi.fn().mockResolvedValue({ deletedAt: null }),
        findFirst: vi.fn().mockResolvedValue(null),
        update: vi.fn().mockResolvedValue({}),
      },
      resourceFile: { create: vi.fn().mockResolvedValue({}) },
      resourceLocator: { update: vi.fn().mockResolvedValue({}) },
      sourceItemLedger: { upsert: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: vi.fn(async (callback: (t: object) => Promise<unknown>) => callback(tx)),
      resourceLocator: {
        findUnique: vi.fn().mockResolvedValue({ downloadAttempts: 0 }),
        update: vi.fn().mockResolvedValue({}),
      },
    };
    const download = vi
      .fn()
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce({
        sha256: 'a'.repeat(64),
        mimeType: 'image/jpeg',
        extension: 'jpg',
        resourceType: 'image',
        sizeBytes: 10,
        storageKey: 'originals/ab/a.jpg',
      });
    const scheduler = { enqueue: vi.fn().mockResolvedValue(undefined) };
    const service = createService({ prisma, directDownload: { download }, scheduler });

    vi.useFakeTimers();
    try {
      const promise = (
        service as unknown as {
          downloadRemoteFile: (
            resourceId: string,
            locatorId: string,
            remote: object,
          ) => Promise<string>;
        }
      ).downloadRemoteFile('resource-1', 'locator-1', {
        externalId: 'remote-1',
        url: 'https://example.com/a.jpg',
        resourceType: 'image',
        mimeType: 'image/jpeg',
      });
      await vi.runAllTimersAsync();
      await expect(promise).resolves.toBe('downloaded');
    } finally {
      vi.useRealTimers();
    }

    expect(download).toHaveBeenCalledTimes(2);
    expect(tx.resourceLocator.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ downloadAttempts: 0, nextDownloadAttemptAt: null }),
      }),
    );
    expect(scheduler.enqueue).toHaveBeenCalled();
  });

  it('stops after the inline retries and schedules a backoff retry', async () => {
    const prisma = {
      resourceLocator: {
        findUnique: vi.fn().mockResolvedValue({ downloadAttempts: 0 }),
        update: vi.fn().mockResolvedValueOnce({ downloadAttempts: 1 }).mockResolvedValue({}),
      },
      $transaction: vi.fn(async (work) => work(prisma)),
    };
    const download = vi.fn().mockRejectedValue(new Error('socket hang up'));
    const service = createService({ prisma, directDownload: { download } });

    vi.useFakeTimers();
    try {
      const promise = (
        service as unknown as {
          downloadRemoteFile: (
            resourceId: string,
            locatorId: string,
            remote: object,
          ) => Promise<string>;
        }
      ).downloadRemoteFile('resource-1', 'locator-1', {
        externalId: 'remote-1',
        url: 'https://example.com/a.jpg',
        resourceType: 'image',
        mimeType: 'image/jpeg',
      });
      await vi.runAllTimersAsync();
      await expect(promise).resolves.toBe('failed');
    } finally {
      vi.useRealTimers();
    }

    expect(download).toHaveBeenCalledTimes(3);
    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(prisma.resourceLocator.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'locator-1' },
      data: expect.objectContaining({
        downloadAttempts: { increment: 1 },
        lastError: 'socket hang up',
      }),
      select: { downloadAttempts: true },
    });
    expect(prisma.resourceLocator.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'locator-1' },
      data: { nextDownloadAttemptAt: expect.any(Date) },
    });
  });

  it('does not retry a non-transient failure', async () => {
    const prisma = {
      resourceLocator: {
        findUnique: vi.fn().mockResolvedValue({ downloadAttempts: 0 }),
        update: vi.fn().mockResolvedValueOnce({ downloadAttempts: 1 }).mockResolvedValue({}),
      },
      $transaction: vi.fn(async (work) => work(prisma)),
    };
    const download = vi.fn().mockRejectedValue(new Error('HTTP 403'));
    const service = createService({ prisma, directDownload: { download } });

    await expect(
      (
        service as unknown as {
          downloadRemoteFile: (
            resourceId: string,
            locatorId: string,
            remote: object,
          ) => Promise<string>;
        }
      ).downloadRemoteFile('resource-1', 'locator-1', {
        externalId: 'remote-1',
        url: 'https://example.com/a.jpg',
        resourceType: 'image',
        mimeType: 'image/jpeg',
      }),
    ).resolves.toBe('failed');

    expect(download).toHaveBeenCalledOnce();
    expect(prisma.resourceLocator.update).toHaveBeenCalledTimes(2);
  });

  it('stops scheduling automatic retries once the attempt cap is reached', async () => {
    const prisma = {
      resourceLocator: {
        findUnique: vi.fn().mockResolvedValue({ downloadAttempts: 4 }),
        update: vi.fn().mockResolvedValueOnce({ downloadAttempts: 5 }).mockResolvedValue({}),
      },
      $transaction: vi.fn(async (work) => work(prisma)),
    };
    const service = createService({ prisma });

    await (
      service as unknown as { markLocatorError: (id: string, msg: string) => Promise<void> }
    ).markLocatorError('locator-1', 'still failing');

    expect(prisma.resourceLocator.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'locator-1' },
      data: expect.objectContaining({
        downloadAttempts: { increment: 1 },
        lastError: 'still failing',
      }),
      select: { downloadAttempts: true },
    });
    expect(prisma.resourceLocator.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'locator-1' },
      data: { nextDownloadAttemptAt: null },
    });
  });

  it('does not record a late remote error when a download loses its lease', async () => {
    const tx = {
      ingestionJob: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      resourceLocator: { update: vi.fn() },
    };
    const prisma = { $transaction: vi.fn(async (work) => work(tx)) };
    const service = createService({
      prisma,
      directDownload: { download: vi.fn().mockRejectedValue(new Error('HTTP 404')) },
      jobRepo: { isProcessing: vi.fn().mockResolvedValue(true) },
    });
    const download = service as unknown as {
      downloadRemoteFile: (
        resourceId: string,
        locatorId: string,
        remote: object,
        job: object,
      ) => Promise<string>;
    };

    await expect(
      download.downloadRemoteFile(
        'resource-1',
        'locator-1',
        {
          externalId: 'remote-1',
          url: 'https://example.com/a.jpg',
          resourceType: 'image',
        },
        { id: 'job-1', leaseToken: 'old-lease' },
      ),
    ).rejects.toMatchObject({
      constructor: expect.objectContaining({ name: 'SyncJobCanceledError' }),
    });
    expect(tx.ingestionJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'job-1', leaseToken: 'old-lease', status: 'processing' },
      }),
    );
    expect(tx.resourceLocator.update).not.toHaveBeenCalled();
  });

  it('queues due failed downloads for background retry', async () => {
    const prisma = {
      resource: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'resource-1', sourceId: null },
          { id: 'resource-2', sourceId: null },
        ]),
      },
    };
    const jobRepo = {
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue(null),
      createAutomaticDownloadRetry: vi.fn().mockResolvedValue({ id: 'retry-job' }),
    };
    const service = createService({ prisma, jobRepo });

    await expect(
      (
        service as unknown as { scheduleFailedDownloadRetries: (n: number) => Promise<number> }
      ).scheduleFailedDownloadRetries(2),
    ).resolves.toBe(2);
    expect(prisma.resource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 2, orderBy: { createdAt: 'asc' } }),
    );
    expect(jobRepo.createAutomaticDownloadRetry).toHaveBeenCalledTimes(2);
    expect(jobRepo.createAutomaticDownloadRetry).toHaveBeenCalledWith(
      expect.objectContaining({
        request: JSON.stringify({ resourceId: 'resource-1', manuallyReviewed: false }),
      }),
      expect.objectContaining({
        locators: { some: expect.objectContaining({ automaticDownloadRetryPaused: false }) },
      }),
    );
  });

  it('does not spend a retry slot on an active download or count a concurrent enqueue', async () => {
    const active = { jobType: 'download_file', status: { in: ['pending', 'processing'] } };
    const findMany = vi.fn().mockResolvedValue([{ id: 'resource-2', sourceId: 'source-1' }]);
    const jobRepo = {
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue({ id: 'already-queued' }),
      createAutomaticDownloadRetry: vi.fn(),
    };
    const service = createService({ prisma: { resource: { findMany } }, jobRepo });

    await expect(service.scheduleFailedDownloadRetries(1)).resolves.toBe(0);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 1,
        where: expect.objectContaining({ ingestionJobs: { none: active } }),
      }),
    );
    expect(jobRepo.createAutomaticDownloadRetry).not.toHaveBeenCalled();
  });

  it('only queues failed downloads from sources whose policy allows mirror_file', async () => {
    const prisma = {
      resource: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const service = createService({ prisma });

    await (
      service as unknown as { scheduleFailedDownloadRetries: (n: number) => Promise<number> }
    ).scheduleFailedDownloadRetries(20);

    expect(prisma.resource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sourceRecord: expect.objectContaining({
            enabled: true,
            requiresReview: false,
            // 策略不允许 mirror_file 的来源不能在补漏里建出注定失败的任务：
            // 执行期 assertDownloadAllowed 拒绝不会累加失败次数
            allowedModes: { contains: 'mirror_file' },
          }),
        }),
      }),
    );
  });

  it('skips sources that do not permit mirror downloads during a bulk retry', async () => {
    // 查询时两条都还“有资格”（模拟查询与逐条校验之间来源被禁用），
    // 逐条门禁仍需拒绝第二条。
    const prisma = {
      resource: {
        count: vi
          .fn()
          .mockImplementation(
            async ({ where }: { where: { ingestionJobs?: { some?: unknown } } }) =>
              where.ingestionJobs?.some ? 0 : 2,
          ),
        findMany: vi.fn().mockResolvedValue([
          { id: 'resource-1', sourceId: 'enabled-source' },
          { id: 'resource-2', sourceId: 'disabled-source' },
        ]),
      },
      resourceLocator: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const sourceRepo = {
      findById: vi.fn().mockImplementation(async (id: string) =>
        id === 'enabled-source'
          ? {
              id,
              enabled: true,
              allowedModes: 'metadata_only,mirror_file',
              requiresReview: false,
            }
          : {
              id,
              enabled: false,
              allowedModes: 'metadata_only',
              requiresReview: false,
            },
      ),
    };
    const jobRepo = {
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'retry-job' }),
    };
    const service = createService({ prisma, sourceRepo, jobRepo });

    await expect(
      (
        service as unknown as {
          retryFailedDownloads: (params: object) => Promise<{ queued: number; skipped: number }>;
        }
      ).retryFailedDownloads({ limit: 10 }),
    ).resolves.toEqual({ queued: 1, skipped: 1 });
    expect(jobRepo.create).toHaveBeenCalledOnce();
  });

  it('reports policy-ineligible resources as skipped without letting them occupy the batch', async () => {
    const prisma = {
      resource: {
        // total=3，其中 1 条策略允许；被拒绝的 2 条不进候选集，只计入 skipped
        count: vi
          .fn()
          .mockImplementation(
            async ({
              where,
            }: {
              where: { sourceRecord?: unknown; ingestionJobs?: { some?: unknown } };
            }) => {
              if (where.ingestionJobs?.some) return 0;
              if (where.sourceRecord) return 1;
              return 3;
            },
          ),
        findMany: vi.fn().mockResolvedValue([]),
      },
    };
    const service = createService({ prisma });

    await expect(
      (
        service as unknown as {
          retryFailedDownloads: (params: object) => Promise<{ queued: number; skipped: number }>;
        }
      ).retryFailedDownloads({ limit: 2 }),
    ).resolves.toEqual({ queued: 0, skipped: 2 });
    // 候选查询必须带策略过滤，否则每次都会取到同一批头部资源
    expect(prisma.resource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 2,
        where: expect.objectContaining({
          sourceId: { not: null },
          sourceRecord: {
            enabled: true,
            OR: [
              { allowedModes: { contains: 'mirror_file' } },
              { requiresReview: true, allowedModes: { contains: 'metadata_only' } },
            ],
          },
        }),
      }),
    );
  });

  it('counts already-queued resources as queued and keeps them out of the batch', async () => {
    const prisma = {
      resource: {
        count: vi
          .fn()
          .mockImplementation(
            async ({
              where,
            }: {
              where: { sourceRecord?: unknown; ingestionJobs?: { some?: unknown } };
            }) => {
              if (where.ingestionJobs?.some) return 1; // 已在队列里的
              if (where.sourceRecord) return 2; // 策略允许的
              return 2;
            },
          ),
        findMany: vi.fn().mockResolvedValue([{ id: 'resource-2', sourceId: 'source-1' }]),
      },
      resourceLocator: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const sourceRepo = {
      findById: vi.fn().mockResolvedValue({
        id: 'source-1',
        enabled: true,
        allowedModes: 'metadata_only,mirror_file',
        requiresReview: false,
      }),
    };
    const jobRepo = {
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'retry-job' }),
    };
    const service = createService({ prisma, sourceRepo, jobRepo });

    await expect(
      (
        service as unknown as {
          retryFailedDownloads: (params: object) => Promise<{ queued: number; skipped: number }>;
        }
      ).retryFailedDownloads({ limit: 2 }),
    ).resolves.toEqual({ queued: 2, skipped: 0 });
    // 候选集必须排除已有在途任务的资源，避免它们反复占满 limit
    expect(prisma.resource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          ingestionJobs: {
            none: {
              jobType: 'download_file',
              status: { in: ['pending', 'processing'] },
              request: { endsWith: ',"manuallyReviewed":true}' },
            },
          },
        }),
      }),
    );
    expect(jobRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: 'resource-2', resetDownloadAttempts: true }),
    );
  });

  it('scopes the bulk retry to the requested source', async () => {
    const prisma = {
      resource: {
        count: vi.fn().mockResolvedValue(0),
        findMany: vi.fn().mockResolvedValue([]),
      },
    };
    const service = createService({ prisma });

    await (
      service as unknown as {
        retryFailedDownloads: (params: object) => Promise<{ queued: number; skipped: number }>;
      }
    ).retryFailedDownloads({ sourceId: 'source-1', limit: 5 });

    expect(prisma.resource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 5,
        where: expect.objectContaining({ sourceId: 'source-1' }),
      }),
    );
    for (const [args] of prisma.resource.count.mock.calls) {
      expect((args as { where: { sourceId: unknown } }).where.sourceId).toBe('source-1');
    }
  });
});

describe('IngestionService download storage cleanup', () => {
  const remote = {
    externalId: 'remote-1',
    url: 'https://example.com/a.jpg',
    resourceType: 'image',
    mimeType: 'image/jpeg',
  };
  const downloaded = (storageKey: string) => ({
    sha256: 'a'.repeat(64),
    mimeType: 'image/jpeg',
    extension: 'jpg',
    resourceType: 'image',
    sizeBytes: 10,
    storageKey,
  });

  function invokeDownload(service: IngestionService, jobControl?: object, ledger?: object) {
    return (
      service as unknown as {
        downloadRemoteFile: (
          resourceId: string,
          locatorId: string,
          remote: object,
          jobControl?: object,
          downloadDirectory?: string,
          ledger?: object,
        ) => Promise<'downloaded' | 'failed' | 'skipped'>;
      }
    ).downloadRemoteFile('resource-1', 'locator-1', remote, jobControl, undefined, ledger);
  }

  function makeCommitTx(overrides: Record<string, unknown> = {}) {
    return {
      source: { findUnique: vi.fn().mockResolvedValue({ syncHistoryRevision: 0 }) },
      resource: {
        findUnique: vi.fn().mockResolvedValue({ deletedAt: null }),
        findFirst: vi.fn().mockResolvedValue(null),
        update: vi.fn().mockResolvedValue({}),
      },
      resourceFile: { create: vi.fn().mockResolvedValue({}) },
      resourceLocator: { update: vi.fn().mockResolvedValue({}) },
      sourceItemLedger: { upsert: vi.fn().mockResolvedValue({}) },
      ingestionJob: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      ...overrides,
    };
  }

  it.each([0, 1])(
    'keeps the original but records history only for a matching revision (%s)',
    async (revision) => {
      const tx = makeCommitTx();
      tx.source.findUnique.mockResolvedValue({ syncHistoryRevision: revision });
      const service = createService({
        prisma: { $transaction: vi.fn(async (commit) => commit(tx)) },
        directDownload: {
          download: vi.fn().mockResolvedValue(downloaded('originals/history.jpg')),
        },
      });

      await expect(
        invokeDownload(service, undefined, {
          sourceId: 'source-1',
          connectorType: 'rss',
          syncHistoryRevision: 0,
        }),
      ).resolves.toBe('downloaded');
      expect(tx.resourceFile.create).toHaveBeenCalledOnce();
      expect(tx.sourceItemLedger.upsert).toHaveBeenCalledTimes(revision === 0 ? 1 : 0);
    },
  );

  it.each([null, { deletedAt: new Date() }])(
    'discards the attempt when its resource is missing or trashed at commit (%j)',
    async (resource) => {
      const tx = makeCommitTx();
      tx.resource.findUnique.mockResolvedValue(resource);
      const storageKey = 'originals/trashed.jpg';
      const storage = { delete: vi.fn().mockResolvedValue(undefined) };
      const prisma = {
        $transaction: vi.fn(async (work) => work(tx)),
        resourceLocator: { update: vi.fn() },
      };
      const service = createService({
        prisma,
        directDownload: { download: vi.fn().mockResolvedValue(downloaded(storageKey)) },
        storage,
        fileRepo: { findStoragePathReferences: vi.fn().mockResolvedValue(new Map()) },
      });

      await expect(
        invokeDownload(service, {
          id: 'job-1',
          leaseToken: 'lease-1',
          completeOnCommit: true,
        }),
      ).rejects.toThrow('Cannot download a deleted resource');
      expect(storage.delete).toHaveBeenCalledWith(storageKey);
      expect(tx.resourceFile.create).not.toHaveBeenCalled();
      expect(tx.resource.update).not.toHaveBeenCalled();
      expect(tx.sourceItemLedger.upsert).not.toHaveBeenCalled();
      expect(tx.ingestionJob.updateMany).not.toHaveBeenCalled();
      expect(prisma.resourceLocator.update).not.toHaveBeenCalled();
    },
  );

  it('discards a downloaded file when the source revokes permission before commit', async () => {
    const error = new BadRequestException('Source does not allow mirror_file mode');
    const storage = { delete: vi.fn().mockResolvedValue(undefined) };
    const key = 'originals/revoked.jpg';
    const tx = makeCommitTx();
    const prisma = {
      $transaction: vi.fn().mockImplementation(async (commit) => commit(tx)),
      resourceLocator: { update: vi.fn() },
    };
    const service = createService({
      prisma,
      directDownload: { download: vi.fn().mockResolvedValue(downloaded(key)) },
      storage,
      fileRepo: { findStoragePathReferences: vi.fn().mockResolvedValue(new Map()) },
    });
    const checkPolicy = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(error);

    await expect(
      invokeDownload(service, { id: 'job', leaseToken: 'lease', checkPolicy }),
    ).rejects.toBe(error);
    expect(storage.delete).toHaveBeenCalledWith(key);
    expect(checkPolicy).toHaveBeenNthCalledWith(2, tx);
    expect(tx.resource.update).not.toHaveBeenCalled();
    expect(tx.resourceFile.create).not.toHaveBeenCalled();
    expect(prisma.resourceLocator.update).not.toHaveBeenCalled();
  });

  it('removes the stored object when the commit transaction fails', async () => {
    const tx = makeCommitTx();
    const prisma = {
      $transaction: vi.fn(async (callback: (t: object) => Promise<unknown>) => callback(tx)),
      resourceLocator: { update: vi.fn().mockResolvedValue({ downloadAttempts: 1 }) },
    };
    const storage = { delete: vi.fn().mockResolvedValue(undefined) };
    const fileRepo = { findStoragePathReferences: vi.fn().mockResolvedValue(new Map()) };
    // 事务里的 resource.update 失败（模拟 SQLITE_BUSY 等）
    tx.resource.update.mockRejectedValue(new Error('database is locked'));
    const service = createService({
      prisma,
      directDownload: { download: vi.fn().mockResolvedValue(downloaded('originals/ab/cd/a.jpg')) },
      storage,
      fileRepo,
    });

    await expect(invokeDownload(service)).resolves.toBe('failed');

    expect(fileRepo.findStoragePathReferences).toHaveBeenCalledWith(['originals/ab/cd/a.jpg']);
    expect(storage.delete).toHaveBeenCalledWith('originals/ab/cd/a.jpg');
  });

  it('keeps the stored object when another resource already references it', async () => {
    const prisma = {
      $transaction: vi.fn().mockRejectedValue(new Error('database is locked')),
      resourceLocator: { update: vi.fn().mockResolvedValue({ downloadAttempts: 1 }) },
    };
    const storage = { delete: vi.fn().mockResolvedValue(undefined) };
    const fileRepo = {
      findStoragePathReferences: vi
        .fn()
        .mockResolvedValue(new Map([['originals/ab/cd/a.jpg', new Set(['another-resource'])]])),
    };
    const service = createService({
      prisma,
      directDownload: { download: vi.fn().mockResolvedValue(downloaded('originals/ab/cd/a.jpg')) },
      storage,
      fileRepo,
    });

    await expect(invokeDownload(service)).resolves.toBe('failed');
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'removes the stored object when the lease is lost at commit (complete: %s)',
    async (completeOnCommit) => {
      // 下载完成、事务提交时发现租约已失效 → 事务回滚并抛取消错误
      const tx = makeCommitTx({
        ingestionJob: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      });
      const prisma = {
        $transaction: vi.fn(async (callback: (t: object) => Promise<unknown>) => callback(tx)),
      };
      const storage = { delete: vi.fn().mockResolvedValue(undefined) };
      const fileRepo = { findStoragePathReferences: vi.fn().mockResolvedValue(new Map()) };
      const service = createService({
        prisma,
        directDownload: {
          download: vi.fn().mockResolvedValue(downloaded('originals/ab/cd/a.jpg')),
        },
        storage,
        fileRepo,
        jobRepo: { isProcessing: vi.fn().mockResolvedValue(true) },
      });

      await expect(
        invokeDownload(service, { id: 'job-1', leaseToken: 'lease-1', completeOnCommit }),
      ).rejects.toMatchObject({
        constructor: expect.objectContaining({ name: 'SyncJobCanceledError' }),
      });

      expect(storage.delete).toHaveBeenCalledWith('originals/ab/cd/a.jpg');
      if (!completeOnCommit) expect(tx.resourceFile.create).not.toHaveBeenCalled();
    },
  );

  it('removes the stored object when the job was canceled while the file was being stored', async () => {
    const storage = { delete: vi.fn().mockResolvedValue(undefined) };
    const fileRepo = { findStoragePathReferences: vi.fn().mockResolvedValue(new Map()) };
    // 下载期间任务被取消：download() 正常返回（对象已落盘），返回后的检查点必须发现并回收
    const service = createService({
      prisma: {},
      directDownload: { download: vi.fn().mockResolvedValue(downloaded('originals/ab/cd/a.jpg')) },
      storage,
      fileRepo,
      jobRepo: { isProcessing: vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false) },
    });

    await expect(invokeDownload(service, { id: 'job-1', leaseToken: 'lease-1' })).rejects.toThrow();

    expect(storage.delete).toHaveBeenCalledWith('originals/ab/cd/a.jpg');
  });

  it('removes the previous attempt object before retrying a transient commit failure', async () => {
    const tx = makeCommitTx();
    const prisma = {
      $transaction: vi
        .fn()
        .mockRejectedValueOnce(new Error('timeout'))
        .mockImplementation(async (callback: (t: object) => Promise<unknown>) => callback(tx)),
      resourceLocator: { update: vi.fn().mockResolvedValue({ downloadAttempts: 1 }) },
    };
    const storage = { delete: vi.fn().mockResolvedValue(undefined) };
    const fileRepo = { findStoragePathReferences: vi.fn().mockResolvedValue(new Map()) };
    const download = vi
      .fn()
      .mockResolvedValueOnce(downloaded('originals/ab/cd/first.jpg'))
      .mockResolvedValueOnce(downloaded('originals/ab/cd/second.jpg'));
    const service = createService({
      prisma,
      directDownload: { download },
      storage,
      fileRepo,
      scheduler: { enqueue: vi.fn().mockResolvedValue(undefined) },
    });

    vi.useFakeTimers();
    try {
      const promise = invokeDownload(service);
      await vi.runAllTimersAsync();
      await expect(promise).resolves.toBe('downloaded');
    } finally {
      vi.useRealTimers();
    }

    expect(download).toHaveBeenCalledTimes(2);
    expect(storage.delete).toHaveBeenCalledWith('originals/ab/cd/first.jpg');
    // 成功提交的那次对象归数据库记录所有，不能删
    expect(storage.delete).not.toHaveBeenCalledWith('originals/ab/cd/second.jpg');
  });

  it('removes the stored object when a concurrent sync already owns the file record', async () => {
    // 并发同步先建了 resourceFile，本次写入的 key 可能没有被引用。
    const tx = makeCommitTx({
      resourceFile: {
        findUnique: vi.fn().mockResolvedValue({ id: 'winning-original' }),
        create: vi.fn().mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
            code: 'P2002',
            clientVersion: 'test',
          }),
        ),
      },
    });
    const prisma = {
      $transaction: vi.fn(async (callback: (t: object) => Promise<unknown>) => callback(tx)),
      resourceLocator: { update: vi.fn().mockResolvedValue({ downloadAttempts: 1 }) },
    };
    const storage = { delete: vi.fn().mockResolvedValue(undefined) };
    const fileRepo = { findStoragePathReferences: vi.fn().mockResolvedValue(new Map()) };
    const service = createService({
      prisma,
      directDownload: { download: vi.fn().mockResolvedValue(downloaded('originals/ab/cd/a.jpg')) },
      storage,
      fileRepo,
      scheduler: { enqueue: vi.fn().mockResolvedValue(undefined) },
    });

    await expect(
      invokeDownload(
        service,
        { id: 'manual-job', leaseToken: 'lease', completeOnCommit: true },
        {
          sourceId: 'source-1',
          connectorType: 'rss',
        },
      ),
    ).resolves.toBe('skipped');
    expect(fileRepo.findStoragePathReferences).toHaveBeenCalledWith(['originals/ab/cd/a.jpg']);
    expect(storage.delete).toHaveBeenCalledWith('originals/ab/cd/a.jpg');
    expect(tx.resource.update).not.toHaveBeenCalled();
    expect(tx.sourceItemLedger.upsert).not.toHaveBeenCalled();
    expect(tx.resourceLocator.update).not.toHaveBeenCalled();
    expect(tx.ingestionJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ result: JSON.stringify({ status: 'already_downloaded' }) }),
      }),
    );
  });
});

describe('IngestionService batch mirror', () => {
  const eligibleResource = {
    id: 'res-ok',
    sourceId: 'source-1',
    deletedAt: null,
    files: [],
    locators: [{ locatorType: 'download' }],
  };

  function createBatchService(resources: Record<string, object | null>) {
    const prisma = {
      resource: {
        findUnique: vi.fn().mockImplementation(async ({ where }: { where: { id: string } }) => {
          return resources[where.id] ?? null;
        }),
      },
      resourceLocator: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const jobRepo = {
      findActiveByIdempotencyKey: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockImplementation(async (data: { resourceId: string }) => ({
        id: `job-${data.resourceId}`,
      })),
    };
    const sourceRepo = {
      findById: vi.fn().mockImplementation(async (sourceId: string) => {
        if (sourceId === 'source-disabled') {
          return {
            id: sourceId,
            enabled: false,
            allowedModes: 'mirror_file',
            requiresReview: false,
          };
        }
        if (sourceId === 'source-link-only') {
          return { id: sourceId, enabled: true, allowedModes: 'link_only', requiresReview: false };
        }
        return {
          id: sourceId,
          enabled: true,
          allowedModes: 'mirror_file,metadata_only',
          requiresReview: false,
        };
      }),
    };
    return { service: createService({ prisma, jobRepo, sourceRepo }), prisma, jobRepo, sourceRepo };
  }

  it('queues eligible resources and reports why each other resource was skipped', async () => {
    const { service, jobRepo } = createBatchService({
      'res-ok': eligibleResource,
      'res-local': { ...eligibleResource, id: 'res-local', files: [{ id: 'file-1' }] },
      'res-no-url': { ...eligibleResource, id: 'res-no-url', locators: [] },
      'res-deleted': { ...eligibleResource, id: 'res-deleted', deletedAt: new Date() },
      'res-disabled': { ...eligibleResource, id: 'res-disabled', sourceId: 'source-disabled' },
      'res-link-only': { ...eligibleResource, id: 'res-link-only', sourceId: 'source-link-only' },
      'res-no-source': { ...eligibleResource, id: 'res-no-source', sourceId: null },
    });

    const result = await service.mirrorRemoteResources([
      'res-ok',
      'res-local',
      'res-no-url',
      'res-deleted',
      'res-disabled',
      'res-link-only',
      'res-no-source',
      'res-missing',
    ]);

    expect(result.queued).toBe(1);
    expect(result.skipped).toBe(7);
    expect(
      Object.fromEntries(result.skippedResources.map((item) => [item.id, item.reason])),
    ).toEqual({
      'res-local': 'already_local',
      'res-no-url': 'no_source_url',
      'res-deleted': 'deleted',
      'res-disabled': 'policy',
      'res-link-only': 'policy',
      'res-no-source': 'no_source',
      'res-missing': 'not_found',
    });
    // 只有可下载的资源真正入队
    expect(jobRepo.create).toHaveBeenCalledTimes(1);
    expect(jobRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        resourceId: 'res-ok',
        jobType: 'download_file',
        request: JSON.stringify({ resourceId: 'res-ok', manuallyReviewed: true }),
      }),
    );
  });

  it('records explicit approval on an existing pending automatic download', async () => {
    const { service, jobRepo } = createBatchService({ 'res-ok': eligibleResource });
    jobRepo.findActiveByIdempotencyKey.mockResolvedValue({
      id: 'pending-job',
      status: 'pending',
      request: JSON.stringify({ resourceId: 'res-ok' }),
    });
    const approvePendingDownload = vi.fn().mockResolvedValue(true);
    Object.assign(jobRepo, { approvePendingDownload });

    const request = JSON.stringify({ resourceId: 'res-ok', manuallyReviewed: true });
    await expect(service.mirrorRemoteResource('res-ok')).resolves.toMatchObject({
      id: 'pending-job',
      request,
    });
    expect(approvePendingDownload).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'pending-job' }),
      request,
    );
    expect(jobRepo.create).not.toHaveBeenCalled();
  });

  it('reports a conflict when a worker claims the automatic task and the source requires review', async () => {
    const { service, jobRepo, prisma, sourceRepo } = createBatchService({
      'res-ok': eligibleResource,
    });
    // 需要审核的来源：任务执行时没有审核标记会被策略拒绝，必须让用户重试。
    sourceRepo.findById.mockResolvedValue({
      id: 'source-1',
      enabled: true,
      allowedModes: 'mirror_file,metadata_only',
      requiresReview: true,
    });
    const pending = {
      id: 'pending-job',
      sourceId: 'source-1',
      status: 'pending',
      request: JSON.stringify({ resourceId: 'res-ok', manuallyReviewed: false }),
    };
    jobRepo.findActiveByIdempotencyKey.mockResolvedValue(pending);
    Object.assign(jobRepo, {
      approvePendingDownload: vi.fn().mockResolvedValue(false),
      findById: vi.fn().mockResolvedValue({ ...pending, status: 'processing' }),
    });

    await expect(service.mirrorRemoteResource('res-ok')).rejects.toMatchObject({ status: 409 });
    expect(prisma.resourceLocator.updateMany).not.toHaveBeenCalled();
    expect(jobRepo.create).not.toHaveBeenCalled();
  });

  it('treats an already running automatic download as queued when the source needs no review', async () => {
    const { service, jobRepo, prisma } = createBatchService({ 'res-ok': eligibleResource });
    const processing = {
      id: 'pending-job',
      sourceId: 'source-1',
      status: 'processing',
      request: JSON.stringify({ resourceId: 'res-ok', manuallyReviewed: false }),
    };
    jobRepo.findActiveByIdempotencyKey.mockResolvedValue(processing);
    Object.assign(jobRepo, {
      approvePendingDownload: vi.fn().mockResolvedValue(false),
      findById: vi.fn().mockResolvedValue(processing),
    });

    // 审核标记写不进去，但这条任务本来就在替用户下载，不需要审核标记也能跑完。
    await expect(service.mirrorRemoteResource('res-ok')).resolves.toMatchObject({
      id: 'pending-job',
      status: 'processing',
    });
    expect(prisma.resourceLocator.updateMany).not.toHaveBeenCalled();
    expect(jobRepo.create).not.toHaveBeenCalled();
  });

  it('deduplicates resource ids so a repeated selection enqueues only once', async () => {
    const { service, prisma, jobRepo } = createBatchService({ 'res-ok': eligibleResource });

    const result = await service.mirrorRemoteResources(['res-ok', 'res-ok', 'res-ok']);

    expect(result).toMatchObject({ resourceIds: ['res-ok'], queued: 1, skipped: 0 });
    expect(prisma.resource.findUnique).toHaveBeenCalledTimes(1);
    expect(jobRepo.create).toHaveBeenCalledTimes(1);
  });

  it('rejects batches larger than the server limit before touching resources', async () => {
    const prisma = { resource: { findUnique: vi.fn() } };
    const service = createService({ prisma });
    const ids = Array.from(
      { length: MAX_BATCH_MIRROR_RESOURCES + 1 },
      (_, index) => `resource-${index}`,
    );

    await expect(service.mirrorRemoteResources(ids)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.resource.findUnique).not.toHaveBeenCalled();
  });
});

describe('IngestionService manual download rate limit', () => {
  const source = {
    id: 'source-1',
    enabled: true,
    allowedModes: 'mirror_file',
    requiresReview: false,
    rateLimitPerMinute: 1,
    downloadIntervalMs: 0,
    downloadDirectory: null,
    sourceType: 'civitai',
  };
  const resource = {
    id: 'res-1',
    sourceId: 'source-1',
    deletedAt: null,
    files: [],
    locators: [{ id: 'loc-1', locatorType: 'download', url: 'https://example.com/a.jpg' }],
  };

  it.each([undefined, false])(
    'rejects an unapproved queued download (%s) after review becomes required',
    async (manuallyReviewed) => {
      const prisma = { resource: { findUnique: vi.fn().mockResolvedValue(resource) } };
      const sourceRepo = {
        findById: vi.fn().mockResolvedValue({ ...source, requiresReview: true }),
      };
      const directDownload = { download: vi.fn() };
      const service = createService({ prisma, sourceRepo, directDownload });
      const download = service as unknown as {
        runDownloadResourceJob: (
          job: { id: string; request: string },
          leaseToken: string,
        ) => Promise<void>;
      };

      await expect(
        download.runDownloadResourceJob(
          {
            id: 'job-1',
            request: JSON.stringify({ resourceId: resource.id, manuallyReviewed }),
          },
          'lease-1',
        ),
      ).rejects.toThrow('Source requires manual review before download');
      expect(directDownload.download).not.toHaveBeenCalled();
    },
  );

  it('paces downloads per source and applies a new rate config without resetting the wait', () => {
    vi.useFakeTimers();
    try {
      const service = createService({});
      const reserve = (
        service as unknown as { reserveSourceDownloadSlot: (input: object) => number }
      ).reserveSourceDownloadSlot.bind(service);
      const perMinute60 = { id: 'source-1', rateLimitPerMinute: 60, downloadIntervalMs: 0 };

      expect(reserve(perMinute60)).toBe(0);
      expect(reserve(perMinute60)).toBeGreaterThan(0);
      // 其它来源互不影响
      expect(reserve({ ...perMinute60, id: 'source-2' })).toBe(0);
      // 配置变化不重置已有等待窗口：同步持有旧快照、手动读取新配置时，
      // 若每次都重置并放行，会交替产生突发下载。
      expect(reserve({ ...perMinute60, rateLimitPerMinute: 1 })).toBeGreaterThan(0);

      vi.advanceTimersByTime(1_000);
      // 旧窗口到期后按新配置重新计时
      expect(reserve({ ...perMinute60, rateLimitPerMinute: 1 })).toBe(0);
      expect(reserve({ ...perMinute60, rateLimitPerMinute: 1 })).toBeGreaterThan(50_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('defers the job instead of blocking the ingestion queue when the slot is exhausted', async () => {
    const prisma = { resource: { findUnique: vi.fn().mockResolvedValue(resource) } };
    const sourceRepo = { findById: vi.fn().mockResolvedValue(source) };
    const jobRepo = { release: vi.fn().mockResolvedValue(true) };
    const directDownload = { download: vi.fn() };
    const service = createService({ prisma, sourceRepo, jobRepo, directDownload });
    const internals = service as unknown as {
      reserveSourceDownloadSlot: (input: object) => number;
      manualDownloadPriorityUntil: Map<string, number>;
      runDownloadResourceJob: (job: object, leaseToken: string) => Promise<void>;
    };
    // 占掉当前速率槽：队列里的下一个同来源任务必须等待
    expect(internals.reserveSourceDownloadSlot(source)).toBe(0);

    await internals.runDownloadResourceJob(
      { id: 'job-1', request: JSON.stringify({ resourceId: 'res-1' }) },
      'lease-1',
    );

    // 不阻塞摄入队列：任务被释放并按剩余间隔延迟重排，下载没有开始
    expect(jobRepo.release).toHaveBeenCalledWith('job-1', 'lease-1', expect.any(Number));
    expect(directDownload.download).not.toHaveBeenCalled();
    // 同时给该来源留下优先窗口，避免同步等待者把手动任务一直挤在后面
    expect(internals.manualDownloadPriorityUntil.get(source.id)).toBeGreaterThan(Date.now());
  });

  it('leaves the job for stale recovery instead of failing it when release throws', async () => {
    const prisma = { resource: { findUnique: vi.fn().mockResolvedValue(resource) } };
    const sourceRepo = { findById: vi.fn().mockResolvedValue(source) };
    const jobRepo = { release: vi.fn().mockRejectedValue(new Error('SQLITE_BUSY')) };
    const directDownload = { download: vi.fn() };
    const service = createService({ prisma, sourceRepo, jobRepo, directDownload });
    const internals = service as unknown as {
      reserveSourceDownloadSlot: (input: object) => number;
      runDownloadResourceJob: (job: object, leaseToken: string) => Promise<void>;
    };
    internals.reserveSourceDownloadSlot(source);

    // release 抛错时不能让 runNextJob 把任务标记为终态失败：
    // 保持 processing，等 stale 恢复重新排队即可自动重试。
    await expect(
      internals.runDownloadResourceJob(
        { id: 'job-1', request: JSON.stringify({ resourceId: 'res-1' }) },
        'lease-1',
      ),
    ).resolves.toBeUndefined();
    expect(directDownload.download).not.toHaveBeenCalled();
  });

  it('shares the source budget between blocking sync waits and manual downloads', async () => {
    vi.useFakeTimers();
    try {
      const service = createService({});
      const internals = service as unknown as {
        reserveSourceDownloadSlot: (input: object) => number;
        waitForSourceDownloadSlot: (input: object) => Promise<void>;
      };
      const perMinute60 = { id: 'source-shared', rateLimitPerMinute: 60, downloadIntervalMs: 0 };
      expect(internals.reserveSourceDownloadSlot(perMinute60)).toBe(0);

      let resolved = false;
      const waiting = internals.waitForSourceDownloadSlot(perMinute60).then(() => {
        resolved = true;
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(resolved).toBe(false);

      await vi.advanceTimersByTimeAsync(1_000);
      await waiting;
      expect(resolved).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a deferred manual download take the next slot before sync waiters', async () => {
    vi.useFakeTimers();
    try {
      const service = createService({});
      const internals = service as unknown as {
        manualDownloadPriorityUntil: Map<string, number>;
        waitForSourceDownloadSlot: (input: object) => Promise<void>;
      };
      const source = { id: 'source-priority', rateLimitPerMinute: 60, downloadIntervalMs: 0 };
      internals.manualDownloadPriorityUntil.set(source.id, Date.now() + 1_000);

      let resolved = false;
      const waiting = internals.waitForSourceDownloadSlot(source).then(() => {
        resolved = true;
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(resolved).toBe(false);

      await vi.advanceTimersByTimeAsync(1_000);
      await waiting;
      expect(resolved).toBe(true);
      // 优先窗口用完后必须清理，不能永久卡住同步下载
      expect(internals.manualDownloadPriorityUntil.has(source.id)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops waiting when the sync job is canceled', async () => {
    vi.useFakeTimers();
    try {
      const service = createService({});
      const internals = service as unknown as {
        reserveSourceDownloadSlot: (input: object) => number;
        waitForSourceDownloadSlot: (
          input: object,
          assertActive?: () => Promise<void>,
        ) => Promise<void>;
      };
      const source = { id: 'source-cancel', rateLimitPerMinute: 60, downloadIntervalMs: 0 };
      // 先占掉槽位，强制等待循环至少走一轮
      expect(internals.reserveSourceDownloadSlot(source)).toBe(0);

      const assertActive = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('canceled'));
      const waiting = internals.waitForSourceDownloadSlot(source, assertActive);
      const assertion = expect(waiting).rejects.toThrow('canceled');
      await vi.advanceTimersByTimeAsync(300);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('IngestionService sync job deferral', () => {
  it('does not fail the sync job when release throws while another sync is running', async () => {
    const jobRepo = {
      claimNext: vi.fn().mockResolvedValue({
        id: 'sync-job',
        jobType: 'sync_source',
        leaseToken: 'lease-1',
        request: JSON.stringify({ sourceId: 'source-1' }),
      }),
      release: vi.fn().mockRejectedValue(new Error('SQLITE_BUSY')),
      fail: vi.fn(),
    };
    const service = createService({
      jobRepo,
      config: { get: vi.fn().mockReturnValue(3000) },
    });
    (service as unknown as { syncJobRunning: boolean }).syncJobRunning = true;

    await expect(service.runNextJob()).resolves.toBe(true);
    // release 失败只记录 warning，不能把任务标记为终态失败
    expect(jobRepo.fail).not.toHaveBeenCalled();
  });
});

describe('IngestionService download heartbeat', () => {
  it('bounds job status queries when a download emits many checkpoints', async () => {
    const prisma = {
      resourceLocator: {
        findUnique: vi.fn().mockResolvedValue({ downloadAttempts: 0 }),
        update: vi.fn().mockResolvedValue({ downloadAttempts: 1 }),
      },
    };
    const download = vi.fn(async ({ onCheckpoint }: { onCheckpoint: () => Promise<void> }) => {
      for (let index = 0; index < 2_000; index += 1) await onCheckpoint();
      throw new Error('HTTP 403');
    });
    const service = createService({ prisma, directDownload: { download } });
    const internals = service as unknown as {
      assertSyncJobActive: (id: string, leaseToken: string) => Promise<void>;
      downloadRemoteFile: (
        resourceId: string,
        locatorId: string,
        remote: object,
        jobControl: { id: string; leaseToken: string },
      ) => Promise<string>;
    };
    const assertActive = vi.spyOn(internals, 'assertSyncJobActive').mockResolvedValue(undefined);

    await expect(
      internals.downloadRemoteFile(
        'resource-1',
        'locator-1',
        {
          externalId: 'remote-1',
          url: 'https://example.com/file.jpg',
          resourceType: 'image',
          mimeType: 'image/jpeg',
        },
        { id: 'job-1', leaseToken: 'lease-1' },
      ),
    ).resolves.toBe('failed');

    expect(assertActive).toHaveBeenCalledTimes(1);
  });

  it('uses heartbeat updates during long downloads and aborts immediately on local cancellation', async () => {
    vi.useFakeTimers();
    try {
      const job = {
        id: 'job-1',
        jobType: IngestionJobType.download_file,
        status: IngestionJobStatus.processing,
        resourceId: 'resource-1',
      };
      const jobRepo = {
        isProcessing: vi.fn().mockResolvedValue(true),
        findById: vi.fn().mockResolvedValue(job),
        cancel: vi.fn().mockResolvedValue(true),
      };
      const prisma = {
        ingestionJob: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      let signal: AbortSignal | undefined;
      let notifyDownloadStarted!: () => void;
      const downloadStarted = new Promise<void>((resolve) => {
        notifyDownloadStarted = resolve;
      });
      const download = vi.fn(({ signal: downloadSignal }: { signal: AbortSignal }) => {
        signal = downloadSignal;
        notifyDownloadStarted();
        return new Promise<never>((_resolve, reject) => {
          downloadSignal.addEventListener('abort', () => reject(new Error('Download aborted')), {
            once: true,
          });
        });
      });
      const service = createService({
        prisma,
        jobRepo,
        directDownload: { download },
        config: { get: vi.fn().mockReturnValue(60_000) },
      });
      const internals = service as unknown as {
        downloadRemoteFile: (
          resourceId: string,
          locatorId: string,
          remote: object,
          jobControl: { id: string; leaseToken: string },
        ) => Promise<string>;
      };

      const promise = internals.downloadRemoteFile(
        'resource-1',
        'locator-1',
        {
          externalId: 'remote-1',
          url: 'https://example.com/file.jpg',
          resourceType: 'image',
          mimeType: 'image/jpeg',
        },
        { id: 'job-1', leaseToken: 'lease-1' },
      );
      await downloadStarted;
      await vi.advanceTimersByTimeAsync(30_000);

      expect(jobRepo.isProcessing).toHaveBeenCalledTimes(1);
      expect(prisma.ingestionJob.updateMany).toHaveBeenCalledTimes(6);

      await service.cancelJob('job-1');
      expect(signal?.aborted).toBe(true);
      await expect(promise).rejects.toMatchObject({
        constructor: expect.objectContaining({ name: 'SyncJobCanceledError' }),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('detects cancellation from another worker through the conditional heartbeat', async () => {
    vi.useFakeTimers();
    try {
      const prisma = {
        ingestionJob: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      };
      let signal: AbortSignal | undefined;
      let notifyDownloadStarted!: () => void;
      const downloadStarted = new Promise<void>((resolve) => {
        notifyDownloadStarted = resolve;
      });
      const download = vi.fn(({ signal: downloadSignal }: { signal: AbortSignal }) => {
        signal = downloadSignal;
        notifyDownloadStarted();
        return new Promise<never>((_resolve, reject) => {
          downloadSignal.addEventListener('abort', () => reject(new Error('Download aborted')), {
            once: true,
          });
        });
      });
      const service = createService({
        prisma,
        jobRepo: { isProcessing: vi.fn().mockResolvedValue(true) },
        directDownload: { download },
        config: { get: vi.fn().mockReturnValue(60_000) },
      });
      const internals = service as unknown as {
        downloadRemoteFile: (
          resourceId: string,
          locatorId: string,
          remote: object,
          jobControl: { id: string; leaseToken: string },
        ) => Promise<string>;
      };
      const promise = internals.downloadRemoteFile(
        'resource-1',
        'locator-1',
        {
          externalId: 'remote-1',
          url: 'https://example.com/file.jpg',
          resourceType: 'image',
          mimeType: 'image/jpeg',
        },
        { id: 'job-1', leaseToken: 'lease-1' },
      );
      await downloadStarted;
      const canceledDownload = expect(promise).rejects.toMatchObject({
        constructor: expect.objectContaining({ name: 'SyncJobCanceledError' }),
      });

      await vi.advanceTimersByTimeAsync(5_000);

      expect(signal?.aborted).toBe(true);
      expect(prisma.ingestionJob.updateMany).toHaveBeenCalledTimes(1);
      await canceledDownload;
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshes startedAt during a download longer than the stale timeout', async () => {
    vi.useFakeTimers();
    try {
      const prisma = {
        ingestionJob: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        resourceLocator: { update: vi.fn().mockResolvedValue({ downloadAttempts: 1 }) },
      };
      let rejectDownload!: (error: Error) => void;
      const download = vi.fn().mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            rejectDownload = reject;
          }),
      );
      const service = createService({
        prisma,
        directDownload: { download },
        config: {
          get: vi.fn((key: string) => (key === 'ingestion.staleJobTimeoutMs' ? 60_000 : undefined)),
        },
      });
      const promise = (
        service as unknown as {
          downloadRemoteFile: (
            resourceId: string,
            locatorId: string,
            remote: object,
            jobControl: object,
          ) => Promise<string>;
        }
      ).downloadRemoteFile(
        'resource-1',
        'locator-1',
        {
          externalId: 'remote-1',
          url: 'https://example.com/a.jpg',
          resourceType: 'image',
          mimeType: 'image/jpeg',
        },
        { id: 'job-1', leaseToken: 'lease-1' },
      );

      // stale 60s → 心跳间隔 5s：4s 时不应写心跳，超过 5s 后必须刷新
      await vi.advanceTimersByTimeAsync(4_000);
      expect(prisma.ingestionJob.updateMany).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(2_000);
      expect(prisma.ingestionJob.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'job-1', status: 'processing', leaseToken: 'lease-1' },
          data: { startedAt: expect.any(Date) },
        }),
      );

      rejectDownload(new Error('HTTP 403'));
      await expect(promise).resolves.toBe('failed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('derives the heartbeat interval from the configured stale timeout', () => {
    const makeService = (staleTimeoutMs: number | undefined) =>
      createService({
        config: {
          get: vi.fn((key: string) =>
            key === 'ingestion.staleJobTimeoutMs' ? staleTimeoutMs : undefined,
          ),
        },
      });
    const resolveInterval = (service: object) =>
      (
        service as unknown as { resolveJobHeartbeatIntervalMs: () => number }
      ).resolveJobHeartbeatIntervalMs.bind(service);

    expect(resolveInterval(makeService(60_000))()).toBe(5_000);
    // stale 被调小时心跳同比收缩
    expect(resolveInterval(makeService(6_000))()).toBe(2_000);
    // 缺失 / 0 / NaN 回退默认 60s，不能算出 NaN 让心跳失效
    expect(resolveInterval(makeService(undefined))()).toBe(5_000);
    expect(resolveInterval(makeService(0))()).toBe(5_000);
    expect(resolveInterval(makeService(Number.NaN))()).toBe(5_000);
  });
});
