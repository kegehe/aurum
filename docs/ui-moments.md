# UI Moments · 36 个微交互入库说明

素材来源：@guanmo_ai（观默）的「UI 微交互合集 第 4 期」视频（12s / 1080×1350）。
视频本身是一张 6×6 的演示页，36 个交互各自循环播放，页脚标注了 `SVG Spinners / Utkarsh Verma` 与
`Elastic motion reference / @yu540` 两处参考来源。本项目把这 36 条**重做成可运行的资产**，而不是
把视频切帧当图片存起来。

## 为什么要重做成资产包

现有的 `animation` 资产（`aurum.animation.v1`）只能表达**单元素、声明式关键帧**：

- `trigger` 只有 `on-load / on-enter / on-hover / on-focus / on-scroll-enter / continuous`；
- 内容只有 `keyframes + timing + reducedMotion`，写不进状态机、多元素编排、拖拽阈值；
- 导出产物是「一个 `@keyframes` + 一个工具类」，预览夹具是 6 帧并排的定格条。

而视频里的东西是**微交互**：`Swipe Confirm` 要拖到阈值才吸附、`Paper Plane` 要文字擦除 + 图标飞出、
`Radial Menu` 要四颗卫星依次弹出、`Checklist` 要三行逐条联动。用 `animation` 装，只能装下「完成那一下」，
装不下交互本身。

所以落点是库里已经存在的另一条通道：**`format=package` 的组件资产**（真 tsx + css + 预览入口 +
states/parts + 受控渲染 + 导出）。36 条都按 `kind=component` / `subtype=micro-interaction` 入库。

## 文件结构

```text
apps/web/src/moments/
├── meta.json            # 单一数据源：编号 / 英文名 / 中文名 / 分类 / 触发 / 时长 / 缓动 / 工法
├── components.tsx       # 36 个自包含组件，按 `#region moment:<id>` 分块
└── moments.css          # 36 段样式 + base（变量 / reduced-motion 降级），同样按 region 分块
scripts/import-ui-moments.mjs       # 按 region 切分 → 生成资产包 → 写入资产库
```

组件与样式只有一份作者源。`import-ui-moments.mjs` 读 region 标记切出每一条，拼上
`'use client' / import * as React` 头与 preview 入口，生成独立的资产包。

> 曾有一个 `/moments` 微交互图鉴（1:1 复刻视频版式的 6×6 参考板），已移除。36 条资产在
> 资产库 `/library` 里逐条预览即可，不再维护独立的看图页面。

约束（切出去必须仍然能编译）：

- 组件里只能用 `React.*` 与内联 SVG，不引图标库——预览编译器的白名单只有 react / react-dom /
  lucide-react / clsx / cva / tailwind-merge，跨包引用会直接失败；
- 块内不引用块外的类名或常量；
- 不放 `http(s)://`、`fetch`、`eval` 之类的字符串，编译器的 `FORBIDDEN_SOURCE` 会拒绝。

## 怎么跑

```bash
# 只生成资产包到 artifacts/moments-assets，便于检查
node scripts/import-ui-moments.mjs --dry-run

# 写入库（需要 API + 独立渲染服务在跑：pnpm dev:api / pnpm dev:renderer）
node scripts/import-ui-moments.mjs --api http://localhost:3000/api

# 已存在则追加版本（改完组件/样式后同步）
node scripts/import-ui-moments.mjs --api http://localhost:3000/api --force

# 只处理几条
node scripts/import-ui-moments.mjs --api http://localhost:3000/api --only bars-fade,snap-grid
```

提交资产时 API 会走预览编译（esbuild + Tailwind），所以 `DESIGN_RENDERER_URL` 指向的 3002 必须在线，
否则接口直接 503，不会退回本进程编译。

资产库列表里的封面是异步生成的：API 只入队 `PreviewSnapshotJob`，真正截图的是 Worker。
跑 `pnpm dev`（含 Worker）后封面会补齐；只跑 `pnpm dev:api` 时任务会一直停在 pending。

封面取景有个坑：快照画布是 1440×960，而这 36 个组件的尺寸都是 px 写死的（一个约 150px 的胶囊），
1:1 渲染时缩略图里只剩一个小点。因此预览 CSS 里加了 `@media (min-width: 1000px)` 下
`.mo-preview > .mo { transform: scale(2.8) }`——快照视口会放大，详情面板那个 750px 宽的
预览 iframe 不受影响。**改过预览 CSS 后必须重新导入（`--force`）并等 Worker 重跑快照**，
否则列表里还是旧图。

## 36 条清单

| #   | 英文名         | 中文       | 分类 | 触发       | 时长   |
| --- | -------------- | ---------- | ---- | ---------- | ------ |
| 01  | Bars Fade      | 竖条渐隐   | 反馈 | continuous | 1400ms |
| 02  | Bloom Toggle   | 花瓣展开   | 开关 | continuous | 1600ms |
| 03  | Snap Grid      | 磁吸方块   | 手势 | continuous | 900ms  |
| 04  | Card Fan       | 扇面卡牌   | 堆叠 | continuous | 1200ms |
| 05  | Gooey Tab Bar  | 粘连页签   | 导航 | continuous | 800ms  |
| 06  | Blocks Scale   | 方块缩放   | 反馈 | continuous | 1100ms |
| 07  | Stretch Toggle | 拉伸开关   | 开关 | continuous | 700ms  |
| 08  | Merge Drops    | 水滴融合   | 反馈 | continuous | 1500ms |
| 09  | Paper Plane    | 纸飞机发送 | 反馈 | on-press   | 1100ms |
| 10  | Detent Dial    | 段落旋钮   | 手势 | continuous | 600ms  |
| 11  | Domino Row     | 多米诺倒伏 | 反馈 | continuous | 1600ms |
| 12  | Pebble Rating  | 卵石评分   | 反馈 | continuous | 1000ms |
| 13  | Jelly Pad      | 果冻块     | 反馈 | continuous | 1300ms |
| 14  | Swipe Confirm  | 滑动确认   | 手势 | continuous | 1200ms |
| 15  | Bookmark       | 书签收藏   | 反馈 | on-press   | 700ms  |
| 16  | Depth Stack    | 纵深堆叠   | 堆叠 | continuous | 1400ms |
| 17  | Menu Morph     | 汉堡变形   | 导航 | continuous | 600ms  |
| 18  | Elastic String | 弹力线     | 手势 | continuous | 1800ms |
| 19  | Ripple Pad     | 涟漪面板   | 进度 | continuous | 1800ms |
| 20  | Worm Dots      | 蠕虫点点   | 进度 | continuous | 1600ms |
| 21  | Ring Spinner   | 环形加载   | 进度 | continuous | 1400ms |
| 22  | Leaf Tabs      | 叶片页签   | 导航 | continuous | 900ms  |
| 23  | Bell Toggle    | 铃铛开关   | 反馈 | on-press   | 900ms  |
| 24  | Ink Switch     | 墨水开关   | 开关 | continuous | 800ms  |
| 25  | Rocker Switch  | 跷板开关   | 开关 | continuous | 700ms  |
| 26  | Scrub Wave     | 拖动波形   | 手势 | continuous | 1500ms |
| 27  | Squash Play    | 挤压播放   | 反馈 | continuous | 900ms  |
| 28  | Rubber Search  | 橡皮搜索   | 手势 | continuous | 900ms  |
| 29  | Odometer       | 滚轮计数   | 手势 | continuous | 700ms  |
| 30  | Tide Progress  | 潮汐进度   | 进度 | continuous | 2400ms |
| 31  | Eclipse Half   | 月食弧     | 进度 | continuous | 1600ms |
| 32  | Magnet Grid    | 磁吸点阵   | 手势 | continuous | 1800ms |
| 33  | Checklist      | 清单勾选   | 反馈 | continuous | 1800ms |
| 34  | Flip Coin      | 硬币翻转   | 反馈 | continuous | 1600ms |
| 35  | Radial Menu    | 环形菜单   | 导航 | continuous | 800ms  |
| 36  | Dot Revolve    | 绕环光点   | 进度 | continuous | 1400ms |

`trigger` 里大量写 `continuous` 是**参考板的循环演示**；真实使用时按交互改写成 `on-press` /
`on-hover`（组件内的 `setInterval` 就是演示驱动，换成事件处理即可）。

`时长` 指**一次反馈的可感知长度**，不是 CSS 的循环周期，两者不必相等（例如 09 纸飞机飞行段约
1.1s，完整循环 2.2s；30 液面从 6% 涨到 96% 约 3.3s，只有横向漂移是 4.4s 一轮）。改动画后要
同步 `meta.json` 的 `duration`——它会被写进资产 manifest 的 `motion.duration`。

## 逐格核对（怎么确认「和视频一致」）

肉眼看缩略图不够，这套流程是可复现的：

1. **视频侧**：`ffmpeg -vf fps=10` 把 12s 的 mp4 拆成 120 帧；网格坐标用灰度剖面量出来
   （行 `[106,293] [304,493] [503,690] [701,888] [898,1087] [1098,1285]`，
   列起点 28、间距约 172、卡片 162×188）。
2. **实现侧**：Playwright 用 1080 视口打开参考板页面，从 DOM 取每张卡片的
   `data-moment-id` 边界（正好也是 162×188），再连续截 36 帧（约 7fps）。
   （该参考板路由 `/moments` 已移除；此流程仅作为当时的核对记录，后续如需复核请在资产库预览或
   临时页面里复现。）
3. **对齐**：每格把「视频任一帧 × 我们任一帧」两两算灰度缩略图 MAE，取最小值——
   动画相位不同也能比，只比形态。排在前面的就是真有差异的格子。
4. **看图**：把对齐后的 V/A 两帧拼成一张图逐格确认。产物在
   `artifacts/ui-moments/reference-vs-aurum-36.png`。

第一轮排出来的差异（已按参考改掉；下表是当时的记录，**后续按像素测量又重写过若干项，最终数值以
`components.tsx` / `moments.css` 为准**）：

| 格          | 原来的问题               | 改法                                           |
| ----------- | ------------------------ | ---------------------------------------------- |
| 02 花瓣     | 六瓣张开成一朵花         | 瓣 30×26、半径 22 互相咬住，暗核 36 盖住瓣缝   |
| 03 磁吸方块 | 格子 30px 太小、没有底板 | 46×30 扁格 + `#171717` 圆角底板                |
| 04 扇面卡牌 | 卡面空白                 | 补图块 + 三行占位文字                          |
| 06 方块缩放 | 靠压暗做节奏（灰块）     | 只做缩放，四块恒为白                           |
| 08 水滴融合 | 上下大小反了             | 上小滴 34、下大滴 52                           |
| 11 多米诺   | 10 根细条同时转          | 7 根 11×48、逐个延迟 0.16s，向左倒             |
| 14 滑动确认 | 轨道被白色填满、没有提示 | 轨道整体提亮表达进度 + 右端 3 个 `>>>`         |
| 17 汉堡变形 | 底板太暗太小             | 78×76、`#3a3a3a`，线 44×3                      |
| 18 弹力线   | 太细太平                 | 三阶贝塞尔 + 描边 4 + 端点 r5                  |
| 19 涟漪     | 3 圈小环困在底板里       | 5 圈、用宽高动画（描边不放大）到 132           |
| 21 环形     | 误读成「下载按钮」       | 参考就是 spinner：深色圆钮 + 呼吸弧            |
| 22 页签图表 | 激活块是胶囊、柱子等高   | 近方块 24×20、6 根柱中间最高、标签 Q/W/M/Y     |
| 23 铃铛     | 开启态只是稍亮的深灰     | 近白底板 + 深色铃铛 + 深色徽标                 |
| 25 跷板     | 两块一样亮、无厚度       | 外壳 + `rotateY` 透视 + 明暗互换，记号跟着换色 |
| 30 液面     | 一条直边                 | SVG 波形路径（`Q…T`）+ 灰色次级浪              |
| 31 日食弧   | 只有一小段细弧           | 描边 5、弧长 30→112                            |
| 32 磁吸点阵 | 只放大不位移             | 真的往吸引点位移 + 9×8 网格                    |
| 35 环形菜单 | 关闭态还能看到卫星       | 关闭态收拢到中心（不透明度 0）                 |

## 第二轮：像素测量重写 + 代码审查修正

第一轮之后又用「灰度剖面 / 连通域」把尺寸量到 px，并做了一轮代码审查。这一轮的结论：

### 量出来的替换值（覆盖上表里的旧值）

| 格  | 项       | 最终值                                                              |
| --- | -------- | ------------------------------------------------------------------- |
| 01  | 竖条     | 21×49、间距 6、圆角 4                                               |
| 03  | 吸附格   | 格 35×34、gap 5、底板 `inset -5` 圆角 19；方块步长 40/39            |
| 05  | 页签胶囊 | 144×43、球 30、图标 18；切页签时球 `scale(1.5, 0.9)` 拉长后再收回   |
| 06  | 方块     | 35×35、gap 6、圆角 5，四块恒亮只做缩放                              |
| 11  | 多米诺   | 7 根 7×44、gap 7、向右倒 48°、逐根延迟 160ms                        |
| 13  | 果冻块   | 64×64、落地 `scale(1.1, 0.72)`、底厚 4px、位移 −33→+34              |
| 16  | 纵深     | 4 张 74×52，亮度 `#be→#3a` 递减、各转 3~5°                          |
| 22  | 页签图表 | 4 个标签 D/W/M/Y、pill 34×28、7 根 10px 柱（高 14~34）              |
| 26  | 波形     | 30 根 2.5px 柱、三波峰（第 6/18/30 根到 50）                        |
| 29  | 里程表   | 胶囊高 46、按钮 36、数字 26px（数字窗 28 高、逐位滚动 28 的整数倍） |
| 33  | 清单     | 行宽 134、间距 4、字号 10、`white-space: nowrap`                    |

### 审查修掉的问题

| 问题                       | 说明                                                                                                       | 处理                                                                                                                                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 无效 filter 引用           | `.mo--merge` / `.mo-worm-layer` / `.mo-goo-layer` 引用了从未定义的 `#moGooey(Soft)`，等于 goo 融合从未生效 | 08 补了真正的 `feGaussianBlur + feColorMatrix` goo filter（融合颈部因此变平滑）；05/20 删掉引用——05 的球不溢出胶囊、goo 无意义，20 加了 filter 反而把相切处收成「糖葫芦」细腰，比不加更远 |
| 插入 `<defs>` 打断了选择器 | 加 `<svg>` 后 `b:nth-child(1)` 不再命中，两个水滴直接消失                                                  | 改 `b:nth-of-type(n)`                                                                                                                                                                     |
| 硬编码 SVG id              | 30 号 `clipPath` 写死 `moTideClip`，同页两个液面会共用第一个裁剪区                                         | 改 `React.useId()`（去掉非 ASCII 字符）                                                                                                                                                   |
| 计时器泄漏                 | 23 号在 `setInterval` 里开 `setTimeout`，卸载时只清了前者                                                  | 连 `setTimeout` 一起清                                                                                                                                                                    |
| 一位数贴左                 | 29 号数字容器缺 `justify-content`，值从 30 跳到 8 时数字会贴到左边按钮                                     | 加 `justify-content: center`                                                                                                                                                              |
| 无效过渡                   | 26 号的 `transition: height` 从未被触发（柱高是静态的）                                                    | 只保留 `background`                                                                                                                                                                       |
| 三角偏右                   | 27 号播放三角的 `margin-left` 按 bbox 取值，视觉重心偏右                                                   | −9px → −13px                                                                                                                                                                              |
| 断词                       | 导入脚本把 `technique` 硬切 24 字做 `whenToUse`，句子会断在词中间                                          | 按 `；/。` 取首句，超 42 字才加省略号                                                                                                                                                     |
| 静默兜底                   | 脚本 `--api` 后面漏写地址时会退回默认 `localhost:3000`                                                     | 直接报错                                                                                                                                                                                  |
| 反向校验缺失               | 源文件里多出的 region 会被静默丢弃                                                                         | 脚本启动时比对 `meta.json`，多出即报错                                                                                                                                                    |

### 入口

36 条资产都在资产库 `/library` 里，按「微交互 / 动效」标签筛选即可逐条预览。
（原先的 `/moments` 图鉴页已移除。）

### 第三轮：可见性与元数据

| 问题                   | 说明                                                                                                                                              | 处理                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 液面数字压深底         | 30 号的文字颜色按 `percent > 30` 翻转，而液面盖过文字在 50% 左右；31%~50% 这段是「深字压深底」，几乎看不见（参考实测 49% 仍是白字、58% 已转深色） | 翻转点改到 52%                                                |
| `--api` 吃掉下一个开关 | `--api --force` 时 `readFlag` 把 `--force` 当成地址，请求发到 `--force/design/assets`                                                             | `readFlag` 跳过以 `--` 开头的值，随后由「缺地址」分支直接报错 |
| `>>>` 提示不淡出       | `moSwipeHint` 只有 0%/100% 两帧，等于没动画，注释却写着「滑块走过会淡出」                                                                         | 补 48%~86% 的淡出与 96% 的复位                                |
| 死规则                 | `.mo--ink[data-on='false']` 依赖一个组件从不输出的属性，永远不会命中                                                                              | 删除；墨水的明暗完全由 keyframes 驱动                         |
| 文档时长过期           | 11/13/16/27 四行的时长与 `meta.json` 不一致（一处 1800、一处 1600），会误导后续维护                                                               | 以 `meta.json` 为准逐行校正，并补「时长 ≠ 循环周期」的说明    |

## 已知差距

- **`animation` 资产仍然装不下微交互**。如果以后要让「微交互」成为一等公民（可被 AI 组合、
  可被发布门禁校验），需要新增 `interaction` 类型：状态机（idle → pressing → loading → done）、
  多元素编排、指针拖拽阈值、`reducedMotion` 的静止形态。当前用 package 组件绕过。
- **封面依赖 Worker**：见上文。当前 36 张封面已全部生成（`coverStatus: succeeded`），
  但换机器/清库后要重新跑一遍 Worker 才会补齐。
- **预览外壳的 `body` 是 `display:grid; place-items:center` + 浅色底**（`packages/design-preview`
  的 shell 里写死，追加在资产 CSS 之后）。所以资产预览的画布用 `position: fixed; inset: 0`
  铺满视口，否则会被 grid 收缩成「内容宽度」并在封面里留出两条白边。
- **新版本只换文件，不改元数据**：`POST /assets/<slug>/versions` 只写文件，`name` /
  `description` / `tags` 停在首次创建时。曾把 21 号从「下载环」改成「环形加载」，
  重导入 4 次都没生效——真要改名只能删了重建，或者直接改 `design_documents`
  （注意 `@Delete` 是软删，`status` 会变 `archived`，建新资产还会 409 撞 slug）。
- **`prefers-reduced-motion` 只覆盖 CSS 动画**。base region 把 `animation-duration` 压到 1ms，
  但 03/05/10 等靠 `setInterval` 改 state、32 靠 `requestAnimationFrame`、18 靠 SMIL `<animate>`，
  这三类都不吃媒体查询，降级时仍会动。要真正降级，得在组件里读取
  `window.matchMedia('(prefers-reduced-motion: reduce)')` 并停掉计时器。
- **36 组动画在画廊里同时跑**：每格一个 `setInterval`（多数 900~1600ms）+ 32 号的 rAF，
  首屏能接受，但长时间开着会持续占用主线程。要优化就上 `IntersectionObserver`，
  离屏暂停。
- **仍有 2 处尺寸残留差异**（不影响识别，未改）：10 号圆环比参考大约 15%
  （92px vs 折算 78px，刻度半径 55 vs 48）；27 号按钮偏扁（84×70，参考折算约 92×95）。
  这两处改动会牵动刻度半径、指针长度、三角/竖条尺寸，风险高于收益，记录在此。
- **`index.ts` 里有几个导出暂时没有消费方**：`MOMENT_BY_ID`、`MOMENT_PALETTE`、
  `MOMENT_SOURCE`、`MOMENT_CATEGORY_LABELS` 是给后续「按分类筛选的资产库页面」预留的，
  删掉不影响运行。
