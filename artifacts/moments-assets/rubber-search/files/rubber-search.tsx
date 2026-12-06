'use client';

import * as React from 'react';

export function RubberSearch() {
  return (
    <div className="mo" role="img" aria-label="圆形搜索按钮被拉开成输入框">
      <div className="mo--rubber">
        <svg viewBox="0 0 16 16" aria-hidden>
          <circle cx="7" cy="7" r="4.2" />
          <path d="M10.2 10.2 13.4 13.4" />
        </svg>
        <span>Search</span>
      </div>
    </div>
  );
}

export default RubberSearch;
