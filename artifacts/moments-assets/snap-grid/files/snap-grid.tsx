'use client';

import * as React from 'react';

const SNAP_CELLS = [1, 4, 8, 5, 2, 3, 6, 7];

export function SnapGrid() {
  const [step, setStep] = React.useState(0);
  React.useEffect(() => {
    const timer = window.setInterval(
      () => setStep((value) => (value + 1) % SNAP_CELLS.length),
      900,
    );
    return () => window.clearInterval(timer);
  }, []);
  const cell = SNAP_CELLS[step];
  // 格子 35×34 + 间距 5
  const x = (cell % 3) * 40;
  const y = Math.floor(cell / 3) * 39;
  return (
    <div className="mo" role="img" aria-label="白色方块在虚线格之间吸附跳转">
      <div className="mo--snap">
        {Array.from({ length: 9 }, (_, index) => (
          <u key={index} />
        ))}
        <b style={{ transform: `translate(${x}px, ${y}px)` }} />
      </div>
    </div>
  );
}

export default SnapGrid;
