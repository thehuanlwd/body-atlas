# Design: AI Asset Workflow (MVP)

## Overview
在现有 `scripts/dev-server.mjs` 与 `tools/svg-studio` 之上，增加"任务 → 掩膜 → 矢量化 → 版本 → 预览"的链路。保持零 npm 依赖。

```
Web UI (tools/svg-studio 扩展)
   │  POST /api/jobs                 创建任务
   │  POST /api/jobs/:id/mask        上传掩膜图
   │  GET  /api/jobs/:id             查询状态与候选 SVG
   │  GET  /api/parts/:layer/:id/versions
   │  POST /api/parts/:layer/:id/rollback
   ▼
Server (scripts/dev-server.mjs + scripts/lib/*)
   ├─ jobs.mjs        任务状态机: created → masked → vectorized → needs_review | ready
   ├─ vectorize.mjs   色值抠图 → 去噪填孔 → 轮廓追踪 → 贝塞尔拟合 → 归一化 viewBox
   ├─ versions.mjs    版本快照: assets-src/versions/<layer>/<id>/<timestamp>.svg
   └─ build.mjs       调用 pipeline/build-assets + validate-assets
   ▼
assets-src/layers/<layer>/<id>.svg  →  packages/body-atlas-assets/
```

## 关键决策
| 决策 | 选择 | 理由 |
|---|---|---|
| 矢量化实现 | 纯 JS 实现（Marching squares + 简化 + 贝塞尔拟合） | 保持零依赖，便于开源与部署 |
| 生图来源 | 外部模型由用户自带，MVP 只接收上传的掩膜图 | 两天内可交付，避免密钥与计费问题 |
| 版本存储 | 文件系统快照，复用 `assets-src/align/versions/` 的做法 | 与现有机制一致，可 diff |
| 风格 | 以 `style` 字段记录在元数据，MVP 只存不渲染差异 | 控制范围 |

## 数据模型
```jsonc
// job
{ "id": "j_20261203_001", "name": "gan", "layer": "organs", "style": "minimal",
  "gender": "both", "status": "ready", "expectedParts": 1, "createdAt": "..." }
// version meta
{ "partId": "gan", "layer": "organs", "version": "20261203_101500", "source": "job:j_..." }
```

## 错误处理
- 非法名称与未知图层：400。
- 色块数与预期不符：任务进入 `needs_review`，保留中间 PNG 与候选 SVG。
- 校验失败：不发布，返回 `validate-assets` 的输出。

## 测试策略
- 矢量化：对"面积、闭合性、归一化后坐标范围"做属性测试（见 tasks）。
- 版本：回滚后历史数量单调不减。
