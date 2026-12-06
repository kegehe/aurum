'use client';

import * as React from 'react';

export function InkSwitch() {
  return (
    <div className="mo" role="img" aria-label="墨水在滑块身后晕开后收拢">
      <div className="mo--ink">
        <b className="mo-ink-blob" aria-hidden />
        <b className="mo-ink-knob" aria-hidden />
      </div>
    </div>
  );
}

export default InkSwitch;
