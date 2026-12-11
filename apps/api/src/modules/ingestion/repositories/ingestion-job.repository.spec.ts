import { describe, expect, it, vi } from 'vitest';
import type { IngestionJob } from '@prisma/client';
import { IngestionJobStatus, IngestionJobType } from '../../../common/constants/enums';
import { IngestionJobRepository } from './ingestion-job.repository';

function createRepository(updateCount = 1) {
  const ingestionJob = {
    updateMany: vi.fn().mockResolvedValue({ count: updateCount }),
    findUnique: vi
      .fn()
      .mockResolvedValue({ id: 'job-1', status: IngestionJobStatus.failed, retryCount: 0 }),
  };
  return {
    repository: new IngestionJobRepository({ ingestionJob } as never),
    ingestionJob,
  };
}

describe('IngestionJobRepository state transitions', () => {
  it.each([0, 1])(
    'resets download backoff only when the pending approval was persisted (%s)',
    async (count) => {
      const job = { id: 'job-1', resourceId: 'resource-1', request: 'old' } as IngestionJob;
      const tx = {
        ingestionJob: { updateMany: vi.fn().mockResolvedValue({ count }) },
        resourceLocator: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      const repository = new IngestionJobRepository({
        $transaction: vi.fn(async (work) => work(tx)),
      } as never);

      await expect(repository.approvePendingDownload(job, 'approved')).resolves.toBe(count === 1);
      expect(tx.ingestionJob.updateMany).toHaveBeenCalledWith({
        where: {
          id: job.id,
          jobType: IngestionJobType.download_file,
          status: IngestionJobStatus.pending,
          request: 'old',
        },
        data: { request: 'approved' },
      });
      expect(tx.resourceLocator.updateMany).toHaveBeenCalledTimes(count);
    },
  );

  it('creates the reviewed task and resets backoff through the same transaction', async () => {
    const job = {
      resourceId: 'resource-1',
      jobType: IngestionJobType.download_file,
      request: '{}',
      idempotencyKey: 'key',
    };
    const created = { ...job, id: 'job-1', status: IngestionJobStatus.pending };
    const tx = {
      ingestionJob: { create: vi.fn().mockResolvedValue(created) },
      resourceLocator: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const repository = new IngestionJobRepository({
      $transaction: vi.fn(async (work) => work(tx)),
    } as never);

    await expect(repository.create({ ...job, resetDownloadAttempts: true })).resolves.toEqual(
      created,
    );
    expect(tx.ingestionJob.create).toHaveBeenCalledWith({
      data: { ...job, status: IngestionJobStatus.pending },
    });
    expect(tx.resourceLocator.updateMany).toHaveBeenCalledWith({
      where: { resourceId: job.resourceId, locatorType: 'download' },
      data: {
        downloadAttempts: 0,
        nextDownloadAttemptAt: null,
        automaticDownloadRetryPaused: false,
      },
    });
  });

  it('only completes the processing attempt that owns the lease', async () => {
    const { repository, ingestionJob } = createRepository();

    await expect(repository.complete('job-1', 'lease-1', 'resource-1', '{}')).resolves.toBe(true);
    expect(ingestionJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'job-1', status: IngestionJobStatus.processing, leaseToken: 'lease-1' },
        data: expect.objectContaining({ status: IngestionJobStatus.completed, leaseToken: null }),
      }),
    );
  });

  it.each([0, 1])(
    'only writes sync completion and its cursor while the lease is owned (%s)',
    async (count) => {
      const tx = {
        ingestionJob: { updateMany: vi.fn().mockResolvedValue({ count }) },
        source: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      };
      const repository = new IngestionJobRepository({
        $transaction: vi.fn(async (work) => work(tx)),
      } as never);
      const sync = {
        sourceId: 'source-1',
        sourceType: 'rss',
        baseUrl: 'https://example.com/feed.xml',
        syncHistoryRevision: 2,
        config: '{"limit":10}',
        nextConfig: '{"limit":10,"cursor":"offset:10"}',
      };

      await expect(repository.complete('job-1', 'lease-1', null, '{}', sync)).resolves.toBe(
        count === 1,
      );
      expect(tx.source.updateMany).toHaveBeenCalledTimes(count * 2);
      if (count === 1) {
        expect(tx.source.updateMany).toHaveBeenNthCalledWith(1, {
          where: {
            id: sync.sourceId,
            config: sync.config,
            sourceType: sync.sourceType,
            baseUrl: sync.baseUrl,
            syncHistoryRevision: 2,
          },
          data: { config: sync.nextConfig },
        });
        expect(tx.source.updateMany).toHaveBeenNthCalledWith(2, {
          where: { id: sync.sourceId },
          data: {
            lastSyncStatus: 'completed',
            lastSyncError: null,
            lastSyncedAt: expect.any(Date),
          },
        });
      }
    },
  );

  it('records sync cancellation and its source status together without advancing the cursor', async () => {
    const tx = {
      ingestionJob: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      source: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const repository = new IngestionJobRepository({
      $transaction: vi.fn(async (work) => work(tx)),
    } as never);

    await expect(repository.cancel('job-1', 'source-1')).resolves.toBe(true);
    expect(tx.source.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'source-1' },
      data: { lastSyncStatus: 'canceled', lastSyncError: null, lastSyncedAt: expect.any(Date) },
    });
    tx.ingestionJob.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      repository.fail('job-1', 'old-lease', 'import_failed', 'error', 'source-1'),
    ).resolves.toBe(false);
    expect(tx.source.updateMany).toHaveBeenCalledTimes(1);
  });

  it('cancels a queued sync without recording a sync attempt for its source', async () => {
    const updateMany = vi
      .fn()
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    const source = { updateMany: vi.fn() };
    const repository = new IngestionJobRepository({
      $transaction: vi.fn(async (work) => work({ ingestionJob: { updateMany }, source })),
    } as never);

    await expect(repository.cancel('job-1', 'source-1')).resolves.toBe(true);
    expect(updateMany.mock.calls.map(([args]) => args.where.status.in)).toEqual([
      ['processing'],
      ['pending'],
    ]);
    expect(source.updateMany).not.toHaveBeenCalled();
  });

  it('cancels only active jobs', async () => {
    const { repository, ingestionJob } = createRepository();

    await expect(repository.cancel('job-1')).resolves.toBe(true);
    expect(ingestionJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'job-1',
          status: { in: [IngestionJobStatus.pending, IngestionJobStatus.processing] },
        },
        data: expect.objectContaining({ status: IngestionJobStatus.canceled, leaseToken: null }),
      }),
    );
  });

  it('pauses background retries only after canceling the active download job', async () => {
    const tx = {
      ingestionJob: {
        updateMany: vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 }),
      },
      resourceLocator: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const repository = new IngestionJobRepository({
      $transaction: vi.fn(async (work) => work(tx)),
    } as never);

    await expect(repository.cancel('job-1', undefined, 'resource-1')).resolves.toBe(true);
    await expect(repository.cancel('job-1', undefined, 'resource-1')).resolves.toBe(false);
    expect(tx.resourceLocator.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { resourceId: 'resource-1', locatorType: 'download' },
      data: { automaticDownloadRetryPaused: true, nextDownloadAttemptAt: null },
    });
  });

  it('rechecks eligibility before inserting an automatic retry', async () => {
    const tx = {
      resource: { findFirst: vi.fn().mockResolvedValue(null) },
      ingestionJob: { create: vi.fn() },
    };
    const repository = new IngestionJobRepository({
      $transaction: vi.fn(async (work) => work(tx)),
    } as never);
    const eligible = { locators: { some: { automaticDownloadRetryPaused: false } } };

    await expect(
      repository.createAutomaticDownloadRetry(
        { resourceId: 'resource-1', request: '{}', idempotencyKey: 'key' },
        eligible,
      ),
    ).resolves.toBeNull();
    expect(tx.resource.findFirst).toHaveBeenCalledWith({
      where: { ...eligible, id: 'resource-1' },
      select: { id: true },
    });
    expect(tx.ingestionJob.create).not.toHaveBeenCalled();
  });

  it('does not retry a job that another request has already transitioned', async () => {
    const { repository, ingestionJob } = createRepository(0);

    await expect(repository.retryIfRetryable('job-1')).resolves.toBeNull();
    // findUnique was called to check status/retryCount, but updateMany returns 0 (already transitioned)
    expect(ingestionJob.findUnique).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      select: { retryCount: true, status: true },
    });
    expect(ingestionJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'job-1',
          status: { in: [IngestionJobStatus.failed, IngestionJobStatus.canceled] },
          retryCount: { lt: 3 },
        },
      }),
    );
  });

  it('does not retry a job that has exceeded maxRetry', async () => {
    const { repository, ingestionJob } = createRepository();
    ingestionJob.findUnique.mockResolvedValue({
      id: 'job-1',
      status: IngestionJobStatus.failed,
      retryCount: 3,
    });

    await expect(repository.retryIfRetryable('job-1', 3)).resolves.toBeNull();
    expect(ingestionJob.updateMany).not.toHaveBeenCalled();
  });

  it('does not retry a job that is not in a terminal state', async () => {
    const { repository, ingestionJob } = createRepository();
    ingestionJob.findUnique.mockResolvedValue({
      id: 'job-1',
      status: IngestionJobStatus.pending,
      retryCount: 0,
    });

    await expect(repository.retryIfRetryable('job-1')).resolves.toBeNull();
    expect(ingestionJob.updateMany).not.toHaveBeenCalled();
  });

  it('only recovers jobs with a missing or expired lease', async () => {
    const { repository, ingestionJob } = createRepository();
    const staleBefore = new Date('2026-07-15T00:00:00.000Z');

    await repository.resetStaleProcessing(staleBefore);

    expect(ingestionJob.updateMany).toHaveBeenCalledWith({
      where: {
        status: IngestionJobStatus.processing,
        OR: [{ startedAt: null }, { startedAt: { lte: staleBefore } }],
      },
      data: { status: IngestionJobStatus.pending, startedAt: null, leaseToken: null },
    });
  });

  it('finds the active sync job of a source regardless of its cursor', async () => {
    const chainJob = { id: 'job-page-57', sourceId: 'source-1' };
    const ingestionJob = { findFirst: vi.fn().mockResolvedValue(chainJob) };
    const repository = new IngestionJobRepository({ ingestionJob } as never);

    await expect(repository.findActiveSyncBySource('source-1')).resolves.toBe(chainJob);
    expect(ingestionJob.findFirst).toHaveBeenCalledWith({
      where: {
        sourceId: 'source-1',
        jobType: IngestionJobType.sync_source,
        status: { in: [IngestionJobStatus.pending, IngestionJobStatus.processing] },
      },
      orderBy: { createdAt: 'desc' },
    });
  });
});
