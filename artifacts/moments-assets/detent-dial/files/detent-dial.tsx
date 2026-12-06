'use client';

import * as React from 'react';

const DIAL_STEPS = 12;
const DIAL_VALUES = [4, 3, 9, 0, 10, 2, 7, 1, 5, 11, 8, 6];

export function DetentDial() {
  const [step, setStep] = React.useState(1);
  React.useEffect(() => {
    const timer = window.setInterval(() => setStep((value) => (value + 1) % DIAL_STEPS), 800);
    return () => window.clearInterval(timer);
  }, []);
  const value = DIAL_VALUES[step];
  return (
    <div className="mo" role="img" aria-label="旋钮逐个刻度吸附并显示数值">
      <div className="mo--dial">
        <div className="mo-dial-ticks">
          {Array.from({ length: DIAL_STEPS }, (_, index) => (
            <i
              key={index}
              data-lit={index === step}
              style={{ transform: `rotate(${index * (360 / DIAL_STEPS)}deg)` }}
            />
          ))}
        </div>
        <div
          className="mo-dial-needle"
          style={{ transform: `rotate(${step * (360 / DIAL_STEPS)}deg)` }}
        />
        <div className="mo-dial-value">{value}</div>
      </div>
    </div>
  );
}

export default DetentDial;
