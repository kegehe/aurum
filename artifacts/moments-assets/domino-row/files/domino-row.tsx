'use client';

import * as React from 'react';

export function DominoRow() {
  return (
    <div className="mo" role="img" aria-label="一排竖条依次倒伏">
      <div className="mo--domino">
        {Array.from({ length: 7 }, (_, index) => (
          <i key={index} style={{ animationDelay: `${index * 0.16}s` }} />
        ))}
      </div>
    </div>
  );
}

export default DominoRow;
