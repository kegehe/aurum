'use client';

import * as React from 'react';

const LEAF_LABELS = ['D', 'W', 'M', 'Y'];
// 7 根柱子，切换页签时整体换成另一组高度（参考里最短 14、最高 34）
const LEAF_SERIES = [
  [22, 27, 31, 34, 27, 20, 14],
  [20, 25, 30, 33, 34, 28, 20],
  [16, 22, 27, 32, 34, 30, 24],
  [14, 19, 24, 29, 33, 34, 30],
];

export function LeafTabs() {
  const [active, setActive] = React.useState(1);
  React.useEffect(() => {
    const timer = window.setInterval(() => setActive((value) => (value + 1) % 4), 900);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="页签切换时下方柱状图同步长高">
      <div className="mo--leaf">
        <div className="mo-leaf-bar">
          <span
            className="mo-leaf-pill"
            style={{ transform: `translateX(${active * 32}px)` }}
            aria-hidden
          />
          {LEAF_LABELS.map((label, index) => (
            <span key={label} data-on={index === active}>
              {label}
            </span>
          ))}
        </div>
        <div className="mo-leaf-chart" aria-hidden>
          {LEAF_SERIES[active].map((height, index) => (
            <i key={index} style={{ height }} />
          ))}
        </div>
      </div>
    </div>
  );
}

export default LeafTabs;
