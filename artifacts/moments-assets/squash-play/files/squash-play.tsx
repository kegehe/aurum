'use client';

import * as React from 'react';

export function SquashPlay() {
  return (
    <div className="mo" role="img" aria-label="播放按钮被按下时压扁再回弹">
      <div className="mo--squash" aria-hidden>
        <i />
        <i />
        <b />
      </div>
    </div>
  );
}

export default SquashPlay;
