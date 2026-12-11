'use client';

import { memo, useCallback, useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import type { ResourceListItem } from '@/lib/types';
import { ResourceCard } from './resource-card';

interface ResourceGridProps {
  resources: ResourceListItem[];
  selectedIds?: Set<string>;
  onSelectionChange?: (ids: Set<string>) => void;
  onDelete?: (id: string) => void;
  onRestore?: (id: string) => void;
  onResourceDragStart?: (resource: ResourceListItem, event: React.DragEvent) => void;
  /** 批量编辑模式：点击卡片选中/取消选中，按住鼠标拖拽扫过的卡片批量选中 */
  selectMode?: boolean;
  /** 来源资源库的筛选/排序上下文查询串，透传给卡片详情链接，供详情页相邻导航使用 */
  contextQuery?: string;
}

/** 触发“拖拽扫选”的最小位移（px），小于该位移视为普通点击 */
const DRAG_THRESHOLD_PX = 6;
/** 触摸点按的容差（px）：手指轻微抖动仍按点击处理，超过则视为滑动/滚动 */
const TOUCH_TAP_SLOP_PX = 10;

/** 从事件目标向上查找资源卡片，返回其 resource id；不是卡片则返回 null */
function findResourceId(target: Element | null): string | null {
  const el = target?.closest?.('[data-resource-id]') as HTMLElement | null;
  return el?.dataset.resourceId ?? null;
}

interface SweepState {
  pointerId: number;
  /** 按下时的视口坐标：阈值判定用视口位移，页面滚动不影响它 */
  startClientX: number;
  startClientY: number;
  lastX: number;
  lastY: number;
  startId: string;
  /** 手势开始时的选择快照；扫选期间持续累积，避免快速 pointermove 被异步渲染状态覆盖。 */
  selection: Set<string>;
  /** 本次手势已扫过的卡片；同一张卡片只切换一次，避免来回经过时反复切换。 */
  sweptIds: Set<string>;
  /** 是否已越过阈值开始扫选（区别于普通点击） */
  dragged: boolean;
  /**
   * 是否允许扫选。触摸点按只切换单张卡片：触摸拖拽要留给浏览器滚动，
   * 否则手指一滑就会把扫过的卡片全部反向选中。
   */
  canSweep: boolean;
  cardRects: Array<{ id: string; left: number; top: number; right: number; bottom: number }>;
}

interface PointerPoint {
  x: number;
  y: number;
}

function segmentIntersectsRect(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  rect: { left: number; top: number; right: number; bottom: number },
): boolean {
  const dx = endX - startX;
  const dy = endY - startY;
  let start = 0;
  let end = 1;

  // Liang-Barsky clipping determines whether the pointer path crosses the card bounds.
  for (const [p, q] of [
    [-dx, startX - rect.left],
    [dx, rect.right - startX],
    [-dy, startY - rect.top],
    [dy, rect.bottom - startY],
  ]) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }

    const ratio = q / p;
    if (p < 0) {
      if (ratio > end) return false;
      start = Math.max(start, ratio);
    } else {
      if (ratio < start) return false;
      end = Math.min(end, ratio);
    }
  }

  return true;
}

function toggleCardsAlongSegment(
  cardRects: SweepState['cardRects'],
  sweep: SweepState,
  endX: number,
  endY: number,
): boolean {
  let changed = false;

  cardRects.forEach((rect) => {
    const { id } = rect;
    if (
      id &&
      segmentIntersectsRect(sweep.lastX, sweep.lastY, endX, endY, rect) &&
      !sweep.sweptIds.has(id)
    ) {
      sweep.sweptIds.add(id);
      if (sweep.selection.has(id)) sweep.selection.delete(id);
      else sweep.selection.add(id);
      changed = true;
    }
  });

  sweep.lastX = endX;
  sweep.lastY = endY;
  return changed;
}

function ResourceGridComponent({
  resources,
  selectedIds,
  onSelectionChange,
  onDelete,
  onRestore,
  onResourceDragStart,
  selectMode = false,
  contextQuery = '',
}: ResourceGridProps) {
  // 批量编辑模式下的点选/扫选手势：
  // 鼠标/触控笔 pointerdown 记录起点，位移超过阈值后进入扫选，轨迹扫过的卡片逐一切换选中；
  // 未拖动的普通点击（含触摸点按）在 pointerup 时切换该卡片；
  // 触摸拖拽不扫选，位移超过容差就按滑动处理，把滚动交给浏览器。
  const sweepRef = useRef<SweepState | null>(null);
  const selectModeRef = useRef(selectMode);
  selectModeRef.current = selectMode;
  const pendingPointsRef = useRef<PointerPoint[]>([]);
  const animationFrameRef = useRef<number | null>(null);

  // 选中回调必须保持稳定引用：卡片是 memo 的，父级每次渲染新建闭包会让整页卡片重渲染。
  // 这里用 ref 读最新的选中集合，回调本身只依赖 onSelectionChange。
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const toggleId = useCallback(
    (id: string) => {
      if (!onSelectionChange) return;
      const next = new Set(selectedIdsRef.current ?? []);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      onSelectionChange(next);
    },
    [onSelectionChange],
  );

  const commitSweepSelection = useCallback((sweep: SweepState) => {
    // 不能直接传递并继续修改同一个 Set：React state 需要一个稳定快照。
    onSelectionChange?.(new Set(sweep.selection));
  }, [onSelectionChange]);

  const flushSweep = useCallback(() => {
    animationFrameRef.current = null;
    const sweep = sweepRef.current;
    const points = pendingPointsRef.current;
    pendingPointsRef.current = [];
    if (!sweep || points.length === 0) return;
    if (!selectModeRef.current) {
      sweepRef.current = null;
      return;
    }

    let changed = false;
    for (const point of points) {
      changed = toggleCardsAlongSegment(sweep.cardRects, sweep, point.x, point.y) || changed;
    }
    if (changed) commitSweepSelection(sweep);
  }, [commitSweepSelection]);

  const flushSweepRef = useRef(flushSweep);
  flushSweepRef.current = flushSweep;

  useEffect(() => () => {
    if (animationFrameRef.current !== null) cancelAnimationFrame(animationFrameRef.current);
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!selectMode || !onSelectionChange) return;
    // 鼠标左键、触控笔和触摸点按都响应；触摸拖拽由下面的 canSweep 排除，交给浏览器滚动
    if (e.pointerType !== 'mouse' && e.pointerType !== 'pen' && e.pointerType !== 'touch') return;
    if (e.button !== 0) return;
    // 只接受单指针手势：第二根手指或另一支笔落下时取消当前手势，
    // 避免双指点按、掌压或多输入源覆盖起始卡片、抬手时误选。
    if (e.isPrimary === false || (sweepRef.current && sweepRef.current.pointerId !== e.pointerId)) {
      if (animationFrameRef.current !== null) {
        cancelAnimationFrame(animationFrameRef.current);
        flushSweep();
      }
      sweepRef.current = null;
      return;
    }
    // 不拦截卡片上的删除按钮等交互元素，让它们正常工作
    if ((e.target as HTMLElement).closest('button, input, a, [role="button"]')) return;

    const startId = findResourceId(e.target as HTMLElement);
    if (!startId) return;

    sweepRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      lastX: e.clientX + window.scrollX,
      lastY: e.clientY + window.scrollY,
      startId,
      selection: new Set(selectedIds ?? []),
      sweptIds: new Set(),
      dragged: false,
      canSweep: e.pointerType !== 'touch',
      cardRects:
        e.pointerType === 'touch'
          ? []
          : Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-resource-id]'), (card) => {
              const rect = card.getBoundingClientRect();
              return {
                id: card.dataset.resourceId ?? '',
                left: rect.left + window.scrollX,
                top: rect.top + window.scrollY,
                right: rect.right + window.scrollX,
                bottom: rect.bottom + window.scrollY,
              };
            }),
    };
    // 捕获指针，确保拖出网格后仍能收到 move/up 事件。
    // 触摸指针本身就有隐式捕获，显式捕获反而可能干扰浏览器接管滚动，跳过。
    if (e.pointerType !== 'touch') e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const sweep = sweepRef.current;
    // 扫选过程中退出批量模式时（selectMode 变为 false），忽略剩余的手势事件
    if (!sweep || e.pointerId !== sweep.pointerId || !selectMode) return;

    // 先判定是否已越过阈值。触摸不扫选，但一旦移动就按滑动处理，
    // 避免浏览器没发 pointercancel 时抬手仍被当成点击而误选。
    const threshold = sweep.canSweep ? DRAG_THRESHOLD_PX : TOUCH_TAP_SLOP_PX;
    if (!sweep.dragged) {
      if (
        Math.hypot(e.clientX - sweep.startClientX, e.clientY - sweep.startClientY) < threshold
      ) return;
      sweep.dragged = true;
    }

    if (!sweep.canSweep) return;

    // 检查整段轨迹，避免快速移动时只切换事件终点而漏掉中间卡片。
    pendingPointsRef.current.push({
      x: e.clientX + window.scrollX,
      y: e.clientY + window.scrollY,
    });
    if (animationFrameRef.current === null) {
      animationFrameRef.current = requestAnimationFrame(() => flushSweepRef.current());
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const sweep = sweepRef.current;
    if (!sweep || e.pointerId !== sweep.pointerId) return;
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      flushSweep();
    }
    sweepRef.current = null;
    // 防止扫选途中退出批量模式后，残留的 gesture 误触发选中切换
    if (!selectMode) return;

    // 未拖动的普通点击：切换该卡片的选择状态
    if (!sweep.dragged) {
      if (sweep.selection.has(sweep.startId)) sweep.selection.delete(sweep.startId);
      else sweep.selection.add(sweep.startId);
      commitSweepSelection(sweep);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const sweep = sweepRef.current;
    if (sweep && e.pointerId === sweep.pointerId) {
      if (animationFrameRef.current !== null) {
        cancelAnimationFrame(animationFrameRef.current);
        flushSweep();
      }
      sweepRef.current = null;
    }
  };

  return (
    <div
      className={cn(
        'grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5',
        selectMode && 'select-none',
      )}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
    >
      {resources.map((resource) => (
        <ResourceCard
          key={resource.id}
          resource={resource}
          selected={selectedIds?.has(resource.id)}
          contextQuery={contextQuery}
          onToggleId={onSelectionChange ? toggleId : undefined}
          onDelete={onDelete}
          onRestore={onRestore}
          onDragStart={selectMode ? undefined : onResourceDragStart}
          selectMode={selectMode}
        />
      ))}
    </div>
  );
}

export const ResourceGrid = memo(ResourceGridComponent);
