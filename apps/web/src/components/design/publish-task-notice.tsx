'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, ArrowRight, Loader2, RefreshCw, RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api-client';
import { getDesignTask, retryDesignTask, type DesignTask } from '@/lib/api/design';
import {
  clearDesignPublishTask,
  readDesignPublishTask,
  subscribeDesignPublishTask,
  type DesignPublishTaskRecord,
} from '@/lib/design-publish-task';

/** 后台任务可能跑上一两分钟；10 秒一次足够，且不会和页面自己的轮询抢资源。 */
const CHECK_INTERVAL_MS = 10_000;
/** 超过一天的任务记录直接丢弃，避免把很久以前的失败一直挂在页面上。 */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const ACTIVE_STATUSES = ['pending', 'running'];

function messageOf(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * 最近一次发布任务的状态提示。
 *
 * 只做一件事：用户离开页面或轮询超时后回来，还能看到后台渲染是否完成/失败。
 * 不列任务、不提供审核或发布操作。
 */
export function PublishTaskNotice({
  showLibraryLink = true,
  onRecovered,
}: {
  showLibraryLink?: boolean;
  /** 后台任务最终成功时通知页面清掉自己的失败提示 */
  onRecovered?: () => void;
}) {
  const [record, setRecord] = useState<DesignPublishTaskRecord | null>(null);
  const [task, setTask] = useState<DesignTask | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const loadedTaskIdRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);
  const onRecoveredRef = useRef(onRecovered);
  useEffect(() => {
    onRecoveredRef.current = onRecovered;
  }, [onRecovered]);

  const loadRecord = useCallback(() => {
    const next = readDesignPublishTask();
    const nextTaskId = next?.taskId ?? null;
    if (next && Date.now() - next.at > MAX_AGE_MS) {
      clearDesignPublishTask();
      loadedTaskIdRef.current = null;
      setRecord(null);
      setTask(null);
      setError(null);
      setRetryError(null);
      return;
    }
    // 同一个任务被重新写入时不要清空已拿到的状态，否则 taskId 不变、effect 不会重跑
    if (nextTaskId !== loadedTaskIdRef.current) {
      loadedTaskIdRef.current = nextTaskId;
      setTask(null);
      setError(null);
      setRetryError(null);
      setChecking(false);
    }
    setRecord(next);
  }, []);

  useEffect(() => {
    loadRecord();
    return subscribeDesignPublishTask(loadRecord);
  }, [loadRecord]);

  const taskId = record?.taskId ?? null;

  const check = useCallback(async () => {
    if (!taskId) return;
    const id = taskId;
    const seq = ++requestSeqRef.current;
    // 用户可能很快又发布了一次：旧请求晚到时不能把新记录的提示覆盖/清掉
    const stillCurrent = () =>
      readDesignPublishTask()?.taskId === id && seq === requestSeqRef.current;
    setChecking(true);
    try {
      const next = await getDesignTask(id);
      if (!stillCurrent()) return;
      if (next.status === 'succeeded') {
        // 成功不需要再打扰：资产已经在资产库里了
        onRecoveredRef.current?.();
        clearDesignPublishTask();
        return;
      }
      setTask(next);
      setError(null);
      setRetryError(null);
    } catch (caught) {
      if (!stillCurrent()) return;
      // 任务被清理或数据库重置后，旧记录只会永久挂着一条无意义提示
      if (caught instanceof ApiError && caught.statusCode === 404) {
        clearDesignPublishTask();
        return;
      }
      setError(messageOf(caught, '无法读取任务状态'));
    } finally {
      if (stillCurrent()) setChecking(false);
    }
  }, [taskId]);

  useEffect(() => {
    if (!taskId) {
      setTask(null);
      setError(null);
      return;
    }
    void check();
  }, [taskId, check]);

  // 还在跑就低频续查；失败/成功都会停在最终状态
  useEffect(() => {
    if (!task || !ACTIVE_STATUSES.includes(task.status)) return;
    const timer = window.setTimeout(() => void check(), CHECK_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [task, check]);

  const canRetry =
    task?.status === 'failed' &&
    task.errorCode !== 'DESIGN_PUBLISH_GATE_FAILED' &&
    task.errorCode !== 'DESIGN_PUBLISH_FAILED' &&
    task.retryCount < 3;

  const retry = useCallback(async () => {
    if (!task) return;
    const id = task.id;
    const seq = ++requestSeqRef.current;
    setRetrying(true);
    setChecking(false);
    setRetryError(null);
    try {
      const next = await retryDesignTask(id);
      if (readDesignPublishTask()?.taskId !== id || seq !== requestSeqRef.current) return;
      setTask(next);
      setError(null);
    } catch (caught) {
      if (readDesignPublishTask()?.taskId !== id || seq !== requestSeqRef.current) return;
      if (caught instanceof ApiError && caught.statusCode === 404) {
        clearDesignPublishTask();
        return;
      }
      setRetryError(messageOf(caught, '重试失败'));
    } finally {
      // retrying 只属于这次重试调用；即使结果被更新的请求丢弃，也必须解锁按钮
      setRetrying(false);
    }
  }, [task]);

  if (!record) return null;

  const name = record.name || '上一次发布';
  const loading = !task && !error;
  const active = task ? ACTIVE_STATUSES.includes(task.status) : false;
  const failed = task ? ['failed', 'canceled'].includes(task.status) : false;

  return (
    <section
      role={failed ? 'alert' : 'status'}
      className={`flex flex-wrap items-center gap-3 rounded-md border px-3 py-2 text-sm ${
        failed
          ? 'border-amber-200 bg-amber-50 text-amber-950'
          : 'border-sky-200 bg-sky-50 text-sky-950'
      }`}
    >
      {active || loading ? (
        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
      ) : (
        <AlertTriangle className="h-4 w-4 shrink-0" />
      )}
      <div className="min-w-0 flex-1">
        {loading ? (
          <p>正在读取「{name}」的后台任务状态…</p>
        ) : active ? (
          <p>「{name}」仍在后台渲染。可以关掉页面，稍后回来继续看结果。</p>
        ) : failed ? (
          <div>
            <p>
              「{name}」后台发布失败：{task?.errorMessage ?? '未知原因'}
            </p>
            {retryError ? <p className="mt-1 text-xs">重试失败：{retryError}</p> : null}
          </div>
        ) : error ? (
          <p>
            「{name}」的后台任务状态暂时读不到：{error}
          </p>
        ) : (
          <p>「{name}」的后台任务状态未知。</p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {canRetry ? (
          <Button
            variant="ghost"
            size="sm"
            className="gap-1"
            disabled={retrying || checking}
            onClick={() => void retry()}
          >
            {retrying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" />
            )}
            重试
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          className="gap-1"
          disabled={checking || retrying}
          onClick={() => void check()}
        >
          {checking ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          刷新
        </Button>
        {showLibraryLink && (failed || active) ? (
          <Link href="/library">
            <Button variant="ghost" size="sm" className="gap-1">
              资产库
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </Link>
        ) : null}
        <Button
          variant="ghost"
          size="icon"
          title="不再提示"
          aria-label="不再提示"
          onClick={() => clearDesignPublishTask()}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
    </section>
  );
}
