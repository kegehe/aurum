'use client';

/* UI Moments — 36 个微交互的组件源。
 *
 * 每个组件是一个 `#region moment:<id>` 块，scripts/import-ui-moments.mjs 按块切分，
 * 生成独立的资产包 TSX。因此块内**只能用 React 命名空间与内联 SVG**：
 * 不要 import 图标库、不要跨块引用，切出去就编译不过。
 */

import * as React from 'react';

/* #region moment:bars-fade */
export function BarsFade() {
  return (
    <div className="mo mo--bars" role="img" aria-label="三根竖条错峰渐隐">
      <i />
      <i />
      <i />
    </div>
  );
}
/* #endregion */

/* #region moment:bloom-toggle */
export function BloomToggle() {
  return (
    <div className="mo" role="img" aria-label="六瓣花从中心展开再收拢">
      <div className="mo--bloom">
        <i />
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
/* #endregion */

/* #region moment:snap-grid */
const SNAP_CELLS = [1, 4, 8, 5, 2, 3, 6, 7];

export function SnapGrid() {
  const [step, setStep] = React.useState(0);
  React.useEffect(() => {
    const timer = window.setInterval(
      () => setStep((value) => (value + 1) % SNAP_CELLS.length),
      900,
    );
    return () => window.clearInterval(timer);
  }, []);
  const cell = SNAP_CELLS[step];
  // 格子 35×34 + 间距 5
  const x = (cell % 3) * 40;
  const y = Math.floor(cell / 3) * 39;
  return (
    <div className="mo" role="img" aria-label="白色方块在虚线格之间吸附跳转">
      <div className="mo--snap">
        {Array.from({ length: 9 }, (_, index) => (
          <u key={index} />
        ))}
        <b style={{ transform: `translate(${x}px, ${y}px)` }} />
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:card-fan */
export function CardFan() {
  const [open, setOpen] = React.useState(true);
  React.useEffect(() => {
    const timer = window.setInterval(() => setOpen((value) => !value), 1200);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="五张卡片扇形摊开再收拢">
      <div className="mo--fan" data-open={open}>
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:gooey-tab-bar */
const GOOEY_ICONS = [
  'M8 3.4 12.6 7v6.2H9.6V9.4H6.4v3.8H3.4V7z',
  'M7.2 11a3.4 3.4 0 1 1 0-6.8 3.4 3.4 0 0 1 0 6.8zM10.2 10.2l2.6 2.6',
  'M8 13.4C8 13.4 3 10.1 3 6.7 3 5 4.3 3.7 6 3.7c.8 0 1.5.4 2 1 .5-.6 1.2-1 2-1 1.7 0 3 1.3 3 3 0 3.4-5 6.7-5 6.7z',
  'M7.2 7.6a2.2 2.2 0 1 1 0-4.4 2.2 2.2 0 0 1 0 4.4zM3.4 12c.4-2 1.9-3.2 3.8-3.2s3.4 1.2 3.8 3.2z',
];

export function GooeyTabBar() {
  const [active, setActive] = React.useState(0);
  const [stretched, setStretched] = React.useState(false);
  const cursor = React.useRef(0);
  React.useEffect(() => {
    let settle = 0;
    const timer = window.setInterval(() => {
      cursor.current = (cursor.current + 1) % 4;
      setActive(cursor.current);
      // 参考里球是「移动中被拉长、到位再收回」：先横向撑开，落位后复位
      setStretched(true);
      window.clearTimeout(settle);
      settle = window.setTimeout(() => setStretched(false), 220);
    }, 1100);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(settle);
    };
  }, []);
  // 图标 18px、间距 16px：第 i 个图标中心 = 12 + 9 + 34i，球 30px 所以左沿 = 6 + 34i
  const left = 6 + active * 34;
  return (
    <div className="mo" role="img" aria-label="页签指示器在图标之间粘连滑动">
      <div className="mo--gooey">
        {/* 只留一颗指示球：参考里滑动过程中没有额外拖尾，多一颗会看成脏点 */}
        <div className="mo-goo-layer" aria-hidden>
          <b
            style={{
              left: 0,
              transform: `translateX(${left}px)${stretched ? ' scale(1.5, 0.9)' : ''}`,
            }}
          />
        </div>
        {GOOEY_ICONS.map((path, index) => (
          <svg key={index} viewBox="0 0 16 16" data-on={index === active}>
            <path d={path} />
          </svg>
        ))}
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:blocks-scale */
export function BlocksScale() {
  return (
    <div className="mo" role="img" aria-label="四个方块依次缩放">
      <div className="mo--blocks">
        <i />
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:stretch-toggle */
export function StretchToggle() {
  return (
    <div className="mo" role="img" aria-label="开关滑块拉伸移动">
      <div className="mo--stretch">
        <b />
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:merge-drops */
export function MergeDrops() {
  return (
    <div className="mo" role="img" aria-label="两个水滴相互吸引并融合">
      <div className="mo--merge">
        {/* 融合靠 goo filter（模糊 + alpha 阈值），没有它两个圆只是叠在一起、接口是硬凹角 */}
        <svg className="mo-defs" aria-hidden>
          <defs>
            <filter id="moGooMerge" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur" />
              <feColorMatrix
                in="blur"
                mode="matrix"
                values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7"
              />
            </filter>
          </defs>
        </svg>
        <b />
        <b />
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:paper-plane */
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
/* #endregion */

/* #region moment:detent-dial */
const DIAL_STEPS = 12;
const DIAL_VALUES = [4, 3, 9, 0, 10, 2, 7, 1, 5, 11, 8, 6];

export function DetentDial() {
  const [step, setStep] = React.useState(1);
  React.useEffect(() => {
    const timer = window.setInterval(() => setStep((value) => (value + 1) % DIAL_STEPS), 800);
    return () => window.clearInterval(timer);
  }, []);
  const value = DIAL_VALUES[step];
  return (
    <div className="mo" role="img" aria-label="旋钮逐个刻度吸附并显示数值">
      <div className="mo--dial">
        <div className="mo-dial-ticks">
          {Array.from({ length: DIAL_STEPS }, (_, index) => (
            <i
              key={index}
              data-lit={index === step}
              style={{ transform: `rotate(${index * (360 / DIAL_STEPS)}deg)` }}
            />
          ))}
        </div>
        <div
          className="mo-dial-needle"
          style={{ transform: `rotate(${step * (360 / DIAL_STEPS)}deg)` }}
        />
        <div className="mo-dial-value">{value}</div>
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:domino-row */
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
/* #endregion */

/* #region moment:pebble-rating */
const PEBBLE_ARC = ['1', '2', '2', '2', '1'];

export function PebbleRating() {
  const [count, setCount] = React.useState(3);
  React.useEffect(() => {
    const timer = window.setInterval(() => setCount((value) => (value % 5) + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="五颗卵石依次点亮表示评分">
      <div className="mo--pebble">
        <div className="mo-pebble-row">
          {PEBBLE_ARC.map((offset, index) => (
            <i key={index} data-y={offset} data-on={index < count} />
          ))}
        </div>
        <span className="mo-pebble-count">{count} / 5</span>
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:jelly-pad */
export function JellyPad() {
  return (
    <div className="mo" role="img" aria-label="圆角方块像果冻一样摆动挤压">
      <div className="mo--jelly" />
    </div>
  );
}
/* #endregion */

/* #region moment:swipe-confirm */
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
/* #endregion */

/* #region moment:bookmark */
export function Bookmark() {
  const [on, setOn] = React.useState(false);
  React.useEffect(() => {
    const timer = window.setInterval(() => setOn((value) => !value), 900);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="点击书签由描边变实心并被按下">
      <div className="mo--bookmark" data-on={on}>
        <svg viewBox="0 0 22 26" aria-hidden>
          <path d="M3 2.4h16v20.8L11 18.2 3 23.2z" />
        </svg>
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:depth-stack */
export function DepthStack() {
  return (
    <div className="mo" role="img" aria-label="四张卡片按景深错位移动">
      <div className="mo--depth">
        <i />
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:menu-morph */
export function MenuMorph() {
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    const timer = window.setInterval(() => setOpen((value) => !value), 1100);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="三条线收拢成叉叉">
      <div className="mo--morph" data-open={open}>
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:elastic-string */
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
/* #endregion */

/* #region moment:ripple-pad */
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
/* #endregion */

/* #region moment:worm-dots */
export function WormDots() {
  return (
    <div className="mo" role="img" aria-label="三颗点粘连成一团沿轨道爬行">
      <div className="mo--worm">
        {Array.from({ length: 6 }, (_, index) => (
          <u key={index} />
        ))}
        <div className="mo-worm-layer" aria-hidden>
          {/* 三颗球相切（直径 9、间距 10）已经读作一条连续的白带；
              试过 goo filter，反而把相切处收成「糖葫芦」细腰，比现在更远，所以不用。 */}
          <b />
          <b />
          <b />
        </div>
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:download-ring */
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
/* #endregion */

/* #region moment:leaf-tabs */
const LEAF_LABELS = ['D', 'W', 'M', 'Y'];
// 7 根柱子，切换页签时整体换成另一组高度（参考里最短 14、最高 34）
const LEAF_SERIES = [
  [22, 27, 31, 34, 27, 20, 14],
  [20, 25, 30, 33, 34, 28, 20],
  [16, 22, 27, 32, 34, 30, 24],
  [14, 19, 24, 29, 33, 34, 30],
];

export function LeafTabs() {
  const [active, setActive] = React.useState(1);
  React.useEffect(() => {
    const timer = window.setInterval(() => setActive((value) => (value + 1) % 4), 900);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="页签切换时下方柱状图同步长高">
      <div className="mo--leaf">
        <div className="mo-leaf-bar">
          <span
            className="mo-leaf-pill"
            style={{ transform: `translateX(${active * 32}px)` }}
            aria-hidden
          />
          {LEAF_LABELS.map((label, index) => (
            <span key={label} data-on={index === active}>
              {label}
            </span>
          ))}
        </div>
        <div className="mo-leaf-chart" aria-hidden>
          {LEAF_SERIES[active].map((height, index) => (
            <i key={index} style={{ height }} />
          ))}
        </div>
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:bell-toggle */
export function BellToggle() {
  const [on, setOn] = React.useState(true);
  const [ring, setRing] = React.useState(false);
  React.useEffect(() => {
    let settle = 0;
    const timer = window.setInterval(() => {
      setOn((value) => !value);
      setRing(true);
      window.clearTimeout(settle);
      settle = window.setTimeout(() => setRing(false), 900);
    }, 1600);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(settle);
    };
  }, []);
  return (
    <div className="mo" role="img" aria-label="铃铛被开启时摆动并弹出未读徽标">
      <div className="mo--bell">
        <div className="mo-bell-tile" data-on={on} data-ring={ring}>
          <svg viewBox="0 0 24 24" aria-hidden>
            <path d="M6.4 9.6a5.6 5.6 0 0 1 11.2 0c0 3.4.9 4.9 1.6 5.7H4.8c.7-.8 1.6-2.3 1.6-5.7zM10 18.4a2 2 0 0 0 4 0" />
          </svg>
          <span className="mo-bell-badge" data-on={on}>
            3
          </span>
        </div>
        <span className="mo-bell-label">{on ? 'Notifications on' : 'Notifications off'}</span>
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:ink-switch */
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
/* #endregion */

/* #region moment:rocker-switch */
export function RockerSwitch() {
  return (
    <div className="mo" role="img" aria-label="跷板开关两侧交替压下">
      <div className="mo--rocker">
        <i />
        <i />
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:scrub-wave */
// 逐根量自参考帧：30 根、三个波峰（第 6/18/30 根到顶 50），中间两次落回 6
const WAVE_HEIGHTS = [
  6, 9, 16, 28, 40, 50, 50, 42, 27, 15, 8, 6, 8, 10, 18, 30, 42, 50, 50, 38, 26, 14, 8, 6, 8, 12, 19,
  32, 42, 50,
];

export function ScrubWave() {
  const [head, setHead] = React.useState(0);
  React.useEffect(() => {
    const timer = window.setInterval(
      () => setHead((value) => (value + 1) % (WAVE_HEIGHTS.length + 1)),
      120,
    );
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="播放头扫过波形并逐根点亮">
      <div className="mo--wave">
        <span className="mo-wave-play" aria-hidden>
          <i />
          <i />
        </span>
        <div className="mo-wave-bars" aria-hidden>
          {WAVE_HEIGHTS.map((height, index) => (
            <i key={index} data-played={index <= head} style={{ height }} />
          ))}
        </div>
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:squash-play */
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
/* #endregion */

/* #region moment:rubber-search */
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
/* #endregion */

/* #region moment:odometer */
const ODO_VALUES = [30, 42, 14, 8, 27];
const ODO_DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

export function Odometer() {
  const [index, setIndex] = React.useState(0);
  React.useEffect(() => {
    const timer = window.setInterval(
      () => setIndex((value) => (value + 1) % ODO_VALUES.length),
      900,
    );
    return () => window.clearInterval(timer);
  }, []);
  const value = ODO_VALUES[index];
  // 两位数才拆十位/个位；个位数不留前导 0，否则会读成里程表卡在 08
  const digits = value >= 10 ? [Math.floor(value / 10), value % 10] : [value];
  return (
    <div className="mo" role="img" aria-label="数字像里程表一样竖向滚动">
      <div className="mo--odo">
        <button type="button" aria-hidden tabIndex={-1}>
          −
        </button>
        <span className="mo-odo-value" aria-label={`${value}`}>
          {digits.map((digit, slot) => (
            <span className="mo-odo-col" key={slot}>
              <i style={{ transform: `translateY(${-digit * 28}px)` }}>
                {ODO_DIGITS.map((option) => (
                  <span key={option} style={{ display: 'block', height: 28 }}>
                    {option}
                  </span>
                ))}
              </i>
            </span>
          ))}
        </span>
        <button type="button" aria-hidden tabIndex={-1}>
          +
        </button>
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:tide-progress */
export function TideProgress() {
  const [percent, setPercent] = React.useState(6);
  // clipPath 的 id 必须逐实例唯一：写死 id 时同页出现两个液面会共用第一个裁剪区
  const clipId = `moTide-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  React.useEffect(() => {
    const timer = window.setInterval(() => {
      setPercent((value) => (value >= 96 ? 6 : value + 1.5));
    }, 55);
    return () => window.clearInterval(timer);
  }, []);
  // 水面高度按百分比换算成 y；用二次曲线 + T 连出真正的波峰波谷
  const surface = 104 - (percent / 100) * 104;
  const wavePath = (offset: number) => {
    const y = surface + offset;
    return `M-24 ${y} Q -6 ${y - 9} 8 ${y} T 40 ${y} T 72 ${y} T 104 ${y} T 136 ${y} L 136 106 L -24 106 Z`;
  };
  return (
    <div className="mo" role="img" aria-label="液面上升表示进度百分比">
      <div className="mo--tide">
        <svg className="mo-tide-svg" viewBox="0 0 104 104" aria-hidden>
          <defs>
            <clipPath id={clipId}>
              <circle cx="52" cy="52" r="52" />
            </clipPath>
          </defs>
          <g clipPath={`url(#${clipId})`}>
            <path className="mo-tide-wave mo-tide-wave--back" d={wavePath(-4)} />
            <path className="mo-tide-wave mo-tide-wave--front" d={wavePath(0)} />
          </g>
        </svg>
        {/* 翻转点必须是液面盖过文字（≈50%）的位置：参考 49% 还是白字、58% 已转深色。
            按 30% 翻会让 31~50 这段出现「深字压深底」，几乎看不见。 */}
        <div className="mo-tide-value" style={{ color: percent > 52 ? '#141414' : '#f2f2f2' }}>
          {Math.round(percent)}%
        </div>
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:eclipse-half */
export function EclipseHalf() {
  return (
    <div className="mo" role="img" aria-label="一段弧边旋转边增长">
      <div className="mo--eclipse">
        <svg viewBox="0 0 74 74" aria-hidden>
          <circle cx="37" cy="37" r="32" />
        </svg>
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:magnet-grid */
const MAGNET_COLS = 9;
const MAGNET_ROWS = 8;
const MAGNET_PITCH = 16;

export function MagnetGrid() {
  const refs = React.useRef<Array<HTMLElement | null>>([]);
  React.useEffect(() => {
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const time = (now - start) / 1000;
      const cx = 64 + 34 * Math.sin(time * 0.9);
      const cy = 56 + 26 * Math.sin(time * 1.37 + 0.6);
      refs.current.forEach((element) => {
        if (!element) return;
        const x = Number(element.dataset.x ?? 0);
        const y = Number(element.dataset.y ?? 0);
        const distance = Math.hypot(x - cx, y - cy);
        const pull = Math.max(0, 1 - distance / 42);
        // 参考里点是被「吸」过去的：位置要真的位移，只放大看起来像发光
        const dx = (cx - x) * 0.55 * pull;
        const dy = (cy - y) * 0.55 * pull;
        element.style.transform =
          `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px) scale(${(1 + 1.5 * pull).toFixed(3)})`;
        element.style.opacity = (0.24 + 0.76 * pull).toFixed(3);
      });
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, []);
  return (
    <div className="mo" role="img" aria-label="点阵被移动的吸引点吸过去">
      <div className="mo--magnet">
        {Array.from({ length: MAGNET_COLS * MAGNET_ROWS }, (_, index) => {
          const x = (index % MAGNET_COLS) * MAGNET_PITCH;
          const y = Math.floor(index / MAGNET_COLS) * MAGNET_PITCH;
          return (
            <i
              key={index}
              data-x={x}
              data-y={y}
              ref={(element) => {
                refs.current[index] = element;
              }}
            />
          );
        })}
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:checklist */
const CHECK_ITEMS = ['Gather requirements', 'Sketch wireframes', 'Write the handoff'];

export function Checklist() {
  const [step, setStep] = React.useState(0);
  React.useEffect(() => {
    const timer = window.setInterval(
      () => setStep((value) => (value + 1) % (CHECK_ITEMS.length + 1)),
      900,
    );
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="清单逐条勾选并划线">
      <div className="mo--check">
        {CHECK_ITEMS.map((item, index) => (
          <div className="mo-check-row" key={item} data-done={index < step}>
            <span className="mo-check-box">
              <svg viewBox="0 0 12 12" aria-hidden>
                <path d="M2.4 6.2 4.8 8.6 9.6 3.6" />
              </svg>
            </span>
            <span className="mo-check-label">{item}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:flip-coin */
export function FlipCoin() {
  return (
    <div className="mo" role="img" aria-label="硬币绕横轴翻转并扫过一道高光">
      <div className="mo--coin" aria-hidden />
    </div>
  );
}
/* #endregion */

/* #region moment:radial-menu */
// 参考是「扇形」而不是十字：四颗卫星沿上弧排开（左、左上、右上、右）
const RADIAL_ITEMS = [
  {
    x: -56,
    y: -6,
    d: 'M8 13.2S3.4 10 3.4 6.8A2.9 2.9 0 0 1 8 4.6a2.9 2.9 0 0 1 4.6 2.2c0 3.2-4.6 6.4-4.6 6.4z',
  },
  { x: -24, y: -43, d: 'M5.4 3h5.2v10l-2.6-2-2.6 2z' },
  { x: 24, y: -42, d: 'M4 12.4h8M8 9.6V3.2M5 6.2 8 3.2l3 3' },
  {
    x: 55,
    y: -6,
    d: 'M3 4h10l-1.2 7.4H4.2zM5.6 13a.9.9 0 1 1 0-1.8.9.9 0 0 1 0 1.8zM11 13a.9.9 0 1 1 0-1.8.9.9 0 0 1 0 1.8z',
  },
];

export function RadialMenu() {
  const [open, setOpen] = React.useState(true);
  React.useEffect(() => {
    const timer = window.setInterval(() => setOpen((value) => !value), 1400);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="中心按钮展开成四颗卫星按钮">
      <div className="mo--radial" data-open={open}>
        {RADIAL_ITEMS.map((item, index) => (
          <span
            className="mo-radial-item"
            key={index}
            style={{
              transform: open
                ? `translate(${item.x}px, ${item.y}px) scale(1)`
                : 'translate(0px, 0px) scale(0.4)',
              transitionDelay: open ? `${index * 40}ms` : '0ms',
            }}
          >
            <svg viewBox="0 0 16 16" aria-hidden>
              <path d={item.d} />
            </svg>
          </span>
        ))}
        <span className="mo-radial-center">
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M8 3.4v9.2M3.4 8h9.2" />
          </svg>
        </span>
      </div>
    </div>
  );
}
/* #endregion */

/* #region moment:dot-revolve */
export function DotRevolve() {
  return (
    <div className="mo" role="img" aria-label="亮点沿圆环绕行并拖出尾迹">
      <div className="mo--orbit">
        <b />
      </div>
    </div>
  );
}
/* #endregion */

/** id → 组件。画廊与入库脚本都以这个表为准。 */
export const MOMENT_COMPONENTS: Record<string, () => React.JSX.Element> = {
  'bars-fade': BarsFade,
  'bloom-toggle': BloomToggle,
  'snap-grid': SnapGrid,
  'card-fan': CardFan,
  'gooey-tab-bar': GooeyTabBar,
  'blocks-scale': BlocksScale,
  'stretch-toggle': StretchToggle,
  'merge-drops': MergeDrops,
  'paper-plane': PaperPlane,
  'detent-dial': DetentDial,
  'domino-row': DominoRow,
  'pebble-rating': PebbleRating,
  'jelly-pad': JellyPad,
  'swipe-confirm': SwipeConfirm,
  bookmark: Bookmark,
  'depth-stack': DepthStack,
  'menu-morph': MenuMorph,
  'elastic-string': ElasticString,
  'ripple-pad': RipplePad,
  'worm-dots': WormDots,
  'download-ring': DownloadRing,
  'leaf-tabs': LeafTabs,
  'bell-toggle': BellToggle,
  'ink-switch': InkSwitch,
  'rocker-switch': RockerSwitch,
  'scrub-wave': ScrubWave,
  'squash-play': SquashPlay,
  'rubber-search': RubberSearch,
  odometer: Odometer,
  'tide-progress': TideProgress,
  'eclipse-half': EclipseHalf,
  'magnet-grid': MagnetGrid,
  checklist: Checklist,
  'flip-coin': FlipCoin,
  'radial-menu': RadialMenu,
  'dot-revolve': DotRevolve,
};
