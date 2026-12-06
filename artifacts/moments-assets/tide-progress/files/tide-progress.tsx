'use client';

import * as React from 'react';

export function TideProgress() {
  const [percent, setPercent] = React.useState(6);
  // clipPath 的 id 必须逐实例唯一：写死 id 时同页出现两个液面会共用第一个裁剪区
  const clipId = `moTide-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  React.useEffect(() => {
    const timer = window.setInterval(() => {
      setPercent((value) => (value >= 96 ? 6 : value + 1.5));
    }, 55);
    return () => window.clearInterval(timer);
  }, []);
  // 水面高度按百分比换算成 y；用二次曲线 + T 连出真正的波峰波谷
  const surface = 104 - (percent / 100) * 104;
  const wavePath = (offset: number) => {
    const y = surface + offset;
    return `M-24 ${y} Q -6 ${y - 9} 8 ${y} T 40 ${y} T 72 ${y} T 104 ${y} T 136 ${y} L 136 106 L -24 106 Z`;
  };
  return (
    <div className="mo" role="img" aria-label="液面上升表示进度百分比">
      <div className="mo--tide">
        <svg className="mo-tide-svg" viewBox="0 0 104 104" aria-hidden>
          <defs>
            <clipPath id={clipId}>
              <circle cx="52" cy="52" r="52" />
            </clipPath>
          </defs>
          <g clipPath={`url(#${clipId})`}>
            <path className="mo-tide-wave mo-tide-wave--back" d={wavePath(-4)} />
            <path className="mo-tide-wave mo-tide-wave--front" d={wavePath(0)} />
          </g>
        </svg>
        {/* 翻转点必须是液面盖过文字（≈50%）的位置：参考 49% 还是白字、58% 已转深色。
            按 30% 翻会让 31~50 这段出现「深字压深底」，几乎看不见。 */}
        <div className="mo-tide-value" style={{ color: percent > 52 ? '#141414' : '#f2f2f2' }}>
          {Math.round(percent)}%
        </div>
      </div>
    </div>
  );
}

export default TideProgress;
