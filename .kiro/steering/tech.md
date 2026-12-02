# 技术约束

- 运行时：Node.js >= 18，ES Modules（`"type": "module"`）。
- 零 npm 外部依赖。新增依赖前先说明理由。
- 前端为原生 HTML / CSS / JS，不引入框架，除非 spec 明确要求。
- 构建命令：`npm run build`（= `build:assets` + `validate:assets`）。
- 本地服务：`node scripts/dev-server.mjs`。
- 服务端 API 必须校验输入：文件名用 `path.basename`，目标文件走白名单（参考 `TARGET_FILES`），防止路径穿越。
- 外部生图或 AI 服务的密钥只放环境变量，不写入代码、日志或仓库。
- 不要为了通过校验而放宽 `validate-assets.mjs` 的规则，先修资产。
