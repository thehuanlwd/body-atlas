// Ghoul Hospital 的全部可调常量。
// 数值来源：.kiro/specs/clocktower-lab-game/design.md 的「配置常量」表、「场景布局常量」和物理小节。
// 本文件是纯 ES Module，不访问 DOM，可直接在 Node 中 import。

// ---------- 舞台与场景（Scene 单位） ----------

/** Scene 逻辑宽度（需求 Glossary: Scene）。 */
export const SCENE_W = 1600;
/** Scene 逻辑高度。 */
export const SCENE_H = 900;

/** Scene_Bounds：Loose_Part 允许运动的矩形。左右为面板内侧边缘，底边 880 以下为地面带。 */
export const BOUNDS = Object.freeze({ left: 200, right: 1400, top: 0, bottom: 880 });

/**
 * Body_Transform：Body_Space → Scene 的仿射变换，旋转 −90°、缩放 0.72。
 * Body_Space 中心 (280, 460) 映射到 Scene (800, 610)：tx = 800 − 460·0.72，ty = 610 + 280·0.72。
 */
export const BODY_TRANSFORM = Object.freeze({ tx: 468.8, ty: 811.6, s: 0.72, rot: -90 });

/** 左侧面板 Left_Panel（Supplies）的 x 范围。 */
export const LEFT_PANEL = Object.freeze({ x0: 0, x1: 200 });
/** 右侧面板 Right_Panel（Tools）的 x 范围。 */
export const RIGHT_PANEL = Object.freeze({ x0: 1400, x1: 1600 });

/** 手术台 Operating_Table 的矩形（桌腿落在地面带，只作背景）。 */
export const TABLE_RECT = Object.freeze({ x0: 440, x1: 1160, y0: 395, y1: 830 });

/** 吊尸挂点的 x 坐标，3 具 Hanging_Body 各一个。 */
export const HANG_X = Object.freeze([500, 800, 1100]);
/** 钩子所在的 y 坐标。 */
export const HOOK_Y = 0;
/** 躯干命中矩形：以 (挂点 x, cy) 为中心、宽 w、高 h 的矩形，Slash 判定使用。 */
export const HANG_TORSO_HIT = Object.freeze({ w: 110, h: 150, cy: 210 });

/** Specimen_Jars 区域（位于 Left_Panel 内）。 */
export const SPECIMEN_JARS_RECT = Object.freeze({ x0: 12, x1: 188, y0: 330, y1: 870 });
/** 标本罐取出件的固定出件点，取出的 Loose_Part 在此以零速度生成。 */
export const JAR_EXIT_POINT = Object.freeze({ x: 240, y: 300 });

/** Ecto_Meter 竖条：水平位置 x，纵向范围 [y0, y1]。 */
export const ECTO_METER = Object.freeze({ x: 1330, y0: 450, y1: 800 });

/** Patient_Label（名牌）的锚点坐标。 */
export const PATIENT_LABEL_POS = Object.freeze({ x: 800, y: 378 });

/** 阶段提示条的顶部 y 坐标，水平居中。 */
export const HINT_Y = 18;

// ---------- 工单、吊尸与金币 ----------

/** Board_Size：Job_Board 每次显示的工单卡片数（需求 5）。 */
export const BOARD_SIZE = 3;

/** Starting_Coins：会话开始时的金币余额（需求 7）。 */
export const STARTING_COINS = 100;

/** Hoist_Cost：每次拉下吊装拉杆扣除的金币（需求 11）。 */
export const HOIST_COST = 15;

/** Parts_Per_Body_Range：单具 Hanging_Body 的部件数范围 [下限, 上限]（需求 10.4）。 */
export const PARTS_PER_BODY_RANGE = Object.freeze([4, 12]);

/**
 * Attribute_Weights：spare 部件的属性概率，单位为百分比，合计 100（需求 20.2）。
 * 键的顺序与设计文档一致。
 */
export const ATTRIBUTE_WEIGHTS = Object.freeze({
  Common: 50,
  Withered: 20,
  Cursed: 12,
  Cracked: 12,
  Spectral: 6,
});

/**
 * Loose_Part 掉落时的初始运动（设计文档 logic/spares.js 的 spawnKinematics，数值由任务 4.1 指定）。
 * SPAWN_JITTER：相对躯干中心的位置抖动半径，Scene 单位。
 * SPAWN_VX：水平初速度区间，Scene 单位每秒。
 * SPAWN_VY：竖直初速度区间，Scene 单位每秒，负值向上。
 * SPAWN_AV：初始角速度区间，度每秒。
 */
export const SPAWN_JITTER = 20;
export const SPAWN_VX = Object.freeze([-260, 260]);
export const SPAWN_VY = Object.freeze([-520, -180]);
export const SPAWN_AV = Object.freeze([-360, 360]);

/** Tip_Rate：Stars 为 5 时小费占报酬的比例（需求 22.9）。 */
export const TIP_RATE = 0.25;

/** Penalty_Rate：工单失败时罚金占报酬的比例（需求 9）。 */
export const PENALTY_RATE = 0.2;

// ---------- Ecto 与标本罐 ----------

/** Ecto_Max：Ecto_Level 的上限和接诊时的初始值（需求 8）。 */
export const ECTO_MAX = 100;

/** Ecto_Drain_Rate：Ecto_Level 每秒流失量，满值约 125 秒流尽（需求 8.1）。 */
export const ECTO_DRAIN_RATE = 0.8;

/** Jar_Capacity：Specimen_Jars 的容量上限（需求 15）。 */
export const JAR_CAPACITY = 12;

// ---------- 评价 ----------

/** Max_Distance：Part_Score 降为 0 的 Distance_Error 阈值，Body_Space 单位（需求 22）。 */
export const MAX_DISTANCE = 120;

/** Max_Rotation：Part_Score 降为 0 的 Rotation_Error 阈值，单位为度（需求 22）。 */
export const MAX_ROTATION = 90;

/** Satisfaction_Weights：满意度三项权重，非负且合计为 1（需求 22.7）。 */
export const SATISFACTION_WEIGHTS = Object.freeze({ clause: 0.6, accuracy: 0.3, ecto: 0.1 });

// ---------- 时间与交互 ----------

/** Fixed_Step：物理与 Ecto 流失共用的固定时间步长，单位为秒（需求 13.1）。 */
export const FIXED_STEP = 1 / 60;

/** 每个渲染帧最多执行的 Fixed_Step 数（需求 13.1）。 */
export const MAX_STEPS_PER_FRAME = 5;

/** Loose_Part_Cap：场景中同时存在的 Loose_Part 上限（需求 19）。 */
export const LOOSE_PART_CAP = 60;

/** 到达效果 Arrival_Effect 的时长，单位为秒（需求 6.1，上限 1.2）。 */
export const ARRIVAL_S = 1.0;

/** 通电效果 Activation 的时长，单位为秒（需求 23，上限 2）。 */
export const ACTIVATION_S = 1.6;

/** 消散效果 Fade_Effect 的时长，单位为秒（需求 9.1，上限 1.5）。 */
export const FADE_S = 1.2;

/** 被 Loose_Part_Cap 淘汰的部件的淡出时长，单位为秒（需求 19.4，300 毫秒）。 */
export const EVICT_FADE_S = 0.3;

/** 吊装补间第一段（旧 Batch 上吊出场）的时长，单位为秒（需求 11.4）。 */
export const HOIST_UP_S = 0.6;

/** 吊装补间第二段（新 Batch 下落到挂点）的时长，单位为秒（需求 11.4）。 */
export const HOIST_DOWN_S = 0.7;

/** 吊装补间的竖直行程，单位为 Scene 单位：旧 Batch 向上移出此高度，新 Batch 从此高度落下（设计文档 logic/spares.js 的 hoistTween 默认值）。 */
export const HOIST_LIFT = 460;

/** 有效 Slash 的最短总长度，单位为 Scene 单位（需求 12.4）。 */
export const MIN_SLASH_LENGTH = 40;

/** 滚轮或按键每次旋转 Held_Part 的角度（需求 14.4、14.5）。 */
export const ROTATE_STEP_DEG = 15;

/**
 * 直接旋转已放好的部件（Placed_Part）时每次转的角度。比 Held_Part 的步长细，
 * 因为吸附后的随机偏转只有 5 至 14 度，15 度一步会越转越偏。
 */
export const PLACED_ROTATE_STEP_DEG = 5;

/**
 * 用发条钥匙拧部件时的"手感吸附"：角度离目标角度不超过这个值就直接吸到目标角度，
 * 视为完全对齐（PERFECT）。度。
 */
export const PERFECT_DETENT_DEG = 4;

/** 投掷速度取样的时间窗口，单位为毫秒（需求 14.6）。 */
export const THROW_WINDOW_MS = 100;

/** 投掷速度的上限，单位为 Scene 单位每秒（需求 14.6）。 */
export const THROW_MAX_SPEED = 1500;

// ---------- 物理（Physics_Engine） ----------

/** 重力加速度，Scene 单位每秒²，方向竖直向下（需求 13.2）。 */
export const GRAVITY = 1800;

/** 恢复系数 e，用于碰撞与边界反弹（需求 13.3、13.5）。 */
export const RESTITUTION = 0.35;

/** 触地时切向速度的衰减系数（物理小节）。 */
export const FLOOR_FRICTION = 0.8;

/** 触地时角速度的衰减系数（物理小节）。 */
export const FLOOR_ANG_FRICTION = 0.8;

/** 碰撞或撞墙时法向速度低于该值则不再反弹（置为平均值或 0），单位为 Scene 单位每秒。 */
export const RESTING_SPEED = 50;

/** 醒着的部件以该相向速度撞击休眠部件时，唤醒被撞部件，单位为 Scene 单位每秒。 */
export const WAKE_SPEED = 120;

/**
 * 休眠判定的线速度阈值，单位为 Scene 单位每秒（需求 13.7）。
 * 由任务 5.4 的收敛性质校准：设计表原值 12 时，堆叠在一起的部件残留速度无法累计满静止步数，只能等强制休眠。
 */
export const SLEEP_SPEED = 30;

/** 休眠判定的角速度阈值，单位为度每秒（需求 13.7）。 */
export const SLEEP_ANG = 20;

/** 连续满足休眠阈值的步数，达到后进入休眠（需求 13.7）。 */
export const SLEEP_STEPS = 30;

/**
 * 进入晚期阻尼的部件年龄，单位为 Fixed_Step（物理小节）。
 * 由任务 5.4 的收敛性质校准，设计表原值为 420。较早施加阻尼，使堆叠中的残余抖动更快衰减。
 */
export const LATE_AGE = 120;

/**
 * 强制休眠的部件年龄，单位为 Fixed_Step（物理小节）。
 * 由任务 5.4 的收敛性质校准，设计表原值为 840。原值下少数堆叠样本的最后一个部件要等到 840 步才入睡，离 900 步上限过近。
 */
export const FORCE_SLEEP_AGE = 480;

/** 早期每步速度衰减系数（物理小节，age < LATE_AGE）。 */
export const DAMP_EARLY = 0.998;

/** 晚期每步速度衰减系数（物理小节，age ≥ LATE_AGE）。 */
export const DAMP_LATE = 0.85;

/**
 * 早期每步角速度衰减系数（design.md 未给出数值，由实现选定）。
 * 部件间碰撞不传递角动量，自旋只靠空气阻尼和触地摩擦消耗。取 0.99 时，360°/s 的自旋约 5 秒后降到 20°/s 以下。
 */
export const ANG_DAMP_EARLY = 0.99;

/** 晚期每步角速度衰减系数（design.md 未给出数值，由实现选定，与晚期线速度阻尼 DAMP_LATE 相同）。 */
export const ANG_DAMP_LATE = 0.85;

// ---------- 怪物样式表 ----------

/**
 * 六种 Monster_Type 的样式，键为 monsterType。
 * name 为显示名，skin 为皮肤着色，glow 为轮廓发光色，skinOpacity 为皮肤不透明度（需求 6.6）。
 * 六组颜色互不相同，ghost 的不透明度为 0.6，其余为 1。
 */
export const MONSTERS = Object.freeze({
  vampire: Object.freeze({ name: 'Vampire', skin: '#E6E1F0', glow: '#9B3BD6', skinOpacity: 1 }),
  zombie: Object.freeze({ name: 'Zombie', skin: '#9DBF8A', glow: '#5FD35F', skinOpacity: 1 }),
  mummy: Object.freeze({ name: 'Mummy', skin: '#E8D9B0', glow: '#F2C14E', skinOpacity: 1 }),
  werewolf: Object.freeze({ name: 'Werewolf', skin: '#A98463', glow: '#F28C28', skinOpacity: 1 }),
  ghost: Object.freeze({ name: 'Ghost', skin: '#DDEBFF', glow: '#7FD6FF', skinOpacity: 0.6 }),
  witch: Object.freeze({ name: 'Witch', skin: '#7FB5A8', glow: '#E04FD0', skinOpacity: 1 }),
});
