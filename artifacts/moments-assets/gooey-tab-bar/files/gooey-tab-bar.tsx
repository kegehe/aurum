'use client';

import * as React from 'react';

const GOOEY_ICONS = [
  'M8 3.4 12.6 7v6.2H9.6V9.4H6.4v3.8H3.4V7z',
  'M7.2 11a3.4 3.4 0 1 1 0-6.8 3.4 3.4 0 0 1 0 6.8zM10.2 10.2l2.6 2.6',
  'M8 13.4C8 13.4 3 10.1 3 6.7 3 5 4.3 3.7 6 3.7c.8 0 1.5.4 2 1 .5-.6 1.2-1 2-1 1.7 0 3 1.3 3 3 0 3.4-5 6.7-5 6.7z',
  'M7.2 7.6a2.2 2.2 0 1 1 0-4.4 2.2 2.2 0 0 1 0 4.4zM3.4 12c.4-2 1.9-3.2 3.8-3.2s3.4 1.2 3.8 3.2z',
];

export function GooeyTabBar() {
  const [active, setActive] = React.useState(0);
  const [stretched, setStretched] = React.useState(false);
  const cursor = React.useRef(0);
  React.useEffect(() => {
    let settle = 0;
    const timer = window.setInterval(() => {
      cursor.current = (cursor.current + 1) % 4;
      setActive(cursor.current);
      // 参考里球是「移动中被拉长、到位再收回」：先横向撑开，落位后复位
      setStretched(true);
      window.clearTimeout(settle);
      settle = window.setTimeout(() => setStretched(false), 220);
    }, 1100);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(settle);
    };
  }, []);
  // 图标 18px、间距 16px：第 i 个图标中心 = 12 + 9 + 34i，球 30px 所以左沿 = 6 + 34i
  const left = 6 + active * 34;
  return (
    <div className="mo" role="img" aria-label="页签指示器在图标之间粘连滑动">
      <div className="mo--gooey">
        {/* 只留一颗指示球：参考里滑动过程中没有额外拖尾，多一颗会看成脏点 */}
        <div className="mo-goo-layer" aria-hidden>
          <b
            style={{
              left: 0,
              transform: `translateX(${left}px)${stretched ? ' scale(1.5, 0.9)' : ''}`,
            }}
          />
        </div>
        {GOOEY_ICONS.map((path, index) => (
          <svg key={index} viewBox="0 0 16 16" data-on={index === active}>
            <path d={path} />
          </svg>
        ))}
      </div>
    </div>
  );
}

export default GooeyTabBar;
