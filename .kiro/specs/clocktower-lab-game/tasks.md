# Implementation Plan: Ghoul Hospital (clocktower-lab-game)

## Overview

实现语言为 JavaScript（Node >= 18 ES Modules，浏览器端原生 HTML / CSS / JS），零 npm 依赖。顺序按"最快跑通基本循环"安排：

1. 先写 `apps/ghoul-hospital/src/logic/` 下的纯逻辑模块和对应测试（rng 与手写 PBT 工具、几何与坐标变换、拉链、阶段状态机、备用尸体分配与属性、物理、Loose_Part 淘汰、文案与评价、金币与 Ecto、标本罐、工单选取），最后用 `session.js` 把它们组合成"会话状态 + 命令"模型。
2. 再写数据文件（`jobs.json` ≥ 30 条及其校验测试、评语模板、部件英文名）。
3. 然后是资产加载、舞台缩放与场景渲染（吊尸、病人身体、部件、两侧面板）。
4. 接着接入输入交互（手术刀、拾取放下、拉链、皮瓣、拉杆、电闸、标本罐）。
5. 最后接通 Job_Board → 到达 → 通电 → 评价 / 失败的阶段流程和必需音效。

测试命令：`node --test apps/ghoul-hospital/test/*.test.mjs`（根 `package.json` 增加 `test:ghoul` 脚本，不参与 `npm run build`）。

## Tasks

- [ ] 1. 搭建目录、配置与随机数基础
  - [ ] 1.1 创建 `apps/ghoul-hospital/` 目录骨架与 `src/config.js`
    - 建立 `data/`、`src/logic/`、`src/ui/`、`test/` 目录
    - 在 `src/config.js` 中导出设计文档"配置常量"表中的全部常量：`SCENE_W/H`、`BOUNDS`、`BODY_TRANSFORM`、`BOARD_SIZE`、`STARTING_COINS`、`HOIST_COST`、`ECTO_MAX`、`ECTO_DRAIN_RATE`、`FIXED_STEP`、`MAX_STEPS_PER_FRAME`、`LOOSE_PART_CAP`、`JAR_CAPACITY`、`PARTS_PER_BODY_RANGE`、`ATTRIBUTE_WEIGHTS`、`MAX_DISTANCE`、`MAX_ROTATION`、`SATISFACTION_WEIGHTS`、`TIP_RATE`、`PENALTY_RATE`、各动画时长、`MIN_SLASH_LENGTH`、`ROTATE_STEP_DEG`、`THROW_WINDOW_MS`、`THROW_MAX_SPEED`、物理参数、场景布局常量（吊尸挂点、躯干命中矩形、Specimen_Jars 区域、出件点、Ecto_Meter、Patient_Label 位置）和 `MONSTERS` 样式表
    - 在根 `package.json` 增加 `"test:ghoul": "node --test apps/ghoul-hospital/test/*.test.mjs"`，不改动 `build` 相关脚本
    - _Requirements: 2.2, 6.6, 7.7, 8.1, 13.1, 19.1, 20.2, 22.7, 25.2, 25.3_

  - [ ] 1.2 实现 `src/logic/rng.js`
    - `mix32`（murmur3 fmix32）、`hashString`（FNV-1a）、`deriveSeed`、`batchSeedOf`、`mulberry32`、`rngInt`、`shuffledPrefix`（部分 Fisher–Yates，不修改入参）
    - 全部为 32 位整数运算，不使用 `Math.random`
    - _Requirements: 5.3, 10.7, 10.8, 20.3, 25.1_

  - [ ] 1.3 实现手写性质测试工具 `test/pbt.mjs`
    - `forAll(gen, prop, { runs = 100, seed })`：每次迭代用 `deriveSeed(seed, i)` 生成 caseSeed，失败时抛出含 seed、迭代号、caseSeed 与 JSON 化输入的错误；支持环境变量 `PBT_SEED` 复现
    - 生成器 `g`：`int`、`float`、`bool`、`pick`、`array`、`uniqueArray`、`record`、`angle`、`point`、`oneOf`
    - _Requirements: 25.2_

  - [ ]* 1.4 编写 Batch_Seed 单射的性质测试（`test/rng.test.mjs`）
    - **Property 11: Batch_Seed 单射**
    - **Validates: Requirements 10.7**

  - [ ]* 1.5 编写 rng 单元测试（`test/rng.test.mjs`）
    - 锁定 `mulberry32` 对固定种子的前 5 个输出值，保证浏览器与 Node 逐位一致
    - _Requirements: 10.8, 20.3_

- [ ] 2. 几何、坐标变换与部件表
  - [ ] 2.1 实现 `src/logic/geometry.js`
    - `flattenPath`（绝对 `M L C Z`，遇到其他命令抛出带说明的错误）、`pointInPolygon`、`polylineBBox`、`segmentIntersectsRect`、`polylineLength`
    - _Requirements: 12.4, 13.6, 14.7_

  - [ ] 2.2 实现 `src/logic/transform.js`
    - `bodyToScene`、`sceneToBody`、`bodyAngleToScene`、`sceneAngleToBody`、`normDeg`
    - _Requirements: 14.7, 16.1, 16.4_

  - [ ]* 2.3 编写坐标变换往返的性质测试（`test/transform.test.mjs`）
    - **Property 23: 坐标变换往返**
    - **Validates: Requirements 16.2, 16.3**

  - [ ] 2.4 实现 `src/logic/parts.js`
    - `buildPartTable(skeletonJson, organsJson)`：骨骼 target `{cx, cy, 0}`、脏腑 target `{cx, cy, align.r}`；局部包围盒；`radiusBody = clamp(sqrt(w·h)/2, 8, 85)`；脏腑 `svg` 片段去掉全部 `id="…"` 属性后缓存；`order` = 骨骼顺序后接脏腑 zOrder
    - `sharedPartIds(tableMale, tableFemale)`
    - _Requirements: 4.5, 13.6, 14.9, 14.11, 22.4_

  - [ ]* 2.5 编写几何与部件表单元测试（`test/geometry.test.mjs`、`test/parts.test.mjs`）
    - 读取 `packages/body-atlas-assets/` 两性真实 `base.outerD` 和全部骨骼 `fillD`，`flattenPath` 不抛错；Body_Space `(280, 300)` 在男性轮廓内、`(10, 10)` 在轮廓外
    - 骨骼 18 个、男性脏腑 12 个；脏腑 target 与 `cx, cy, align.r` 一致；碰撞半径 ∈ [8, 85]；Shared_Part_Set 为 28 个 ID
    - _Requirements: 13.6, 14.7, 22.4_

- [ ] 3. 拉链与阶段状态机
  - [ ] 3.1 实现 `src/logic/zipper.js`
    - `ZIPPER_A`、`ZIPPER_B`、`progressFromPoint`（投影并钳制到 [0, 1]）、`handlePoint`、`slitPath`（透镜形开口，progress = 0 返回空串）、`skinClipD`（配合 `clip-rule="evenodd"`）
    - _Requirements: 17.1, 17.2, 17.3, 17.6, 17.9_

  - [ ]* 3.2 编写拉链进度的性质测试（`test/zipper.test.mjs`）
    - **Property 24: 拉链进度钳制且单调**
    - **Validates: Requirements 17.2, 17.3, 17.4**

  - [ ]* 3.3 编写拉链单元测试（`test/zipper.test.mjs`）
    - `slitPath(0) === ''`；`progressFromPoint(ZIPPER_B) === 1`；`progressFromPoint(ZIPPER_A) === 0`
    - _Requirements: 17.3, 17.6_

  - [ ] 3.4 实现 `src/logic/phase.js`
    - `PHASES`、`TRANSITIONS`（含 `loading`/`error` 内部阶段与设计中的全部转换）、`transition(phase, eventType)`（未定义组合返回原阶段）、`LOCKED_PHASES`
    - _Requirements: 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.13, 23.2_

  - [ ]* 3.5 编写阶段状态机的性质测试（`test/phase.test.mjs`）
    - **Property 2: 阶段状态机符合转换表**
    - **Validates: Requirements 3.2, 3.3, 3.7, 3.10, 23.2**

- [ ] 4. 备用尸体分配与超自然属性
  - [ ] 4.1 实现 `src/logic/spares.js`
    - `distributeBatch(batchSeed, partOrder, range)`：3 具尸体各自 `rngInt` 取数量、`shuffledPrefix` 取部件，上限为 `min(range[1], |partOrder| − 1)`
    - `rollAttribute(batchSeed, bodyIndex, partId, weights)`：按累积分布抽取
    - `spawnKinematics`：位置抖动、`vx ∈ [−260, 260]`、`vy ∈ [−520, −180]`、角度与角速度
    - `crackPolygon(bbox, seed)`：包围盒矩形加一道锯齿咬口，全部顶点在包围盒内
    - `hoistTween(t, { up, down, lift })`：先吊走旧 Batch 再落下新 Batch
    - _Requirements: 10.2, 10.3, 10.4, 10.5, 10.6, 10.8, 11.4, 12.5, 20.1, 20.3, 20.8, 26.3_

  - [ ]* 4.2 编写备用尸体分配的性质测试（`test/spares.test.mjs`）
    - **Property 10: 备用尸体分配**
    - **Validates: Requirements 10.2, 10.3, 10.4, 10.5, 10.8, 26.3**

  - [ ]* 4.3 编写吊装补间的性质测试（`test/spares.test.mjs`）
    - **Property 12: 吊装补间**
    - **Validates: Requirements 11.4**

  - [ ]* 4.4 编写属性抽取确定性的性质测试（`test/spares.test.mjs`）
    - **Property 27: 属性抽取确定性**
    - **Validates: Requirements 20.1, 20.3**

  - [ ]* 4.5 编写属性频率分布的性质测试（`test/spares.test.mjs`）
    - **Property 28: 属性频率分布**
    - **Validates: Requirements 20.4**

  - [ ]* 4.6 编写 Cracked 缺口的性质测试（`test/spares.test.mjs`）
    - **Property 29: Cracked 缺口位于包围盒内**
    - **Validates: Requirements 20.8**

  - [ ]* 4.7 编写分配单元测试（`test/spares.test.mjs`）
    - 找到一个种子，使同一 Batch 的两具尸体部件集合有交集
    - _Requirements: 10.6_

- [ ] 5. 轻量物理与 Loose_Part 上限
  - [ ] 5.1 实现 `src/logic/physics.js`
    - `createWorld`、`addBody`（按 `spawnSeq` 有序插入）、`removeBody`（唤醒接触邻居）、`step`（积分 → 2 轮部件间碰撞 → 边界钳制 → 休眠判定，全部按 `spawnSeq` 升序）、`stepsForFrame`、`allAsleep`
    - 晚期阻尼 `LATE_AGE`、强制休眠 `FORCE_SLEEP_AGE`、醒者撞睡者的静态化处理、NaN/Infinity 防御重置
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8, 13.9, 13.10_

  - [ ]* 5.2 编写每帧步数上限的性质测试（`test/physics.test.mjs`）
    - **Property 16: 每帧步数上限**
    - **Validates: Requirements 13.1**

  - [ ]* 5.3 编写物理边界不变量的性质测试（`test/physics.test.mjs`）
    - **Property 17: 物理边界不变量**
    - **Validates: Requirements 13.3, 13.4**

  - [ ]* 5.4 编写物理收敛的性质测试（`test/physics.test.mjs`）
    - **Property 18: 物理收敛**
    - 如未通过，按设计调整 `config.js` 中的物理参数，而不是放宽断言
    - **Validates: Requirements 13.8**

  - [ ]* 5.5 编写物理确定性的性质测试（`test/physics.test.mjs`）
    - **Property 19: 物理确定性**
    - **Validates: Requirements 13.9**

  - [ ]* 5.6 编写物理单元测试（`test/physics.test.mjs`）
    - 单体自由落体一步后 `vy` 增量为 `g·dt`；两圆相向碰撞后分离且法向速度交换并乘恢复系数；地面静止体在第 30 步进入休眠
    - _Requirements: 13.2, 13.5, 13.7_

  - [ ] 5.7 实现 `src/logic/loose-cap.js`
    - `selectEvictions(loose, incoming, cap)`：先按 `spawnSeq` 升序取休眠部件，不足再取醒着的部件
    - _Requirements: 19.1, 19.2, 19.3, 19.7_

  - [ ]* 5.8 编写淘汰选择的性质测试（`test/loose-cap.test.mjs`）
    - **Property 26: Loose_Part 淘汰选择**
    - **Validates: Requirements 19.1, 19.2, 19.3, 19.5, 19.6**

- [ ] 6. 英文文案与评价器
  - [ ] 6.1 实现 `src/logic/text.js`
    - `monsterName`、`describeClause`（四种格式，tiers 用 `" / "` 连接）、`patientLabel`、`partLabel`（Original_Instance 追加 " (original)"）、`jarRow`、`hintFor`（需求 3.11 优先级与 3.12 追加行）、`pickReview`（`{name}` 全部替换）、`coinsText`
    - 部件名缺失时回退为部件 ID；评语星级为空时回退 "{name} has no words."
    - _Requirements: 3.11, 3.12, 4.11, 6.3, 7.1, 15.3, 20.12, 23.9_

  - [ ]* 6.2 编写英文文案格式的性质测试（`test/text.test.mjs`）
    - **Property 5: 英文文案格式**
    - **Validates: Requirements 4.11, 6.3, 15.3, 20.12**

  - [ ]* 6.3 编写评语确定性选择的性质测试（`test/text.test.mjs`）
    - **Property 38: 评语确定性选择**
    - **Validates: Requirements 23.9**

  - [ ]* 6.4 编写文案单元测试（`test/text.test.mjs`）
    - `hintFor` 对需求 3.11 的每个分支和 3.12 的追加行各一个例子；`coinsText(-15) === 'Coins: -15'`
    - _Requirements: 3.11, 3.12, 7.1_

  - [ ] 6.5 实现 `src/logic/evaluator.js`
    - `rotationError`、`partScoreCandidate`、`satisfactionOf`、`starsOf`、`evaluate`
    - 按设计的 5 步顺序：选 Scored_Part（并列取 iid 字典序最小）→ accuracy → 条款判定 → clauseRatio / ectoRatio → satisfaction、stars、payout、tip；Attribute 不参与 Part_Score
    - _Requirements: 20.14, 21.1, 21.2, 21.3, 21.4, 21.5, 21.6, 21.7, 22.1, 22.2, 22.3, 22.4, 22.5, 22.6, 22.7, 22.8, 22.9, 22.10_

  - [ ]* 6.6 编写候选分公式的性质测试（`test/evaluator-scoring.test.mjs`）
    - **Property 33: 候选分公式**
    - **Validates: Requirements 22.2, 22.3, 22.4**

  - [ ]* 6.7 编写评价输出方程与范围的性质测试（`test/evaluator-scoring.test.mjs`）
    - **Property 34: 评价输出方程与范围**
    - **Validates: Requirements 22.5, 22.6, 22.7, 22.8, 22.9, 22.10**

  - [ ]* 6.8 编写满意度单调的性质测试（`test/evaluator-scoring.test.mjs`）
    - **Property 35: 满意度单调**
    - **Validates: Requirements 22.11, 22.12**

  - [ ]* 6.9 编写移近目标不降低精度的性质测试（`test/evaluator-scoring.test.mjs`）
    - **Property 36: 移近目标不降低精度**
    - **Validates: Requirements 22.13**

  - [ ]* 6.10 编写评价器单元测试（`test/evaluator-scoring.test.mjs`）
    - 满分示例：全部条款通过、accuracy = 1、ecto = Ecto_Max → satisfaction ≈ 1、stars 5、payout = reward、tip = round(reward·Tip_Rate)
    - Final_Body 为空：accuracy = 0，`replace`/`require`/`keep` 不通过，`forbid` 通过
    - _Requirements: 21.6, 22.16_

  - [ ]* 6.11 编写 Scored_Part 选择的性质测试（`test/evaluator-clauses.test.mjs`）
    - **Property 31: Scored_Part 选择**
    - **Validates: Requirements 21.1**

  - [ ]* 6.12 编写条款语义的性质测试（`test/evaluator-clauses.test.mjs`）
    - **Property 32: 条款语义**
    - **Validates: Requirements 21.2, 21.3, 21.4, 21.5, 21.6, 21.7**

  - [ ]* 6.13 编写属性不影响精度的性质测试（`test/evaluator-clauses.test.mjs`）
    - **Property 30: 属性不影响摆放精度**
    - **Validates: Requirements 20.14**

  - [ ]* 6.14 编写顺序无关与确定性的性质测试（`test/evaluator-clauses.test.mjs`）
    - **Property 37: 顺序无关与确定性**
    - **Validates: Requirements 22.14, 22.15**

- [ ] 7. 金币、Ecto 与标本罐
  - [ ] 7.1 实现 `src/logic/economy.js`
    - `balanceOf`、`coinEvent`（hoist / penalty 为负）、`stepEcto`、`ectoDisplay`（`floor` 整数、`warn` 在 < 25% 时为真）、`throwVelocity`（100 ms 窗口、模长上限 1500、Δt < 1 ms 返回零）
    - _Requirements: 7.2, 7.3, 7.4, 7.5, 7.6, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 14.6_

  - [ ]* 7.2 编写 Ecto 流失的性质测试（`test/economy.test.mjs`）
    - **Property 9: Ecto 流失有界且单调**
    - **Validates: Requirements 8.1, 8.2, 8.3**

  - [ ]* 7.3 编写投掷速度上限的性质测试（`test/economy.test.mjs`）
    - **Property 20: 投掷速度上限**
    - **Validates: Requirements 14.6**

  - [ ]* 7.4 编写 Ecto_Meter 显示值单元测试（`test/economy.test.mjs`）
    - `ectoDisplay` 在 100、24.9、0 时的 ratio、text 与 warn
    - _Requirements: 8.4, 8.5_

  - [ ] 7.5 实现 `src/logic/jars.js`
    - `jarPut(jars, inst, capacity)`（满时 `ok = false`、内容不变）、`jarTake(jars, iid)`，均返回新数组
    - _Requirements: 15.1, 15.2, 15.6, 15.7_

  - [ ]* 7.6 编写标本罐的性质测试（`test/jars.test.mjs`）
    - **Property 22: 标本罐有界与往返**
    - **Validates: Requirements 15.1, 15.2, 15.6**

- [ ] 8. 工单选取与目录校验函数
  - [ ] 8.1 实现 `src/logic/jobs.js`
    - `selectBoard(catalog, sessionSeed, boardIndex, boardSize)`：按 id 排序后 `shuffledPrefix`
    - `validateCatalog(catalog, sharedPartSet)`：返回错误字符串列表，覆盖需求 4.1–4.9 中可机器检查的全部条目（条数、字段、id 唯一、reward 范围、条款数、模板类型、partId、tier、`keep`/`replace` 冲突、`forbid(Common)`、`forbid` 与单一 tier `require` 冲突、模板与怪物覆盖次数、`request.length ≤ 140`、ASCII 可打印文本）
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 5.1, 5.3, 5.5_

  - [ ]* 8.2 编写工单板选取的性质测试（`test/jobs.test.mjs`）
    - **Property 6: 工单板选取**
    - **Validates: Requirements 5.1, 5.3, 5.5**

- [ ] 9. 会话模型 `session.js`
  - [ ] 9.1 实现会话状态、计时器与阶段副作用
    - `createSession`、`tick`（阶段计时器 → Ecto 流失 → 物理一步 → 淘汰淡出计时）、`acceptJob`、`throwSwitch`、`backToBoard`、`canInteract`、`isBodyOpen`
    - 按设计"进入阶段副作用"表实现 `board`（选 Board、Board_Index + 1、移除 Placed_Part、Held 转 Loose）、`arriving`（新 runId、zipper = 0、皮瓣全合、ecto = Ecto_Max、为 Body_Part_Set 每个 ID 生成 Common 的 Placed_Part、`sound:arrival`）、`activating`（记录 Final_Body 与 Ecto）、`evaluation`（调用 `evaluate`、记 payout / tip）、`fading`（payout、tip 置 0、记 penalty、Held 转 Loose）
    - 加载后生成 Session_Seed、Coin_Balance = Starting_Coins、送达 Batch_Index 0 并进入 `board`；命令返回 effects 数组
    - _Requirements: 3.1, 3.2, 3.3, 3.6, 3.7, 3.8, 3.9, 3.10, 3.13, 5.4, 6.4, 6.5, 7.2, 7.3, 7.4, 7.7, 8.1, 9.3, 9.4, 10.2, 10.9, 23.5_

  - [ ] 9.2 实现拉链与皮瓣命令
    - `grabZipper`、`dragZipper`（`sceneToBody` 后 `progressFromPoint`）、`releaseZipper`、内部 `setZipper`（< 1 时合上全部皮瓣；`operating` 中 > 0 → 0 发 `ZIP_CLOSED`；`sewn` 中 → > 0 发 `ZIP_OPENED`）、`toggleFlap`（合上的需 zipper = 1）
    - _Requirements: 3.4, 3.5, 17.2, 17.5, 17.7, 18.1, 18.2_

  - [ ] 9.3 实现部件命令与 Loose_Part 生成
    - `setTool`、`grab`、`moveHeld`（记录速度样本）、`rotateHeld`（±15°）、`release`（按 jars → 病人轮廓 → 世界的落点判定，toast "The jars are full." / "Open the patient first."）、`takeFromJar`（出件点、零速度）
    - 统一的 `spawnLoose(s, insts)`：先 `selectEvictions` 并 `removeBody`、发 `evicted` effect，再分配新 `spawnSeq` 并 `addBody`
    - 实例 `iid`、`partId`、`attribute`、`origin` 创建后不再修改
    - _Requirements: 12.1, 12.2, 14.1, 14.2, 14.4, 14.5, 14.6, 14.7, 14.8, 14.10, 14.11, 14.12, 15.1, 15.2, 15.4, 15.5, 19.1, 19.2, 19.3, 19.4, 19.8_

  - [ ] 9.4 实现 Slash、拉杆与吊装
    - `slash(s, polyline)`：锁定阶段、吊装中或折线长度 < 40 时直接返回；对未切开吊尸做线段-矩形相交；命中则标记 `cut`、按 `rollAttribute` 与 `spawnKinematics` 生成 `spare` 实例并 `spawnLoose`、发 `sound:slash`；不读写病人与已有实例
    - `pullLever(s)`：`operating` 且 `!hoist.active` 时扣 Hoist_Cost、Batch_Index + 1、生成新 Batch、启动 `hoistTween`；`tick` 中补间结束时移除旧 Batch 并解除冷却
    - _Requirements: 7.2, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 12.4, 12.5, 12.6, 12.8, 12.9_

  - [ ]* 9.5 编写拉链驱动缝合与重开的性质测试（`test/session-flow.test.mjs`）
    - 测试夹具用 `fs` 读取 `packages/body-atlas-assets/male/*.json` 构建会话，工单用测试内的小型 catalog
    - **Property 3: 拉链驱动缝合与重开**
    - **Validates: Requirements 3.4, 3.5**

  - [ ]* 9.6 编写锁定阶段忽略操作的性质测试（`test/session-flow.test.mjs`）
    - **Property 4: 锁定阶段忽略操作**
    - **Validates: Requirements 3.13, 11.2**

  - [ ]* 9.7 编写接诊初始化的性质测试（`test/session-flow.test.mjs`）
    - **Property 7: 接诊初始化**
    - **Validates: Requirements 6.4, 6.5**

  - [ ]* 9.8 编写金币累加不变量的性质测试（`test/session-flow.test.mjs`）
    - 同时覆盖 `balanceOf` 纯函数层面和会话层面（n 次有效 `pullLever`）
    - **Property 8: 金币累加不变量**
    - **Validates: Requirements 7.2, 7.3, 7.4, 7.5, 7.6**

  - [ ]* 9.9 编写拉链未全开时皮瓣全合的性质测试（`test/session-flow.test.mjs`）
    - **Property 25: 拉链未全开时皮瓣全合**
    - **Validates: Requirements 17.7**

  - [ ]* 9.10 编写会话流程单元测试（`test/session-flow.test.mjs`）
    - 加载后初始状态；拉闸记录 Final_Body；Ecto 流尽进入 `fading`、扣罚金、Held 转 Loose；Back 清空 Placed 但保留 jars 与 batch；皮瓣在 zipper < 1 时拒绝翻开；Accept 返回 `sound:arrival` effect
    - _Requirements: 3.1, 3.6, 3.8, 3.9, 6.1, 9.3, 9.4, 10.9, 15.5, 18.1, 18.2_

  - [ ]* 9.11 编写拉杆不影响现有部件的性质测试（`test/session-parts.test.mjs`）
    - **Property 13: 拉杆不影响现有部件**
    - **Validates: Requirements 11.6**

  - [ ]* 9.12 编写 Slash 命中判定的性质测试（`test/session-parts.test.mjs`）
    - **Property 14: Slash 命中判定且无旁路影响**
    - **Validates: Requirements 12.4, 12.8, 12.9**

  - [ ]* 9.13 编写切开生成且幂等的性质测试（`test/session-parts.test.mjs`）
    - **Property 15: 切开生成且幂等**
    - **Validates: Requirements 12.5, 12.6, 20.1**

  - [ ]* 9.14 编写实例身份不变的性质测试（`test/session-parts.test.mjs`）
    - **Property 21: 实例身份不变**
    - **Validates: Requirements 14.12**

  - [ ]* 9.15 编写部件命令单元测试（`test/session-parts.test.mjs`）
    - 冷却中拉杆无效、连续 10 次拉杆均生效；抓取 / 放入 / 拒绝放入 / 同 ID 双实例；`rotateHeld` ±15°；出罐位置与零速度；填满 60 个 Loose_Part 后三种来源各生成一次都不超限
    - _Requirements: 11.2, 11.3, 11.5, 11.7, 14.1, 14.2, 14.4, 14.5, 14.7, 14.8, 14.10, 14.11, 15.4, 19.4, 19.8_

  - [ ]* 9.16 编写纯度扫描测试（`test/purity.test.mjs`）
    - 静态扫描 `src/logic/*.js`：无 `document`、`window`、`fetch`、`localStorage`、`Math.random`、`performance` 引用，全部 `import` 为相对路径
    - _Requirements: 1.1, 7.7, 15.5, 25.1_

- [ ] 10. Checkpoint - 逻辑层完成
  - 运行 `node --test apps/ghoul-hospital/test/*.test.mjs`，Ensure all tests pass, ask the user if questions arise.

- [ ] 11. 游戏数据文件
  - [ ] 11.1 编写 `data/jobs.json`
    - 至少 30 条原创英文 Job，六种 Monster_Type 各 ≥ 3 条，四种 Clause 模板各 ≥ 3 条，partId 只用 Shared_Part_Set，reward 20–200，`request` ≤ 140 字符，不含第三方商标或角色名
    - _Requirements: 2.9, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9_

  - [ ] 11.2 编写 Job_Catalog 校验测试（`test/jobs.test.mjs`）
    - 从两性 manifest 对应的骨骼与脏腑 JSON 求 Shared_Part_Set，对真实 `data/jobs.json` 运行 `validateCatalog` 期望零错误
    - 手工构造若干坏 Job，每个触发对应的一条错误
    - _Requirements: 4.10_

  - [ ] 11.3 编写 `data/reviews.json` 与 `data/part-names.json`
    - 评语：Stars 0–5 每级 ≥ 2 条英文模板，5 星含 "IT'S ALIVE!"，可含 `{name}`
    - 部件名：两性全部骨骼与脏腑 ID 的英文显示名，性别专属器官使用中性解剖学名称
    - _Requirements: 20.13, 23.8_

  - [ ]* 11.4 编写数据与配置单元测试（`test/data.test.mjs`）
    - 评语每级 ≥ 2 条且 5 星含 "IT'S ALIVE!"；部件名覆盖两性全部 ID；三份数据为 ASCII 可打印文本；`MONSTERS` 六组颜色互异且 ghost 不透明度 0.6；`ATTRIBUTE_WEIGHTS` 非负合计 100；`ARRIVAL_S ≤ 1.2`、`ACTIVATION_S ≤ 2`、`FADE_S ≤ 1.5`、`HOIST_UP_S + HOIST_DOWN_S ≤ 1.5`
    - _Requirements: 6.6, 11.4, 20.2, 20.13, 23.3, 23.8_

- [ ] 12. 资产加载、舞台与入口
  - [ ] 12.1 实现 `src/ui/loader.js`
    - `loadAll({ assetBase, dataBase, gender })`：先取 manifest，再并行取该性别 5 个图层和 3 个数据文件；URL 用 `new URL(rel, baseURI)` 解析；任一 `!res.ok`、缺少 manifest 条目或 JSON 解析失败都抛出 `LoadError`
    - `fetch` 与 `baseURI` 以参数注入（默认取全局），便于在 Node 中测试
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.6_

  - [ ]* 12.2 编写加载器单元测试（`test/loader.test.mjs`）
    - 注入假 `fetch`：请求集合恰为 manifest + 5 个图层 + 3 个数据文件；依次让每个请求返回 404 或非法 JSON，`loadAll` 均抛出 `LoadError`
    - _Requirements: 1.2, 1.3, 1.4, 1.5_

  - [ ] 12.3 实现 `src/ui/stage.js`、`index.html` 与基础 `style.css`
    - `fitStage(vw, vh)` 为纯函数（模块顶层不访问 DOM）；`applyStage`、`clientToScene`
    - `index.html`：标题 "Ghoul Hospital"、1600×900 `#stage`、`svg#world`、两侧面板容器、`svg#overlay`、hint / toast / flash / modal 容器、`<script type="module" src="./src/main.js">`，页脚注明肌肉层来自 muscle_mapper (MIT) 并链接 `../../THIRD_PARTY_NOTICES.md`
    - `style.css`：舞台缩放与居中黑边、层级 z-index、卡片浮层基础样式、`prefers-reduced-motion` 分支占位
    - _Requirements: 2.5, 2.6, 2.8, 2.10, 25.4_

  - [ ]* 12.4 编写舞台等比适配的性质测试（`test/stage.test.mjs`）
    - 另含例子 `fitStage(1280, 720).scale === 0.8`
    - **Property 1: 舞台等比适配**
    - **Validates: Requirements 2.5, 2.6**

  - [ ] 12.5 实现 `src/main.js` 启动流程与加载错误卡片
    - 在 `src/ui/overlays.js` 中先实现 `showLoadError()`，显示 "Failed to load hospital supplies. Please reload."，详情只写 `console.error`
    - `main.js`：`loadAll` → `buildPartTable` → 运行时 `validateCatalog` 剔除坏 Job（剩余少于 Board_Size 视为加载失败）→ `createSession`；失败则显示错误卡片且不启动主循环
    - 主循环：`requestAnimationFrame`、`frameDt` 钳到 0.25 s、`stepsForFrame` 每帧最多 5 步、逐步 `tick(FIXED_STEP)` 并收集 effects；窗口 resize 时调用 `applyStage`
    - _Requirements: 1.5, 3.1, 13.1, 2.5_

- [ ] 13. 场景渲染
  - [ ] 13.1 实现 `src/ui/scene-svg.js`
    - 生成 `<defs>`：`organ-shadow`、`attr-withered`、`attr-cursed`、`spectral-anim`、`spectral-static`、六个 `glow-<monster>`、`body-clip`、`half-L`/`half-R`、`skin-open-clip`
    - 绘制医院背景墙、天花板与钩子、3 具卡通缝合人偶 Hanging_Body（未切开 / 已切开的缝线空壳两种外观，按 hoist 偏移 y）、手术台、Ecto_Meter（条形 + 整数值 + 低于 25% 的闪烁警示 class）、Patient_Label
    - 在 `style.css` 中追加场景相关样式；全部为卡通风格，无血液或伤口
    - _Requirements: 2.1, 2.7, 6.3, 8.4, 8.5, 10.1, 12.7, 20.6, 20.7, 20.9, 20.10, 20.11_

  - [ ] 13.2 实现 `src/ui/patient-view.js`
    - 按设计的 9 层结构绘制 Patient_Body：`body-base`、`flesh-static`、`cavity`、`placed-under`、4 片 `flap`、`skin`（`skin-open-clip`）、`lineart`、`zipper`（拉头 / `sewn` 时的十字缝线）、`placed-over`
    - 按 Monster_Type 设置皮肤着色、轮廓发光与不透明度；`board` 阶段显示无着色盖布、隐藏名牌
    - Zipper_Progress < 1 时隐藏两个 placed 层；在 `style.css` 中追加皮瓣 300 ms 水平翻转与背面色样式
    - _Requirements: 6.2, 6.7, 17.1, 17.6, 17.8, 18.3, 18.4, 18.5, 18.6_

  - [ ] 13.3 实现 `src/ui/parts-view.js`
    - Part_Instance 节点池：按状态挂到 loose / held / placed-under / placed-over 层，Jarred 时移出 DOM 并缓存
    - 骨骼与脏腑节点结构按设计；Scene 空间节点乘 `Body_Transform.s`；Withered / Cursed 滤镜、Cracked 的 `crack-<iid>` clipPath、Spectral 叠加层（reduced-motion 用静态渐变）
    - `sync(session)` 只更新脏节点；`evicted` effect 触发 300 ms 淡出后移除；在 `style.css` 中追加部件相关样式
    - _Requirements: 14.3, 14.9, 19.4, 20.5, 20.6, 20.7, 20.8, 20.9, 20.10, 20.11_

  - [ ] 13.4 实现 `src/ui/panels.js`
    - Left_Panel："Supplies" 标题、"Hoist (15 coins)" 拉杆（文字取 `HOIST_COST`）、Coin_Counter "Coins: N"、Specimen_Jars 行列表（`jarRow`）
    - Right_Panel："Tools" 标题、"Hand"、"Knife"（高亮当前工具）、"Throw the Switch"、"Mute"
    - `sync(session)`：拉杆仅在 `operating` 且无冷却时可用，电闸仅在 `sewn` 时可用；在 `style.css` 中追加面板样式
    - _Requirements: 2.2, 2.3, 2.4, 7.1, 11.1, 11.2, 15.3, 23.1, 23.2, 24.4_

  - [ ] 13.5 在 `main.js` 中接入场景与视图同步
    - 启动时构建场景、病人视图、部件视图和面板；每帧在 tick 之后依次调用各视图的 `sync(session)`
    - _Requirements: 2.1, 13.1_

- [ ] 14. 输入交互
  - [ ] 14.1 实现 `src/ui/input.js` 的手形工具与工具切换
    - `#stage` 上统一处理指针事件并 `setPointerCapture`，坐标经 `clientToScene` 换算
    - 工具按钮与 `H`/`K` 键切换，`#stage[data-tool]` 内联 SVG 光标
    - 手形工具命中部件 → `grab`；`pointermove` → `moveHeld`；松开时按 Specimen_Jars 区域矩形给出 `dropZone` 并 `release`；滚轮（60 ms 节流、`preventDefault`）与 `Q`/`E` → `rotateHeld`；`pointercancel` 视为在最后位置松开
    - 在 `overlays.js` 中实现 toast 和悬停 / 抓取时的 "<Part Name> — <Attribute>" tooltip
    - _Requirements: 12.1, 12.2, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 15.1, 15.2, 20.12_

  - [ ] 14.2 实现手术刀 Slash
    - 刀工具按下后每 8 Scene 单位采一点，在 `src/ui/fx.js` 中实时绘制刀痕并在松开后 300 ms 内淡出；松开时调用一次 `slash`
    - _Requirements: 12.3, 12.4, 12.8_

  - [ ] 14.3 实现拉链拖动与皮瓣点击
    - 手形工具下命中顺序：拉链拉头（距离 < 18）→ 部件 → 皮瓣；拖动拉头调用 `dragZipper`，松开调用 `releaseZipper`；点击 `.flap` 调用 `toggleFlap`
    - _Requirements: 17.2, 17.5, 18.1, 18.2_

  - [ ] 14.4 接入面板按钮操作
    - 拉杆 → `pullLever`；电闸 → `throwSwitch`；Specimen_Jars 行点击 → `takeFromJar`；Mute 按钮切换 `session.muted`
    - _Requirements: 3.6, 11.3, 15.4, 23.1, 24.4_

- [ ] 15. 阶段流程接线
  - [ ] 15.1 实现 Job_Board 与接诊到达
    - `overlays.js`：Job_Board 卡片（patientName、Monster_Type 名称、request、"Reward: N coins"、条款描述、"Accept"），点击调用 `acceptJob`
    - `fx.js`：到达烟雾光环 + 病人淡入（`ARRIVAL_S`）；`main.js` 根据 `phase` effect 显示 / 隐藏浮层并更新病人外观与名牌
    - _Requirements: 2.10, 3.2, 3.3, 5.1, 5.2, 6.1, 6.2, 6.3_

  - [ ] 15.2 实现阶段提示与短提示
    - 固定位置的阶段提示条用 `hintFor` 显示 1–2 行；`toast` effect 显示 "Open the patient first." / "The jars are full."
    - _Requirements: 3.11, 3.12, 14.8, 15.2_

  - [ ] 15.3 实现通电效果与 Evaluation_Screen
    - `fx.js`：两次白闪 + 每 120 ms 重新生成的折线闪电（`ACTIVATION_S`）；`prefers-reduced-motion` 下改为静态青色发光
    - `overlays.js`：patientName、5 个 `★`/`☆`、`pickReview` 评语、条款 "Pass"/"Fail"、"Accuracy: N%"、"Payout: N coins"、"Tip: N coins"、Tip > 0 时的 "Exceeded expectations!"、"Back to Job Board"（调用 `backToBoard`）
    - _Requirements: 3.7, 3.9, 23.3, 23.4, 23.5, 23.6, 23.7, 23.9_

  - [ ] 15.4 实现消散效果与失败卡片
    - `fx.js`：病人透明度 1→0 并上漂 20 单位（`FADE_S`）；结束后 `overlays.js` 显示 "<patientName> faded away..."、"Job failed. Penalty: -N coins"、"Back to Job Board"
    - _Requirements: 3.9, 9.1, 9.2_

- [ ] 16. 音效
  - [ ] 16.1 实现 `src/ui/audio.js`
    - `createSoundEngine()` → `{ unlock, play, setMuted }`；用振荡器与噪声 buffer 合成 `arrival`、`slash`、`zap`（各 ≤ 1.5 s），主增益 0.4；不加载音频文件
    - 不支持 Web Audio 或构造 / `resume()` 抛错时变为空操作；`AudioContext` 构造函数可注入以便测试
    - _Requirements: 24.1, 24.2, 24.5, 24.6_

  - [ ]* 16.2 编写音效单元测试（`test/audio.test.mjs`）
    - 注入假 `AudioContext`：`unlock` 前 `play` 不创建节点；`setMuted(true)` 后 `play` 不创建节点；构造函数不存在时 `play` 不抛错
    - _Requirements: 24.3, 24.5, 24.6_

  - [ ] 16.3 接入音效
    - 第一次点击 "Accept" 的处理函数内调用 `unlock()`；`main.js` 消费 `sound` effect 调用 `play`；Mute 开关同步 `setMuted`
    - _Requirements: 6.1, 12.4, 23.3, 24.3, 24.4, 24.5_

- [ ] 17. Checkpoint - 基本循环可玩
  - 运行全部测试并执行 `npm run build`，确认 `build:assets` 与 `validate:assets` 结果与新增游戏前一致；Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 25.3_

- [ ] 18. 女性病人（可选，需求 26）
  - [ ]* 18.1 实现性别切换
    - `config.js` 增加 `FEATURES.femalePatients` 开关；`jobs.js` 校验可选 `gender` 字段；`loader.js` 增加 `loadGender` 按需加载；`session.js` 在 `arriving` 时设置 Patient_Gender 并让后续 Batch 使用新 `order`；未启用时固定 `male`
    - _Requirements: 26.1, 26.2, 26.3, 26.4_

  - [ ]* 18.2 编写性别切换单元测试（`test/gender.test.mjs`）
    - 启用时女性工单生成女性 Body_Part_Set 的 Placed_Part，之后的 Batch 只含女性部件 ID；未启用时忽略 `gender`
    - _Requirements: 26.2, 26.3, 26.4_

- [ ] 19. 怪物体型（可选，需求 27）
  - [ ]* 19.1 接入体型形变
    - `MONSTERS` 每行增加 `morph` 参数（[-1, 1]）；`arriving` 时用 `packages/body-atlas-assets/<gender>/morph.json` 和 `packages/body-atlas-core/morph-engine.js` 形变 `base`、`skin`、`flesh` 的显示路径；Evaluator 继续使用未形变的 Target_Pose
    - _Requirements: 27.1, 27.2, 27.3_

- [ ] 20. 体验加分项（可选，需求 28）
  - [ ]* 20.1 实现吊尸摆动
    - CSS `@keyframes` 让未切开的 Hanging_Body 以 2–4 s 周期、≤ 3° 幅度摆动，命中判定忽略摆动
    - _Requirements: 28.1_

  - [ ]* 20.2 实现扩展音效
    - 落地、拉链拖动、吊装、存入 Specimen_Jars 各一个 ≤ 1 s 的合成音效，由 session effects 触发
    - _Requirements: 28.2_

- [ ] 21. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- 带 `*` 的子任务为可选，可为赶进度跳过。需求 25.2 要求至少提供一些每条运行 100 组输入的性质测试，因此建议至少实现评价器（6.6–6.14）、物理（5.2–5.5）和坐标变换（2.3）的性质测试。
- 11.2（Job_Catalog 校验测试）不是可选项，需求 4.10 明确要求提供。
- 评价器和会话的测试按主题拆成两个文件（`evaluator-scoring` / `evaluator-clauses`，`session-flow` / `session-parts`），以便两组测试可以并行编写；`node --test apps/ghoul-hospital/test/*.test.mjs` 会一并运行。
- 第 13 至 15 组任务多处追加 `style.css`、`overlays.js`、`fx.js`、`main.js`，因此在依赖图中按顺序排开。
- 每个任务都引用具体的需求条目，便于追溯；手动浏览器检查清单见 design.md 的 Testing Strategy，不在本任务列表内。

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "2.1", "2.2", "3.1", "3.4", "5.1", "5.7", "7.1", "7.5"] },
    { "id": 2, "tasks": ["1.3", "2.4", "4.1", "6.1", "6.5", "8.1"] },
    { "id": 3, "tasks": ["1.4", "2.3", "2.5", "3.2", "3.5", "4.2", "5.2", "5.8", "6.2", "6.6", "6.11", "7.2", "7.6", "8.2", "9.1"] },
    { "id": 4, "tasks": ["1.5", "3.3", "4.3", "5.3", "6.3", "6.7", "6.12", "7.3", "9.2"] },
    { "id": 5, "tasks": ["4.4", "5.4", "6.4", "6.8", "6.13", "7.4", "9.3"] },
    { "id": 6, "tasks": ["4.5", "5.5", "6.9", "6.14", "9.4"] },
    { "id": 7, "tasks": ["4.6", "5.6", "6.10", "9.5", "9.11", "9.16"] },
    { "id": 8, "tasks": ["4.7", "9.6", "9.12"] },
    { "id": 9, "tasks": ["9.7", "9.13"] },
    { "id": 10, "tasks": ["9.8", "9.14"] },
    { "id": 11, "tasks": ["9.9", "9.15"] },
    { "id": 12, "tasks": ["9.10"] },
    { "id": 13, "tasks": ["10"] },
    { "id": 14, "tasks": ["11.1", "11.3", "12.1", "12.3", "16.1"] },
    { "id": 15, "tasks": ["11.2", "11.4", "12.2", "12.4", "12.5", "16.2"] },
    { "id": 16, "tasks": ["13.1"] },
    { "id": 17, "tasks": ["13.2"] },
    { "id": 18, "tasks": ["13.3"] },
    { "id": 19, "tasks": ["13.4"] },
    { "id": 20, "tasks": ["13.5"] },
    { "id": 21, "tasks": ["14.1"] },
    { "id": 22, "tasks": ["14.2"] },
    { "id": 23, "tasks": ["14.3"] },
    { "id": 24, "tasks": ["14.4"] },
    { "id": 25, "tasks": ["15.1"] },
    { "id": 26, "tasks": ["15.2"] },
    { "id": 27, "tasks": ["15.3"] },
    { "id": 28, "tasks": ["15.4"] },
    { "id": 29, "tasks": ["16.3"] },
    { "id": 30, "tasks": ["17"] },
    { "id": 31, "tasks": ["18.1", "20.1"] },
    { "id": 32, "tasks": ["18.2", "19.1"] },
    { "id": 33, "tasks": ["20.2"] },
    { "id": 34, "tasks": ["21"] }
  ]
}
```
