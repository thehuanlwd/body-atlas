# Body Atlas — 2D 参数化体型调整（捏人系统）工程实施计划

> **适用范围**：`角色内景图鉴项目/body-atlas`（Web 运行时 `@body-atlas/core` + 构建流水线 `pipeline/` + 演示页 `apps/demo/` + 可选编辑器扩展 `tools/svg-studio/`）  
> **核心目标**：在不重绘基础美术、零外部依赖的前提下，为男女双性别 6 大解剖图层（轮廓/血槽、皮肤、肌肉、骨骼、脏腑、七窍）提供类似 3D 游戏捏人系统的**高矮胖瘦实时参数化调节**，达到 **60fps 流畅响应**与**解剖级分层联动质感**。

---

## 1. 核心架构选型：解剖分区形变场 + 运行时 Blendshape 插值

### 1.1 为什么不做整图 `scaleX / scaleY`？
- 直接拉宽/拉高整张 SVG 会导致**头变大饼脸、手掌脚掌畸变、骨头变粗棒、脏腑被拉扁**，一眼廉价。

### 1.2 为什么采用「离线生成极值基型 + 运行时 Blendshape 线性插值」？
- **离线/构建期**：基于男女独立的解剖地标骨架与分区软权重 TPS（Thin-Plate Spline）变形场，为每个体型维度生成与标准基型**拓扑 100% 同构**（相同 SVG 路径命令序列与顶点数）的正/负极值增量 $\Delta$（Morph Targets）。
- **运行时**：拖动任意滑块组合 $w = \{w_1, w_2, \dots, w_k\}$ 时，无需每帧解 TPS 矩阵，直接做纯线性加权叠加：
  $$P(w) = P_{\text{base}} + \sum_{k} \left( \max(w_k, 0)\cdot \Delta_k^{+} + \max(-w_k, 0)\cdot \Delta_k^{-} \right)$$
- **三大优势**：
  1. **极致性能**：单帧顶点叠加耗时 `< 1ms`，拖动滑块稳跑 60fps。
  2. **按需加载零负担**：基型增量打包为独立 `morph.json`，不需要捏人系统的游戏可完全不加载。
  3. **支持美术精修**：若某个自动生成的极值体型（如「丰腴女体」或「魁梧男体」）局部线条不够优美，可直接丢进现有的 `tools/svg-studio/` 用 TPS 锚点/晶格网手工精修覆盖该极值基型，所有中间过渡态自动受益。

---

## 2. 体型滑块维度设计

所有滑块统一归一化在 **`-1.0 ~ +1.0`**，`0` 为当前标准基型（原图零误差还原）。

### 2.1 一期 MVP（5 个核心维度）

| 参数 Key | 中文名 | 负值方向（`-1.0`） | 正值方向（`+1.0`） | 解剖形变规律 |
| :--- | :--- | :--- | :--- | :--- |
| `height` | **身高（头身比）** | 娇小（约 6.5 头身） | 高挑（约 8.5 头身） | 纵向缩放躯干、大腿、小腿；**头部、手掌、脚掌保持近乎等比**；固定足底落地基准线（`y ≈ 898`）不动，避免角色悬空或出画布 |
| `weight` | **胖瘦（体脂）** | 清瘦 / 纤细 | 丰腴 / 壮胖 | 横向及径向膨胀/收窄**腰腹、臀胯、大腿、上臂与面颊**；**锁骨、腕、踝、关节骨点**位移极小 |
| `shoulder` | **肩宽** | 窄肩 / 削肩 | 宽肩 / 虎背 | 控制肩峰横移、锁骨跨度、三角肌与上胸宽度 |
| `hip` | **胯宽 / 臀宽** | 窄胯 | 宽胯 / 梨形 | 控制骨盆外缘、髋部及大腿根部横向跨度 |
| `legRatio` | **腿长比例** | 躯干偏长 | 大长腿（三七分） | 总身高近似不变，上下平滑移动腰线与骨盆分界点，反向补偿躯干与双腿长度 |

### 2.2 二期进阶（3 个精细维度，可选扩展）
- `muscleTone`（**肌量 / 精壮度**）：控制肌肉轮廓鼓起幅度与外轮廓紧致度，区分「精壮健美」与「体脂丰腴」。
- `chest`（**胸围 / 胸腔饱满度**）：男女采用独立权重（男体偏胸肌厚度，女体偏胸部弧线轮廓）。
- `headScale`（**头部比例微调**）：独立微调头身比（写实 ↔ 国漫修长感）。

---

## 3. 六大解剖图层的差异化联动规范（核心质感）

普通 2D 纸娃娃只能变形一层皮，而 Body Atlas 的核心优势是**6 层解剖按真实人体物理规律差异化响应**：

| 图层 | 响应的滑块维度 | 形变策略与注意事项 |
| :--- | :--- | :--- |
| **外轮廓 `base`（`outerD`/`limbD`/`torsoD`）+ 血槽裁切** | 全部维度（100%） | 实时更新 `outerD`、`limbD`、`torsoD` 与 `<clipPath id="body-silhouette-clip">`，确保血液流体液面与皮/肉裁切严丝合缝 |
| **皮肤 `skin`（17 分区 + 分界线）** | 全部维度（100%） | 与 `base` 共享完全一致的体表形变场，保证 17 块皮肤分区边缘与外轮廓零错位 |
| **肌肉 `flesh`（23 肌群）** | 全部维度（`weight` 可配差异系数） | 跟随体表形变场；当 `weight > 0`（偏胖）时可按 `0.78~0.85` 权重略微内收于皮下，体现皮下脂肪间隙感；始终受 `#body-silhouette-clip` 裁切 |
| **骨骼 `skeleton`（18 骨）** | **仅 `height`、`shoulder`、`hip`、`legRatio`**（**严禁跟随 `weight` 体脂！**） | 角色变胖时皮肉外扩、骨骼稳居核心；长骨（肱骨/股骨/胫骨等）优先沿骨轴长度与关节锚点定位缩放，避免骨头被横向压粗；同步刷新 `#skeleton-highlight-overlay` 高亮投影层 |
| **脏腑 `organs`（12 脏腑）** | 锚点平移 + 极微幅等比缩放 | **不做自由路径扭曲**！按解剖腔体绑定锚点（心/肺→胸腔，肝/胃/脾→上腹，肠/膀胱/子宫/肾→中下腹盆腔），仅随锚点平移并做极小幅等比缩放（如 `1 + 0.12*height + 0.08*shoulder`），保持器官形态端正 |
| **七窍 `orifices`（6 区域）** | 头部刚体跟随（`height` / `headScale`） | 绑定头部中心锚点做刚体平移（跟随头顶/下巴位移），保证五官与头型严丝合缝不漂移 |

---

## 4. 数据契约与仓库文件结构扩展

保持 100% 向后兼容：现有 `base/skin/flesh/skeleton/organs/orifices.json` 结构不变，新增独立 `morph` 资产与模块。

```text
body-atlas/
├── assets-src/
│   └── morph/
│       ├── anchors.json                 # 男女独立解剖地标点（~20 对关键点）与各滑块位移规则
│       └── overrides/                   # [可选] 从 svg-studio 手工精修导出的极值基型覆盖
│           ├── male/
│           └── female/
│
├── pipeline/
│   ├── build-morph-targets.mjs          # 新增：基于 anchors.json 生成男女 5 维正负极值 Blendshape 增量
│   ├── build-assets.mjs                 # 扩展：调用 build-morph-targets 并在 manifest.json 登记 morph 包
│   └── validate-assets.mjs              # 扩展：校验基型顶点数量与标准几何 100% 同构、无 NaN
│
├── packages/
│   ├── body-atlas-assets/
│   │   ├── manifest.json                # 新增 assets[gender].morph = { path, targets, bytes }
│   │   ├── male/morph.json              # 男体基型增量包（预估 60~110 KB）
│   │   └── female/morph.json            # 女体基型增量包（预估 60~110 KB）
│   │
│   └── body-atlas-core/
│       ├── morph-engine.js              # 新增：SVG 路径模板解析器 + 60fps 线性 Blendshape 引擎
│       ├── index.js                     # 扩展：loadMorphTargets() / setBodyMorph() / getBodyMorph() / resetBodyMorph()
│       └── types.d.ts                   # 扩展：BodyMorphParams 类型定义
│
└── apps/demo/
    └── demo.js / index.html             # 扩展：捏人滑块面板 + 体型一键预设（清瘦/标准/魁梧/丰腴等）
```

### 4.1 `morph.json` 轻量化存储格式约定
为压缩体积并加速解析，路径变形不存完整 SVG 字符串，而是将每条路径解析为固定模板（命令字符序列 + 坐标数组），`morph.json` 仅存**坐标增量数组**（保留 1 位小数，绝对值 `< 0.1` 归零）：

```json
{
  "version": "morph_v1",
  "gender": "female",
  "axes": ["height", "weight", "shoulder", "hip", "legRatio"],
  "targets": {
    "height_pos": {
      "base": { "outerD": [0, -12.4, ...], "limbD": [...], "torsoD": [...] },
      "skin": { "head": [...], "torso_upper": [...] },
      "flesh": { "neck": [...], "upperPectoralis": [...] },
      "skeleton": { "skull": [...], "ribcage": [...] },
      "organAnchors": { "xin": { "dx": 0, "dy": -14.2, "scale": 1.04 } },
      "orificeOffset": { "dx": 0, "dy": -28.5, "scale": 1.0 }
    }
  }
}
```

### 4.2 `@body-atlas/core` 对外 API 设计
```js
// 1. 按需加载体型基型数据
await atlas.loadMorphTargets();

// 2. 实时设置体型参数（支持局部字段更新，自动 rAF 节流）
atlas.setBodyMorph({
  height: 0.45,     // 高挑
  weight: -0.30,    // 偏瘦
  shoulder: 0.15,
  hip: 0.25,
  legRatio: 0.40,
});

// 3. 读取 / 重置
const current = atlas.getBodyMorph();
atlas.resetBodyMorph();
```

---

## 5. 分阶段实施路线图与验收标准

### Milestone 1：解剖地标定义与基型自动生成（`assets-src/morph/` + `pipeline/`）
- **任务**：
  1. 提取男女 `outerD` 轮廓特征坐标，编写 `assets-src/morph/anchors.json`（涵盖头顶、下巴、颈根、肩峰、腋窝、胸线、腰线、髂嵴、耻骨、肘、腕、膝、踝、足底）。
  2. 实现 `pipeline/build-morph-targets.mjs`：
     - 支持绝对/相对 SVG 路径统一解析为标准浮点坐标序列；
     - 用分区软权重 TPS 分别计算体表场（用于 `base`/`skin`/`flesh`）与骨架场（排除 `weight`，用于 `skeleton`）；
     - 计算脏腑腔体锚点位移与七窍头部刚体位移；
     - 输出 `packages/body-atlas-assets/{male,female}/morph.json` 并接入 `npm run build`。
  3. 扩展 `pipeline/validate-assets.mjs`：校验每个增量数组长度与基准路径坐标点数严格相等、无 `NaN`/异常飞点。
- **验收标准**：`npm run build` 耗时 `< 300ms`，校验全绿，单性别 `morph.json` 体积合理。

### Milestone 2：运行时 60fps Blendshape 引擎（`packages/body-atlas-core/`）
- **任务**：
  1. 实现 `packages/body-atlas-core/morph-engine.js`：缓存解析后的基础路径模板与基准数值数组，执行纯数组线性混合并高速序列化回 `d` 属性。
  2. 在 `packages/body-atlas-core/index.js` 中集成 `loadMorphTargets()` / `setBodyMorph()` / `resetBodyMorph()`，确保：
     - 切换性别时自动保留当前滑块数值并无缝应用到新性别；
     - 同步更新 `#body-silhouette-clip`（血槽裁切）与 `#skeleton-highlight-overlay`（骨骼高亮投影不重影、不错位）；
     - 脏腑点击置顶与常规交互在任意体型下完全正常。
- **验收标准**：连续拖动任意滑块无卡顿（单帧 `< 2ms`），切性别、切 6 大标签页、拖血条、点选高亮全部无错位。

### Milestone 3：演示页捏人工作台与美学调参（`apps/demo/`）
- **任务**：
  1. 在 `apps/demo/` 侧栏新增「体型调整」面板（5 维滑块 + 数值显示 + 重置按钮 + 4~6 个一键体型预设，如「清瘦」「标准」「高挑」「魁梧/丰腴」）。
  2. 在本地预览检查男女双性别在极值（`±1.0`）和组合极值（如 `高+瘦`、`矮+胖`、`宽肩+窄胯`）下 6 大图层的贴合度，微调 `anchors.json` 权重，消除局部挤压或自交。
- **验收标准**：肉眼检查男女 6 层在全滑块区间内过渡自然、无穿帮、无头身比崩坏；确认后同步云盘。

### Milestone 4（二期可选）：`svg-studio` 极值精修闭环与进阶维度
- **任务**：
  1. 在 `tools/svg-studio/` 中加入「基型精修」模式，允许对某个自动生成的极值基型用 TPS/晶格网手工拉顺曲线，保存至 `assets-src/morph/overrides/` 供 `npm run build` 优先读取。
  2. 扩展二期 3 维滑块：`muscleTone`（肌量）、`chest`（胸围）、`headScale`（头身比）。

---

## 6. 新会话快速启动指南

新开一个干净的对话后，直接发送以下指令即可无缝开工：

> 从 Google Drive `角色内景图鉴项目/body-atlas` 拉取项目，先阅读 `docs/body-morphing-plan.md`，我们今天按计划开始实现 2D 参数化体型调整（捏人系统），先从 Milestone 1 和 Milestone 2 做起，做完先给我本地预览效果。
