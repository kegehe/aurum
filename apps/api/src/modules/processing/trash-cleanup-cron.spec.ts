import { describe, expect, it, vi } from 'vitest';
import { TrashCleanupCron } from './trash-cleanup-cron';

describe('TrashCleanupCron', () => {
  it('does nothing when retention is disabled', async () => {
    const config = { get: vi.fn((key: string) => (key === 'trash.retentionDays' ? 0 : true)) };
    const resourceService = { emptyTrash: vi.fn() };
    const cron = new TrashCleanupCron(config as never, resourceService as never);

    await cron.handleCleanup();

    expect(resourceService.emptyTrash).not.toHaveBeenCalled();
  });

  it('cleans using the configured age cutoff', async () => {
    const config = {
      get: vi.fn((key: string) => (key === 'trash.retentionDays' ? 30 : true)),
    };
    const resourceService = {
      emptyTrash: vi.fn().mockResolvedValue({ deletedResources: 1, deletedFiles: 1 }),
    };
    const cron = new TrashCleanupCron(config as never, resourceService as never);
    const now = Date.now();

    await cron.handleCleanup();

    const cutoff = resourceService.emptyTrash.mock.calls[0][0].olderThan as Date;
    expect(cutoff.getTime()).toBeGreaterThanOrEqual(now - 30 * 24 * 60 * 60 * 1000 - 10);
    expect(cutoff.getTime()).toBeLessThanOrEqual(Date.now() - 30 * 24 * 60 * 60 * 1000 + 10);
  });

  it('does nothing when processing is disabled in this process', async () => {
    // 分进程部署时 API 侧 EXECUTION_ENABLED=false，回收站清理只应由 Worker 跑
    const config = { get: vi.fn((key: string) => (key === 'trash.retentionDays' ? 30 : false)) };
    const resourceService = { emptyTrash: vi.fn() };
    const cron = new TrashCleanupCron(config as never, resourceService as never);

    await cron.handleCleanup();

    expect(resourceService.emptyTrash).not.toHaveBeenCalled();
  });
});
