'use client';

import * as React from 'react';

export function MergeDrops() {
  return (
    <div className="mo" role="img" aria-label="两个水滴相互吸引并融合">
      <div className="mo--merge">
        {/* 融合靠 goo filter（模糊 + alpha 阈值），没有它两个圆只是叠在一起、接口是硬凹角 */}
        <svg className="mo-defs" aria-hidden>
          <defs>
            <filter id="moGooMerge" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur" />
              <feColorMatrix
                in="blur"
                mode="matrix"
                values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7"
              />
            </filter>
          </defs>
        </svg>
        <b />
        <b />
      </div>
    </div>
  );
}

export default MergeDrops;
