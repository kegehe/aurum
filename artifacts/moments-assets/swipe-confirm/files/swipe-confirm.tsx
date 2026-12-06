'use client';

import * as React from 'react';

export function SwipeConfirm() {
  return (
    <div className="mo" role="img" aria-label="滑块拖到尽头完成确认">
      <div className="mo--swipe">
        <span className="mo-swipe-hint" aria-hidden>
          <i />
          <i />
          <i />
        </span>
        <span className="mo-swipe-knob">
          <svg className="mo-swipe-arrow" viewBox="0 0 16 16" aria-hidden>
            <path d="M3 8h9M8.6 4.4 12.4 8l-3.8 3.6" />
          </svg>
          <svg className="mo-swipe-check" viewBox="0 0 16 16" aria-hidden>
            <path d="M3.6 8.4 6.6 11.4 12.4 5" />
          </svg>
        </span>
      </div>
    </div>
  );
}

export default SwipeConfirm;
