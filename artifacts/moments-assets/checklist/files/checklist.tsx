'use client';

import * as React from 'react';

const CHECK_ITEMS = ['Gather requirements', 'Sketch wireframes', 'Write the handoff'];

export function Checklist() {
  const [step, setStep] = React.useState(0);
  React.useEffect(() => {
    const timer = window.setInterval(
      () => setStep((value) => (value + 1) % (CHECK_ITEMS.length + 1)),
      900,
    );
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="清单逐条勾选并划线">
      <div className="mo--check">
        {CHECK_ITEMS.map((item, index) => (
          <div className="mo-check-row" key={item} data-done={index < step}>
            <span className="mo-check-box">
              <svg viewBox="0 0 12 12" aria-hidden>
                <path d="M2.4 6.2 4.8 8.6 9.6 3.6" />
              </svg>
            </span>
            <span className="mo-check-label">{item}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default Checklist;
