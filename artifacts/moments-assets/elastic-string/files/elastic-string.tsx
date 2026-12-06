'use client';

import * as React from 'react';

export function ElasticString() {
  return (
    <div className="mo" role="img" aria-label="两端固定的弦被拨动后衰减振动">
      <div className="mo--string">
        <svg viewBox="0 0 148 96" aria-hidden>
          <path className="mo-string-line" d="M8 30 C 52 30 96 30 140 30">
            <animate
              attributeName="d"
              dur="1.8s"
              repeatCount="indefinite"
              keyTimes="0;0.16;0.32;0.5;0.68;0.84;1"
              values="M8 30 C 52 30 96 30 140 30;M8 30 C 52 118 96 118 140 30;M8 30 C 52 -40 96 -40 140 30;M8 30 C 52 84 96 84 140 30;M8 30 C 52 4 96 4 140 30;M8 30 C 52 46 96 46 140 30;M8 30 C 52 30 96 30 140 30"
            />
          </path>
          <circle cx="8" cy="30" r="5" />
          <circle cx="140" cy="30" r="5" />
        </svg>
      </div>
    </div>
  );
}

export default ElasticString;
