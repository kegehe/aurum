'use client';

import * as React from 'react';

const ODO_VALUES = [30, 42, 14, 8, 27];
const ODO_DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

export function Odometer() {
  const [index, setIndex] = React.useState(0);
  React.useEffect(() => {
    const timer = window.setInterval(
      () => setIndex((value) => (value + 1) % ODO_VALUES.length),
      900,
    );
    return () => window.clearInterval(timer);
  }, []);
  const value = ODO_VALUES[index];
  // 两位数才拆十位/个位；个位数不留前导 0，否则会读成里程表卡在 08
  const digits = value >= 10 ? [Math.floor(value / 10), value % 10] : [value];
  return (
    <div className="mo" role="img" aria-label="数字像里程表一样竖向滚动">
      <div className="mo--odo">
        <button type="button" aria-hidden tabIndex={-1}>
          −
        </button>
        <span className="mo-odo-value" aria-label={`${value}`}>
          {digits.map((digit, slot) => (
            <span className="mo-odo-col" key={slot}>
              <i style={{ transform: `translateY(${-digit * 28}px)` }}>
                {ODO_DIGITS.map((option) => (
                  <span key={option} style={{ display: 'block', height: 28 }}>
                    {option}
                  </span>
                ))}
              </i>
            </span>
          ))}
        </span>
        <button type="button" aria-hidden tabIndex={-1}>
          +
        </button>
      </div>
    </div>
  );
}

export default Odometer;
