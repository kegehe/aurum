'use client';

import * as React from 'react';

export function RipplePad() {
  return (
    <div className="mo" role="img" aria-label="中心向外扩散三圈涟漪">
      <div className="mo--ripple">
        <i />
        <i />
        <i />
        <i />
        <i />
        <b />
      </div>
    </div>
  );
}

export default RipplePad;
