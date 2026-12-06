import { describe, expect, it, vi } from 'vitest';
import { DesignTaskProcessor } from './design-task.processor';

function createProcessor(processingEnabled: boolean | undefined) {
  const designService = {
    processNextTask: vi.fn().mockResolvedValue({ id: 'task-1' }),
    cleanupExpiredReferenceSnapshots: vi.fn().mockResolvedValue({ count: 0 }),
  };
  const config = {
    get: vi.fn((key: string) =>
      key === 'execution.processingEnabled' ? processingEnabled : undefined,
    ),
  };
  const processor = new DesignTaskProcessor(designService as never, config as never);
  return { processor, designService };
}

describe('DesignTaskProcessor 跟随 EXECUTION_ENABLED', () => {
  it('关闭执行时不认领设计任务，也不清理参考快照', async () => {
    const { processor, designService } = createProcessor(false);

    await processor.process();
    await processor.cleanupExpiredReferences();

    expect(designService.processNextTask).not.toHaveBeenCalled();
    expect(designService.cleanupExpiredReferenceSnapshots).not.toHaveBeenCalled();
  });

  it('开启执行时认领下一笔设计任务并清理过期参考快照', async () => {
    const { processor, designService } = createProcessor(true);

    await processor.process();
    await processor.cleanupExpiredReferences();

    expect(designService.processNextTask).toHaveBeenCalledOnce();
    expect(designService.cleanupExpiredReferenceSnapshots).toHaveBeenCalledOnce();
  });

  it('未配置开关时默认执行（单进程部署）', async () => {
    const { processor, designService } = createProcessor(undefined);

    await processor.process();

    expect(designService.processNextTask).toHaveBeenCalledOnce();
  });

  it('上一轮还在跑时不重叠认领', async () => {
    const { processor, designService } = createProcessor(true);
    let release: (() => void) | undefined;
    designService.processNextTask.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ id: 'task-1' });
        }),
    );

    const first = processor.process();
    await Promise.resolve();
    await processor.process();
    release?.();
    await first;

    expect(designService.processNextTask).toHaveBeenCalledOnce();
  });
});
