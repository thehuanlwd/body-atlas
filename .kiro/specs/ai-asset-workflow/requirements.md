# Requirements: AI Asset Workflow (MVP)

## Introduction
让任何人在网页上输入一个解剖部位名称，由 agent 辅助完成"生成参考图与颜色标记掩膜 → 切割矢量化 → 版本入库 → 在人体上预览"，得到可直接被 Body Atlas SDK 加载的单个 SVG 部件。

## Requirements

### Requirement 1: 提交部位生成任务
**User Story:** 作为内容创作者，我想输入部位名称、图层和风格，以便让系统生成该部位的候选 SVG。

#### Acceptance Criteria
1. WHEN 用户提交部位名称、图层（skeleton / organs / circulation / muscle）和风格（realistic / minimal）THEN 系统 SHALL 创建一个生成任务并返回任务 ID。
2. IF 部位名称为空或包含非法字符 THEN 系统 SHALL 拒绝请求并返回明确的错误信息。
3. WHEN 部位 ID 已存在于同一图层 THEN 系统 SHALL 提示用户将创建新版本而不是覆盖。

### Requirement 2: 颜色标记掩膜到 SVG
**User Story:** 作为内容创作者，我想把 AI 生成的颜色标记掩膜自动切成独立部件，以便不必手工描图。

#### Acceptance Criteria
1. WHEN 掩膜图片上传完成 THEN 系统 SHALL 按色值容差抠出各色块，并执行去噪与填孔。
2. WHEN 抠图完成 THEN 系统 SHALL 把轮廓拟合为闭合 SVG path，并归一化到 `viewBox="0 0 560 920"`。
3. IF 抠出的色块数量与任务声明的部件数量不一致 THEN 系统 SHALL 标记任务为需人工确认，并保留中间结果。

### Requirement 3: 版本控制
**User Story:** 作为内容创作者，我想每次修改都有版本记录，以便回溯和对比。

#### Acceptance Criteria
1. WHEN 一个部件被保存 THEN 系统 SHALL 自动写入一个带时间戳的版本快照。
2. WHEN 用户请求版本列表 THEN 系统 SHALL 按时间倒序返回该部件的全部版本。
3. WHEN 用户选择回滚 THEN 系统 SHALL 以所选版本内容创建一个新版本，不删除任何历史版本。

### Requirement 4: 人体预览
**User Story:** 作为内容创作者，我想看到新部件放在人体上的效果，以便立即校准位置。

#### Acceptance Criteria
1. WHEN 一个部件生成成功 THEN 系统 SHALL 在对应性别的人体上按图层与 z-order 渲染该部件。
2. WHEN 用户调整位置、缩放或旋转 THEN 系统 SHALL 实时更新预览，并在保存时写入对齐参数。

### Requirement 5: 构建与校验
**User Story:** 作为项目维护者，我想新部件无缝进入现有构建流水线，以便 SDK 直接可用。

#### Acceptance Criteria
1. WHEN 部件入库 THEN 系统 SHALL 触发 `npm run build`，并返回校验结果。
2. IF `validate-assets` 校验失败 THEN 系统 SHALL 阻止发布，并展示失败原因。

### Requirement 6: 安全与输入校验
#### Acceptance Criteria
1. 所有文件名与路径参数 SHALL 经过白名单或 `path.basename` 处理，不允许路径穿越。
2. 上传文件 SHALL 限制类型与大小。
3. 外部 AI 服务密钥 SHALL 只从环境变量读取。
