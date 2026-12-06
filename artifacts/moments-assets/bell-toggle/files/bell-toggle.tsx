'use client';

import * as React from 'react';

export function BellToggle() {
  const [on, setOn] = React.useState(true);
  const [ring, setRing] = React.useState(false);
  React.useEffect(() => {
    let settle = 0;
    const timer = window.setInterval(() => {
      setOn((value) => !value);
      setRing(true);
      window.clearTimeout(settle);
      settle = window.setTimeout(() => setRing(false), 900);
    }, 1600);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(settle);
    };
  }, []);
  return (
    <div className="mo" role="img" aria-label="铃铛被开启时摆动并弹出未读徽标">
      <div className="mo--bell">
        <div className="mo-bell-tile" data-on={on} data-ring={ring}>
          <svg viewBox="0 0 24 24" aria-hidden>
            <path d="M6.4 9.6a5.6 5.6 0 0 1 11.2 0c0 3.4.9 4.9 1.6 5.7H4.8c.7-.8 1.6-2.3 1.6-5.7zM10 18.4a2 2 0 0 0 4 0" />
          </svg>
          <span className="mo-bell-badge" data-on={on}>
            3
          </span>
        </div>
        <span className="mo-bell-label">{on ? 'Notifications on' : 'Notifications off'}</span>
      </div>
    </div>
  );
}

export default BellToggle;
