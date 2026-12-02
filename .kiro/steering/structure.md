# 目录与约定

## 目录职责
- `assets-src/`：手绘 SVG、几何 JSON、对齐参数。修改资产只改这里。
- `pipeline/`：构建与校验脚本（`build-assets.mjs`、`validate-assets.mjs`、`build-morph-targets.mjs`）。
- `packages/body-atlas-assets/`：构建产物，由 `npm run build` 生成，不要手改。
- `packages/body-atlas-core/`：Web SDK，类型定义在 `types.d.ts`。
- `tools/`：可视化编辑器，不打包进游戏。
- `scripts/dev-server.mjs`：本地服务，`/api/save-align` 保存前自动备份到 `assets-src/align/versions/`。
- `docs/`：工作流与集成文档，工作流全貌见 `docs/svg-asset-workflow.md`。

## 资产约定
- 统一 `viewBox="0 0 560 920"`。
- 脏腑为独立闭合 SVG，层级由 `assets-src/layers/organs/meta.json` 的 z-order 控制。
- 男女骨骼、皮肤、七窍各自独立；肌肉共用拓扑，经 TPS 映射到各自轮廓。
- 文件名与部位 ID 使用小写拼音或小写英文，单词间不加空格（例如 `gan.svg`、`xiaochang.svg`）。

## 变更约定
- 改完 `assets-src/` 后必须运行 `npm run build`，通过 `validate-assets.mjs` 校验。
- 不删除 `assets-src/align/versions/` 里的历史版本。
