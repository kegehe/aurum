'use client';

import * as React from 'react';

/* 参考其实是「深色圆钮 + 一段绕圈的弧」，属于 loader 而不是下载按钮 */
export function DownloadRing() {
  return (
    <div className="mo" role="img" aria-label="深色圆钮里一段弧线绕圈，长度呼吸变化">
      <div className="mo--dl" aria-hidden>
        <svg className="mo-dl-spinner" viewBox="0 0 40 40">
          <circle className="mo-dl-track" cx="20" cy="20" r="15" />
          <circle className="mo-dl-arc" cx="20" cy="20" r="15" />
        </svg>
      </div>
    </div>
  );
}

export default DownloadRing;
