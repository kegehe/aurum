'use client';

import * as React from 'react';

// 参考是「扇形」而不是十字：四颗卫星沿上弧排开（左、左上、右上、右）
const RADIAL_ITEMS = [
  {
    x: -56,
    y: -6,
    d: 'M8 13.2S3.4 10 3.4 6.8A2.9 2.9 0 0 1 8 4.6a2.9 2.9 0 0 1 4.6 2.2c0 3.2-4.6 6.4-4.6 6.4z',
  },
  { x: -24, y: -43, d: 'M5.4 3h5.2v10l-2.6-2-2.6 2z' },
  { x: 24, y: -42, d: 'M4 12.4h8M8 9.6V3.2M5 6.2 8 3.2l3 3' },
  {
    x: 55,
    y: -6,
    d: 'M3 4h10l-1.2 7.4H4.2zM5.6 13a.9.9 0 1 1 0-1.8.9.9 0 0 1 0 1.8zM11 13a.9.9 0 1 1 0-1.8.9.9 0 0 1 0 1.8z',
  },
];

export function RadialMenu() {
  const [open, setOpen] = React.useState(true);
  React.useEffect(() => {
    const timer = window.setInterval(() => setOpen((value) => !value), 1400);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="中心按钮展开成四颗卫星按钮">
      <div className="mo--radial" data-open={open}>
        {RADIAL_ITEMS.map((item, index) => (
          <span
            className="mo-radial-item"
            key={index}
            style={{
              transform: open
                ? `translate(${item.x}px, ${item.y}px) scale(1)`
                : 'translate(0px, 0px) scale(0.4)',
              transitionDelay: open ? `${index * 40}ms` : '0ms',
            }}
          >
            <svg viewBox="0 0 16 16" aria-hidden>
              <path d={item.d} />
            </svg>
          </span>
        ))}
        <span className="mo-radial-center">
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M8 3.4v9.2M3.4 8h9.2" />
          </svg>
        </span>
      </div>
    </div>
  );
}

export default RadialMenu;
