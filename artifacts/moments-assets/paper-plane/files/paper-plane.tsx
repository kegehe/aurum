'use client';

import * as React from 'react';

export function PaperPlane() {
  return (
    <div className="mo" role="img" aria-label="发送按钮的文字被擦除，纸飞机飞出">
      <div className="mo--plane">
        <b>
          <i>Send</i>
        </b>
        <u aria-hidden />
        <svg viewBox="0 0 24 24" aria-hidden>
          <path d="M21.6 2.4 2.7 9.9l6.6 2.9 2.4 6.9zM21.6 2.4 9.3 12.8" />
        </svg>
      </div>
    </div>
  );
}

export default PaperPlane;
