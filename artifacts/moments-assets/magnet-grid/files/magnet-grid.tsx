'use client';

import * as React from 'react';

const MAGNET_COLS = 9;
const MAGNET_ROWS = 8;
const MAGNET_PITCH = 16;

export function MagnetGrid() {
  const refs = React.useRef<Array<HTMLElement | null>>([]);
  React.useEffect(() => {
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const time = (now - start) / 1000;
      const cx = 64 + 34 * Math.sin(time * 0.9);
      const cy = 56 + 26 * Math.sin(time * 1.37 + 0.6);
      refs.current.forEach((element) => {
        if (!element) return;
        const x = Number(element.dataset.x ?? 0);
        const y = Number(element.dataset.y ?? 0);
        const distance = Math.hypot(x - cx, y - cy);
        const pull = Math.max(0, 1 - distance / 42);
        // 参考里点是被「吸」过去的：位置要真的位移，只放大看起来像发光
        const dx = (cx - x) * 0.55 * pull;
        const dy = (cy - y) * 0.55 * pull;
        element.style.transform =
          `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px) scale(${(1 + 1.5 * pull).toFixed(3)})`;
        element.style.opacity = (0.24 + 0.76 * pull).toFixed(3);
      });
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, []);
  return (
    <div className="mo" role="img" aria-label="点阵被移动的吸引点吸过去">
      <div className="mo--magnet">
        {Array.from({ length: MAGNET_COLS * MAGNET_ROWS }, (_, index) => {
          const x = (index % MAGNET_COLS) * MAGNET_PITCH;
          const y = Math.floor(index / MAGNET_COLS) * MAGNET_PITCH;
          return (
            <i
              key={index}
              data-x={x}
              data-y={y}
              ref={(element) => {
                refs.current[index] = element;
              }}
            />
          );
        })}
      </div>
    </div>
  );
}

export default MagnetGrid;
