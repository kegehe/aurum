'use client';

import * as React from 'react';

export function Bookmark() {
  const [on, setOn] = React.useState(false);
  React.useEffect(() => {
    const timer = window.setInterval(() => setOn((value) => !value), 900);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="点击书签由描边变实心并被按下">
      <div className="mo--bookmark" data-on={on}>
        <svg viewBox="0 0 22 26" aria-hidden>
          <path d="M3 2.4h16v20.8L11 18.2 3 23.2z" />
        </svg>
      </div>
    </div>
  );
}

export default Bookmark;
