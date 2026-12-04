# Implementation Plan

- [x] 1. 矢量化核心 `scripts/lib/vectorize.mjs`
  - [x] 1.1 解码 PNG 掩膜（纯 JS inflate），按色值容差得到二值图
  - [x] 1.2 去噪、填孔、轮廓追踪（marching squares）
  - [x] 1.3 折线简化与贝塞尔拟合，输出闭合 path，归一化到 `0 0 560 920`
  - [x] 1.4 属性测试：任意合法二值图的输出 path 闭合且坐标落在 viewBox 内
  - _Requirements: 2.1, 2.2, 2.3_

- [x] 2. 版本管理 `scripts/lib/versions.mjs`
  - [x] 2.1 保存时写入时间戳快照
  - [x] 2.2 列表接口与回滚（回滚生成新版本）
  - [x] 2.3 属性测试：任意保存与回滚序列后，版本数量单调不减
  - _Requirements: 3.1, 3.2, 3.3_

- [x] 3. 任务与 API `scripts/lib/jobs.mjs`
  - [x] 3.1 `POST /api/jobs` 含名称与图层校验（白名单、`path.basename`）
  - [x] 3.2 `POST /api/jobs/:id/mask` 上传限制类型与大小
  - [x] 3.3 `GET /api/jobs/:id` 返回状态与候选 SVG
  - _Requirements: 1.1, 1.2, 1.3, 6.1, 6.2_

- [x] 4. 构建联动 `scripts/lib/build.mjs`
  - [x] 4.1 入库后调用 build 与 validate，失败则阻止发布并返回原因
  - _Requirements: 5.1, 5.2_

- [x] 5. 前端 `tools/svg-studio` 扩展
  - [x] 5.1 新建任务表单、掩膜上传、候选 SVG 预览
  - [x] 5.2 在人体上按 z-order 预览，位置、缩放、旋转实时调整并保存对齐参数
  - [x] 5.3 版本列表与回滚按钮
  - _Requirements: 4.1, 4.2, 3.2, 3.3_

- [ ] 6. 部署与提交材料
  - [x] 6.1 部署公开 URL（GitHub Pages: https://thehuanlwd.github.io/body-atlas/，Studio 为只读演示）
  - [ ] 6.2 录制不超过 3 分钟的演示视频并发布到 YouTube
  - [ ] 6.3 填写 Devpost 的 Kiro 使用说明
