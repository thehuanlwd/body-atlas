# Body Atlas

**An open-source layered 2D SVG human body: skin, muscle, skeleton, organs and circulation, down to every single bone, muscle and organ. Plus an AI-assisted workflow that lets anyone produce more parts.**

Kiroween 2026 · Category: **Frankenstein**

分层 SVG 人体图鉴：皮肤、肌肉、骨骼、内脏、循环系统五层动态切换。配套一套 "AI 生图 → 色块切割标记 → 矢量化 → 校准烘焙 → 构建" 的工作流，让任何人都能用 agent 快速生成单个骨骼、器官、血管。适用于游戏、健身、医学教育。

## Why "Frankenstein"

本项目把几类互不相干的东西缝在一起：

- 生图模型（用颜色标记掩膜辅助切割）
- 位图到 SVG 的矢量化与几何清洗（Shapely、贝塞尔拟合）
- 开源肌肉拓扑 + TPS（薄板样条）形变映射到自有人体轮廓
- 零依赖 Node.js 构建流水线与按需加载的 Web SDK
- Kiro 的 specs / steering / hooks 驱动整个开发过程

## 目录结构

```
body-atlas/
├── .kiro/                       # Kiro: specs / steering / hooks
├── assets-src/                  # 唯一事实来源（SVG + 几何 + 对齐参数）
│   ├── shared/defs.svg
│   ├── body/{male,female}.json  # 外轮廓 outerD、线稿、三焦分区
│   ├── layers/
│   │   ├── skin/                # 17 皮肤分区（男女独立）
│   │   ├── flesh/               # 23 组肌肉
│   │   ├── skeleton/            # 18 骨骼（男女独立）
│   │   ├── organs/              # 14 个独立 SVG 脏腑 + meta.json（含 z-order）
│   │   └── orifices/            # 6 七窍
│   ├── morph/                   # 体型形变目标
│   └── align/                   # 编辑器导出的对齐参数与自动版本备份
├── pipeline/                    # 零依赖 Node.js 构建工作流
│   ├── build-assets.mjs         # TPS 肌肉烘焙 + 脏腑变换编译 + 按层分包
│   ├── build-morph-targets.mjs
│   └── validate-assets.mjs      # 契约校验
├── packages/
│   ├── body-atlas-assets/       # 构建产物（manifest + 按性别/图层的 JSON）
│   └── body-atlas-core/         # Web SDK（含 types.d.ts）
├── tools/                       # 可视化编辑器：svg-studio、muscle/organ/skeleton 对齐工具
├── apps/                        # 演示应用
├── scripts/dev-server.mjs       # 本地开发服务（含 /api/save-align 与版本回溯）
└── docs/                        # 工作流与集成文档
```

## 快速开始

只需 Node.js `>= 18`，零 npm 依赖，无需 `npm install`。

```sh
npm run build          # 构建并校验资产 → packages/body-atlas-assets/
node scripts/dev-server.mjs
```

按需加载（例如只取轮廓 + 皮肤 + 骨骼，单性别约 160 KB）：

```js
const manifest = await fetch('/assets/manifest.json').then(r => r.json());
const gender = 'female';
const [base, skin, skeleton] = await Promise.all([
  fetch(`/assets/${manifest.assets[gender].base.path}`).then(r => r.json()),
  fetch(`/assets/${manifest.assets[gender].skin.path}`).then(r => r.json()),
  fetch(`/assets/${manifest.assets[gender].skeleton.path}`).then(r => r.json()),
]);
```

## 路线图：在线 AI 资产工作流

把整套工作流做成在线网站：输入部位名，agent 生成参考图与颜色标记掩膜，自动切割、矢量化，进入版本库，并在人体上实时预览。后续支持写实 / 极简风格、SDK 与 API、可选数据接入。详见 `.kiro/specs/ai-asset-workflow/`。

## 使用 Kiro 开发

- `.kiro/steering/`：产品定位、目录与 ID 约定、技术约束
- `.kiro/specs/`：需求、设计、任务拆解
- `.kiro/hooks/`：保存资产源文件时自动构建并校验

## Third-party

肌肉层的初始 SVG 版本来自 [suryamolly/muscle_mapper](https://github.com/suryamolly/muscle_mapper)（MIT），在本项目中经过 TPS 映射、轮廓裁切与二次调整。详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## License

MIT, see [LICENSE](LICENSE).
