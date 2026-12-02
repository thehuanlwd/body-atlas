# Requirements Document

## Introduction

Ghoul Hospital 是 Body Atlas 的一个小游戏演示，放在 `apps/ghoul-hospital/`，用于 Kiroween 2026（Frankenstein 类别）提交。场景是一家闹鬼的怪物医院：玩家扮演一名阴森的医生，病人全是吸血鬼、僵尸、木乃伊、幽灵之类的怪物。玩家在 Job_Board 上挑一张纯文字工单并接单，手术台上的身体随即"变身"为该工单的病人（音效 + 视觉效果 + 名牌）。病人自带一整套默认部件，玩家拉开拉链、翻开主要肌群皮瓣，把部件取出、替换或放回；天花板上挂着的卡通备用尸体可以用手术刀划开，掉出带随机超自然属性的骨骼和脏腑。病人打开期间 Ectoplasm（"Ecto"）会持续流失，归零则病人消散、工单失败。缝合并拉下电闸后，病人按工单条款、摆放精度和剩余 Ecto 给出星级和评语，玩家获得报酬，满分时另有小费。之后回到 Job_Board，单个会话内无限循环。

设计目标是"看起来复杂、实现简单"：
- 工单只是数据（文本 + 可机器校验的条款），全部引用已有的骨骼和脏腑 ID，不新增资产工作。
- 金币只用一个计数器展示存在感：工单给报酬，拉吊装拉杆花钱，允许负数，无商店、无升级、无存档。
- 超自然属性外观只用 SVG 滤镜、填充色调和裁剪路径程序化生成；病人变身只用皮肤着色、轮廓发光和名牌。
- 物理为手写的轻量实现（重力、反弹、墙地碰撞、部件间粗略圆形碰撞）。
- 打分的标准答案来自构建产物中每个部件的 `cx`、`cy`（以及脏腑的 `align.r`），由 `assets-src/align/*.json` 烘焙而来。
- 视觉投入只集中在三处：挂着的备用尸体、手术台上的病人身体、左右两侧的工具与交互面板。Job_Board 和 Evaluation_Screen 用简单的文字卡片浮层实现。
- 全程卡通风格，不出现血液、伤口或伤情文案。

范围约束：一名开发者借助 Kiro 在约 1.5 天内完成（截止 2026-12-04 14:00 PT）。零 npm 依赖、原生 HTML/CSS/JS、Node >= 18 ES Modules，可作为静态站点部署，并在桌面浏览器上用鼠标游玩。标题中带"（可选）"的需求或带 WHERE 子句的条目为加分项，不阻塞提交。游戏内所有面向玩家的文字使用英文，本文档正文使用中文。

## Glossary

- **Ghoul_Hospital**：本游戏应用整体，位于 `apps/ghoul-hospital/`，以静态文件形式运行在浏览器中，游戏内标题为 "Ghoul Hospital"。
- **Scene**：游戏画面的逻辑坐标空间，为固定宽高比的矩形（1600 × 900 逻辑单位），按视口等比缩放显示。
- **Left_Panel**：Scene 左边缘的竖条控制面板，标题为 "Supplies"，放置 Hoist_Lever、Coin_Counter 和 Specimen_Jars。
- **Right_Panel**：Scene 右边缘的竖条控制面板，标题为 "Tools"，放置 "Hand"、"Knife" 工具按钮和 "Throw the Switch" 电闸。
- **Scene_Bounds**：Scene 内允许 Loose_Part 运动的矩形区域，左墙为 Left_Panel 的内侧边缘，右墙为 Right_Panel 的内侧边缘，下方为地面，上方为顶部边界。
- **Body_Space**：Body Atlas 资产的坐标空间，即 `viewBox="0 0 560 920"`。
- **Asset_Loader**：Ghoul_Hospital 中读取 `packages/body-atlas-assets/manifest.json` 及对应性别 `base`、`skin`、`flesh`、`skeleton`、`organs` JSON 的模块。
- **Patient_Gender**：当前病人使用的性别（`male` 或 `female`）。未启用需求 26 时固定为 `male`。
- **Body_Part_Set**：Patient_Gender 下构建产物中的全部骨骼部件（18 个）和全部脏腑部件（该性别 organs 的全部条目）的部件 ID 集合。
- **Shared_Part_Set**：男女两套 Body_Part_Set 的交集，即 18 个骨骼部件 ID 加上 `shen`、`pi`、`fei`、`gan`、`dan`、`wei`、`xin`、`xiaochang`、`dachang`、`pangguang` 共 10 个脏腑部件 ID。
- **Part_Instance**：场景中某个部件 ID 的一个具体实例，带唯一实例 ID、部件 ID、Attribute、Origin 和生成顺序号。同一部件 ID 可以同时存在多个 Part_Instance。Loose_Part、Held_Part、Placed_Part、Jarred_Part 是 Part_Instance 的四种状态。
- **Origin**：Part_Instance 的来源标记，取值为 `patient:<Job_Run_Id>`（某次接诊病人的默认部件）或 `spare`（来自 Hanging_Body）。
- **Original_Instance**：Origin 等于 `patient:<当前 Job_Run_Id>` 的 Part_Instance，即当前病人自带的部件。
- **Target_Pose**：部件 ID 的标准位姿，包含 Body_Space 中的目标中心点（构建产物中的 `cx`、`cy`）和目标角度（骨骼为 0°，脏腑为 `align.r`）。
- **Attribute**：Part_Instance 的超自然属性，取值为 `Common`、`Withered`、`Cursed`、`Cracked`、`Spectral` 之一。
- **Attribute_Weights**：为 `spare` 来源 Part_Instance 抽取 Attribute 的概率，默认 Common 50%、Withered 20%、Cursed 12%、Cracked 12%、Spectral 6%，合计 100%。
- **Monster_Type**：病人的怪物类型，取值为 `vampire`、`zombie`、`mummy`、`werewolf`、`ghost`、`witch` 之一，每种类型带一组皮肤着色、轮廓发光颜色和皮肤不透明度。
- **Job**：一条工单数据，字段为 `id`、`patientName`、`monsterType`、`request`（英文短文本）、`reward`（正整数金币）和 `clauses`（Clause 列表）。
- **Job_Catalog**：存放全部 Job 的数据文件 `apps/ghoul-hospital/data/jobs.json`。
- **Clause**：Job 中一条可机器校验的条款，只允许以下四种模板：`replace(partId)`、`require(partId, tiers[])`、`forbid(tier)`、`keep(partId)`。
- **Job_Board**：`board` 阶段显示的浮层面板，列出 Board_Size 张工单卡片，每张卡片带 "Accept" 按钮。
- **Board_Size**：Job_Board 每次显示的工单卡片数，默认为 3。
- **Board_Index**：本会话中 Job_Board 的显示序号，第一次为 0，之后每次显示加 1。
- **Job_Run_Id**：每次接单生成的唯一序号，本会话第一次接单为 0，之后每次加 1。
- **Session_Seed**：会话开始时生成的随机种子，用于推导 Board、Batch 和评语的全部随机量。
- **Patient**：当前接诊的病人，由所接 Job 的 `patientName`、`monsterType` 和 Patient_Gender 决定外观。
- **Patient_Body**：躺在 Operating_Table 上、由玩家操作的病人身体，使用 Patient_Gender 的 `base` 轮廓、`skin` 和 `flesh` 资产绘制，并按 Monster_Type 着色。
- **Patient_Label**：显示在 Operating_Table 上方的名牌，文字格式为 "<patientName> (<Monster Type>)"，例如 "Count Bonewick (Vampire)"。
- **Arrival_Effect**：接单后病人到达时播放的视觉效果（一圈烟雾光环与 Patient_Body 淡入），时长不超过 1.2 秒。
- **Operating_Table**：Scene 底部的手术台。
- **Body_Transform**：把 Body_Space 坐标映射到 Scene 坐标的仿射变换（平移、等比缩放、旋转），用于绘制 Patient_Body。
- **Hanging_Body**：挂在 Scene 顶部天花板上的卡通备用尸体（ghoul dummy），内部装有一组随机且不齐全的部件 ID，每个 Batch 有 3 具。
- **Batch**：一次送达的 3 具 Hanging_Body。会话开始时送达第一个 Batch，之后每拉一次 Hoist_Lever 送达一个新 Batch。
- **Batch_Index**：Batch 在本会话中的序号，第一个 Batch 为 0，之后每个新 Batch 加 1。
- **Batch_Seed**：由 Session_Seed 和 Batch_Index 确定性推导出的随机种子，决定该 Batch 的 Part_Distribution、Attribute、Cracked 缺口形状和掉落初速度。
- **Part_Distribution**：一个 Batch 内每具 Hanging_Body 各自装有的部件 ID 集合。
- **Parts_Per_Body_Range**：单具 Hanging_Body 装有的部件数范围，默认为 [4, 12]，上限同时不超过 Body_Part_Set 大小减 1。
- **Hoist_Lever**：Left_Panel 上的吊装拉杆，拉下后扣除 Hoist_Cost、把当前 Batch 吊走并送达一个新 Batch。
- **Hoist_Cost**：每次拉下 Hoist_Lever 扣除的金币数，默认为 15。
- **Hoist_Animation**：拉下 Hoist_Lever 后播放的过渡动画，先把当前全部 Hanging_Body 向上吊出 Scene，再让新 Batch 的 3 具 Hanging_Body 从顶部落到悬挂位置。
- **Hoist_Cooldown**：Hoist_Animation 播放期间 Hoist_Lever 处于禁用状态的时段。
- **Coin_Balance**：本会话的金币余额，整数，初始值为 Starting_Coins，允许为负。
- **Starting_Coins**：会话开始时的 Coin_Balance，默认为 100。
- **Coin_Counter**：Left_Panel 上显示 Coin_Balance 的读数，格式为 "Coins: N"。
- **Coin_Ledger**：根据金币事件（拉杆扣费、报酬、小费、罚金）计算 Coin_Balance 的纯函数模块。
- **Specimen_Jars**：Left_Panel 上的部件存储列表，保存 Jarred_Part，在会话内跨工单保留，不写入任何持久化存储。
- **Jar_Capacity**：Specimen_Jars 可保存的 Jarred_Part 数量上限，默认为 12。
- **Jarred_Part**：存放在 Specimen_Jars 中、不参与物理和绘制的 Part_Instance。
- **Ecto_Level**：当前病人的 Ectoplasm 余量，取值范围 [0, Ecto_Max]，显示在 Operating_Table 旁的 Ecto_Meter 上。
- **Ecto_Max**：Ecto_Level 的上限和接诊时的初始值，默认为 100。
- **Ecto_Drain_Rate**：Ecto_Level 的流失速率，默认为每秒 0.8 单位（满值约 125 秒流尽）。
- **Ecto_Meter**：Operating_Table 旁标注 "Ecto" 的竖条读数，显示 Ecto_Level 的条形长度和整数值。
- **Fade_Effect**：Ecto_Level 归零时 Patient_Body 逐渐变透明消散的效果，时长不超过 1.5 秒。
- **Knife_Tool**：手术刀光标模式，在该模式下鼠标拖拽形成 Slash。
- **Hand_Tool**：默认光标模式，用于拾取和放下部件、操作拉链与皮瓣。
- **Slash**：Knife_Tool 模式下从按下到松开鼠标所形成的折线轨迹。
- **Loose_Part**：受物理控制的 Part_Instance。
- **Held_Part**：当前被玩家鼠标抓住的 Part_Instance。
- **Placed_Part**：位于 Patient_Body 内、记录了 Body_Space 位置和角度的 Part_Instance。
- **Loose_Part_Cap**：场景中同时存在的 Loose_Part 数量上限，默认为 60。
- **Physics_Engine**：Ghoul_Hospital 中手写的二维刚体近似模块，以圆形碰撞体处理 Loose_Part 的重力、反弹、墙地碰撞和部件间碰撞。
- **Fixed_Step**：Physics_Engine 和 Ecto_Level 流失计算共用的固定时间步长，为 1/60 秒。
- **Zipper**：Patient_Body 躯干正中线上的拉链，带一个可拖拽的拉头。
- **Zipper_Progress**：拉链打开程度，取值范围 [0, 1]，0 为完全闭合，1 为完全打开。
- **Major_Flap**：拉链打开后可翻开的主要肌群皮瓣，共 4 片：左胸（upperPectoralis + midLowerPectoralis 左半）、右胸、左腹（upperAbdominals + lowerAbdominals + obliques 左半）、右腹。
- **Body_Open**：Zipper_Progress 等于 1 且 4 片 Major_Flap 全部处于翻开状态的状态。
- **Game_Phase**：游戏阶段状态机，阶段为 `board`、`arriving`、`operating`、`sewn`、`activating`、`evaluation`、`fading`。
- **Evaluator**：根据 Job、最终 Placed_Part 集合、Target_Pose 表和 Ecto_Level 计算评价结果的纯函数模块。
- **Final_Body**：进入 `activating` 阶段时 Patient_Body 内全部 Placed_Part 的集合，每项含实例 ID、部件 ID、Body_Space 中心点、角度、Attribute 和是否为 Original_Instance。
- **Distance_Error**：Placed_Part 中心点与对应 Target_Pose 中心点在 Body_Space 中的欧氏距离。
- **Rotation_Error**：Placed_Part 角度与对应 Target_Pose 角度之差，归一化到 [0°, 180°]。
- **Max_Distance**：Part_Score 降为 0 时的 Distance_Error 阈值（Body_Space 单位，默认 120）。
- **Max_Rotation**：Rotation_Factor 降为 0 时的 Rotation_Error 阈值（默认 90°）。
- **Part_Score**：单个部件 ID 的摆放得分，取值范围 [0, 100]。
- **Scored_Part**：Evaluator 为 Body_Part_Set 中某个部件 ID 选中的那一个 Placed_Part。
- **Placement_Accuracy**：Body_Part_Set 全部部件 ID 的 Part_Score 平均值除以 100，取值范围 [0, 1]。
- **Clause_Pass_Ratio**：Job 中通过的 Clause 数除以 Clause 总数，取值范围 [0, 1]。
- **Ecto_Ratio**：进入 `activating` 阶段时 Ecto_Level 除以 Ecto_Max，取值范围 [0, 1]。
- **Satisfaction_Weights**：满意度三项权重，默认 Clause 0.6、Accuracy 0.3、Ecto 0.1，三者非负且合计为 1。
- **Satisfaction**：病人满意度，取值范围 [0, 1]。
- **Stars**：病人给出的星级，取值为 0 至 5 的整数。
- **Payout**：工单报酬，等于 round(reward × Satisfaction)。
- **Tip**：超出期望时的额外小费，Stars 等于 5 时为 round(reward × Tip_Rate)，否则为 0。
- **Tip_Rate**：小费比例，默认为 0.25。
- **Failure_Penalty**：工单失败时扣除的金币，等于 round(reward × Penalty_Rate)。
- **Penalty_Rate**：罚金比例，默认为 0.2。
- **Review_Templates**：按 Stars 分组的英文评语模板数据，每条模板可含 `{name}` 占位符，替换为 patientName。
- **Evaluation_Screen**：评价阶段显示的浮层，展示星级、评语、条款结果、摆放精度、报酬和小费。
- **Sound_Engine**：用 Web Audio API 合成短音效的模块。
- **Static_Host**：只提供静态文件服务、没有服务端 API 的托管环境（例如 GitHub Pages）。

## Requirements

### Requirement 1: 静态部署与资产加载

**User Story:** 作为黑客松评委，我想打开一个公开网址就能直接游玩，以便不用安装任何东西就能评审作品。

#### Acceptance Criteria

1. THE Ghoul_Hospital SHALL 以原生 HTML、CSS 和 ES Module JavaScript 实现，且不依赖任何 npm 包或服务端 API。
2. THE Asset_Loader SHALL 使用相对 URL 读取 `packages/body-atlas-assets/` 下的 manifest 和图层 JSON，使仓库根目录被 Static_Host 托管时 Ghoul_Hospital 可直接运行。
3. WHEN Ghoul_Hospital 页面加载，THE Asset_Loader SHALL 只请求 manifest 以及 Patient_Gender 对应的 `base`、`skin`、`flesh`、`skeleton`、`organs` 五个图层文件。
4. WHEN Ghoul_Hospital 页面加载，THE Ghoul_Hospital SHALL 使用相对 URL 读取 Job_Catalog、Review_Templates 和部件显示名称数据文件。
5. IF 任一资产或数据文件请求失败或 JSON 解析失败，THEN THE Ghoul_Hospital SHALL 显示英文错误提示 "Failed to load hospital supplies. Please reload." 并停止进入 `board` 阶段。
6. THE Ghoul_Hospital SHALL 只读取构建产物，不修改 `assets-src/` 或 `packages/body-atlas-assets/` 中的任何文件。

### Requirement 2: 场景布局与显示

**User Story:** 作为玩家，我想看到一家阴森又可爱的怪物医院，左边取补给、右边拿工具、中间是手术台，以便一眼明白要从上面取部件、往下面的病人身上放。

#### Acceptance Criteria

1. THE Ghoul_Hospital SHALL 在 Scene 中绘制医院背景、顶部天花板、当前 Batch 的 3 具 Hanging_Body、底部 Operating_Table、Patient_Body、Patient_Label、Ecto_Meter、Left_Panel 和 Right_Panel。
2. THE Ghoul_Hospital SHALL 在 Left_Panel 中显示标题 "Supplies"、标注 "Hoist (15 coins)" 的 Hoist_Lever、Coin_Counter 和 Specimen_Jars 列表，其中 15 取自 Hoist_Cost。
3. THE Ghoul_Hospital SHALL 在 Right_Panel 中显示标题 "Tools"、"Hand" 按钮、"Knife" 按钮和 "Throw the Switch" 电闸。
4. THE Ghoul_Hospital SHALL 在 Right_Panel 中高亮当前生效的工具按钮。
5. WHEN 浏览器视口尺寸变化，THE Ghoul_Hospital SHALL 按视口等比缩放 Scene 并保持 Scene 宽高比不变。
6. WHILE 浏览器视口宽度不小于 1280 像素且高度不小于 720 像素，THE Ghoul_Hospital SHALL 完整显示整个 Scene，包括 Left_Panel 和 Right_Panel。
7. THE Ghoul_Hospital SHALL 以卡通风格绘制所有怪物、备用尸体和部件，且不显示血液、伤口或伤情文案。
8. THE Ghoul_Hospital SHALL 使用英文显示所有面向玩家的文字，包括标题 "Ghoul Hospital"、面板标题、按钮、工单、提示和评价。
9. THE Ghoul_Hospital SHALL 在名称、文案和视觉元素中使用原创内容，不使用第三方商标名称或第三方角色名称。
10. THE Ghoul_Hospital SHALL 把 Job_Board 和 Evaluation_Screen 实现为覆盖在 Scene 上方的文字卡片浮层。

### Requirement 3: 游戏阶段状态机

**User Story:** 作为玩家，我想按"接单 → 病人到达 → 开刀换件 → 缝合 → 通电 → 评价"的顺序推进，以便清楚每一步该做什么。

#### Acceptance Criteria

1. WHEN Ghoul_Hospital 资产和数据加载完成，THE Ghoul_Hospital SHALL 生成 Session_Seed、把 Coin_Balance 设为 Starting_Coins、送达 Batch_Index 为 0 的第一个 Batch 并进入 `board` 阶段。
2. WHEN 玩家在 `board` 阶段点击某张工单卡片的 "Accept" 按钮，THE Ghoul_Hospital SHALL 把该 Job 设为当前 Job、分配新的 Job_Run_Id 并进入 `arriving` 阶段。
3. WHEN `arriving` 阶段的 Arrival_Effect 结束，THE Ghoul_Hospital SHALL 进入 `operating` 阶段。
4. WHEN Zipper_Progress 在 `operating` 阶段从大于 0 变为 0，THE Ghoul_Hospital SHALL 进入 `sewn` 阶段。
5. WHEN 玩家在 `sewn` 阶段拖动 Zipper 拉头使 Zipper_Progress 大于 0，THE Ghoul_Hospital SHALL 回到 `operating` 阶段。
6. WHEN 玩家在 `sewn` 阶段拉下 "Throw the Switch" 电闸，THE Ghoul_Hospital SHALL 记录 Final_Body 和当前 Ecto_Level 并进入 `activating` 阶段。
7. WHEN `activating` 阶段的通电效果结束，THE Ghoul_Hospital SHALL 进入 `evaluation` 阶段并显示 Evaluation_Screen。
8. WHEN Ecto_Level 在 `operating` 阶段降为 0，THE Ghoul_Hospital SHALL 进入 `fading` 阶段。
9. WHEN 玩家在 `evaluation` 或 `fading` 阶段点击 "Back to Job Board" 按钮，THE Ghoul_Hospital SHALL 移除全部 Placed_Part、清空当前 Job 并进入 `board` 阶段。
10. IF 收到当前 Game_Phase 下未定义的阶段转换事件，THEN THE Ghoul_Hospital SHALL 保持当前 Game_Phase 不变。
11. THE Ghoul_Hospital SHALL 在屏幕固定位置用一行英文提示当前阶段的下一步操作，按以下优先级选择：`board` 阶段为 "Pick a job from the board."；`operating` 阶段 Zipper_Progress 小于 1 时为 "Unzip the patient to begin."；`operating` 阶段 Zipper_Progress 等于 1 且 Body_Open 为假时为 "Open the flaps."；`operating` 阶段 Body_Open 为真时为 "Swap the parts, then zip it up."；`sewn` 阶段为 "Throw the switch!"。
12. WHILE Game_Phase 为 `operating` 且当前 Batch 的 3 具 Hanging_Body 均已切开，THE Ghoul_Hospital SHALL 在下一步提示下方追加一行英文提示 "Pull the lever for fresh spares."。
13. WHILE Game_Phase 为 `board`、`arriving`、`activating`、`evaluation` 或 `fading`，THE Ghoul_Hospital SHALL 忽略对 Zipper、Major_Flap、部件、Hanging_Body 和 Specimen_Jars 的操作。

### Requirement 4: 工单数据

**User Story:** 作为开发者，我想把大量工单写成纯数据，以便只加文本就能丰富玩法而不增加资产工作。

#### Acceptance Criteria

1. THE Job_Catalog SHALL 包含至少 30 条 Job。
2. THE Job_Catalog SHALL 为每条 Job 提供 `id`、`patientName`、`monsterType`、`request`、`reward` 和 `clauses` 字段，其中 `id` 在 Job_Catalog 内唯一。
3. THE Job_Catalog SHALL 使每条 Job 的 `reward` 为 20 至 200 之间的整数，`clauses` 含 1 至 4 条 Clause。
4. THE Job_Catalog SHALL 使每条 Clause 只使用 `replace(partId)`、`require(partId, tiers[])`、`forbid(tier)`、`keep(partId)` 四种模板之一。
5. THE Job_Catalog SHALL 使每条 Clause 中的 partId 属于 Shared_Part_Set，tier 和 tiers 中的每个值属于 Attribute 的五个取值，且 `require` 的 tiers 非空。
6. THE Job_Catalog SHALL 使每条 Job 不同时包含针对同一 partId 的 `keep` 与 `replace` Clause。
7. THE Job_Catalog SHALL 使每条 Job 的 `forbid` Clause 不以 `Common` 为参数，并且不与同一 Job 中 tiers 仅含该 tier 的 `require` Clause 同时出现。
8. THE Job_Catalog SHALL 使四种 Clause 模板各自至少出现在 3 条 Job 中，并使 Monster_Type 的六个取值各自至少出现在 3 条 Job 中。
9. THE Job_Catalog SHALL 使每条 Job 的 `patientName` 和 `request` 为原创的英文文本，`request` 不超过 140 个字符。
10. THE Ghoul_Hospital SHALL 提供一个可用 `node --test` 运行的 Job_Catalog 校验测试，检查本需求第 1 至第 9 条中可机器校验的约束。
11. THE Ghoul_Hospital SHALL 为每条 Clause 生成一行英文描述：`replace` 为 "Replace the <Part Name>"，`require` 为 "Needs a <Tier1 / Tier2> <Part Name>"，`forbid` 为 "No <Tier> parts"，`keep` 为 "Keep the original <Part Name>"。

### Requirement 5: 工单面板

**User Story:** 作为玩家，我想在工单面板上挑一份看着有趣的工作接下，以便自己决定下一个病人。

#### Acceptance Criteria

1. WHEN 进入 `board` 阶段，THE Job_Board SHALL 根据 Session_Seed 和 Board_Index 从 Job_Catalog 中选出 Board_Size 条 `id` 互不相同的 Job 并显示为卡片。
2. THE Job_Board SHALL 在每张卡片上显示 patientName、Monster_Type 英文名称、request、"Reward: N coins" 和全部 Clause 的英文描述。
3. WHEN 使用相同的 Session_Seed、相同的 Board_Index 和相同的 Job_Catalog 选取工单，THE Job_Board SHALL 得到相同的 Job 列表（确定性）。
4. WHEN 一个 Job_Board 显示完成，THE Ghoul_Hospital SHALL 把 Board_Index 加 1，供下次进入 `board` 阶段时使用。
5. THE Job_Board SHALL 在 Job_Catalog 条目数不少于 Board_Size 的任意输入下输出恰好 Board_Size 条 `id` 互不相同的 Job（不变量）。

### Requirement 6: 接诊与病人变身

**User Story:** 作为玩家，我想接单后手术台上的身体立刻变成那位怪物病人，以便清楚感到"新病人来了"。

#### Acceptance Criteria

1. WHEN 进入 `arriving` 阶段，THE Ghoul_Hospital SHALL 播放 Arrival_Effect，并由 Sound_Engine 播放一个接诊音效。
2. WHEN 进入 `arriving` 阶段，THE Ghoul_Hospital SHALL 按当前 Job 的 Monster_Type 设置 Patient_Body 的皮肤着色、轮廓发光颜色和皮肤不透明度。
3. WHEN 进入 `arriving` 阶段，THE Ghoul_Hospital SHALL 在 Patient_Label 中显示当前 Job 的 patientName 和 Monster_Type 英文名称。
4. WHEN 进入 `arriving` 阶段，THE Ghoul_Hospital SHALL 把 Zipper_Progress 设为 0、把 4 片 Major_Flap 设为合上状态、把 Ecto_Level 设为 Ecto_Max。
5. WHEN 进入 `arriving` 阶段，THE Ghoul_Hospital SHALL 为 Body_Part_Set 中每个部件 ID 生成 1 个 Placed_Part，其 Attribute 为 `Common`、Origin 为 `patient:<当前 Job_Run_Id>`、位姿等于该部件 ID 的 Target_Pose。
6. THE Ghoul_Hospital SHALL 为六种 Monster_Type 各定义一组互不相同的皮肤着色颜色和轮廓发光颜色，其中 `ghost` 的皮肤不透明度为 0.6，其余类型为 1。
7. WHILE Game_Phase 为 `board`，THE Ghoul_Hospital SHALL 把 Patient_Body 显示为无着色、无名牌的空手术台盖布外观。

### Requirement 7: 金币

**User Story:** 作为玩家，我想看到一个金币计数器随工作和花销变化，以便感受到经营的存在而不必管理复杂经济。

#### Acceptance Criteria

1. THE Coin_Counter SHALL 显示当前 Coin_Balance 的整数值。
2. WHEN 玩家拉下可操作的 Hoist_Lever，THE Coin_Ledger SHALL 从 Coin_Balance 中扣除 Hoist_Cost。
3. WHEN 进入 `evaluation` 阶段，THE Coin_Ledger SHALL 把 Payout 与 Tip 之和加入 Coin_Balance。
4. WHEN 进入 `fading` 阶段，THE Coin_Ledger SHALL 从 Coin_Balance 中扣除 Failure_Penalty。
5. THE Coin_Ledger SHALL 允许 Coin_Balance 为负数，且负数余额不阻止任何操作。
6. FOR ALL 金币事件序列，THE Coin_Ledger SHALL 使 Coin_Balance 等于 Starting_Coins 加上全部事件金额之和（累加不变量）。
7. THE Ghoul_Hospital SHALL 只在内存中保存 Coin_Balance，页面重新加载后 Coin_Balance 恢复为 Starting_Coins。

### Requirement 8: Ectoplasm 流失

**User Story:** 作为玩家，我想看到病人打开期间 Ecto 一点点流失，以便有时间压力但不出现血腥画面。

#### Acceptance Criteria

1. WHILE Game_Phase 为 `operating` 且 Zipper_Progress 大于 0，THE Ghoul_Hospital SHALL 在每个 Fixed_Step 把 Ecto_Level 减少 Ecto_Drain_Rate × Fixed_Step，并钳制到 [0, Ecto_Max]。
2. WHILE Zipper_Progress 等于 0 或 Game_Phase 不为 `operating`，THE Ghoul_Hospital SHALL 保持 Ecto_Level 不变。
3. FOR ALL Fixed_Step 序列和 Zipper_Progress 序列，THE Ghoul_Hospital SHALL 使 Ecto_Level 位于 [0, Ecto_Max] 且随步数单调不增（有界与单调性质）。
4. THE Ecto_Meter SHALL 以与 Ecto_Level / Ecto_Max 成正比的条形长度和向下取整的整数值显示 Ecto_Level。
5. WHILE Ecto_Level 小于 Ecto_Max 的 25%，THE Ecto_Meter SHALL 以闪烁的警示颜色显示条形。
6. THE Ghoul_Hospital SHALL 把 Ecto_Level 流失计算实现为不依赖 DOM 的纯函数，Ecto_Drain_Rate 作为参数传入。

### Requirement 9: 工单失败

**User Story:** 作为玩家，我想在 Ecto 流尽时看到病人消散并承担罚金，以便时间压力有明确后果。

#### Acceptance Criteria

1. WHEN 进入 `fading` 阶段，THE Ghoul_Hospital SHALL 在 Patient_Body 上播放 Fade_Effect。
2. WHEN Fade_Effect 结束，THE Ghoul_Hospital SHALL 显示一张英文失败卡片，内容为 "<patientName> faded away...", "Job failed. Penalty: -N coins"（N 为 Failure_Penalty）和 "Back to Job Board" 按钮。
3. WHEN 进入 `fading` 阶段，THE Ghoul_Hospital SHALL 把该 Job 的 Payout 和 Tip 设为 0。
4. WHEN 进入 `fading` 阶段且存在 Held_Part，THE Ghoul_Hospital SHALL 把该 Held_Part 转为 Loose_Part。

### Requirement 10: 备用尸体与部件分配

**User Story:** 作为玩家，我想天花板上挂着的每具备用尸体里装着随机且不齐全的部件，以便需要在多具尸体、多批补给之间挑选。

#### Acceptance Criteria

1. THE Ghoul_Hospital SHALL 把 Hanging_Body 绘制为挂在钩子上的卡通缝合人偶外观，不显示血液或伤口。
2. WHEN 一个 Batch 被送达，THE Ghoul_Hospital SHALL 根据该 Batch 的 Batch_Seed 为 3 具 Hanging_Body 各生成一个 Part_Distribution 部件 ID 集合。
3. THE Part_Distribution SHALL 使每具 Hanging_Body 的部件 ID 集合是 Body_Part_Set 的真子集。
4. THE Part_Distribution SHALL 使每具 Hanging_Body 的部件数量位于 Parts_Per_Body_Range 内。
5. THE Part_Distribution SHALL 使单具 Hanging_Body 的部件 ID 集合内不含重复的部件 ID。
6. THE Part_Distribution SHALL 允许同一部件 ID 出现在同一 Batch 或不同 Batch 的多具 Hanging_Body 中。
7. THE Ghoul_Hospital SHALL 把 Batch_Seed 计算为 Session_Seed 与 Batch_Index 的确定性函数，使不同 Batch_Index 得到不同的 Batch_Seed。
8. WHEN 使用相同的 Session_Seed、相同的 Batch_Index 和相同的 Body_Part_Set 生成 Part_Distribution，THE Ghoul_Hospital SHALL 得到完全相同的分配结果（确定性）。
9. WHEN 进入 `board` 阶段，THE Ghoul_Hospital SHALL 保持当前 Batch 的 Hanging_Body 状态不变。

### Requirement 11: 吊装拉杆与补货

**User Story:** 作为玩家，我想花一点金币拉下拉杆，把用过的尸体吊走、换一批新的下来，以便继续找需要的部件。

#### Acceptance Criteria

1. WHILE Game_Phase 为 `operating` 且 Hoist_Cooldown 未生效，THE Ghoul_Hospital SHALL 把 Hoist_Lever 显示为可操作状态。
2. WHILE Game_Phase 不为 `operating` 或 Hoist_Cooldown 生效，THE Ghoul_Hospital SHALL 把 Hoist_Lever 显示为禁用状态，并忽略对 Hoist_Lever 的操作。
3. WHEN 玩家在 Hoist_Lever 可操作时拉下 Hoist_Lever，THE Ghoul_Hospital SHALL 扣除 Hoist_Cost、把 Batch_Index 加 1、开始 Hoist_Animation 并使 Hoist_Cooldown 生效。
4. THE Hoist_Animation SHALL 在不超过 1.5 秒内依次完成两段补间：把当前 Batch 的全部 Hanging_Body 向上移出 Scene，再把新 Batch 的 3 具未切开 Hanging_Body 从 Scene 顶部之外移到悬挂位置。
5. WHEN Hoist_Animation 结束，THE Ghoul_Hospital SHALL 移除旧 Batch 的全部 Hanging_Body（包括未切开 Hanging_Body 中尚未掉出的部件）并使 Hoist_Cooldown 失效。
6. WHEN 玩家拉下 Hoist_Lever，THE Ghoul_Hospital SHALL 保持场景中已存在的 Loose_Part、Held_Part、Placed_Part 和 Jarred_Part 的状态不变。
7. THE Ghoul_Hospital SHALL 允许玩家在一次工单中不限次数地拉下 Hoist_Lever。

### Requirement 12: 手术刀与切开

**User Story:** 作为玩家，我想切换成手术刀，一刀划开挂着的备用尸体，以便让里面的骨骼和脏腑掉出来。

#### Acceptance Criteria

1. WHEN 玩家点击 Right_Panel 的 "Knife" 按钮或按下 `K` 键，THE Ghoul_Hospital SHALL 切换到 Knife_Tool 并把光标显示为手术刀图标。
2. WHEN 玩家点击 Right_Panel 的 "Hand" 按钮或按下 `H` 键，THE Ghoul_Hospital SHALL 切换到 Hand_Tool 并把光标显示为手形图标。
3. WHILE Knife_Tool 生效且鼠标左键按下，THE Ghoul_Hospital SHALL 沿鼠标轨迹绘制一条在松开鼠标后 300 毫秒内淡出的刀痕线。
4. WHEN 一次 Slash 的线段与某具未切开 Hanging_Body 的躯干区域相交且 Slash 总长度不小于 40 Scene 单位，THE Ghoul_Hospital SHALL 把该 Hanging_Body 标记为已切开，并由 Sound_Engine 播放一个切开音效。
5. WHEN 一具 Hanging_Body 被标记为已切开，THE Ghoul_Hospital SHALL 在该 Hanging_Body 躯干位置为其 Part_Distribution 中的每个部件 ID 生成 1 个 Origin 为 `spare` 的 Loose_Part，并赋予由 Batch_Seed 决定的初速度、初始角速度和 Attribute。
6. WHEN 一具已切开的 Hanging_Body 再次被 Slash 命中，THE Ghoul_Hospital SHALL 保持该 Hanging_Body 状态不变且不生成新的 Loose_Part。
7. THE Ghoul_Hospital SHALL 把已切开的 Hanging_Body 绘制为躯干带一道缝线开口、内部填充为空的空壳外观。
8. WHILE Hoist_Animation 正在播放，THE Ghoul_Hospital SHALL 忽略 Slash 对所有 Hanging_Body 的命中判定。
9. THE Ghoul_Hospital SHALL 只对 Hanging_Body 进行 Slash 命中判定，Slash 不影响 Patient_Body 和任何 Part_Instance。

### Requirement 13: 轻量物理

**User Story:** 作为玩家，我想看到掉出来的部件受重力下落、弹跳并堆在地上，以便感觉部件是真实的物体。

#### Acceptance Criteria

1. THE Physics_Engine SHALL 以 Fixed_Step 推进模拟，并在每个渲染帧最多执行 5 个 Fixed_Step。
2. WHILE 一个 Loose_Part 未处于休眠状态，THE Physics_Engine SHALL 在每个 Fixed_Step 对该 Loose_Part 施加竖直向下的恒定重力加速度。
3. WHEN 一个 Loose_Part 的碰撞圆越过 Scene_Bounds 的任一边界，THE Physics_Engine SHALL 把该 Loose_Part 推回边界内，并把垂直于该边界的速度分量反向后乘以小于 1 的恢复系数。
4. FOR ALL Fixed_Step 之后的物理状态，THE Physics_Engine SHALL 保证每个 Loose_Part 的碰撞圆完全位于 Scene_Bounds 内（不变量）。
5. WHEN 两个 Loose_Part 的碰撞圆发生重叠，THE Physics_Engine SHALL 沿两圆心连线方向把两个 Loose_Part 分开，并沿该方向交换速度分量后乘以恢复系数。
6. THE Physics_Engine SHALL 为每个 Loose_Part 使用由该部件形状包围盒推导出的单个碰撞圆。
7. WHEN 一个 Loose_Part 的线速度小于休眠速度阈值且角速度小于休眠角速度阈值并持续 30 个 Fixed_Step，THE Physics_Engine SHALL 把该 Loose_Part 置为休眠状态并把速度清零。
8. FOR ALL 由任意 Seed 生成的不超过 Loose_Part_Cap 个 Loose_Part 的初始状态，在没有玩家输入时，THE Physics_Engine SHALL 在 900 个 Fixed_Step（15 秒模拟时间）内使全部 Loose_Part 进入休眠状态（收敛性质）。
9. WHEN 使用相同的初始状态和相同的 Fixed_Step 序列推进，THE Physics_Engine SHALL 产生逐步完全相同的物理状态（确定性）。
10. THE Physics_Engine SHALL 以不依赖 DOM 的纯 JavaScript 模块实现，使其可在 Node.js 中独立运行测试。

### Requirement 14: 拾取、旋转、取出与放入

**User Story:** 作为玩家，我想用鼠标从病人身体里取出部件、或把新部件转好方向放进去，以便完成工单的换件要求。

#### Acceptance Criteria

1. WHEN Hand_Tool 生效且玩家在某个 Loose_Part 上按下鼠标左键，THE Ghoul_Hospital SHALL 把该部件转为 Held_Part 并使其脱离物理模拟。
2. WHILE Body_Open 为真，WHEN Hand_Tool 生效且玩家在某个 Placed_Part 上按下鼠标左键，THE Ghoul_Hospital SHALL 把该部件转为 Held_Part。
3. WHILE 一个部件是 Held_Part，THE Ghoul_Hospital SHALL 让该部件中心跟随鼠标位置，并把该部件绘制在所有其他部件之上。
4. WHILE 一个部件是 Held_Part，WHEN 玩家滚动鼠标滚轮一格，THE Ghoul_Hospital SHALL 把该部件按滚动方向旋转 15°。
5. WHILE 一个部件是 Held_Part，WHEN 玩家按下 `Q` 或 `E` 键，THE Ghoul_Hospital SHALL 把该部件分别逆时针或顺时针旋转 15°。
6. WHEN 玩家在 Patient_Body 轮廓和 Specimen_Jars 区域之外松开 Held_Part，THE Ghoul_Hospital SHALL 把该部件转回 Loose_Part，并赋予最近 100 毫秒鼠标移动推算出的速度，速度大小上限为 1500 Scene 单位每秒。
7. WHILE Body_Open 为真，WHEN 玩家在 Patient_Body 轮廓之内松开 Held_Part，THE Ghoul_Hospital SHALL 把该部件转为 Placed_Part，并用 Body_Transform 的逆变换记录该部件在 Body_Space 中的中心点和角度。
8. IF 玩家在 Body_Open 为假时于 Patient_Body 轮廓之内松开 Held_Part，THEN THE Ghoul_Hospital SHALL 把该部件转回 Loose_Part，并显示英文提示 "Open the patient first."。
9. THE Ghoul_Hospital SHALL 以与 Patient_Body 相同的缩放比例绘制所有 Loose_Part、Held_Part 和 Placed_Part，并在部件视觉上按 Target_Pose 的缩放（脏腑的 `align.sx`、`align.sy`）保持固定大小。
10. THE Ghoul_Hospital SHALL 允许 Placed_Part 放在任意位置和角度，不做吸附对齐。
11. THE Ghoul_Hospital SHALL 允许同一部件 ID 的多个 Part_Instance 同时成为 Placed_Part。
12. THE Ghoul_Hospital SHALL 在 Part_Instance 的整个生命周期内保持其实例 ID、部件 ID、Attribute 和 Origin 不变。

### Requirement 15: 标本罐存储

**User Story:** 作为玩家，我想把取出的部件和用不上的散件存进标本罐，以便留给以后的工单使用。

#### Acceptance Criteria

1. WHILE Game_Phase 为 `operating`，WHEN 玩家在 Specimen_Jars 区域之内松开 Held_Part 且 Jarred_Part 数量小于 Jar_Capacity，THE Ghoul_Hospital SHALL 把该部件转为 Jarred_Part 并从 Scene 中移除其显示。
2. IF 玩家在 Jarred_Part 数量等于 Jar_Capacity 时于 Specimen_Jars 区域之内松开 Held_Part，THEN THE Ghoul_Hospital SHALL 把该部件转回 Loose_Part，并显示英文提示 "The jars are full."。
3. THE Specimen_Jars SHALL 按存入顺序为每个 Jarred_Part 显示一行 "<Part Name> — <Attribute>"。
4. WHILE Game_Phase 为 `operating`，WHEN 玩家点击 Specimen_Jars 中的某一行，THE Ghoul_Hospital SHALL 把对应 Jarred_Part 从 Specimen_Jars 移除，并在 Left_Panel 内侧边缘旁的固定出件点以零速度生成为 Loose_Part。
5. THE Ghoul_Hospital SHALL 在会话内跨工单保留全部 Jarred_Part，且不把 Jarred_Part 写入 `localStorage` 或其他持久化存储。
6. FOR ALL 存入与取出操作序列，THE Ghoul_Hospital SHALL 使 Jarred_Part 数量位于 [0, Jar_Capacity]，且存入后再取出的 Part_Instance 与存入前的实例 ID、部件 ID、Attribute 和 Origin 相同（有界与往返性质）。
7. THE Ghoul_Hospital SHALL 以不依赖 DOM 的纯函数实现 Specimen_Jars 的存入、取出和容量判断逻辑。

### Requirement 16: 坐标变换

**User Story:** 作为开发者，我想 Scene 坐标和 Body_Space 坐标之间的换算准确可逆，以便放下的位置和评价使用同一套坐标。

#### Acceptance Criteria

1. THE Ghoul_Hospital SHALL 提供把 Body_Space 点映射到 Scene 点的函数，以及把 Scene 点映射回 Body_Space 点的逆函数，两者均由 Body_Transform 定义。
2. FOR ALL Body_Space 内的点 p，THE Ghoul_Hospital SHALL 满足"先映射到 Scene 再映射回 Body_Space"得到的点与 p 的距离小于 1e-6（往返性质）。
3. FOR ALL 角度 a，THE Ghoul_Hospital SHALL 满足"Scene 角度换算到 Body_Space 再换算回 Scene"得到的角度与 a 在模 360° 意义下的差小于 1e-6（往返性质）。
4. THE Ghoul_Hospital SHALL 以不依赖 DOM 的纯 JavaScript 模块实现坐标变换函数。

### Requirement 17: 拉链

**User Story:** 作为玩家，我想拖动拉链把病人的皮肤拉开，再拉回去缝合，以便有一个简单又有手感的"开刀/缝合"操作。

#### Acceptance Criteria

1. THE Ghoul_Hospital SHALL 在 Patient_Body 躯干正中线上绘制 Zipper，Zipper 起点位于颈根，终点位于耻骨上缘。
2. WHILE Hand_Tool 生效且玩家按住 Zipper 拉头拖动，THE Ghoul_Hospital SHALL 把 Zipper_Progress 设为鼠标位置在 Zipper 路径上的投影比例。
3. FOR ALL 鼠标位置，THE Ghoul_Hospital SHALL 把计算出的 Zipper_Progress 限制在 [0, 1] 范围内（钳制不变量）。
4. FOR ALL 沿 Zipper 方向单调移动的鼠标位置序列，THE Ghoul_Hospital SHALL 产生单调不减的 Zipper_Progress 序列（单调性质）。
5. WHEN 玩家松开 Zipper 拉头，THE Ghoul_Hospital SHALL 保持当前 Zipper_Progress 不变。
6. WHILE Zipper_Progress 大于 0，THE Ghoul_Hospital SHALL 在 Patient_Body 皮肤层沿 Zipper 显示一条开口，开口长度与 Zipper_Progress 成正比，开口下方露出 flesh 层。
7. WHEN Zipper_Progress 小于 1 且有任一 Major_Flap 处于翻开状态，THE Ghoul_Hospital SHALL 把全部 Major_Flap 置为合上状态。
8. WHILE Game_Phase 为 `sewn`，THE Ghoul_Hospital SHALL 在 Zipper 位置显示缝合线外观。
9. THE Ghoul_Hospital SHALL 以不依赖 DOM 的纯 JavaScript 函数实现 Zipper_Progress 的投影与钳制计算。

### Requirement 18: 主要肌群皮瓣

**User Story:** 作为玩家，我想只翻开几块大的肌群皮瓣就能看到内部，以便不用一块块打开所有肌肉。

#### Acceptance Criteria

1. WHILE Zipper_Progress 等于 1，WHEN Hand_Tool 生效且玩家点击一片合上的 Major_Flap，THE Ghoul_Hospital SHALL 把该 Major_Flap 置为翻开状态。
2. WHEN 玩家点击一片翻开的 Major_Flap 的翻折边，THE Ghoul_Hospital SHALL 把该 Major_Flap 置为合上状态。
3. WHEN 一片 Major_Flap 的状态改变，THE Ghoul_Hospital SHALL 在 300 毫秒内以水平翻转的方式完成该 Major_Flap 的外观切换。
4. THE Ghoul_Hospital SHALL 只为 4 片 Major_Flap 提供翻开操作，其余 flesh 部件保持静态显示。
5. WHILE Body_Open 为真，THE Ghoul_Hospital SHALL 在 Patient_Body 内部显示空腔外观，并在空腔上方绘制全部 Placed_Part。
6. WHILE Zipper_Progress 小于 1，THE Ghoul_Hospital SHALL 隐藏全部 Placed_Part 的显示。

### Requirement 19: Loose_Part 数量上限

**User Story:** 作为开发者，我想限制场景中散落部件的数量，以便多次补货后物理模拟仍然收敛且帧率稳定。

#### Acceptance Criteria

1. WHEN 生成新的 Loose_Part 会使 Loose_Part 数量超过 Loose_Part_Cap，THE Ghoul_Hospital SHALL 在生成前按生成顺序号从旧到新移除处于休眠状态的 Loose_Part，直到生成后的数量不超过 Loose_Part_Cap。
2. IF 移除全部处于休眠状态的 Loose_Part 后生成后的数量仍超过 Loose_Part_Cap，THEN THE Ghoul_Hospital SHALL 按生成顺序号从旧到新继续移除未休眠的 Loose_Part，直到生成后的数量不超过 Loose_Part_Cap。
3. THE Ghoul_Hospital SHALL 只从 Loose_Part 中选取移除对象，保留全部 Held_Part、Placed_Part 和 Jarred_Part。
4. WHEN 一个 Loose_Part 被移除，THE Ghoul_Hospital SHALL 立即把该 Loose_Part 移出 Physics_Engine，并在 300 毫秒内以淡出效果移除该 Loose_Part 的显示。
5. FOR ALL 生成前的 Loose_Part 集合和待生成数量不超过 Loose_Part_Cap 的生成请求，THE Ghoul_Hospital SHALL 使生成完成后的 Loose_Part 数量不超过 Loose_Part_Cap（上限不变量）。
6. FOR ALL 生成请求，THE Ghoul_Hospital SHALL 使被移除的 Loose_Part 数量等于"生成前数量 + 待生成数量 − Loose_Part_Cap"与 0 两者中的较大值（最少移除性质）。
7. THE Ghoul_Hospital SHALL 以不依赖 DOM 的纯函数实现 Loose_Part_Cap 的淘汰选择逻辑。
8. THE Ghoul_Hospital SHALL 把从 Hanging_Body 掉出的部件、从 Specimen_Jars 取出的部件和从 Held_Part 转回的部件都计为生成新的 Loose_Part。

### Requirement 20: 超自然属性

**User Story:** 作为玩家，我想一眼看出部件的超自然属性：干枯发暗、受诅咒泛绿光、开裂缺块，以及偶尔出现的幽光虹彩部件，以便按工单要求挑部件。

#### Acceptance Criteria

1. WHEN 一个 Origin 为 `spare` 的 Part_Instance 被生成，THE Ghoul_Hospital SHALL 根据 Batch_Seed、Hanging_Body 在 Batch 中的序号和部件 ID 按 Attribute_Weights 为该 Part_Instance 抽取一个 Attribute。
2. THE Ghoul_Hospital SHALL 要求 Attribute_Weights 中各值非负且合计为 100%。
3. WHEN 使用相同的 Batch_Seed、Hanging_Body 序号和部件 ID 抽取 Attribute，THE Ghoul_Hospital SHALL 得到相同的 Attribute（确定性）。
4. FOR ALL 不少于 10,000 个由不同 Seed 生成的 `spare` Part_Instance 样本，THE Ghoul_Hospital SHALL 使每个 Attribute 的出现频率与 Attribute_Weights 中对应值的差不超过 3 个百分点（分布性质）。
5. WHILE 一个 Part_Instance 的 Attribute 为 `Common`，THE Ghoul_Hospital SHALL 以构建产物中的原始颜色绘制该 Part_Instance。
6. WHILE 一个 Part_Instance 的 Attribute 为 `Withered`，THE Ghoul_Hospital SHALL 以降低饱和度并向黑色加深的颜色绘制该 Part_Instance。
7. WHILE 一个 Part_Instance 的 Attribute 为 `Cursed`，THE Ghoul_Hospital SHALL 以绿色色调和柔和的绿色外发光绘制该 Part_Instance。
8. WHILE 一个 Part_Instance 的 Attribute 为 `Cracked`，THE Ghoul_Hospital SHALL 用由 Batch_Seed 决定的锯齿状裁剪缺口绘制该 Part_Instance，缺口位于该部件包围盒内。
9. WHILE 一个 Part_Instance 的 Attribute 为 `Spectral`，THE Ghoul_Hospital SHALL 以随时间循环变化的虹彩色相绘制该 Part_Instance。
10. WHERE 浏览器启用 `prefers-reduced-motion: reduce`，THE Ghoul_Hospital SHALL 以静态虹彩渐变绘制 Attribute 为 `Spectral` 的 Part_Instance。
11. THE Ghoul_Hospital SHALL 只用 SVG 滤镜、填充色调和裁剪路径生成全部属性外观，不新增或修改资产文件。
12. WHILE 鼠标悬停在一个 Loose_Part 或 Placed_Part 上或该部件为 Held_Part，THE Ghoul_Hospital SHALL 在该部件附近显示格式为 "<Part Name> — <Attribute>" 的英文提示（例如 "Liver — Cursed"），Original_Instance 在提示末尾追加 " (original)"。
13. THE Ghoul_Hospital SHALL 为 Body_Part_Set 中每个部件 ID 提供一个英文显示名称，供悬停提示、Specimen_Jars、Clause 描述和 Evaluation_Screen 使用。
14. THE Ghoul_Hospital SHALL 只通过 Clause 让 Attribute 影响评价结果，Placement_Accuracy 的计算不使用 Attribute。

### Requirement 21: 条款判定

**User Story:** 作为玩家，我想每条工单要求都有明确的通过/未通过判定，以便知道病人为什么满意或不满意。

#### Acceptance Criteria

1. THE Evaluator SHALL 为 Body_Part_Set 中每个在 Final_Body 中至少有 1 个 Placed_Part 的部件 ID 选出 Part_Score 最高的 Placed_Part 作为 Scored_Part，Part_Score 相同时选实例 ID 字典序最小的一个。
2. THE Evaluator SHALL 在 Final_Body 中至少存在 1 个部件 ID 为 partId 的 Placed_Part 且其中没有 Original_Instance 时，判定 `replace(partId)` 通过。
3. THE Evaluator SHALL 在 Final_Body 中至少存在 1 个部件 ID 为 partId 且 Attribute 属于 tiers 的 Placed_Part 时，判定 `require(partId, tiers)` 通过。
4. THE Evaluator SHALL 在全部 Scored_Part 的 Attribute 都不等于 tier 时，判定 `forbid(tier)` 通过。
5. THE Evaluator SHALL 在 Final_Body 中存在部件 ID 为 partId 的 Original_Instance 时，判定 `keep(partId)` 通过。
6. IF 一条 Clause 不满足本需求第 2 至第 5 条中对应模板的通过条件，THEN THE Evaluator SHALL 判定该 Clause 未通过。
7. THE Evaluator SHALL 输出与 Job 中 Clause 顺序一致的通过/未通过列表。

### Requirement 22: 满意度、星级与报酬

**User Story:** 作为玩家，我想满足要求、摆得准、动作快都能提高病人评价，超出期望时还能拿小费，以便有明确的努力方向。

#### Acceptance Criteria

1. THE Evaluator SHALL 以纯函数实现，输入为 Job、Final_Body、Target_Pose 表、Ecto_Level、Ecto_Max、Max_Distance、Max_Rotation、Satisfaction_Weights 和 Tip_Rate，输出为 Clause 结果列表、每个部件 ID 的 Part_Score、Placement_Accuracy、Satisfaction、Stars、Payout 和 Tip。
2. THE Evaluator SHALL 把单个 Placed_Part 相对其部件 ID 的 Target_Pose 的 Part_Score 候选值计算为 100 × Distance_Factor × Rotation_Factor，其中 Distance_Factor = max(0, 1 − Distance_Error / Max_Distance)，Rotation_Factor = max(0, 1 − Rotation_Error / Max_Rotation)。
3. THE Evaluator SHALL 把 Rotation_Error 计算为两角度差取模 360° 后与 360° 减去该值两者中的较小值，使结果位于 [0°, 180°]。
4. WHEN 一个 Placed_Part 的位姿等于其部件 ID 的 Target_Pose，THE Evaluator SHALL 为该 Placed_Part 给出 Part_Score 候选值 100，使未被移动的 Original_Instance 计为满分。
5. IF Body_Part_Set 中某个部件 ID 在 Final_Body 中没有任何 Placed_Part，THEN THE Evaluator SHALL 为该部件 ID 给出 Part_Score 0。
6. THE Evaluator SHALL 把每个部件 ID 的 Part_Score 取为其 Scored_Part 的 Part_Score 候选值，并把 Placement_Accuracy 计算为 Body_Part_Set 全部部件 ID 的 Part_Score 算术平均值除以 100。
7. THE Evaluator SHALL 把 Satisfaction 计算为 0.6 × Clause_Pass_Ratio + 0.3 × Placement_Accuracy + 0.1 × Ecto_Ratio（系数取自 Satisfaction_Weights），并钳制到 [0, 1]。
8. THE Evaluator SHALL 把 Stars 计算为 floor(Satisfaction × 5 + 0.5)。
9. THE Evaluator SHALL 把 Payout 计算为 round(reward × Satisfaction)，并在 Stars 等于 5 时把 Tip 计算为 round(reward × Tip_Rate)、在 Stars 小于 5 时把 Tip 设为 0。
10. FOR ALL 输入，THE Evaluator SHALL 输出位于 [0, 100] 的 Part_Score、位于 [0, 1] 的 Placement_Accuracy 和 Satisfaction、位于 0 至 5 的整数 Stars、位于 [0, reward] 的 Payout，以及等于 0 或 round(reward × Tip_Rate) 的 Tip（有界不变量）。
11. FOR ALL 固定的 Job、Final_Body 和 Target_Pose 表，THE Evaluator SHALL 使 Satisfaction 随 Ecto_Level 增大而单调不减（单调性质）。
12. FOR ALL 固定的 Placement_Accuracy 和 Ecto_Ratio，THE Evaluator SHALL 使 Satisfaction 随 Clause_Pass_Ratio 增大而单调不减；FOR ALL 固定的 Clause_Pass_Ratio 和 Ecto_Ratio，THE Evaluator SHALL 使 Satisfaction 随 Placement_Accuracy 增大而单调不减（单调性质）。
13. WHEN 对任一 Placed_Part 施加使其 Distance_Error 不增且 Rotation_Error 不增的移动，THE Evaluator SHALL 输出不小于移动前的 Placement_Accuracy（蜕变性质）。
14. FOR ALL Final_Body 中 Placed_Part 的任意排列顺序，THE Evaluator SHALL 输出相同的 Clause 结果、Part_Score、Scored_Part、Placement_Accuracy、Satisfaction、Stars、Payout 与 Tip（顺序无关性质）。
15. WHEN 使用相同的输入调用 Evaluator，THE Evaluator SHALL 输出完全相同的结果（确定性）。
16. WHEN Job 的全部 Clause 通过、Placement_Accuracy 等于 1 且 Ecto_Level 等于 Ecto_Max，THE Evaluator SHALL 输出与 1 相差小于 1e-9 的 Satisfaction、Stars 5、等于 reward 的 Payout 和等于 round(reward × Tip_Rate) 的 Tip（示例）。

### Requirement 23: 通电与评价界面

**User Story:** 作为玩家，我想拉下电闸让病人"复活"，再听病人给出星级和评语并收到报酬，以便每单工作有一个有仪式感的结尾。

#### Acceptance Criteria

1. WHILE Game_Phase 为 `sewn`，THE Ghoul_Hospital SHALL 把 Right_Panel 中的 "Throw the Switch" 电闸显示为可操作状态。
2. WHILE Game_Phase 不为 `sewn`，THE Ghoul_Hospital SHALL 把 Right_Panel 中的 "Throw the Switch" 电闸显示为禁用状态。
3. WHEN 进入 `activating` 阶段，THE Ghoul_Hospital SHALL 播放时长不超过 2 秒的通电效果，效果由屏幕闪白和 Patient_Body 周围的随机折线闪电组成，并由 Sound_Engine 播放一个通电音效。
4. WHERE 浏览器启用 `prefers-reduced-motion: reduce`，THE Ghoul_Hospital SHALL 用不闪烁的静态发光效果替代屏幕闪白。
5. WHEN 进入 `evaluation` 阶段，THE Ghoul_Hospital SHALL 以 `activating` 阶段记录的 Final_Body 和 Ecto_Level 调用 Evaluator。
6. THE Evaluation_Screen SHALL 显示 patientName、以 5 个星形符号表示的 Stars、评语、每条 Clause 的英文描述及 "Pass" 或 "Fail"、"Accuracy: N%"（N 为 Placement_Accuracy × 100 四舍五入的整数）、"Payout: N coins"、"Tip: N coins" 和 "Back to Job Board" 按钮。
7. WHEN Tip 大于 0，THE Evaluation_Screen SHALL 额外显示英文徽章 "Exceeded expectations!"。
8. THE Review_Templates SHALL 为 Stars 的每个取值 0 至 5 提供至少 2 条英文评语模板，其中 Stars 为 5 的模板中至少一条为 "IT'S ALIVE!"。
9. WHEN 显示 Evaluation_Screen，THE Ghoul_Hospital SHALL 根据 Session_Seed 和 Job_Run_Id 从对应 Stars 的 Review_Templates 中确定性地选出一条模板，并把 `{name}` 替换为 patientName 后作为评语显示。

### Requirement 24: 音效

**User Story:** 作为玩家，我想在关键时刻听到短促的音效，以便操作有反馈、氛围更足。

#### Acceptance Criteria

1. THE Sound_Engine SHALL 只用 Web Audio API 合成音效，不加载任何音频文件。
2. THE Sound_Engine SHALL 至少为接诊到达、Slash 切开、通电三类事件各提供一个时长不超过 1.5 秒的音效。
3. WHEN 玩家第一次点击 "Accept" 按钮，THE Sound_Engine SHALL 在该次点击的事件处理中创建或恢复 AudioContext。
4. THE Ghoul_Hospital SHALL 在 Right_Panel 中提供 "Mute" 开关。
5. WHILE "Mute" 开关处于开启状态，THE Sound_Engine SHALL 跳过全部音效播放。
6. IF 浏览器不支持 Web Audio API，THEN THE Sound_Engine SHALL 跳过音效播放并保持游戏其余功能可用。

### Requirement 25: 可测试性与构建兼容

**User Story:** 作为开发者，我想核心逻辑能用 Node 自带的测试工具做性质测试，以便在 1.5 天内也能放心改动。

#### Acceptance Criteria

1. THE Ghoul_Hospital SHALL 把 Evaluator、Physics_Engine、坐标变换、Zipper_Progress 计算、Ecto_Level 流失、Coin_Ledger、Specimen_Jars 逻辑、Batch_Seed 推导与 Part_Distribution、Attribute 分配、Loose_Part_Cap 淘汰逻辑、Job_Board 选取和 Game_Phase 状态机实现为不依赖 DOM 的独立 ES Module。
2. THE Ghoul_Hospital SHALL 提供可用 `node --test` 运行、不依赖任何 npm 包的测试文件，其中性质测试使用由 Seed 驱动的手写伪随机生成器，每条性质至少运行 100 组输入。
3. WHEN 新增 Ghoul_Hospital 后执行 `npm run build`，THE Ghoul_Hospital SHALL 使 `build:assets` 与 `validate:assets` 的结果与新增前一致。
4. THE Ghoul_Hospital SHALL 在页面或 README 中保留肌肉层来自 muscle_mapper（MIT）的署名，并指向仓库根目录的 `THIRD_PARTY_NOTICES.md`。

### Requirement 26: 女性病人（可选）

**User Story:** 作为玩家，我想有些病人是女性体型，以便体验两套不同的资产。

#### Acceptance Criteria

1. WHERE 女性病人功能启用，THE Job_Catalog SHALL 允许 Job 带可选字段 `gender`，取值为 `male` 或 `female`，缺省为 `male`。
2. WHERE 女性病人功能启用，WHEN 进入 `arriving` 阶段，THE Ghoul_Hospital SHALL 把 Patient_Gender 设为当前 Job 的 `gender`，并在该性别资产未加载时按需请求其五个图层文件。
3. WHERE 女性病人功能启用，WHEN Patient_Gender 改变，THE Ghoul_Hospital SHALL 以新的 Body_Part_Set 生成后续 Batch 的 Part_Distribution。
4. WHERE 女性病人功能未启用，THE Ghoul_Hospital SHALL 把 Patient_Gender 设为 `male` 并忽略 Job 的 `gender` 字段。

### Requirement 27: 怪物体型（可选）

**User Story:** 作为玩家，我想不同怪物的体型也略有不同，以便变身效果更明显。

#### Acceptance Criteria

1. WHERE 怪物体型功能启用，THE Ghoul_Hospital SHALL 为每种 Monster_Type 定义一组取值位于 [-1, 1] 的体型参数（height、weight、shoulder、hip、legRatio、muscleTone）。
2. WHERE 怪物体型功能启用，WHEN 进入 `arriving` 阶段，THE Ghoul_Hospital SHALL 使用 `packages/body-atlas-assets/<gender>/morph.json` 和 `packages/body-atlas-core/morph-engine.js` 按当前 Monster_Type 的体型参数形变 Patient_Body 的 `base`、`skin` 和 `flesh` 显示。
3. WHERE 怪物体型功能启用，THE Ghoul_Hospital SHALL 继续以未形变的 Target_Pose 进行 Evaluator 计算。

### Requirement 28: 体验加分项（可选）

**User Story:** 作为玩家，我想要一些额外的氛围细节，以便游戏更有记忆点。

#### Acceptance Criteria

1. WHERE 悬挂摆动功能启用，THE Ghoul_Hospital SHALL 让每具未切开的 Hanging_Body 以周期 2 至 4 秒、幅度不超过 3° 的正弦方式摆动。
2. WHERE 扩展音效功能启用，THE Sound_Engine SHALL 在部件落地、拉链拖动、吊装、存入 Specimen_Jars 四类事件发生时各播放一个时长不超过 1 秒的合成音效。
