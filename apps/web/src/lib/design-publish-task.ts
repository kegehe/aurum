/**
 * 最近一次设计发布任务的本地记录。
 *
 * 审核台下线后，向导自己的轮询窗口是唯一能看到渲染失败原因的地方；
 * 用户一旦离开页面或轮询超时，后台任务就变成不可见的。这里只记住
 * 最近一次发布任务，回到页面时由 `PublishTaskNotice` 继续查询状态，
 * 不引入任务列表或审核流程。
 */
export interface DesignPublishTaskRecord {
  taskId: string;
  /** 资产名，用于提示文案 */
  name: string;
  /** 记录时间，用于丢弃很久以前的陈旧任务 */
  at: number;
}

const STORAGE_KEY = 'aurum.design-publish-task';
const CHANGE_EVENT = 'aurum:design-publish-task-change';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function storage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    // 隐私模式/被禁用时 localStorage 可能直接抛错，提示条只是锦上添花
    return null;
  }
}

function notify() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function readDesignPublishTask(
  store: StorageLike | null = storage(),
): DesignPublishTaskRecord | null {
  if (!store) return null;
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DesignPublishTaskRecord>;
    if (typeof parsed.taskId !== 'string' || !parsed.taskId) return null;
    return {
      taskId: parsed.taskId,
      name: typeof parsed.name === 'string' ? parsed.name : '',
      // 非法时间戳按 0 处理：宁可丢弃一条陈旧记录，也不让 24 小时阈值失效
      at: typeof parsed.at === 'number' && Number.isFinite(parsed.at) ? parsed.at : 0,
    };
  } catch {
    return null;
  }
}

export function rememberDesignPublishTask(
  record: { taskId: string; name: string },
  store: StorageLike | null = storage(),
) {
  if (!store || !record.taskId) return;
  try {
    store.setItem(
      STORAGE_KEY,
      JSON.stringify({ taskId: record.taskId, name: record.name, at: Date.now() }),
    );
    notify();
  } catch {
    // 写不进去不影响发布本身
  }
}

export function clearDesignPublishTask(store: StorageLike | null = storage()) {
  if (!store) return;
  try {
    store.removeItem(STORAGE_KEY);
    notify();
  } catch {
    // 同上
  }
}

/** 同页写入记录时让提示条立即出现；storage 事件只覆盖跨标签页。 */
export function subscribeDesignPublishTask(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) listener();
  };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener('storage', onStorage);
  };
}
