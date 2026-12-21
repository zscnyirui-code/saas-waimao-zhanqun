# 独立交叉评审报告：D3-BILINGUAL-PREVIEW-RPC

- **评审任务 ID**：`XR-D3-BILINGUAL-PREVIEW-RPC`
- **原任务 ID**：`D3-BILINGUAL-PREVIEW-RPC`（模块 `D3` / 优先级 `P1`）
- **目标 PR / 合并提交**：PR `#1708` / `fb473c4eaf38a492c0460a2307fb899572273749`（合入提交 `72538e7dff00ca2c4d7f7389e5cac82e3a970f98`，`2026-12-21T22:57:01Z`）
- **锁测清单**：`.eng/test-locks/locks-d3-bilingual-preview-rpc-tests.json`
- **评审作者**：`gemini:agy6`（独立异构于实现方 `gemini`）
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 规格与裁定符合度

- `packages/local-server/src/cluster.ts`（第 420–445 行）独立新增商户管理 RPC `inquiries.previewBilingualReply`，未改动既有英文 RPC、UI、持久化结构或旧锁。
- 输入严格限定白名单字段 `ALLOWED_BILINGUAL_PREVIEW_KEYS = new Set(['inquiryId', 'referencedFactIds', 'targetLocale'])`（第 37 行），遇到任意多余字段立即抛出 `AppError('invalid_input', ...)`，拒绝自由模板、附件或发信参数。
- 目标语言严格校验 `VALID_BILINGUAL_PREVIEW_LOCALES = new Set<'en' | 'zh-CN'>(['en', 'zh-CN'])`（第 36 行），非允许语言抛出 `AppError('validation_failed', ...)`。
- 直接复用既有 `createNotificationsAndCrmProHub`（第 411–418 行）并调用 `crmHub.draftBilingualReplyWithAttachments(ctx, ...)`，不额外调用外部模型。

## 2. 多租户隔离与权限安全

- Procedure 注册显式声明 `permission: 'inquiry.reply'` 与 `mode: 'write'`，沿用可信会话与 `apiServer.registerAdminProcedure` 统一鉴权链路。
- `crmHub` 内部按当前 `ctx.tenantId` 动态解析 `walletForTenant(tid)` 与 `factsForTenant(tid)`，仅在同店 CRM Hub 范围内读取询盘与已确认事实编号，杜绝跨租户越权访问。

## 3. 数据模型/事务与幂等性

- 不新增表或迁移，不直接持久化覆盖原稿。
- 因预览操作会写入 1 条审计记录，标记为 `mode: 'write'` 符合 API 契约语义；重复以 `en` / `zh-CN` 预览保持原稿不变、L1 未发状态与首响时间戳不变。
- `packages/local-server/package.json` 仅增补 `@platform/crm-inquiries: "workspace:*"` 内部工作区依赖，依赖边界清晰。

## 4. 锁测覆盖率与实跑复核

- **锁测完整性校验**：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-d3-bilingual-preview-rpc-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
- **本地实跑命令**：`./node_modules/.bin/vitest run --config /working_dir/c_87157b4c68a53637/vitest.xr.config.mjs packages/local-server/tests/d3-bilingual-preview-rpc.test.ts`（工作区 `packages/local-server` 未预建独立 `node_modules` 符号链接，通过临时解析配置直连本工作树 `HEAD` 源码执行）
- **实跑结果**：`Test Files 1 passed (1)`，`Tests 1 passed (1)`（耗时 `84ms`）。

## 5. 双语/Tokens v2/无外泄合规

- 严格支持 `en` 与 `zh-CN` 双语预览校验，错误消息结构清晰且不包含敏感凭据或内部栈信息。
- 无前端 UI 变更，不涉及硬编码色值或外链脚本；不发信、不外发真实请求。

## 6. 结论与余项分级

- **评审结论**：`APPROVED`
- **阻断项**：无。
- **非阻断观察项**：无（输入白名单、权限模式与同店 Hub 复用均严格符合规格）。
