'use client';

import * as React from 'react';

const PEBBLE_ARC = ['1', '2', '2', '2', '1'];

export function PebbleRating() {
  const [count, setCount] = React.useState(3);
  React.useEffect(() => {
    const timer = window.setInterval(() => setCount((value) => (value % 5) + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="五颗卵石依次点亮表示评分">
      <div className="mo--pebble">
        <div className="mo-pebble-row">
          {PEBBLE_ARC.map((offset, index) => (
            <i key={index} data-y={offset} data-on={index < count} />
          ))}
        </div>
        <span className="mo-pebble-count">{count} / 5</span>
      </div>
    </div>
  );
}

export default PebbleRating;
