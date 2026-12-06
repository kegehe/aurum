'use client';

import * as React from 'react';

export function FlipCoin() {
  return (
    <div className="mo" role="img" aria-label="硬币绕横轴翻转并扫过一道高光">
      <div className="mo--coin" aria-hidden />
    </div>
  );
}

export default FlipCoin;
