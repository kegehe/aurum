import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ProcessingStatus, ResourceType } from '@aurum/shared-types';
import type { ResourceListItem } from '@/lib/types';
import { ResourceGrid } from './resource-grid';

// next/link 依赖 App Router 上下文，单测里替换成普通 <a>
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => (
    <a href={typeof href === 'string' ? href : '#'} {...rest}>
      {children}
    </a>
  ),
}));

function makeResource(id: string, overrides: Partial<ResourceListItem> = {}): ResourceListItem {
  return {
    id,
    title: `资源 ${id}`,
    description: null,
    originalFilename: `${id}.png`,
    resourceType: ResourceType.image,
    mimeType: 'image/png',
    extension: 'png',
    sizeBytes: '2048',
    sha256: null,
    categoryId: null,
    source: null,
    author: null,
    isFavorite: false,
    processingStatus: ProcessingStatus.completed,
    duplicateOfId: null,
    width: 800,
    height: 600,
    durationSeconds: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

/** 把选中集合渲染成文本，便于断言点击后的选中结果 */
function SelectionHarness({ resources }: { resources: ResourceListItem[] }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  return (
    <div>
      <output data-testid="selected">{[...selected].sort().join(',')}</output>
      <ResourceGrid
        resources={resources}
        selectedIds={selected}
        onSelectionChange={setSelected}
        selectMode
      />
    </div>
  );
}

function getCard(container: HTMLElement, id: string): HTMLElement {
  const card = container.querySelector<HTMLElement>(`[data-resource-id="${id}"]`);
  if (!card) throw new Error(`找不到资源卡片 ${id}`);
  return card;
}

function tapCard(
  container: HTMLElement,
  id: string,
  init: { pointerType: string; pointerId?: number; x?: number; y?: number },
) {
  const { pointerType, pointerId = 1, x = 10, y = 10 } = init;
  const card = getCard(container, id);
  const event = { pointerId, pointerType, button: 0, isPrimary: true, clientX: x, clientY: y };
  fireEvent.pointerDown(card, event);
  fireEvent.pointerUp(card, event);
}

function selection(): string | null {
  return screen.getByTestId('selected').textContent;
}

/**
 * jsdom 没有布局引擎，所有元素的 getBoundingClientRect() 都是零矩形，
 * 扫选轨迹永远扫不到卡片。给卡片铺上横向排列的真实矩形，手势差异才测得出来。
 */
function layoutCards(
  container: HTMLElement,
  positions: ReadonlyArray<readonly [id: string, left: number]>,
) {
  for (const [id, left] of positions) {
    const card = getCard(container, id);
    card.getBoundingClientRect = () =>
      ({
        x: left,
        y: 0,
        left,
        top: 0,
        right: left + 100,
        bottom: 100,
        width: 100,
        height: 100,
        toJSON: () => ({}),
      }) as DOMRect;
  }
}

describe('ResourceGrid 批量编辑手势', () => {
  it('触屏轻点卡片可以选中，再点一次取消选中', () => {
    const { container } = render(<SelectionHarness resources={[makeResource('res-1')]} />);

    tapCard(container, 'res-1', { pointerType: 'touch' });
    expect(selection()).toBe('res-1');

    tapCard(container, 'res-1', { pointerType: 'touch' });
    expect(selection()).toBe('');
  });

  it('触屏滑动按滚动处理，不会误选卡片', () => {
    const { container } = render(
      <SelectionHarness resources={[makeResource('res-1'), makeResource('res-2')]} />,
    );
    // 轨迹实际穿过两张卡：若触摸仍会扫选，这里必然选中它们，断言才有区分力
    layoutCards(container, [
      ['res-1', 0],
      ['res-2', 200],
    ]);

    const first = getCard(container, 'res-1');
    fireEvent.pointerDown(first, {
      pointerId: 1,
      pointerType: 'touch',
      button: 0,
      isPrimary: true,
      clientX: 10,
      clientY: 10,
    });
    // 超过触摸容差：视为滑动，抬手也不切换选中
    fireEvent.pointerMove(first, {
      pointerId: 1,
      pointerType: 'touch',
      isPrimary: true,
      clientX: 200,
      clientY: 10,
    });
    fireEvent.pointerUp(first, {
      pointerId: 1,
      pointerType: 'touch',
      isPrimary: true,
      clientX: 200,
      clientY: 10,
    });

    expect(selection()).toBe('');
  });

  it('鼠标点击仍然切换选中，并捕获指针以便拖出网格', () => {
    const { container } = render(<SelectionHarness resources={[makeResource('res-1')]} />);
    const grid = container.querySelector<HTMLElement>('.grid')!;
    const setPointerCapture = vi.fn();
    Object.defineProperty(grid, 'setPointerCapture', {
      value: setPointerCapture,
      configurable: true,
    });

    tapCard(container, 'res-1', { pointerType: 'mouse', pointerId: 7 });

    expect(setPointerCapture).toHaveBeenCalledWith(7);
    expect(selection()).toBe('res-1');
  });

  it('鼠标按住拖拽仍然扫过卡片批量选中', () => {
    const { container } = render(
      <SelectionHarness resources={[makeResource('res-1'), makeResource('res-2')]} />,
    );
    const grid = container.querySelector<HTMLElement>('.grid')!;
    Object.defineProperty(grid, 'setPointerCapture', {
      value: vi.fn(),
      configurable: true,
    });
    layoutCards(container, [
      ['res-1', 0],
      ['res-2', 200],
    ]);

    const first = getCard(container, 'res-1');
    const pointer = { pointerId: 3, pointerType: 'mouse', button: 0, isPrimary: true };
    fireEvent.pointerDown(first, { ...pointer, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(first, { ...pointer, clientX: 250, clientY: 50 });
    fireEvent.pointerUp(first, { ...pointer, clientX: 250, clientY: 50 });

    expect(selection()).toBe('res-1,res-2');
  });

  it('同一帧合并移动事件并复用按下时缓存的卡片矩形', () => {
    const onSelectionChange = vi.fn();
    const { container } = render(
      <ResourceGrid
        resources={[makeResource('res-1'), makeResource('res-2')]}
        selectedIds={new Set()}
        onSelectionChange={onSelectionChange}
        selectMode
      />,
    );
    const grid = container.querySelector<HTMLElement>('.grid')!;
    Object.defineProperty(grid, 'setPointerCapture', { value: vi.fn(), configurable: true });
    layoutCards(container, [
      ['res-1', 0],
      ['res-2', 200],
    ]);
    const first = getCard(container, 'res-1');
    const second = getCard(container, 'res-2');
    const measureFirst = vi.spyOn(first, 'getBoundingClientRect');
    const measureSecond = vi.spyOn(second, 'getBoundingClientRect');
    let frameCallback: FrameRequestCallback | undefined;
    const requestFrame = vi.fn((callback: FrameRequestCallback) => {
      frameCallback = callback;
      return 1;
    });
    const cancelFrame = vi.fn();
    vi.stubGlobal('requestAnimationFrame', requestFrame);
    vi.stubGlobal('cancelAnimationFrame', cancelFrame);

    try {
      const pointer = { pointerId: 4, pointerType: 'mouse', button: 0, isPrimary: true };
      fireEvent.pointerDown(first, { ...pointer, clientX: 50, clientY: 50 });
      fireEvent.pointerMove(first, { ...pointer, clientX: 150, clientY: 50 });
      fireEvent.pointerMove(first, { ...pointer, clientX: 250, clientY: 50 });

      expect(requestFrame).toHaveBeenCalledTimes(1);
      expect(measureFirst).toHaveBeenCalledTimes(1);
      expect(measureSecond).toHaveBeenCalledTimes(1);
      expect(onSelectionChange).not.toHaveBeenCalled();

      act(() => frameCallback?.(0));

      expect(onSelectionChange).toHaveBeenCalledTimes(1);
      expect([...onSelectionChange.mock.calls[0][0]].sort()).toEqual(['res-1', 'res-2']);
      expect(measureFirst).toHaveBeenCalledTimes(1);
      expect(measureSecond).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('双指轻点不会误选任何卡片', () => {
    const { container } = render(
      <SelectionHarness resources={[makeResource('res-1'), makeResource('res-2')]} />,
    );
    const first = getCard(container, 'res-1');
    const second = getCard(container, 'res-2');
    // 第一根手指是 primary，第二根不是；双指手势不是点按，抬手都不应切换选中
    const event = (pointerId: number, isPrimary: boolean) => ({
      pointerId,
      pointerType: 'touch',
      button: 0,
      isPrimary,
      clientX: 10,
      clientY: 10,
    });

    fireEvent.pointerDown(first, event(1, true));
    fireEvent.pointerDown(second, event(2, false));
    fireEvent.pointerUp(first, event(1, true));
    fireEvent.pointerUp(second, event(2, false));

    expect(selection()).toBe('');
  });
});
