'use client';

import * as React from 'react';

export function WormDots() {
  return (
    <div className="mo" role="img" aria-label="三颗点粘连成一团沿轨道爬行">
      <div className="mo--worm">
        {Array.from({ length: 6 }, (_, index) => (
          <u key={index} />
        ))}
        <div className="mo-worm-layer" aria-hidden>
          {/* 三颗球相切（直径 9、间距 10）已经读作一条连续的白带；
              试过 goo filter，反而把相切处收成「糖葫芦」细腰，比现在更远，所以不用。 */}
          <b />
          <b />
          <b />
        </div>
      </div>
    </div>
  );
}

export default WormDots;
