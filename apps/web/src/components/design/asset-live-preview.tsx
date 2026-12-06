'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw, Loader2 } from 'lucide-react';
import { getAssetPreview, assetPreviewSignal, type AssetPreview } from '@/lib/api/assets';
import { cn } from '@/lib/utils';

/** 进入视口外 120px 就加载，离开 480px 才卸载；两档之间留迟滞，贴边慢滚不抖动 */
const PLAY_ROOT_MARGIN = '120px 0px';
const STOP_ROOT_MARGIN = '480px 0px';

/**
 * 每个预览是一份完整文档（约 400KB，内含独立 React bundle）。
 * 同时编译过多会把后端打满，同一页滚动时也只会有一小批卡片同时在视口里。
 */
const MAX_CONCURRENT_LOADS = 3;

/** 滚回去时不必重新请求。上限 64 份约 26MB；当前资产库 41 个，32 份会在翻页时来回淘汰 */
const CLIENT_CACHE_MAX = 64;

const previewCache = new Map<string, AssetPreview>();
const inflight = new Map<string, Promise<AssetPreview>>();
/** 每个缓存键当前还有多少张卡片真的需要它；排队中的请求据此让出名额（已开始的最多 3 个仍会完成） */
const wanted = new Map<string, number>();

let activeLoads = 0;
const waiters: Array<() => void> = [];

/** 排队期间卡片已经滚走，请求不必再发 */
class PreviewCancelled extends Error {
  constructor() {
    super('preview load cancelled');
    this.name = 'PreviewCancelled';
  }
}

function acquireSlot(): Promise<void> {
  if (activeLoads < MAX_CONCURRENT_LOADS) {
    activeLoads += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiters.push(resolve));
}

function releaseSlot(): void {
  const next = waiters.shift();
  if (next) {
    // 名额直接交给下一个等待者，不能先自减再让它去抢
    next();
    return;
  }
  activeLoads = Math.max(0, activeLoads - 1);
}

function markWanted(key: string): void {
  wanted.set(key, (wanted.get(key) ?? 0) + 1);
}

function unmarkWanted(key: string): void {
  const next = (wanted.get(key) ?? 0) - 1;
  if (next > 0) wanted.set(key, next);
  else wanted.delete(key);
}

function readCache(key: string): AssetPreview | null {
  const value = previewCache.get(key);
  if (!value) return null;
  previewCache.delete(key);
  previewCache.set(key, value);
  return value;
}

function writeCache(key: string, value: AssetPreview): void {
  previewCache.delete(key);
  previewCache.set(key, value);
  while (previewCache.size > CLIENT_CACHE_MAX) {
    const oldest = previewCache.keys().next().value;
    if (oldest === undefined) break;
    previewCache.delete(oldest);
  }
}

/**
 * 超时/中止不是资产本身不可预览，别把卡片钉成失败态。
 * 卡片下一次离开再进入视口时，effect 会重新发起请求。
 */
function isRetryableAbort(error: unknown): boolean {
  const name =
    error && typeof error === 'object' && 'name' in error
      ? String((error as { name: unknown }).name)
      : '';
  return name === 'AbortError' || name === 'TimeoutError';
}

function loadPreview(key: string, assetId: string): Promise<AssetPreview> {
  const cached = readCache(key);
  if (cached) return Promise.resolve(cached);
  const pending = inflight.get(key);
  if (pending) return pending;

  const request = (async () => {
    await acquireSlot();
    try {
      // 排队期间卡片可能已经滚出视口/被筛掉：把名额让给还在视口里的卡片
      if (!wanted.has(key)) throw new PreviewCancelled();
      const preview = await getAssetPreview(assetId, { signal: assetPreviewSignal() });
      writeCache(key, preview);
      return preview;
    } finally {
      releaseSlot();
    }
  })().finally(() => inflight.delete(key));

  inflight.set(key, request);
  return request;
}

/** 供详情面板复用卡片已经拉到的预览，避免点击时再下载一次约 400KB 的文档 */
export function readCachedAssetPreview(
  assetId: string,
  versionId: string | null,
): AssetPreview | null {
  return readCache(versionId ? `${assetId}:${versionId}` : assetId);
}

/**
 * 同步读一次媒体查询。
 *
 * 页面级的 reducedMotion 状态要等 effect 才更新；异步取预览的 effect 可能
 * 先跑一步，这里再挡一次，避免「减少动态效果」的用户仍白请求一份 400KB 预览。
 */
function systemPrefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export interface AssetLivePreviewProps {
  assetId: string;
  /** 版本 id 参与缓存键：保存新版本后不会继续展示旧动画 */
  versionId: string | null;
  label: string;
  /** false 时不观察视口也不请求（例如系统开启了减少动态效果） */
  enabled?: boolean;
  className?: string;
}

/**
 * 资产卡片的实时预览。
 *
 * 只负责「进入视口才挂 iframe」和重播；静态封面由调用方垫在下面，
 * 请求失败时这里什么都不渲染，卡片自然回退到封面。
 */
export function AssetLivePreview({
  assetId,
  versionId,
  label,
  enabled = true,
  className,
}: AssetLivePreviewProps) {
  const [inView, setInView] = useState(false);
  /** 预览和缓存键绑定；换资产时派生值立即失效，避免闪一帧旧预览 */
  const [loaded, setLoaded] = useState<{ key: string; value: AssetPreview } | null>(null);
  const [failed, setFailed] = useState(false);
  /** 系统减少动态效果时这个请求根本不会发，别让「加载中」一直转 */
  const [motionSuppressed, setMotionSuppressed] = useState(false);
  const [replay, setReplay] = useState(0);
  const retryOnReenter = useRef(false);
  const cacheKey = versionId ? `${assetId}:${versionId}` : assetId;
  const preview = loaded?.key === cacheKey ? loaded.value : null;

  // 列表筛选/翻页会复用同一批卡片实例，换资产时丢掉上一个的预览和失败状态
  useEffect(() => {
    setLoaded(null);
    setFailed(false);
    setReplay(0);
    retryOnReenter.current = false;
  }, [cacheKey]);

  // enabled 关掉时立即收起 iframe，否则重新启用后、新 observer 首回调到达前会残留离屏 iframe
  useEffect(() => {
    if (!enabled) setInView(false);
  }, [enabled]);

  // 离屏后不再把 400KB 的预览对象攥在组件 state 里；模块缓存仍然保留它
  useEffect(() => {
    if (inView) return;
    setLoaded((current) => (current ? null : current));
    if (retryOnReenter.current) {
      retryOnReenter.current = false;
      setFailed(false);
    }
  }, [inView]);

  useEffect(() => {
    if (!enabled || !inView || preview || failed) return;
    const reduced = systemPrefersReducedMotion();
    setMotionSuppressed(reduced);
    if (reduced) return;
    let cancelled = false;
    markWanted(cacheKey);
    void loadPreview(cacheKey, assetId)
      .then((value) => {
        if (!cancelled) setLoaded({ key: cacheKey, value });
      })
      .catch((error) => {
        if (cancelled) return;
        if (error instanceof PreviewCancelled) {
          // 正常只会在离屏后取消；若卡片仍在视口里，也别让加载提示一直转
          retryOnReenter.current = true;
          setFailed(true);
          return;
        }
        // 超时/中止不把卡片钉死，但先收起加载提示；重新进入视口时再试
        if (isRetryableAbort(error)) retryOnReenter.current = true;
        setFailed(true);
      });
    return () => {
      cancelled = true;
      unmarkWanted(cacheKey);
    };
  }, [assetId, cacheKey, enabled, failed, inView, preview]);

  /**
   * 视口观察用 callback ref：进入 120px 就挂载，离开 480px 才卸载。
   * jsdom 没有 IntersectionObserver，直接按可见处理（测试里也能走到预览分支）。
   */
  const containerRef = useCallback(
    (element: HTMLDivElement | null) => {
      // 卸载时 React 也会用 null 调 ref；这里不能 setState，交回默认值即可
      if (!element || !enabled) return;
      if (typeof IntersectionObserver === 'undefined') {
        setInView(true);
        return;
      }

      let visible = false;
      let observer: IntersectionObserver | null = null;
      const attach = (margin: string) => {
        observer?.disconnect();
        observer = new IntersectionObserver(
          (entries) => {
            const next = entries[entries.length - 1]?.isIntersecting ?? false;
            if (next === visible) {
              // 重新挂载 observer 时也会先回调一次当前状态；这里同步 state，
              // 避免 enabled 关开之后还留着上一次的 inView（离屏卡片会挂 iframe）
              setInView(next);
              return;
            }
            visible = next;
            setInView(next);
            attach(next ? STOP_ROOT_MARGIN : PLAY_ROOT_MARGIN);
          },
          { rootMargin: margin },
        );
        observer.observe(element);
      };

      attach(PLAY_ROOT_MARGIN);
      return () => observer?.disconnect();
    },
    [enabled],
  );

  if (!enabled) return null;

  const playing = Boolean(preview) && inView;

  return (
    <div
      ref={containerRef}
      className={cn('pointer-events-none absolute inset-0 overflow-hidden', className)}
    >
      {inView && !preview && !failed && !motionSuppressed && (
        <div className="absolute bottom-1.5 right-1.5 z-20 flex items-center gap-1 rounded-full border border-white/70 bg-white/85 px-2 py-1 text-[10px] font-medium text-slate-600 shadow-sm backdrop-blur">
          <Loader2 className="h-3 w-3 animate-spin" />
          动效加载中…
        </div>
      )}
      {playing && preview && (
        <iframe
          key={`${cacheKey}:${replay}`}
          title={`${label} 实时预览`}
          sandbox="allow-scripts"
          srcDoc={preview.html}
          aria-hidden="true"
          tabIndex={-1}
          scrolling="no"
          className="absolute inset-0 h-full w-full border-0 bg-white"
        />
      )}
      {playing && preview && (
        <button
          type="button"
          title="重播动效"
          aria-label={`重播 ${label} 动效`}
          onClick={(event) => {
            // 卡片本身还有一层全卡片点击区，别让重播顺手打开详情
            event.stopPropagation();
            setReplay((value) => value + 1);
          }}
          className="pointer-events-auto absolute right-1.5 top-1.5 z-20 flex items-center gap-1 rounded-full border border-white/70 bg-white/85 px-2 py-1 text-[10px] font-medium text-slate-700 shadow-sm backdrop-blur transition hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <RotateCcw className="h-3 w-3" />
          重播
        </button>
      )}
    </div>
  );
}
