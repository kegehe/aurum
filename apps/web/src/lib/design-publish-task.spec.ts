import { describe, expect, it, vi } from 'vitest';
import {
  clearDesignPublishTask,
  readDesignPublishTask,
  rememberDesignPublishTask,
} from './design-publish-task';

function makeStorage(initial?: string) {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set('aurum.design-publish-task', initial);
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    has: (key: string) => data.has(key),
  };
}

describe('design-publish-task', () => {
  it('记录最近一次发布任务', () => {
    const store = makeStorage();
    rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' }, store);

    expect(readDesignPublishTask(store)).toMatchObject({
      taskId: 'task-1',
      name: '玻璃卡片',
    });
    expect(readDesignPublishTask(store)?.at).toEqual(expect.any(Number));
  });

  it('非法或缺失的本地记录不会让提示条出现', () => {
    expect(readDesignPublishTask(makeStorage('{'))).toBeNull();
    expect(readDesignPublishTask(makeStorage(JSON.stringify({ name: '没有 taskId' })))).toBeNull();
    expect(readDesignPublishTask(makeStorage())).toBeNull();
  });

  it('非法时间戳按 0 处理，避免陈旧记录绕过 24 小时阈值', () => {
    const store = makeStorage(JSON.stringify({ taskId: 'task-1', name: 'x', at: 'nope' }));

    expect(readDesignPublishTask(store)?.at).toBe(0);
  });

  it('清除记录后不再读到', () => {
    const store = makeStorage();
    rememberDesignPublishTask({ taskId: 'task-1', name: '玻璃卡片' }, store);
    clearDesignPublishTask(store);

    expect(readDesignPublishTask(store)).toBeNull();
  });

  it('localStorage 不可用时静默降级', () => {
    const broken = {
      getItem: vi.fn(() => {
        throw new Error('denied');
      }),
      setItem: vi.fn(() => {
        throw new Error('denied');
      }),
      removeItem: vi.fn(() => {
        throw new Error('denied');
      }),
    };

    expect(readDesignPublishTask(broken)).toBeNull();
    expect(() => rememberDesignPublishTask({ taskId: 'task-1', name: 'x' }, broken)).not.toThrow();
    expect(() => clearDesignPublishTask(broken)).not.toThrow();
  });
});
