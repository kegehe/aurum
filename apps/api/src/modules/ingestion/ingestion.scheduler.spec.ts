import { describe, expect, it, vi } from 'vitest';
import { IngestionScheduler } from './ingestion.scheduler';

describe('IngestionScheduler', () => {
  it('periodically recovers expired ingestion jobs while polling', async () => {
    vi.useFakeTimers();
    const ingestionService = {
      resetStaleJobs: vi.fn().mockResolvedValue(undefined),
      runNextJob: vi.fn().mockResolvedValue(false),
      scheduleLocatorHealthChecks: vi.fn().mockResolvedValue(0),
      scheduleFailedDownloadRetries: vi.fn().mockResolvedValue(0),
      scheduleAutoSyncs: vi.fn().mockResolvedValue(0),
    };
    const config = {
      get: vi.fn((key: string) => {
        if (key === 'ingestion.staleJobTimeoutMs') return 60_000;
        if (key === 'ingestion.healthCheckIntervalMs') return 21_600_000;
        if (key === 'ingestion.healthCheckBatchSize') return 10;
        if (key === 'ingestion.healthCheckDrainIntervalMs') return 10_000;
        if (key === 'ingestion.retrySweepIntervalMs') return 10_000;
        if (key === 'ingestion.retrySweepBatchSize') return 7;
        return 3_000;
      }),
    };
    const scheduler = new IngestionScheduler(ingestionService as never, config as never);

    try {
      await scheduler.onModuleInit();
      expect(ingestionService.resetStaleJobs).toHaveBeenCalledWith(60_000);

      await vi.advanceTimersByTimeAsync(30_000);

      expect(ingestionService.resetStaleJobs).toHaveBeenCalledTimes(2);
      expect(ingestionService.scheduleFailedDownloadRetries).toHaveBeenCalledTimes(4);
      expect(ingestionService.scheduleFailedDownloadRetries).toHaveBeenCalledWith(7);
    } finally {
      scheduler.onModuleDestroy();
      vi.useRealTimers();
    }
  });

  it('队列空闲时按批续排健康检查，不用等下一轮 6 小时定时任务', async () => {
    vi.useFakeTimers();
    const ingestionService = {
      resetStaleJobs: vi.fn().mockResolvedValue(undefined),
      runNextJob: vi.fn().mockResolvedValue(false), // 队列始终空闲
      scheduleLocatorHealthChecks: vi.fn().mockResolvedValue(10), // backlog 还没排空
      scheduleFailedDownloadRetries: vi.fn().mockResolvedValue(0),
      scheduleAutoSyncs: vi.fn().mockResolvedValue(0),
    };
    const config = {
      get: vi.fn((key: string) => {
        if (key === 'ingestion.staleJobTimeoutMs') return 60_000;
        if (key === 'ingestion.healthCheckIntervalMs') return 21_600_000;
        if (key === 'ingestion.healthCheckBatchSize') return 10;
        // 续排间隔 9 秒，方便在 30 秒内观察多次续排
        if (key === 'ingestion.healthCheckDrainIntervalMs') return 9_000;
        if (key === 'ingestion.retrySweepIntervalMs') return 600_000;
        if (key === 'ingestion.retrySweepBatchSize') return 7;
        return 3_000;
      }),
    };
    const scheduler = new IngestionScheduler(ingestionService as never, config as never);

    try {
      await scheduler.onModuleInit();
      // 启动时先排一轮
      expect(ingestionService.scheduleLocatorHealthChecks).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(30_000);

      // 启动轮 + 30 秒内 3~4 次续排：启动时那次续排可能被单飞（启动轮仍在跑）挡掉，
      // 所以不写死精确值；上界 5 证明 9 秒节流生效（无节流会是每 3 秒一次的 10 次）。
      const calls = ingestionService.scheduleLocatorHealthChecks.mock.calls.length;
      expect(calls).toBeGreaterThanOrEqual(4);
      expect(calls).toBeLessThanOrEqual(5);
      expect(ingestionService.scheduleLocatorHealthChecks).toHaveBeenLastCalledWith(10);
    } finally {
      scheduler.onModuleDestroy();
      vi.useRealTimers();
    }
  });

  it('摄入队列忙时让位，不续排健康检查', async () => {
    vi.useFakeTimers();
    const ingestionService = {
      resetStaleJobs: vi.fn().mockResolvedValue(undefined),
      runNextJob: vi.fn().mockResolvedValue(true), // 每轮都能认领到任务
      scheduleLocatorHealthChecks: vi.fn().mockResolvedValue(0),
      scheduleFailedDownloadRetries: vi.fn().mockResolvedValue(0),
      scheduleAutoSyncs: vi.fn().mockResolvedValue(0),
    };
    const config = {
      get: vi.fn((key: string) => {
        if (key === 'ingestion.staleJobTimeoutMs') return 60_000;
        if (key === 'ingestion.healthCheckIntervalMs') return 21_600_000;
        if (key === 'ingestion.healthCheckBatchSize') return 10;
        if (key === 'ingestion.healthCheckDrainIntervalMs') return 1_000;
        if (key === 'ingestion.retrySweepIntervalMs') return 600_000;
        if (key === 'ingestion.retrySweepBatchSize') return 7;
        return 3_000;
      }),
    };
    const scheduler = new IngestionScheduler(ingestionService as never, config as never);

    try {
      await scheduler.onModuleInit();
      await vi.advanceTimersByTimeAsync(30_000);

      // 只有启动时那一轮，队列忙碌期间不再追加 check 任务
      expect(ingestionService.scheduleLocatorHealthChecks).toHaveBeenCalledTimes(1);
    } finally {
      scheduler.onModuleDestroy();
      vi.useRealTimers();
    }
  });
});
