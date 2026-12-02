# Design Document

## Overview

Ghoul Hospital 是放在 `apps/ghoul-hospital/` 下的静态网页小游戏，只读 `packages/body-atlas-assets/` 的构建产物。本设计的目标是让一个人在约 1.5 天内把"接单 → 到达 → 开刀换件 → 缝合 → 通电 → 评价 → 回到工单板"这条主循环跑通，并让核心规则可以在 Node 里做性质测试。

设计按两层拆分：

1. **纯逻辑层 `src/logic/`**：不碰 DOM，只依赖 `config.js` 和彼此。随机数、阶段状态机、工单选取、条款与评价、物理、坐标变换、拉链、备用尸体分配、超自然属性、Loose_Part 淘汰、标本罐、金币与 Ecto 都在这里。`session.js` 把它们组合成一个"会话状态 + 命令"模型，UI 只调用命令、读取状态。
2. **薄 UI 层 `src/ui/`**：资产加载、舞台缩放、SVG 场景构建、部件节点同步、HTML 面板与浮层、输入、特效、音效。UI 层每帧读取会话状态并同步 DOM，不保存规则相关的状态。

视觉投入集中在三处：天花板上的 3 具缝合人偶（Hanging_Body）、手术台上的 Patient_Body（皮肤着色、拉链开口、4 片皮瓣、空腔）、左右两侧面板。Job_Board、Evaluation_Screen 和失败卡片都是简单的 HTML 文字卡片浮层。

### 关键设计决策

| 决策 | 选择 | 理由 |
|---|---|---|
| 是否复用 `createBodyAtlas` | 不复用，只复用资产数据格式和 `styles.css` 里的骨骼/墨线配色值 | SDK 自带独立 `<svg>`、缩放拖拽和部位事件，而游戏需要把病人身体作为一个旋转后的 `<g>` 嵌进同一个场景，并对皮肤做拉链裁剪、对肉层做半侧皮瓣。直接读 JSON 自己绘制的代码量更小。可选需求 27 才引入 `morph-engine.js`。 |
| 场景技术 | 一个 1600×900 的舞台 `div`，内含世界层 `<svg>`、HTML 面板、覆盖层 `<svg>`、HTML 浮层，整体用 CSS `transform: scale(k)` 等比缩放 | SVG 适合部件和滤镜；HTML 适合按钮、列表和文字卡片。同一套逻辑坐标让指针换算只需要除以 `k`。 |
| 病人朝向 | Body_Transform 旋转 −90°（头朝左平躺），缩放 0.72 | 竖向 560×920 的身体平躺后约 662×403，正好放在 1200 宽的游戏区中下部，上方留给悬挂尸体。 |
| 共享 defs | 不加载 `shared/defs.svg`，在游戏自己的 `<defs>` 中定义同名 `#organ-shadow` 滤镜 | 需求 1.3 只允许请求 manifest 加 5 个图层文件；脏腑 `svg` 片段只引用 `url(#organ-shadow)`（已核对两性 24 个脏腑）。 |
| 部件多实例 | 插入脏腑 `svg` 前去掉片段里的全部 `id="…"` 属性 | 同一部件 ID 可同时存在多个 Part_Instance（需求 14.11），重复 DOM id 会导致滤镜/选择器冲突。 |
| PBT 工具 | 手写 `test/pbt.mjs`（`forAll` + 生成器 + 失败种子打印），不引入 fast-check | 需求 25.2 与 tech steering 要求零 npm 依赖。这是对"优先使用现成 PBT 库"惯例的有意偏离。 |
| 随机数 | mulberry32 PRNG + murmur3 `fmix32` 混合 + FNV-1a 字符串哈希 | 全部为几行纯整数运算，可在浏览器和 Node 中逐位一致；`fmix32` 是 32 位双射，可证明 Batch_Seed 对 Batch_Index 单射（需求 10.7）。 |
| 物理 | 圆形碰撞体、固定步长、按 `spawnSeq` 顺序的单线程迭代、休眠部件视为静态障碍 | 60 个部件 O(n²) 每步 1770 对，开销可忽略；静态化休眠部件让堆叠自下而上收敛，配合晚期阻尼满足 900 步收敛（需求 13.8）。 |

### 调研要点

- **node:test 的路径参数**：Node 21 起 `--test` 才支持 glob 参数，18/20 把参数当字面路径（[dev.to 说明](https://dev.to/wiktormalyska/node-test-only-learned-about-globs-in-node-21-252k)，[Node 测试运行器文档](https://nodejs.org/api/test.html)）。因此测试命令写成 `node --test apps/ghoul-hospital/test/*.test.mjs`：bash 下由 shell 展开，Node ≥ 21 下由 Node 自己展开。本机为 Node 24。
- **Web Audio 自动播放策略**：浏览器要求 AudioContext 在用户手势中创建或 `resume()`，建议全局复用一个 AudioContext（[MDN Autoplay guide](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay)，[MDN AudioContext](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext)）。对应需求 24.3：在第一次点击 "Accept" 的处理函数里创建/恢复。
- **现有资产结构**（直接读取 `packages/body-atlas-assets/` 核对）：
  - `skeleton.json`：两性各 18 块骨骼，字段 `id, fillD, inkD, cx, cy`，路径只含绝对 `M/L/Z` 命令，坐标已在 Body_Space 中；无 `transform` 字段，目标角度为 0°。
  - `organs.json`：两性各 12 个脏腑，字段 `id, genderScope, vbW, vbH, align{x,y,sx,sy,r}, transform, cx, cy, svg`。已核对 `cx = align.x + vbW·sx/2`、`cy = align.y + vbH·sy/2`，即 `(cx, cy)` 是旋转中心。当前全部 `align.r = 0`。男性独有 `yinnang, yinjing`，女性独有 `yindao, zigong`。
  - `flesh.json`：23 组肌群，字段 `id, region, defaultFill, d, cx, cy`。每条 `d` 同时包含左右两侧子路径（`cx ≈ 280`），因此半侧皮瓣需要用 `x < 280` / `x > 280` 的半平面 clipPath 拆开，做法与 SDK `_mountFleshLayer` 的 `ba-half-L/R` 一致。
  - `skin.json`：17 个分区 `id, d, cx, cy` 加 `seams`；`chest`、`abdomen`、`pelvis_zone` 三个分区合起来覆盖躯干，用作空腔形状。
  - `base.json`：`outerD`（全身轮廓，`M/C/Z`）、`limbD`、`torsoD`（线稿）。`outerD` 拍平成多边形后用于"是否在 Patient_Body 轮廓内"的判定。
  - `scripts/dev-server.mjs` 以仓库根目录提供静态文件，本地访问 `http://127.0.0.1:5173/apps/ghoul-hospital/` 即可，与 Static_Host 行为一致。

## Architecture

### 目录结构

```
apps/ghoul-hospital/
  index.html              舞台骨架、面板 DOM、浮层容器；<script type="module" src="./src/main.js">
  style.css               舞台缩放、面板、卡片、光标、动画、prefers-reduced-motion 分支
  README.md               玩法说明 + muscle_mapper (MIT) 署名，链接 ../../THIRD_PARTY_NOTICES.md
  data/
    jobs.json             Job_Catalog（≥ 30 条）
    reviews.json          Review_Templates（Stars 0..5 各 ≥ 2 条）
    part-names.json       部件英文显示名（两性全部骨骼 + 脏腑 ID）
  src/
    main.js               入口：加载 → 创建会话 → 构建场景 → 启动主循环
    config.js             全部可调常量（尺寸、价格、速率、物理参数、权重、怪物样式表）
    logic/                ★ 纯逻辑，零 DOM，可在 Node 中 import
      rng.js              mix32 / hashString / deriveSeed / batchSeedOf / mulberry32
      geometry.js         路径拍平、点在多边形内、线段相交、包围盒
      transform.js        Body_Transform：点与角度的正逆变换
      parts.js            由图层 JSON 构建 PartDef 表（Target_Pose、局部包围盒、碰撞半径）
      phase.js            Game_Phase 转换表 + transition()
      jobs.js             Job_Board 选取、Job_Catalog 校验函数
      text.js             全部英文文案格式化（条款描述、名牌、提示、标本罐行、评语）
      evaluator.js        条款判定、Part_Score、满意度、星级、报酬
      physics.js          Physics_Engine：step()、stepsForFrame()
      zipper.js           Zipper_Progress 投影与钳制、拉链开口路径
      spares.js           Part_Distribution、Attribute 抽取、Cracked 缺口、掉落初速度、Hoist 补间
      loose-cap.js        Loose_Part_Cap 淘汰选择
      jars.js             Specimen_Jars 存入/取出/容量
      economy.js          Coin_Ledger、Ecto 流失、Ecto_Meter 显示值、投掷速度
      session.js          会话状态 + 命令（组合以上模块），返回 UI 副作用事件列表
    ui/
      loader.js           Asset_Loader（fetch 相对 URL）
      stage.js            舞台缩放 fitStage()、client → Scene 坐标换算
      scene-svg.js        世界层 SVG：<defs>、背景、天花板、吊尸、手术台、Ecto_Meter、名牌
      patient-view.js     Patient_Body：底色、静态肉层、空腔、皮瓣、皮肤开口、拉链、缝线、盖布
      parts-view.js       Part_Instance 节点池：创建、换层、transform 同步、属性外观
      panels.js           Left_Panel / Right_Panel（HTML）
      overlays.js         Job_Board、Evaluation_Screen、失败卡片、错误提示、阶段提示、toast、tooltip
      fx.js               刀痕、到达烟雾、通电闪白与闪电、消散、淘汰淡出
      input.js            指针 / 滚轮 / 键盘 → session 命令
      audio.js            Sound_Engine（Web Audio 合成）
  test/
    pbt.mjs               手写性质测试工具
    *.test.mjs            单元测试与性质测试
```

### 模块依赖

```mermaid
graph TD
  subgraph UI["src/ui (DOM)"]
    main[main.js]
    loader[loader.js]
    stage[stage.js]
    scene[scene-svg.js]
    pview[patient-view.js]
    partsv[parts-view.js]
    panels[panels.js]
    overlays[overlays.js]
    fx[fx.js]
    input[input.js]
    audio[audio.js]
  end
  subgraph LOGIC["src/logic (pure)"]
    session[session.js]
    phase[phase.js]
    jobs[jobs.js]
    text[text.js]
    evaluator[evaluator.js]
    physics[physics.js]
    transform[transform.js]
    zipper[zipper.js]
    spares[spares.js]
    cap[loose-cap.js]
    jars[jars.js]
    economy[economy.js]
    parts[parts.js]
    geometry[geometry.js]
    rng[rng.js]
  end
  config[config.js]

  main --> loader --> parts
  main --> session
  main --> scene & pview & partsv & panels & overlays & fx & input & audio & stage
  input --> session
  input --> stage
  session --> phase & jobs & evaluator & physics & transform & zipper & spares & cap & jars & economy & text
  jobs --> rng
  spares --> rng
  evaluator --> geometry
  parts --> geometry
  session --> geometry
  overlays --> text
  LOGIC --> config
  UI --> config
```

规则：`src/logic/` 内任何文件不得引用 `document`、`window`、`fetch`、`performance` 或 `Math.random`。会话需要的时间只通过 `tick(dt)` 传入，随机量只来自 `rng.js`。

### 舞台与图层

舞台是一个 1600×900 CSS 像素的绝对定位容器 `#stage`，`fitStage(vw, vh)` 计算 `k = min(vw/1600, vh/900)` 并居中留黑边（需求 2.5、2.6：1280×720 时 `k = 0.8` 正好铺满）。

| z | 元素 | 内容 | 指针 |
|---|---|---|---|
| 1 | `svg#world`（viewBox `0 0 1600 900`） | 背景墙、天花板与钩子、Batch 组（3 具 Hanging_Body）、手术台、Patient_Body 组、Loose_Part 层、Ecto_Meter、Patient_Label | 部件、拉链拉头、皮瓣、吊尸可接收事件 |
| 2 | `div.panel-left` / `div.panel-right`（HTML） | Supplies：Hoist_Lever、Coin_Counter、Specimen_Jars；Tools：Hand、Knife、Throw the Switch、Mute | 按钮与标本罐行 |
| 3 | `svg#overlay`（同 viewBox，`pointer-events: none`） | Held_Part、刀痕、闪电、悬停提示 | 无 |
| 4 | `div.hint`、`div.toast`、`div.flash` | 阶段提示、短暂提示、通电闪白 | 无 |
| 5 | `div.modal` | Job_Board、Evaluation_Screen、失败卡片、加载错误 | 卡片按钮 |

场景布局常量（Scene 单位，写在 `config.js`）：

- Left_Panel `x ∈ [0, 200]`，Right_Panel `x ∈ [1400, 1600]`。
- Scene_Bounds：`left = 200, right = 1400, top = 0, bottom = 880`（地面带 `y ∈ [880, 900]`）。
- 3 具 Hanging_Body 的挂点 `x = 500, 800, 1100`，钩子在 `y = 0`，躯干命中矩形为以 `(x, 210)` 为中心的 110×150 矩形。
- Body_Transform：`rot = −90°`，`s = 0.72`，把 Body_Space 中心 `(280, 460)` 映射到 Scene `(800, 610)`，即 `tx = 800 − 460·s = 468.8`，`ty = 610 + 280·s = 811.6`。病人占据约 `x ∈ [469, 1131]`、`y ∈ [408, 812]`。
- 手术台面板 `x ∈ [440, 1160]`，`y ∈ [395, 830]`，桌腿落在地面带。
- Ecto_Meter：`x = 1330`，`y ∈ [450, 800]` 的竖条。Patient_Label：`(800, 378)`。阶段提示条：顶部居中 `y = 18`。
- Specimen_Jars 区域：Left_Panel 内 `x ∈ [12, 188]`、`y ∈ [330, 870]`；取出点 `(240, 300)`。

Loose_Part 不与手术台或病人碰撞，只与 Scene_Bounds 和彼此碰撞。部件会落到地面上，手术台只是背景。

### 主循环

```mermaid
sequenceDiagram
  participant RAF as requestAnimationFrame
  participant Main as main.js
  participant Phys as physics.stepsForFrame
  participant S as session
  participant View as ui views

  RAF->>Main: frame(now)
  Main->>Main: frameDt = min(now - last, 0.25 s)
  Main->>Phys: stepsForFrame(acc, frameDt)
  Phys-->>Main: { steps ≤ 5, acc' }
  loop steps 次
    Main->>S: tick(FIXED_STEP)
    S-->>Main: effects[]（sound / toast / spawn / evict / phase）
  end
  Main->>View: 播放 effects（音效、特效、浮层切换）
  Main->>View: sync(session)（只更新脏节点的 transform / class）
```

`tick(dt)` 内依次执行：阶段计时器（arriving、activating、fading、Hoist_Animation）、Ecto 流失、Physics_Engine 一步、淘汰淡出计时。所有时长都以固定步累计，使会话在 Node 里可完全复现。

### 游戏阶段状态机

```mermaid
stateDiagram-v2
  [*] --> loading
  loading --> board: LOADED
  loading --> error: LOAD_FAILED
  board --> arriving: ACCEPT(jobId)
  arriving --> operating: ARRIVAL_DONE
  operating --> sewn: ZIP_CLOSED
  sewn --> operating: ZIP_OPENED
  sewn --> activating: SWITCH
  activating --> evaluation: ACTIVATION_DONE
  operating --> fading: ECTO_EMPTY
  evaluation --> board: BACK
  fading --> board: BACK
```

`loading` 和 `error` 是加载期的内部阶段，不属于需求里的 Game_Phase。`phase.js` 只负责"(phase, event) → phase'"，表中没有的组合原样返回当前阶段（需求 3.10）。进入阶段时的副作用（发金币、生成病人部件、扣罚金等）由 `session.js` 在转换成功后执行：

| 进入阶段 | session 副作用 |
|---|---|
| `board` | 移除全部 Placed_Part；清空当前 Job；Held_Part 转 Loose_Part；用 Board_Index 选 Board_Size 张卡片，然后 Board_Index + 1 |
| `arriving` | 分配 Job_Run_Id；设置 Monster_Type 外观与名牌；`zipper = 0`、皮瓣全合、`ecto = Ecto_Max`；为 Body_Part_Set 每个 ID 生成一个 Common、Origin `patient:<runId>`、位姿 = Target_Pose 的 Placed_Part；启动 1.0 s 计时；发出 `sound:arrival` |
| `operating` | 无 |
| `sewn` | Held_Part 保持（`sewn` 不在需求 3.13 的锁定列表中） |
| `activating` | 记录 Final_Body 与 Ecto_Level；Held_Part 转 Loose_Part；启动 1.6 s 计时；发出 `sound:zap` |
| `evaluation` | 调用 Evaluator；记 `payout`、`tip` 两条金币事件 |
| `fading` | Payout、Tip 置 0；记 `penalty` 金币事件；Held_Part 转 Loose_Part；启动 1.2 s 消散计时，结束后显示失败卡片 |

阶段转换事件来源：`ACCEPT` 来自卡片按钮；`ARRIVAL_DONE`、`ACTIVATION_DONE` 来自计时器；`ZIP_CLOSED` 在 `operating` 中 Zipper_Progress 由 > 0 变为 0 时由 `setZipper` 发出；`ZIP_OPENED` 在 `sewn` 中 Zipper_Progress 变为 > 0 时发出；`ECTO_EMPTY` 在 `operating` 中 Ecto_Level 降到 0 时发出；`SWITCH` 来自电闸；`BACK` 来自卡片按钮。

需求 3.13 的操作锁由 `session.canInteract(op)` 统一判断：Game_Phase 属于 `{board, arriving, activating, evaluation, fading}` 时，拉链、皮瓣、部件、吊尸（Slash 与 Hoist）、标本罐命令全部直接返回、不改变状态。工具切换和 Mute 不受锁。Hoist_Lever 另有 `phase === 'operating' && !hoist.active` 的条件（需求 11.1、11.2）。

## Components and Interfaces

以下签名用 JSDoc 风格描述；所有纯逻辑函数不修改入参（返回新对象），`session.js` 内部为了性能允许原地修改自己持有的状态。

### logic/rng.js

```js
export function mix32(x)                       // murmur3 fmix32，32 位双射
export function hashString(str)                // FNV-1a 32 位
export function deriveSeed(seed, ...keys)      // keys 为 number | string，逐个折叠：h = mix32(h ^ k')
export function batchSeedOf(sessionSeed, batchIndex)
  // = mix32((sessionSeed + Math.imul(batchIndex, 0x9E3779B9)) >>> 0)
  // 0x9E3779B9 为奇数 → 乘法在 mod 2^32 下单射；加常数单射；mix32 双射 ⇒ 对 batchIndex ∈ [0, 2^32) 单射
export function mulberry32(seed)               // → () => number ∈ [0, 1)
export function rngInt(rand, lo, hi)           // 闭区间整数
export function shuffledPrefix(rand, items, k) // 部分 Fisher–Yates，返回前 k 个，不修改 items
```

### logic/geometry.js

```js
export function flattenPath(d, segmentsPerCurve = 8)  // 支持绝对 M L C Z；遇到其他命令抛错 → [{x,y}...]
export function pointInPolygon(pt, poly)               // 射线法
export function polylineBBox(points)                   // {minX,minY,maxX,maxY}
export function segmentIntersectsRect(a, b, rect)      // 线段与轴对齐矩形（含端点在内部）
export function polylineLength(points)
```

### logic/transform.js

```js
/** @typedef {{tx:number, ty:number, s:number, rot:number}} BodyTransform  rot 为度 */
export function bodyToScene(T, p)          // R(rot)·(s·p) + t
export function sceneToBody(T, q)          // R(−rot)·(q − t) / s
export function bodyAngleToScene(T, a)     // normDeg(a + rot)
export function sceneAngleToBody(T, a)     // normDeg(a − rot)
export function normDeg(a)                 // → [0, 360)
```

### logic/parts.js

```js
/**
 * 由某性别的 skeleton / organs 图层 JSON 生成 PartDef 表。
 * 骨骼：target = {x: cx, y: cy, angle: 0}；局部包围盒 = fillD 拍平后的包围盒减去 (cx, cy)。
 * 脏腑：target = {x: cx, y: cy, angle: align.r}；局部包围盒 = [−vbW·sx/2, vbW·sx/2] × [−vbH·sy/2, vbH·sy/2]；
 *       svg 片段去掉 id 属性后缓存。
 * radiusBody = clamp(sqrt(w·h)/2, 8, 85)（Body_Space 单位；乘 Body_Transform.s 得 Scene 半径）。
 */
export function buildPartTable(skeletonJson, organsJson) // → { order: string[], defs: Record<string, PartDef> }
export function sharedPartIds(tableMale, tableFemale)    // Shared_Part_Set
```

`order` 是骨骼 `partOrder` 后接脏腑 `zOrder`，所有需要"规范顺序"的地方（分配洗牌、平均分、遍历）都用它。

### logic/phase.js

```js
export const PHASES = ['loading','error','board','arriving','operating','sewn','activating','evaluation','fading']
export const TRANSITIONS = { loading: {LOADED:'board', LOAD_FAILED:'error'}, board: {ACCEPT:'arriving'}, ... }
export function transition(phase, eventType)   // 表中无此组合 → 返回 phase
export const LOCKED_PHASES = new Set(['board','arriving','activating','evaluation','fading'])
```

### logic/jobs.js

```js
export function selectBoard(catalog, sessionSeed, boardIndex, boardSize = 3)
  // rand = mulberry32(deriveSeed(sessionSeed, 'board', boardIndex))
  // 先按 id 排序得到规范顺序，再 shuffledPrefix(rand, sorted, boardSize)
export function validateCatalog(catalog, sharedPartSet) // → string[] 错误列表（空表示通过），供 jobs 校验测试使用
```

`validateCatalog` 覆盖需求 4.1–4.9 中可机器检查的条目：条数、字段、`id` 唯一、`reward` 范围、条款数、模板类型、partId ∈ Shared_Part_Set、tier 合法、`require.tiers` 非空、`keep`/`replace` 同 partId 冲突、`forbid(Common)`、`forbid(t)` 与 `require(p, [t])` 冲突、四种模板与六种怪物的覆盖次数、`request.length ≤ 140`、`patientName`/`request` 为非空 ASCII 可打印文本。

### logic/text.js

```js
export function monsterName(type)                  // 'vampire' → 'Vampire'
export function describeClause(clause, names)      // 需求 4.11 的四种格式
export function patientLabel(job)                  // "<patientName> (<Monster Type>)"
export function partLabel(inst, names, isOriginal) // "<Part Name> — <Attribute>" + " (original)"
export function jarRow(inst, names)                // "<Part Name> — <Attribute>"
export function hintFor(view)                      // 需求 3.11/3.12 → string[]（1 或 2 行）
export function pickReview(templates, stars, sessionSeed, jobRunId, patientName)
  // list = templates[stars]; idx = floor(mulberry32(deriveSeed(sessionSeed,'review',jobRunId))() · list.length)
export function coinsText(n)                        // "Coins: N"
```

`describeClause` 中 `require` 的 tiers 用 `" / "` 连接，例如 "Needs a Cursed / Spectral Heart"。英文冠词统一用 "a"，不做 a/an 语法处理（文本仍可读，节省时间）。

### logic/evaluator.js

```js
/**
 * @param {Job} job
 * @param {FinalPart[]} finalBody
 * @param {Record<string, Pose>} targets        Body_Part_Set 的 Target_Pose 表（键集合即 Body_Part_Set）
 * @param {{ecto, ectoMax, maxDistance, maxRotation, weights:{clause,accuracy,ecto}, tipRate}} p
 * @returns {Evaluation}
 */
export function evaluate(job, finalBody, targets, p)
export function rotationError(a, b)            // d = |a − b| mod 360；min(d, 360 − d)
export function partScoreCandidate(part, target, maxDistance, maxRotation)
export function satisfactionOf(clauseRatio, accuracy, ectoRatio, weights)
export function starsOf(s)                     // floor(s·5 + 0.5)，再钳到 [0, 5]
```

计算顺序：

1. 对 Body_Part_Set 中每个 partId，取 Final_Body 中该 ID 的全部 Placed_Part，算候选分 `100 · max(0, 1 − dist/maxDistance) · max(0, 1 − rotErr/maxRotation)`；选候选分最高者为 Scored_Part，并列时取 `iid` 字典序最小者；无候选则 Part_Score = 0、Scored_Part = null。
2. `accuracy = Σ partScore / (|Body_Part_Set| · 100)`。
3. 条款判定（需求 21）：
   - `replace(p)`：存在 partId = p 的部件，且其中没有 `original`。
   - `require(p, tiers)`：存在 partId = p 且 `attribute ∈ tiers` 的部件。
   - `forbid(t)`：全部 Scored_Part 的 attribute ≠ t。
   - `keep(p)`：存在 partId = p 且 `original` 的部件。
4. `clauseRatio = passed / clauses.length`；`ectoRatio = clamp(ecto/ectoMax, 0, 1)`。
5. `satisfaction = clamp(w.clause·clauseRatio + w.accuracy·accuracy + w.ecto·ectoRatio, 0, 1)`；`stars = starsOf(satisfaction)`；`payout = round(reward · satisfaction)`；`tip = stars === 5 ? round(reward · tipRate) : 0`。

Final_Body 中不属于 Body_Part_Set 的 partId（例如可选女性病人切换后残留的异性专属部件）只参与条款判定，不参与平均分。Attribute 不进入第 1、2 步（需求 20.14）。

### logic/physics.js

```js
/** @typedef {{iid, x, y, vx, vy, angle, av, r, asleep, calm, age, spawnSeq}} Body  angle/av 为度、度/秒 */
export function createWorld(bounds, params)   // → { bodies: Body[], bounds, params }
export function addBody(world, body)          // 按 spawnSeq 有序插入
export function removeBody(world, iid)        // 移除并唤醒与其接触（距离 < rA + rB + 4）的休眠邻居
export function step(world, dt)               // 原地推进一个 Fixed_Step
export function stepsForFrame(acc, frameDt, fixed = 1/60, maxSteps = 5) // → {steps, acc}
export function allAsleep(world)
```

`step` 的单步顺序（全部按 `spawnSeq` 升序遍历，保证确定性，需求 13.9）：

1. **积分**：对每个未休眠 Body：`vy += g·dt`；`v *= damp(age)`；`av *= angDamp(age)`；`x += vx·dt`；`y += vy·dt`；`angle += av·dt`；`age += 1`。其中 `damp(age) = age < LATE_AGE ? 0.998 : 0.85`。
2. **部件间碰撞**（2 轮，i < j）：若 `d < rA + rB`，`n = (B − A)/d`（`d = 0` 时取 `n = (1, 0)`）。
   - 两者都醒：沿 n 各推开重叠量的一半。若相向法向速度 `vAn − vBn > 0`：小于 `RESTING_SPEED` 时两者法向速度都设为平均值（非弹性），否则交换法向分量并乘恢复系数 `e`：`vA' = vA − vAn·n + e·vBn·n`，`vB' = vB − vBn·n + e·vAn·n`（需求 13.5）。
   - 一醒一睡：若相向法向速度 > `WAKE_SPEED` 且睡者 `age < FORCE_SLEEP_AGE`，唤醒睡者并按"两者都醒"处理；否则睡者视为静态，只把醒者推开全部重叠量，醒者法向速度取 `−e·vAn`（低于 `RESTING_SPEED` 时取 0）。
3. **边界**（最后执行，保证需求 13.4 不变量）：对每个醒着的 Body，越界时把中心钳回 `[left + r, right − r] × [top + r, bottom − r]`，并把垂直于该边界的速度分量取 `−e·v⊥`（`|v⊥| < RESTING_SPEED` 时取 0）。触地时切向速度乘 `FLOOR_FRICTION`、角速度乘 0.8。
4. **休眠**：`|v| < SLEEP_SPEED` 且 `|av| < SLEEP_ANG` 时 `calm += 1`，否则 `calm = 0`；`calm ≥ 30` 时 `asleep = true`、速度清零（需求 13.7）。安全兜底：`age ≥ FORCE_SLEEP_AGE` 的 Body 直接休眠。

休眠 Body 不积分、不施加重力。需求 13.5 写的是"两个 Loose_Part 重叠时都推开"；本设计对"醒者撞睡者"的低速情况把睡者当作静态，这是为了满足 13.7/13.8 的收敛要求而做的细化，高速撞击仍按 13.5 处理。

`stepsForFrame`：`acc += frameDt`；`steps = min(maxSteps, floor(acc / fixed))`；`acc -= steps·fixed`；若 steps 被截断则 `acc = min(acc, fixed − ε)`，丢弃积压时间，保证 `acc ∈ [0, fixed)`。

### logic/zipper.js

```js
export const ZIPPER_A = { x: 280, y: 166 }   // 颈根（skin neck 下缘）
export const ZIPPER_B = { x: 280, y: 404 }   // 耻骨上缘（skin pelvis_zone 下缘线）
export function progressFromPoint(bodyPt)    // clamp(dot(p − A, B − A) / |B − A|², 0, 1)
export function handlePoint(progress)        // A + progress·(B − A)
export function slitPath(progress, maxHalfWidth = 78)
  // 由 A 到 handlePoint 的透镜形多边形（每侧 12 点，半宽 = maxHalfWidth·sin(π·u)）；progress = 0 时为空串
export function skinClipD(progress)          // "M-2000 -2000 H2600 V2600 H-2000 Z " + slitPath → 配合 clip-rule="evenodd"
```

指针坐标先经 `sceneToBody` 转到 Body_Space 再投影，所以投影与病人朝向无关。

### logic/spares.js

```js
export function distributeBatch(batchSeed, partOrder, range = [4, 12])
  // maxK = min(range[1], partOrder.length − 1)；minK = min(range[0], maxK)；每具 i ∈ {0,1,2}：
  // rand = mulberry32(deriveSeed(batchSeed, 'body', i)); k = rngInt(rand, minK, maxK);
  // partIds = shuffledPrefix(rand, partOrder, k)
export function rollAttribute(batchSeed, bodyIndex, partId, weights)
  // u = mulberry32(deriveSeed(batchSeed, 'attr', bodyIndex, partId))(); 按 weights 累积分布选取
export function spawnKinematics(batchSeed, bodyIndex, partId, torsoCenter)
  // 位置 = 躯干中心 ± 20 抖动；vx ∈ [−260, 260]；vy ∈ [−520, −180]；angle ∈ [0, 360)；av ∈ [−360, 360]
export function crackPolygon(bbox, seed)
  // 选一条边，在该边 30%–50% 的跨度上生成 5–7 个锯齿点，向内侵入不超过 35% 深度；
  // 返回"包围盒矩形 + 一道咬口"的单个多边形，全部顶点位于 bbox 内
export function hoistTween(t, { up = 0.6, down = 0.7, lift = 460 })
  // → { oldY, newY, done }；0 ≤ t < up：oldY = −lift·easeIn(t/up)，newY = −lift；
  //   up ≤ t < up+down：oldY = −lift，newY = −lift·(1 − easeOut((t−up)/down))；t ≥ up+down：done
```

`partOrder` 传入当前 Patient_Gender 的 `order`，因此可选需求 26 切换性别后，后续 Batch 自动使用新的 Body_Part_Set（需求 26.3）。

### logic/loose-cap.js

```js
export function selectEvictions(loose, incoming, cap)
  // loose: [{iid, spawnSeq, asleep}]；need = max(0, loose.length + incoming − cap)
  // 先取 asleep 的按 spawnSeq 升序，不足再取醒着的按 spawnSeq 升序；返回前 need 个 iid
```

### logic/jars.js

```js
export function jarPut(jars, inst, capacity)   // → { ok, jars }；满时 ok = false、jars 不变
export function jarTake(jars, iid)             // → { inst | null, jars }
```

### logic/economy.js

```js
export function balanceOf(start, events)       // start + Σ amount
export function coinEvent(kind, amount)        // kind ∈ hoist | payout | tip | penalty；hoist/penalty 为负
export function stepEcto(level, { phase, zipper, dt, rate, max })
  // phase === 'operating' && zipper > 0 ? clamp(level − rate·dt, 0, max) : level
export function ectoDisplay(level, max)        // { ratio, text: String(Math.floor(level)), warn: level < 0.25·max }
export function throwVelocity(samples, now, windowMs = 100, cap = 1500)
  // 取 now − windowMs 内的首末样本求差商；Δt < 1 ms → 0；模长钳到 cap
```

### logic/session.js

会话是一个普通对象，命令函数修改它并返回 `effects` 数组（`{type:'sound', name}`、`{type:'toast', text}`、`{type:'spawned', iids}`、`{type:'evicted', iids}`、`{type:'phase', from, to}`、`{type:'cut', bodyIndex}`）。UI 层消费 effects 播放音效与特效。

```js
export function createSession({ assets, catalog, reviews, names, seed, config, features })
export function tick(s, dt)
export function acceptJob(s, jobId)
export function setTool(s, tool)                     // 'hand' | 'knife'
export function grabZipper(s) / dragZipper(s, scenePt) / releaseZipper(s)
export function toggleFlap(s, flapId)                // 合上的需 zipper === 1 才能翻开；翻开的点击即合上
export function grab(s, iid, scenePt)                // Loose → Held；Placed → Held（需 Body_Open）
export function moveHeld(s, scenePt, timeMs)         // 记录速度样本
export function rotateHeld(s, steps)                 // ±1 → ±15°
export function release(s, scenePt, timeMs, dropZone) // dropZone ∈ 'jars' | 'world'，由 UI 根据面板矩形判定
export function slash(s, polyline)                   // Scene 坐标折线；松开鼠标时调用一次
export function pullLever(s)
export function takeFromJar(s, iid)
export function throwSwitch(s)
export function backToBoard(s)
export function canInteract(s, op)
export function isBodyOpen(s)                        // zipper === 1 && 4 片皮瓣全开
```

`release` 的落点判定：

1. `dropZone === 'jars'`：`phase === 'operating'` 且未满 → `jarPut`；满 → 转 Loose 并 toast "The jars are full."。
2. 否则若 `pointInPolygon(sceneToBody(pt), outerPolygon)`：Body_Open → 转 Placed，记录 `sceneToBody` 位置与 `sceneAngleToBody` 角度；否则转 Loose 并 toast "Open the patient first."。
3. 其余 → 转 Loose，速度为 `throwVelocity(...)`。

任何"转 Loose"或"生成 Loose"（掉落、出罐、松手）都走同一个 `spawnLoose(s, insts)`：先 `selectEvictions` 淘汰，再分配新的 `spawnSeq` 并 `addBody`（需求 19.8）。被淘汰的部件立即 `removeBody`，并以 `evicted` effect 通知 UI 做 300 ms 淡出。

`slash`：`canInteract` 通过、`!hoist.active`、`polylineLength ≥ 40` 时，对每具未切开的 Hanging_Body 检查折线任一线段是否与其躯干矩形相交；命中则标记 `cut = true`，为其 `partIds` 生成 `spare` 实例并 `spawnLoose`，发出 `sound:slash`。已切开的 Hanging_Body 不再检查（需求 12.6）。Slash 不读写任何 Part_Instance 或病人状态（需求 12.9）。

`setZipper`：新值 < 1 且有皮瓣翻开 → 全部合上（需求 17.7）；`operating` 中由 > 0 变 0 → `transition(ZIP_CLOSED)`；`sewn` 中变为 > 0 → `transition(ZIP_OPENED)`。

### ui/loader.js

```js
export async function loadAll({ assetBase = '../../packages/body-atlas-assets/', dataBase = './data/', gender = 'male' })
  // 1. GET assetBase + 'manifest.json'
  // 2. 并行 GET manifest.assets[gender][layer].path，layer ∈ base, skin, flesh, skeleton, organs
  // 3. 并行 GET dataBase + jobs.json / reviews.json / part-names.json
  // 任一 !res.ok 或 JSON 解析失败 → throw LoadError
export async function loadGender(manifest, assetBase, gender) // 可选需求 26 的按需加载
```

URL 一律用 `new URL(rel, document.baseURI)` 解析，所以无论仓库根被托管在域名根还是子路径（GitHub Pages 的 `/<repo>/`）都可用（需求 1.2）。

### ui/scene-svg.js 与 ui/patient-view.js

`<defs>` 内容（全部由代码生成，不新增资产文件）：

| id | 用途 |
|---|---|
| `organ-shadow` | 与 `shared/defs.svg` 同参数的 `feDropShadow`，满足脏腑片段引用 |
| `attr-withered` | `feColorMatrix type="saturate" values="0.25"` + `feComponentTransfer` 斜率 0.6（变暗） |
| `attr-cursed` | 绿色 `feColorMatrix` 着色 + `feGaussianBlur` + `feFlood #7CFF6B` 合成外发光 |
| `spectral-anim` | 彩虹 `linearGradient`，内含 SMIL `animateTransform` 平移，周期 3 s |
| `spectral-static` | 同色带的静态 `linearGradient`（`prefers-reduced-motion: reduce` 时使用，需求 20.10） |
| `glow-<monster>` | 六种怪物各一个 `feDropShadow` 轮廓发光 |
| `body-clip` | `base.outerD` 的 clipPath |
| `half-L` / `half-R` | Body_Space 中 `x ≥ 280` / `x < 280` 的半平面矩形 clipPath |
| `skin-open-clip` | 单个 path，`clip-rule="evenodd"`，`d = skinClipD(progress)`，每帧仅在 progress 变化时更新 |
| `crack-<iid>` | Cracked 实例各自的 clipPath，多边形来自 `crackPolygon`，坐标在部件局部空间 |

Patient_Body 组（`transform` = Body_Transform）内部自下而上：

1. `body-base`：`outerD`，填充为怪物着色的暗色版本，带 `glow-<monster>` 滤镜。
2. `flesh-static`：除皮瓣用到的 5 个肌群外的全部 flesh 部件，`clip-path=url(#body-clip)`，填充 `defaultFill`。
3. `cavity`：`chest`、`abdomen`、`pelvis_zone` 三个 skin 分区路径，深紫色径向渐变，仅在有皮瓣翻开时可见。
4. `placed-under`：Zipper_Progress = 1 且 Body_Open 为假时显示 Placed_Part（从皮瓣缝隙里能看到）。
5. `flaps`：4 个 `<g class="flap">`。`chestR`、`chestL` = `upperPectoralis + midLowerPectoralis`，`bellyR`、`bellyL` = `upperAbdominals + lowerAbdominals + obliques`；`R` 用 `half-R`（Body_Space `x < 280`，与骨骼 `right_*` 位于 `x < 280` 的命名一致），`L` 用 `half-L`。CSS：`transform-box: fill-box; transform-origin: <外侧边> center; transition: transform 300ms`；`.is-open { transform: scaleX(-0.3) }` 并把填充换成皮瓣背面色（需求 18.3）。翻开后剩下的窄条就是"翻折边"，点击即合上。
6. `skin`：`outerD` 填充怪物着色，`opacity` 为怪物皮肤不透明度（ghost 0.6），`clip-path=url(#skin-open-clip)`，叠加 skin `seams` 虚线。
7. `lineart`：`outerD` 描边 + `limbD`、`torsoD` 细线。
8. `zipper`：A→B 的拉链齿（虚线描边）+ 拉头（圆角矩形，可拖）；`sewn` 阶段换成十字缝线（需求 17.8）。
9. `placed-over`：Body_Open 为真时 Placed_Part 移到这一层，位于皮肤之上，四肢骨骼也能被抓取（需求 18.5）。

Zipper_Progress < 1 时 `placed-under` 与 `placed-over` 都隐藏（需求 18.6）。`board` 阶段整个 Patient_Body 组隐藏，改为显示一块灰白盖布形状（`outerD` 外扩描边 + 褶皱线），无着色、无名牌（需求 6.7）。

Hanging_Body 是程序绘制的卡通缝合人偶：麻布色圆头、纽扣眼、X 形缝线嘴、带十字缝线的圆角矩形躯干、垂下的四肢、钩子与绳子、编号吊牌。已切开状态在躯干正中画一道张开的缝线开口，内部填充深色空洞（需求 12.7）。可选需求 28.1 的摆动用 CSS `@keyframes` 旋转 ±3°，命中判定忽略摆动。

### ui/parts-view.js

每个 Part_Instance 对应一个 `<g data-iid>` 节点，按状态挂到不同父层：Loose → `world #loose-layer`（Scene 空间）、Held → `overlay #held-layer`（Scene 空间，位于面板之上）、Placed → 病人组 `placed-under/over`（Body_Space）、Jarred → 从 DOM 移除但缓存节点。

节点结构：

```
<g data-iid transform="translate(x,y) rotate(deg) scale(S)">   ← Scene 空间时 S = Body_Transform.s；Body_Space 时无 scale
  <g class="part-local" filter="url(#attr-…)" clip-path="url(#crack-iid)">
    骨骼：<g transform="translate(-cx,-cy)"><path class="bone-fill" d=fillD/><path class="bone-ink" d=inkD/></g>
    脏腑：<g transform="scale(sx,sy) translate(-vbW/2,-vbH/2)">{svg 片段（已去 id）}</g>
    Spectral：再叠一份同形状，CSS 把全部 path 的 fill 覆盖为 url(#spectral-anim | #spectral-static)，opacity 0.55
  </g>
</g>
```

在目标位姿下，脏腑节点的复合变换 `translate(cx,cy) rotate(r) scale(sx,sy) translate(−vbW/2,−vbH/2)` 与构建产物中的 `transform` 字符串相等，骨骼节点等于恒等变换，因此 Original_Instance 在开刀前后的位置与 SDK 渲染一致。部件视觉大小只由 `S` 与 `sx, sy` 决定，与状态无关（需求 14.9）。

`sync(session)` 每帧只更新 `dirty` 集合（醒着的 Loose_Part、Held_Part、刚改变状态的实例）的 `transform` 字符串，保持 60 个部件时的 DOM 写入量很小。

### ui/input.js

- 指针事件统一挂在 `#stage` 上，`pointerdown` 时 `setPointerCapture`。Scene 坐标 = `(client − stageRect.topLeft) / k`。
- Hand 工具：命中顺序为拉链拉头（距拉头 < 18 Scene 单位）→ `[data-iid]` 部件 → `.flap` 皮瓣。拖动中每次 `pointermove` 调 `moveHeld`；松开时用 Specimen_Jars 区域矩形判断 `dropZone`。
- Knife 工具：按下开始记录折线（每 8 Scene 单位采一点），`fx` 实时绘制刀痕；松开时调用一次 `slash`，刀痕在 300 ms 内淡出（需求 12.3）。
- 滚轮：Held_Part 存在时 `preventDefault`，`deltaY > 0` → `rotateHeld(+1)`（顺时针），每 60 ms 最多一步，避免触控板一次滑动转很多圈。
- 键盘：`H`/`K` 切工具；`Q`/`E` 旋转 Held_Part −15°/+15°。
- 光标：`#stage[data-tool=hand|knife]` 用 CSS `cursor: url(data:image/svg+xml,…) x y, auto` 内联 SVG 手形与手术刀图标。

### ui/audio.js

```js
export function createSoundEngine()   // → { unlock(), play(name), setMuted(bool) }
```

- `unlock()` 在第一次点击 "Accept" 的处理函数里调用：不存在则 `new AudioContext()`，`suspended` 则 `resume()`（需求 24.3）。
- `play(name)`：`muted`、无 AudioContext 或 `window.AudioContext` 不存在时直接返回（需求 24.5、24.6）。
- 合成方案：`arrival` = 两个失谐三角波下行（A3→E3）+ 低通噪声呼啸，0.9 s；`slash` = 白噪声 buffer 经带通滤波，中心频率 3000→800 Hz 扫频，0.25 s；`zap` = 80 Hz 锯齿波经 30 Hz 方波调幅 + 高通噪声噼啪，1.2 s。可选需求 28.2 的落地/拉链/吊装/入罐音效用同一套噪声与振荡器模板参数化。
- 全部经过一个主增益 0.4。

### ui/overlays.js 与 ui/fx.js

- Job_Board：3 张卡片，每张显示 patientName、Monster_Type 名称、request、"Reward: N coins"、条款描述列表和 "Accept" 按钮。
- Evaluation_Screen：patientName、5 个星形符号（`★` 实心 / `☆` 空心）、评语、条款 "Pass"/"Fail" 列表、"Accuracy: N%"、"Payout: N coins"、"Tip: N coins"、Tip > 0 时的 "Exceeded expectations!" 徽章、"Back to Job Board"。
- 失败卡片："<patientName> faded away..."、"Job failed. Penalty: -N coins"、"Back to Job Board"。
- 加载错误：全屏卡片 "Failed to load hospital supplies. Please reload."。
- 到达效果：病人周围一圈半透明烟雾圆环放大淡出 + 病人组透明度 0→1，1.0 s。
- 通电效果：`div.flash` 两次白闪 + 病人周围 4–6 条随机折线闪电（每 120 ms 重新生成），1.6 s；`prefers-reduced-motion: reduce` 时改为病人组上的静态青色发光，不闪烁（需求 23.4）。
- 消散效果：病人组透明度 1→0 并向上漂移 20 单位，1.2 s。

## Data Models

### 资产派生数据（运行时，由 `parts.js` 生成）

```js
/** @typedef {{x:number, y:number, angle:number}} Pose  Body_Space 坐标，angle 为度 */

/** @typedef {Object} PartDef
 *  @property {string} id
 *  @property {'bone'|'organ'} kind
 *  @property {Pose} target                    骨骼 {cx, cy, 0}；脏腑 {cx, cy, align.r}
 *  @property {{minX,minY,maxX,maxY}} localBBox 以 target 中心为原点
 *  @property {number} radiusBody              碰撞半径（Body_Space）
 *  @property {{fillD,inkD,cx,cy}|{svg,vbW,vbH,sx,sy}} render
 */
```

### 游戏数据文件

`data/jobs.json`：

```json
{
  "version": 1,
  "jobs": [
    {
      "id": "count-bonewick",
      "patientName": "Count Bonewick",
      "monsterType": "vampire",
      "request": "My heart stopped beating centuries ago. I'd like one that glows a little.",
      "reward": 120,
      "clauses": [
        { "type": "require", "partId": "xin", "tiers": ["Cursed", "Spectral"] },
        { "type": "keep", "partId": "skull" },
        { "type": "forbid", "tier": "Cracked" }
      ]
    }
  ]
}
```

Clause 的 JSON 形状：`{type:'replace', partId}`、`{type:'require', partId, tiers}`、`{type:'forbid', tier}`、`{type:'keep', partId}`。可选需求 26 启用时 Job 可带 `"gender": "female"`。

`data/reviews.json`：

```json
{ "0": ["{name} is still twitching. Not in the good way.", "..."],
  "5": ["IT'S ALIVE!", "{name} has never felt more undead. Five tombstones!"] }
```

`data/part-names.json`：两性全部骨骼与脏腑 ID → 英文名，例如 `"skull": "Skull"`、`"sternum_ribs": "Rib Cage"`、`"right_thigh_bone": "Right Femur"`、`"gan": "Liver"`、`"xin": "Heart"`、`"shen": "Kidneys"`、`"pi": "Spleen"`、`"fei": "Lungs"`、`"dan": "Gallbladder"`、`"wei": "Stomach"`、`"xiaochang": "Small Intestine"`、`"dachang": "Large Intestine"`、`"pangguang": "Bladder"`；性别专属器官使用中性的解剖学名称。工单条款只引用 Shared_Part_Set，所以性别专属器官只出现在悬停提示、标本罐和平均分里。

### 会话状态（`session.js`）

```js
/** @typedef {'Common'|'Withered'|'Cursed'|'Cracked'|'Spectral'} Attribute */

/** @typedef {Object} PartInstance
 *  @property {string} iid           'i' + 6 位零填充序号，创建后不变
 *  @property {string} partId        不变
 *  @property {Attribute} attribute  不变
 *  @property {string} origin        'patient:<runId>' | 'spare'，不变
 *  @property {number} crackSeed     Cracked 缺口种子，不变
 *  @property {number} spawnSeq      每次成为 Loose_Part 时重新分配（需求 19.1 的生成顺序号）
 *  @property {'loose'|'held'|'placed'|'jarred'} state
 *  @property {Pose} [placed]        state === 'placed' 时的 Body_Space 位姿
 *  @property {{x,y,angle}} [held]   state === 'held' 时的 Scene 位姿
 *  物理量（x, y, vx, vy, av, asleep…）存放在 physics world 的 Body 中，以 iid 关联
 */

/** @typedef {Object} Session
 *  @property {string} phase
 *  @property {number} sessionSeed
 *  @property {number} boardIndex
 *  @property {number} nextRunId
 *  @property {number} batchIndex
 *  @property {{index, seed, bodies: {partIds:string[], cut:boolean}[]}} batch
 *  @property {{active:boolean, t:number, oldBatch, newBatch}} hoist
 *  @property {Job[]} board
 *  @property {{job, runId}|null} current
 *  @property {number} zipper                 Zipper_Progress
 *  @property {Record<'chestL'|'chestR'|'bellyL'|'bellyR', boolean>} flaps
 *  @property {number} ecto
 *  @property {Map<string, PartInstance>} instances
 *  @property {PartInstance[]} jars           按存入顺序
 *  @property {World} world                   physics world
 *  @property {{kind, amount}[]} coinEvents
 *  @property {number} coins                  = balanceOf(STARTING_COINS, coinEvents)
 *  @property {FinalPart[]|null} finalBody
 *  @property {number|null} finalEcto
 *  @property {Evaluation|null} evaluation
 *  @property {{name:string, t:number}|null} timer   arriving / activating / fading 的计时器
 *  @property {'hand'|'knife'} tool
 *  @property {boolean} muted
 */

/** @typedef {{iid, partId, x, y, angle, attribute, original:boolean}} FinalPart */

/** @typedef {Object} Evaluation
 *  @property {{clause, pass:boolean}[]} clauses   与 job.clauses 同序
 *  @property {Record<string, number>} partScores  键集合 = Body_Part_Set
 *  @property {Record<string, string|null>} scored Scored_Part 的 iid
 *  @property {number} accuracy
 *  @property {number} satisfaction
 *  @property {number} stars
 *  @property {number} payout
 *  @property {number} tip
 *  @property {string} review
 */
```

### 配置常量（`config.js`）

| 常量 | 值 | 来源 |
|---|---|---|
| `SCENE_W, SCENE_H` | 1600, 900 | Glossary Scene |
| `BOUNDS` | `{left:200, right:1400, top:0, bottom:880}` | Scene_Bounds |
| `BODY_TRANSFORM` | `{tx:468.8, ty:811.6, s:0.72, rot:-90}` | 本设计 |
| `BOARD_SIZE` | 3 | Board_Size |
| `STARTING_COINS`, `HOIST_COST` | 100, 15 | 需求 7、11 |
| `ECTO_MAX`, `ECTO_DRAIN_RATE` | 100, 0.8 /s | 需求 8 |
| `FIXED_STEP`, `MAX_STEPS_PER_FRAME` | 1/60, 5 | 需求 13.1 |
| `LOOSE_PART_CAP`, `JAR_CAPACITY` | 60, 12 | 需求 19、15 |
| `PARTS_PER_BODY_RANGE` | [4, 12] | 需求 10.4 |
| `ATTRIBUTE_WEIGHTS` | Common 50, Withered 20, Cursed 12, Cracked 12, Spectral 6 | 需求 20.2 |
| `MAX_DISTANCE`, `MAX_ROTATION` | 120, 90 | 需求 22 |
| `SATISFACTION_WEIGHTS` | `{clause:0.6, accuracy:0.3, ecto:0.1}` | 需求 22.7 |
| `TIP_RATE`, `PENALTY_RATE` | 0.25, 0.2 | 需求 22.9、9 |
| `ARRIVAL_S`, `ACTIVATION_S`, `FADE_S`, `HOIST_UP_S`, `HOIST_DOWN_S` | 1.0, 1.6, 1.2, 0.6, 0.7 | 需求 6、23、9、11 的上限之内 |
| `MIN_SLASH_LENGTH` | 40 | 需求 12.4 |
| `ROTATE_STEP_DEG`, `THROW_WINDOW_MS`, `THROW_MAX_SPEED` | 15, 100, 1500 | 需求 14 |
| 物理 | `GRAVITY 1800`，`RESTITUTION 0.35`，`FLOOR_FRICTION 0.8`，`RESTING_SPEED 50`，`WAKE_SPEED 120`，`SLEEP_SPEED 12`，`SLEEP_ANG 20`，`SLEEP_STEPS 30`，`LATE_AGE 420`，`FORCE_SLEEP_AGE 840` | 本设计，由收敛性质测试校准 |

### 怪物样式表（`config.js` 中的 `MONSTERS`）

| monsterType | 名称 | 皮肤着色 | 轮廓发光 | 皮肤不透明度 |
|---|---|---|---|---|
| `vampire` | Vampire | `#E6E1F0` | `#9B3BD6` | 1 |
| `zombie` | Zombie | `#9DBF8A` | `#5FD35F` | 1 |
| `mummy` | Mummy | `#E8D9B0` | `#F2C14E` | 1 |
| `werewolf` | Werewolf | `#A98463` | `#F28C28` | 1 |
| `ghost` | Ghost | `#DDEBFF` | `#7FD6FF` | 0.6 |
| `witch` | Witch | `#7FB5A8` | `#E04FD0` | 1 |

六组着色与发光颜色互不相同（需求 6.6）。可选需求 27 启用时，每行再附一组 `morph` 参数（例如 werewolf `{shoulder: 0.7, muscleTone: 0.8}`，mummy `{weight: -0.6}`），只作用于 `base`、`skin`、`flesh` 的显示路径，Evaluator 继续使用未形变的 Target_Pose（需求 27.3）。

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

以下性质都针对 `src/logic/` 中的纯函数或 `session.js` 的命令模型，可在 Node 中运行。UI 渲染、音效、美术风格类条目不写成性质，见 Testing Strategy 的例子测试与手动检查。

### Property 1: 舞台等比适配

*For any* 视口宽高 `vw, vh > 0`，`fitStage(vw, vh)` 返回的缩放 `k` 满足 `1600·k ≤ vw`、`900·k ≤ vh`，且两者至少一个取等号（误差 1e-9），缩放后舞台宽高比恒为 1600:900。

**Validates: Requirements 2.5, 2.6**

### Property 2: 阶段状态机符合转换表

*For any* Game_Phase（含 `loading`、`error`）与任意事件类型，`transition(phase, event)` 在参考转换表中存在该组合时返回表中的目标阶段，否则返回 `phase` 本身。

**Validates: Requirements 3.2, 3.3, 3.7, 3.10, 23.2**

### Property 3: 拉链驱动缝合与重开

*For any* 处于 `operating` 的会话和任意 Zipper_Progress 取值序列（每个值 ∈ [0, 1]），依次 `setZipper` 后，每一步的阶段等于参考模型的结果：`operating` 中由 > 0 变为 0 时进入 `sewn`，`sewn` 中变为 > 0 时回到 `operating`，其余情况阶段不变。

**Validates: Requirements 3.4, 3.5**

### Property 4: 锁定阶段忽略操作

*For any* Game_Phase ∈ {`board`, `arriving`, `activating`, `evaluation`, `fading`} 的会话快照，以及任意由拉链、皮瓣、grab/move/release、rotateHeld、slash、pullLever、takeFromJar 组成的命令序列，执行后会话中除 `tool`、`muted` 以外的状态与执行前深度相等。

**Validates: Requirements 3.13, 11.2**

### Property 5: 英文文案格式

*For any* 合法 Clause、部件名称表、Job 和 Part_Instance，`describeClause` 输出分别等于 "Replace the <Name>"、"Needs a <T1 / T2 / …> <Name>"、"No <Tier> parts"、"Keep the original <Name>"；`patientLabel` 输出 "<patientName> (<Monster Name>)"；`jarRow` 输出 "<Name> — <Attribute>"；`partLabel` 在此基础上当且仅当实例为 Original_Instance 时追加 " (original)"。

**Validates: Requirements 4.11, 6.3, 15.3, 20.12**

### Property 6: 工单板选取

*For any* 条目数 ≥ Board_Size 且 id 唯一的 Job 列表、任意 Session_Seed 与 Board_Index，`selectBoard` 返回恰好 Board_Size 条 id 互不相同、均来自该列表的 Job；以相同参数（含打乱后的同一列表）再次调用返回相同的 id 序列。

**Validates: Requirements 5.1, 5.3, 5.5**

### Property 7: 接诊初始化

*For any* 会话历史（在 `board` 阶段前执行过任意合法命令）和任意 Job，`acceptJob` 之后 `zipper = 0`、四片皮瓣均合上、`ecto = Ecto_Max`，并且 Origin 为 `patient:<新 runId>` 的 Placed_Part 对 Body_Part_Set 中每个部件 ID 恰好各有一个，其 Attribute 为 `Common`、位姿等于 Target_Pose；新 runId 大于此前所有 runId。

**Validates: Requirements 6.4, 6.5**

### Property 8: 金币累加不变量

*For any* 金币事件序列（hoist、payout、tip、penalty，金额任意整数，可使余额为负），`balanceOf(Starting_Coins, events)` 等于 Starting_Coins 加全部事件金额之和；在会话层面，*for any* 包含 n 次有效 `pullLever` 的命令序列，余额变化恰好为 `−n · Hoist_Cost` 加上期间产生的报酬、小费与罚金之和。

**Validates: Requirements 7.2, 7.3, 7.4, 7.5, 7.6**

### Property 9: Ecto 流失有界且单调

*For any* 初始 Ecto_Level ∈ [0, Ecto_Max] 和任意 (Game_Phase, Zipper_Progress) 步序列，反复 `stepEcto` 产生的每个值都位于 [0, Ecto_Max] 且不大于前一个值；当且仅当 phase 为 `operating` 且 zipper > 0 时该步的值等于 `max(0, prev − rate·dt)`，否则等于 `prev`。

**Validates: Requirements 8.1, 8.2, 8.3**

### Property 10: 备用尸体分配

*For any* Batch_Seed 与任意长度 ≥ 2 的去重部件序列 `partOrder`，`distributeBatch` 返回 3 个集合，每个集合无重复、是 `partOrder` 的真子集、大小位于 `[4, min(12, |partOrder| − 1)]`（`|partOrder| − 1 < 4` 时下限取上限）；以相同参数再次调用返回完全相同的结果。

**Validates: Requirements 10.2, 10.3, 10.4, 10.5, 10.8, 26.3**

### Property 11: Batch_Seed 单射

*For any* Session_Seed 与任意两个不同的 Batch_Index `i ≠ j`（∈ [0, 2^32)），`batchSeedOf(seed, i) ≠ batchSeedOf(seed, j)`。

**Validates: Requirements 10.7**

### Property 12: 吊装补间

*For any* 非降的时间采样序列 `t ≥ 0`，`hoistTween(t)` 的 `oldY` 单调不增、`newY` 单调不减、`done` 当且仅当 `t ≥ HOIST_UP_S + HOIST_DOWN_S`，且该总时长 ≤ 1.5 s；`done` 时 `newY = 0`、`oldY ≤ −lift`（完全移出 Scene 顶部）。

**Validates: Requirements 11.4**

### Property 13: 拉杆不影响现有部件

*For any* 可拉杆的会话状态，`pullLever` 前后每个 Loose_Part、Held_Part、Placed_Part、Jarred_Part 的状态、位姿、物理量和 Specimen_Jars 顺序完全相同。

**Validates: Requirements 11.6**

### Property 14: Slash 命中判定且无旁路影响

*For any* 会话状态和任意 Scene 折线，`slash` 之后某具 Hanging_Body 由未切开变为已切开，当且仅当 `canInteract` 通过、Hoist_Animation 未在播放、折线总长 ≥ 40、且折线某一线段与该 Hanging_Body 躯干矩形相交（由测试内的独立参考判定计算）；`slash` 前已存在的全部 Part_Instance 以及病人状态（zipper、flaps、ecto、placed 集合）保持不变。

**Validates: Requirements 12.4, 12.8, 12.9**

### Property 15: 切开生成且幂等

*For any* Batch 与任意 Hanging_Body 序号 i，第一次切开 i 新增的 Part_Instance 的 partId 多重集合等于 `batch.bodies[i].partIds`，每个实例 Origin 为 `spare`、Attribute 等于 `rollAttribute(batchSeed, i, partId)`；对同一具 Hanging_Body 再次切开不新增任何实例。

**Validates: Requirements 12.5, 12.6, 20.1**

### Property 16: 每帧步数上限

*For any* `acc ∈ [0, FIXED_STEP)` 与 `frameDt ∈ [0, 0.25]`，`stepsForFrame(acc, frameDt)` 返回的 `steps` 为 0 到 5 的整数、`acc' ∈ [0, FIXED_STEP)`；当 `acc + frameDt < 6·FIXED_STEP` 时满足 `steps·FIXED_STEP + acc' = acc + frameDt`（误差 1e-9）。

**Validates: Requirements 13.1**

### Property 17: 物理边界不变量

*For any* 初始物理世界（任意位置，包括越界位置，任意速度 ≤ 3000，半径位于实际部件半径范围内）和任意步数，每次 `step` 之后每个 Body 的碰撞圆完全位于 Scene_Bounds 内；在该步中被边界推回的 Body，其垂直于该边界的速度分量指向边界内侧或为 0，且模长不超过推回前的 `e` 倍。

**Validates: Requirements 13.3, 13.4**

### Property 18: 物理收敛

*For any* 由任意 Seed 生成、Body 数量 ≤ Loose_Part_Cap 的初始世界（全部未休眠，位置在 Scene_Bounds 内，速度取自掉落或投掷的实际范围），在不调用 `removeBody`、不加新 Body 的情况下连续执行 900 次 `step` 后 `allAsleep(world)` 为真。

**Validates: Requirements 13.8**

### Property 19: 物理确定性

*For any* 初始物理世界，对其两份深拷贝分别执行相同次数的 `step(world, FIXED_STEP)`，每一步之后两份世界的全部 Body 字段逐位相等。

**Validates: Requirements 13.9**

### Property 20: 投掷速度上限

*For any* 时间递增的指针样本序列和任意 `now`，`throwVelocity` 只使用 `[now − 100 ms, now]` 内的样本，返回速度的模长 ≤ 1500；窗口内样本少于 2 个或时间跨度 < 1 ms 时返回零速度。

**Validates: Requirements 14.6**

### Property 21: 实例身份不变

*For any* 在 `operating` 会话上执行的随机命令序列（切开、抓取、移动、旋转、松手、放入、存罐、取罐、拉杆、tick），每个仍存在的 Part_Instance 的 `iid`、`partId`、`attribute`、`origin` 与其创建时记录的值相同，且 `iid` 在会话内始终唯一。

**Validates: Requirements 14.12**

### Property 22: 标本罐有界与往返

*For any* 由 `jarPut`、`jarTake` 组成的操作序列，标本罐长度始终位于 [0, Jar_Capacity]；满时 `jarPut` 返回 `ok = false` 且内容不变；任何被取出的实例与其存入时的 `iid`、`partId`、`attribute`、`origin` 相同；剩余内容的顺序等于参考列表模型（按存入顺序、删除被取出项）。

**Validates: Requirements 15.1, 15.2, 15.6**

### Property 23: 坐标变换往返

*For any* Body_Transform（`s ∈ [0.1, 4]`、任意 `rot`、任意平移）、Body_Space 内的任意点 p 与任意角度 a，`sceneToBody(T, bodyToScene(T, p))` 与 p 的距离 < 1e-6，`bodyAngleToScene(T, sceneAngleToBody(T, a))` 与 a 在模 360° 下的差 < 1e-6。

**Validates: Requirements 16.2, 16.3**

### Property 24: 拉链进度钳制且单调

*For any* Body_Space 点，`progressFromPoint` 的结果位于 [0, 1] 且等于沿 A→B 的投影比例钳制值；*for any* 起点和沿 B − A 方向分量非负的位移序列，依次计算得到的进度单调不减。

**Validates: Requirements 17.2, 17.3, 17.4**

### Property 25: 拉链未全开时皮瓣全合

*For any* 四片皮瓣的开合组合和任意新进度 `p ∈ [0, 1]`，`setZipper(p)` 之后：若 `p < 1` 则四片皮瓣全部合上；若 `p = 1` 则皮瓣状态保持不变。

**Validates: Requirements 17.7**

### Property 26: Loose_Part 淘汰选择

*For any* Loose_Part 集合（任意大小、休眠状态和 spawnSeq）与待生成数量 `k ≤ Loose_Part_Cap`，`selectEvictions` 返回的 iid 数量等于 `max(0, n + k − cap)`、全部来自输入的 Loose_Part；若存在未被选中的休眠部件则所选部件中没有醒着的部件；所选的休眠部件是休眠部件中 spawnSeq 最小的若干个，所选的醒着部件是醒着部件中 spawnSeq 最小的若干个；淘汰后 `n − evicted + k ≤ cap`。

**Validates: Requirements 19.1, 19.2, 19.3, 19.5, 19.6**

### Property 27: 属性抽取确定性

*For any* Batch_Seed、Hanging_Body 序号与部件 ID，`rollAttribute` 的结果属于五种 Attribute 之一，并且以相同参数重复调用结果相同。

**Validates: Requirements 20.1, 20.3**

### Property 28: 属性频率分布

*For any* 基准种子，由它派生的 10,000 组不同 (Batch_Seed, 序号, 部件 ID) 调用 `rollAttribute`，每种 Attribute 的出现频率与 Attribute_Weights 中对应值的差不超过 3 个百分点。

**Validates: Requirements 20.4**

### Property 29: Cracked 缺口位于包围盒内

*For any* 宽高 > 0 的包围盒与任意种子，`crackPolygon` 返回的多边形至少有 4 个顶点、全部顶点位于包围盒内（含边界），并且同参数重复调用返回相同的顶点序列。

**Validates: Requirements 20.8**

### Property 30: 属性不影响摆放精度

*For any* Final_Body 与 Target_Pose 表，任意改写 Final_Body 中各部件的 Attribute 后，`evaluate` 输出的 `partScores`、`scored` 与 `accuracy` 不变。

**Validates: Requirements 20.14**

### Property 31: Scored_Part 选择

*For any* Final_Body（含同一部件 ID 的多个实例与并列分数），对 Body_Part_Set 中每个在 Final_Body 中出现的部件 ID，`scored[partId]` 指向的实例的候选分不小于该 ID 其他实例的候选分，且在候选分并列的实例中其 `iid` 字典序最小；未出现的部件 ID 的 `scored` 为 null。

**Validates: Requirements 21.1**

### Property 32: 条款语义

*For any* Final_Body 与任意由四种模板组成的 Clause 列表，`evaluate` 输出的条款结果列表与输入 Clause 同长同序，每项的通过与否等于测试内参考谓词：`replace(p)` ⇔ 存在 partId = p 的部件且其中无 original；`require(p, T)` ⇔ 存在 partId = p 且 attribute ∈ T 的部件；`forbid(t)` ⇔ 全部 Scored_Part 的 attribute ≠ t；`keep(p)` ⇔ 存在 partId = p 的 original 部件。

**Validates: Requirements 21.2, 21.3, 21.4, 21.5, 21.6, 21.7**

### Property 33: 候选分公式

*For any* 部件位姿与目标位姿（角度可为任意实数，包括负数和大于 360 的值），`rotationError` 位于 [0, 180] 且对两个参数对称；`partScoreCandidate` 等于 `100 · max(0, 1 − dist/Max_Distance) · max(0, 1 − rotErr/Max_Rotation)` 并位于 [0, 100]；当位姿等于目标位姿（角度相差 360° 的整数倍）时候选分为 100。

**Validates: Requirements 22.2, 22.3, 22.4**

### Property 34: 评价输出方程与范围

*For any* Job、Final_Body（可缺少部分部件 ID）、Target_Pose 表与 Ecto_Level ∈ [0, Ecto_Max]，`evaluate` 的输出满足：缺失部件 ID 的 Part_Score 为 0；`accuracy` 等于 Body_Part_Set 上 Part_Score 平均值除以 100；`satisfaction` 等于按 Satisfaction_Weights 加权并钳制后的值；`stars = floor(satisfaction·5 + 0.5)`；`payout = round(reward·satisfaction)`；`tip` 在 `stars = 5` 时为 `round(reward·Tip_Rate)`、否则为 0；并且 Part_Score ∈ [0, 100]、accuracy 与 satisfaction ∈ [0, 1]、stars 为 0 到 5 的整数、payout ∈ [0, reward]。

**Validates: Requirements 22.5, 22.6, 22.7, 22.8, 22.9, 22.10**

### Property 35: 满意度单调

*For any* (clauseRatio, accuracy, ectoRatio) ∈ [0, 1]³ 和任意非负增量，单独增大其中任一分量后 `satisfactionOf` 的结果不小于增大前；*for any* 固定的 Job、Final_Body 与 Target_Pose 表，`evaluate` 在 `ecto₁ ≤ ecto₂` 时给出 `satisfaction₁ ≤ satisfaction₂`。

**Validates: Requirements 22.11, 22.12**

### Property 36: 移近目标不降低精度

*For any* Final_Body 与其中任一 Placed_Part，把该部件的中心沿直线向其 Target_Pose 中心移动比例 λ ∈ [0, 1]、并把角度朝目标角度沿最短方向转动比例 μ ∈ [0, 1] 后，`evaluate` 输出的 `accuracy` 不小于移动前。

**Validates: Requirements 22.13**

### Property 37: 顺序无关与确定性

*For any* 评价输入与 Final_Body 的任意排列（包括恒等排列），`evaluate` 输出的条款结果、`partScores`、`scored`、`accuracy`、`satisfaction`、`stars`、`payout`、`tip` 与原顺序输入的输出深度相等。

**Validates: Requirements 22.14, 22.15**

### Property 38: 评语确定性选择

*For any* 每个星级至少含 1 条模板的模板表、任意星级 0–5、Session_Seed、Job_Run_Id 与 patientName，`pickReview` 返回的字符串等于该星级列表中某一条模板把全部 `{name}` 替换为 patientName 后的结果，并且以相同参数重复调用返回相同的字符串。

**Validates: Requirements 23.9**

## Error Handling

| 场景 | 处理 |
|---|---|
| 任一资产或数据文件 `fetch` 失败、`!res.ok`、JSON 解析失败 | `loadAll` 抛出 `LoadError`；`main.js` 进入内部 `error` 阶段，显示 "Failed to load hospital supplies. Please reload."，不创建会话、不启动主循环（需求 1.5）。错误详情只写 `console.error`。 |
| `manifest.assets[gender][layer]` 缺失 | 视为加载失败，同上。 |
| `flattenPath` 遇到不支持的路径命令（构建产物格式变化） | 抛出带部件 ID 的错误，按加载失败处理。`geometry.test.mjs` 会对真实资产跑一遍，提前发现。 |
| `jobs.json` 中个别 Job 不合法 | 加载后运行 `validateCatalog`；不合法的 Job 写 `console.warn` 后剔除。剩余条目少于 Board_Size 时按加载失败处理。正式数据由 `jobs.test.mjs` 保证合法，这只是运行时兜底。 |
| `part-names.json` 缺少某个 ID | 显示名回退为部件 ID 本身，并 `console.warn` 一次。`data.test.mjs` 检查覆盖率。 |
| `reviews.json` 某个星级为空 | 回退到 "{name} has no words." 并 `console.warn`。`data.test.mjs` 检查每级 ≥ 2 条。 |
| 未知 `monsterType` | 使用 `MONSTERS.zombie` 样式并 `console.warn`；`validateCatalog` 会拒绝此类 Job。 |
| 浏览器不支持 Web Audio，或 `AudioContext` 构造/`resume()` 抛错 | `audio.js` 捕获后把引擎置为空操作，游戏其余功能不受影响（需求 24.6）。 |
| 标签页切到后台再回来，帧间隔很大 | `frameDt` 钳到 0.25 s，`stepsForFrame` 每帧最多 5 步并丢弃积压时间，不会出现"补跑几千步"。 |
| `pointercancel` 或指针捕获丢失 | 视为在最后一次已知位置松开：Held_Part 按普通松手处理，刀痕结束但不判定 Slash，拉链保持当前进度。 |
| 物理量出现 NaN / Infinity（防御） | `step` 末尾检查；异常 Body 重置到 Scene_Bounds 中心上方、速度清零并写 `console.warn`。性质 17、19 的测试覆盖正常输入，不依赖这条兜底。 |
| 标本罐已满时放入 | 部件转回 Loose_Part，toast "The jars are full."（需求 15.2）。 |
| 病人未打开时放入 | 部件转回 Loose_Part，toast "Open the patient first."（需求 14.8）。 |
| 金币为负 | 正常显示负数，不阻止任何操作（需求 7.5）。 |
| 锁定阶段的操作、冷却中的拉杆、非 `sewn` 时的电闸 | 命令直接返回空 effects，不抛错、不提示（需求 3.10、3.13、11.2、23.2）。 |

## Testing Strategy

### 工具与运行方式

- 测试只用 Node 内置的 `node:test` 与 `node:assert/strict`，不安装任何 npm 包（需求 25.2）。
- 运行命令：`node --test apps/ghoul-hospital/test/*.test.mjs`。bash 下由 shell 展开通配符，Node ≥ 21 下 Node 自己也能展开；单文件可用 `node --test apps/ghoul-hospital/test/evaluator.test.mjs`。可在根 `package.json` 增加 `"test:ghoul"` 脚本，它不参与 `npm run build`，不影响需求 25.3。
- `npm run build` 的输出在新增游戏前后保持一致；游戏代码不被 `pipeline/` 读取，也不写入 `packages/`（需求 25.3、1.6）。

### 性质测试工具 `test/pbt.mjs`

由于零依赖约束，不使用 fast-check，改为约 80 行的手写工具：

```js
export function forAll(gen, prop, { runs = 100, seed = envSeed() ?? 0xC0FFEE } = {})
// 每次迭代：caseSeed = deriveSeed(seed, i)；input = gen(mulberry32(caseSeed))；prop(input) 抛错即失败
// 失败时抛出包含 seed、迭代号、caseSeed 与 JSON 化输入的错误；设置环境变量 PBT_SEED 可复现
export const g = { int, float, bool, pick, array, uniqueArray, record, angle, point, oneOf }
```

- 每条性质默认运行 100 组输入（需求 25.2）。性质 18（物理收敛）每组输入要推进 900 步、最多 60 个 Body，100 组约 5400 万次圆对检测，预计数秒；性质 28 每组输入内部抽 10,000 个样本。
- 不实现自动缩小（shrinking）。失败时打印的 caseSeed 足以复现，再手工缩小输入。
- 每条性质对应**一个** `test(...)`，测试名与注释使用统一标签：

```js
// Feature: clocktower-lab-game, Property 23: 坐标变换往返
test('Property 23: transform round trip', () => forAll(genTransformCase, ({ T, p, a }) => { ... }));
```

### 测试文件与覆盖

| 文件 | 性质 | 例子 / 边界测试 |
|---|---|---|
| `rng.test.mjs` | 11 | mulberry32 对固定种子的前 5 个输出与已知值一致（跨平台锁定） |
| `stage.test.mjs` | 1 | `fitStage(1280, 720).scale === 0.8` |
| `phase.test.mjs` | 2 | — |
| `text.test.mjs` | 5, 38 | `hintFor` 对需求 3.11 的每个分支和 3.12 的追加行各一个例子；`coinsText(-15)` |
| `jobs.test.mjs` | 6 | 对真实 `data/jobs.json` 运行 `validateCatalog` 期望零错误（需求 4.1–4.10，partId 集合从 `packages/body-atlas-assets` 两性 manifest 求交集）；若干手工构造的坏 Job 各触发一条对应错误 |
| `data.test.mjs` | — | `reviews.json` 每级 ≥ 2 条且 5 星含 "IT'S ALIVE!"；`part-names.json` 覆盖两性全部骨骼与脏腑 ID；三份数据均为 ASCII 可打印文本；`MONSTERS` 六组颜色互异且 ghost 不透明度 0.6；`ATTRIBUTE_WEIGHTS` 非负合计 100；`ARRIVAL_S ≤ 1.2`、`ACTIVATION_S ≤ 2`、`FADE_S ≤ 1.5` |
| `economy.test.mjs` | 8, 9, 20 | `ectoDisplay` 在 100、24.9、0 的取值与 warn 标志 |
| `spares.test.mjs` | 10, 12, 27, 28, 29 | 存在某个种子使同一 Batch 两具尸体部件有交集（需求 10.6） |
| `loose-cap.test.mjs` | 26 | — |
| `jars.test.mjs` | 22 | — |
| `transform.test.mjs` | 23 | — |
| `zipper.test.mjs` | 24 | `slitPath(0) === ''`；`progressFromPoint(ZIPPER_B) === 1` |
| `geometry.test.mjs` | — | 对两性真实 `base.outerD` 与全部骨骼 `fillD` 调用 `flattenPath` 不抛错；Body_Space `(280, 300)` 在男性轮廓内，`(10, 10)` 在轮廓外 |
| `parts.test.mjs` | — | 真实资产生成的 PartDef：骨骼 18 个、男性脏腑 12 个；脏腑 `target` 与 `cx, cy, align.r` 一致；碰撞半径 ∈ [8, 85]（需求 13.6） |
| `physics.test.mjs` | 16, 17, 18, 19 | 单体自由落体一步后 `vy` 增量（需求 13.2）；两圆相向碰撞后分离并交换法向速度乘 e（需求 13.5）；地面静止体第 30 步休眠（需求 13.7） |
| `evaluator.test.mjs` | 30–37 | 满分示例（需求 22.16）；Final_Body 为空时 accuracy = 0、`replace`/`require`/`keep` 全部不通过、`forbid` 通过 |
| `session.test.mjs` | 3, 4, 7, 13, 14, 15, 21, 25 | 加载后初始状态（需求 3.1）；拉闸记录 Final_Body（3.6）；Ecto 流尽进入 fading 并扣罚金、Held 转 Loose（3.8、9.3、9.4）；Back 清空 Placed 但保留 jars 与 batch（3.9、10.9、15.5）；冷却中拉杆无效、连续 10 次拉杆均生效（11.2、11.3、11.5、11.7）；抓取/放入/拒绝放入/同 ID 双实例（14.1、14.2、14.7、14.8、14.10、14.11）；rotateHeld ±15°（14.4、14.5）；出罐位置与零速度（15.4）；填满 60 个 Loose_Part 后三种来源各生成一次都不超限（19.4、19.8）；皮瓣在 zipper < 1 时拒绝翻开（18.1、18.2）；Accept 返回 `sound:arrival` effect（6.1） |
| `loader.test.mjs` | — | 注入假 `fetch` 与 `baseURI`：请求集合恰为 manifest + 5 个图层 + 3 个数据文件（需求 1.2–1.4）；依次让每个请求返回 404 或非法 JSON，`loadAll` 均抛 `LoadError`（需求 1.5） |
| `audio.test.mjs` | — | 注入假 `AudioContext`：`unlock` 前 `play` 不创建节点；`setMuted(true)` 后 `play` 不创建节点；构造函数不存在时 `play` 不抛错（需求 24.3、24.5、24.6） |
| `purity.test.mjs` | — | 静态扫描 `src/logic/*.js`：无 `document`、`window`、`fetch`、`localStorage`、`Math.random`、`performance` 引用；全部 `import` 为相对路径（需求 1.1、7.7、15.5、25.1） |

### 不做性质测试的部分

UI 渲染（场景、面板、皮瓣动画、属性滤镜外观、闪电、刀痕、光标）、美术风格、音色听感不适合性质测试：它们没有可以对大量输入断言的返回值，或者结果只能由人判断。这些用浏览器手动检查清单覆盖，在 `README.md` 中列出：

1. 1280×720 与 1920×1080 下完整显示两侧面板；缩放窗口后比例不变。
2. 完整打一单：接单 → 拉链 → 翻开 4 片皮瓣 → 取出肝脏 → 切开吊尸 → 放入新肝脏 → 合上 → 拉闸 → 评价 → 回到工单板。
3. Ecto 流尽的失败流程与罚金。
4. 拉杆 3 次（余额变为负数后仍可操作），旧尸体吊走、新尸体落下。
5. 五种 Attribute 的外观都能辨认；开启系统"减少动态效果"后 Spectral 静止、通电不闪白。
6. 静音开关、首次 Accept 后有声音。
7. 场景内连续切开 6 具以上吊尸，Loose_Part 数不超过 60，帧率稳定。
8. 通过 `node scripts/dev-server.mjs` 访问 `http://127.0.0.1:5173/apps/ghoul-hospital/`，以及把仓库推到 GitHub Pages 后访问同一路径，两者表现一致。
