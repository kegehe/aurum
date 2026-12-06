'use client';

import * as React from 'react';

// 逐根量自参考帧：30 根、三个波峰（第 6/18/30 根到顶 50），中间两次落回 6
const WAVE_HEIGHTS = [
  6, 9, 16, 28, 40, 50, 50, 42, 27, 15, 8, 6, 8, 10, 18, 30, 42, 50, 50, 38, 26, 14, 8, 6, 8, 12, 19,
  32, 42, 50,
];

export function ScrubWave() {
  const [head, setHead] = React.useState(0);
  React.useEffect(() => {
    const timer = window.setInterval(
      () => setHead((value) => (value + 1) % (WAVE_HEIGHTS.length + 1)),
      120,
    );
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="播放头扫过波形并逐根点亮">
      <div className="mo--wave">
        <span className="mo-wave-play" aria-hidden>
          <i />
          <i />
        </span>
        <div className="mo-wave-bars" aria-hidden>
          {WAVE_HEIGHTS.map((height, index) => (
            <i key={index} data-played={index <= head} style={{ height }} />
          ))}
        </div>
      </div>
    </div>
  );
}

export default ScrubWave;
