# 交叉评审报告：XR-E1-OWN-INQUIRY-QUOTE-DRAFT-READ-PG · 商户按询盘与报价编号读取本人未发送草稿

- 评审任务：`XR-E1-OWN-INQUIRY-QUOTE-DRAFT-READ-PG`
- 任务编号：`E1-OWN-INQUIRY-QUOTE-DRAFT-READ-PG`（Wave 4 P1，PR #1154，合并提交 `5c5955c60237e3af5c3d64315fff0548dcb73d5c`，实现分支 `agent/agy1-e1-own-inquiry-quote-draft-read-pg`）
- 实现作者（actor）：`gemini-agy1`
- 评审作者（actor）：`gemini-agy2`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy1` 异体工位（`gemini:agy2`，工作分支 `agent/agy2-xr-e1-own-inquiry-quote-draft-read-pg`）执行，逐行复核 PR #1154（合并提交 `5c5955c6`）的全部代码与锁测变更：

1. `packages/db-repositories/src/own-inquiry-quote-draft.ts`（`+79` 行）：新增 `readOwnInquiryQuoteDraftInDb` 及类型导出；
2. `packages/db-repositories/src/index.ts`（`+6` 行）：统一导出 `createOwnInquiryQuoteDraftInDb` 与 `readOwnInquiryQuoteDraftInDb`；
3. `packages/db-repositories/tests/e1-own-inquiry-quote-draft-read-pg.test.ts`（328 行，4 组 PGlite 真库隔离验收测试）与 `.eng/test-locks/e1-own-inquiry-quote-draft-read-pg-tests.json`。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：在 `db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true })` 只读成员事务内执行，鉴权查询与报价查询全部绑定 `tenant_id = $1::uuid` / `$2::uuid` 及 `m.user_id = $2::uuid`、`i.assignee_id = m.user_id`、`created_by = $3::uuid`，彻底杜绝跨租户与跨成员读取。
- [x] **权限矩阵**：同时校验 `app_member_can(tenant, 'inquiry.view', 'read')`、`app_member_can(tenant, 'inquiry.reply', 'write')` 与 `app_member_can(tenant, 'quote.create', 'write')`，且要求租户状态为 `ACTIVE`/`ONBOARDING`、成员状态为 `ACTIVE`、询盘为非测试且非 `SPAM` 并由本人接单。
- [x] **幂等性**：全程 `readOnly: true` 只读事务，零业务写入、零审计写入，重复调用严格幂等。
- [x] **错误处理**：默认失败关闭（fail-closed）。入口严格校验四个 UUID 与精确双键 `{ inquiryId, quoteId }`（拒绝多余键或非对象输入）；鉴权不通过统一抛出 `denied()`，未命中本人的未发送初版草稿（`kind='QUOTE'`, `status='DRAFT'`, `revision=1`, `revises_quote_id IS NULL`, `number_seq IS NULL`, `number_year IS NULL`, `sent_at IS NULL`, `approved_by IS NULL`, `public_token_hash IS NULL`）统一抛出 `not_found`，不泄露任何单据字段；未知非活跃成员错误映射为 `denied()`。
- [x] **敏感数据**：仅返回最小摘要 `{ id, status: 'DRAFT', currency }`，不返回 `public_token_hash`、价格明细或买家隐私；测试全为合成夹具，`secret-scan` 0 命中。
- [x] **规格逐条对照**：完整对齐 E1-01 商户读取本人接单询盘下未发送报价草稿规格；锁测指纹校验通过且 4/4 PGlite 真库用例全绿。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `packages/db-repositories/src/own-inquiry-quote-draft.ts:171` | 通过精确匹配中文消息字符串 `'该用户不是此租户的 ACTIVE 成员'` 将会话错误转为 `denied()`，与同文件 `createOwnInquiryQuoteDraftInDb` 保持一致；后续若底层 DB 层改用结构化错误码，可一并改为按 `AppError.code` 判别。 | 读代码核验 | 非阻塞 |

## 四、核验命令记录

- 合并提交核查：`git show --stat 5c5955c6` → 5 个文件变更（`+441`）
- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/e1-own-inquiry-quote-draft-read-pg-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定真库验收测试（主仓实跑）：`pnpm --filter @platform/db-repositories exec vitest run tests/e1-own-inquiry-quote-draft-read-pg.test.ts` → `Test Files 1 passed (1)`，`Tests 4 passed (4)`（`5579ms`）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/E1-OWN-INQUIRY-QUOTE-DRAFT-READ-PG-cross-review.md` → `ok: true`
- 密钥与敏感信息扫描：`node tools/accept/secret-scan.mjs` → `0` 处疑似密钥
