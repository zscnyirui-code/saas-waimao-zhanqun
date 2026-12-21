# 独立交叉评审报告：D3-OWN-MANUAL-DRAFT-READ-PG

- **评审任务 ID**：`XR-D3-OWN-MANUAL-DRAFT-READ-PG`
- **原任务 ID**：`D3-OWN-MANUAL-DRAFT-READ-PG`（锁测清单 `.eng/test-locks/D3-OWN-MANUAL-DRAFT-READ-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 本人手动草稿按 ID 精确重开（`getOwnManualDraftInDb`）的只读成员事务、4 字段字面最小投影、跨租户与双 ID 强绑定、作者与当前指派双校验及非手动/富化草稿全量屏蔽实现与锁定验收测试：
- `packages/db-repositories/tests/d3-own-manual-draft-read-pg.test.ts`
- `.eng/test-locks/D3-OWN-MANUAL-DRAFT-READ-PG-tests.json`
- `packages/db-repositories/src/own-manual-draft-read.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D3-OWN-MANUAL-DRAFT-READ-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d3-own-manual-draft-read-pg.test.ts` → `1 passed (1)`、`7 passed (7)`（4795ms）

## 2. 六维必查项核验

### 租户隔离
读取严格在 `{ tenantId, userId, actor: 'MEMBER', readOnly: true }` 事务中执行；同一销售在 `a` 与 `b` 两店使用相同幂等键保存的草稿严格按 `(tenantId, inquiryId, draftId)` 隔离，跨店或错配询盘 ID 一律返回 `null`，且每项用例结束后校验 `xmin` 与 7 张表零写入副作用。

### 权限矩阵
严格要求同时满足当前询盘指派人、草稿原作者（`created_by`）、`inquiry.reply` 写权限、在职成员及可用店铺状态：`OWNER` 无法读取前任销售草稿；保存后角色降级为 `VIEWER`、成员 `SUSPENDED`、店铺 `SUSPENDED` 或跨店访问均抛出 `forbidden`。

### 幂等性
重开草稿完整保留原始语言、前后空白、换行、Emoji 及 `null` 主题，不改写任何字符且重复读取结果完全一致。

### 错误处理
严格屏蔽测试单、`SPAM`、已废弃（`DISCARDED`）、已发送（`SENT`）、带语气/模板/译文/待确认字段/附件的富化草稿及 `AI` 草稿（统一返回 `null`）；4 项 UUID 参数任一非法均抛出 `invalid_input`。

### 敏感数据
返回值严格限定在 `{ id, language, subject, body }` 4 个字段，不暴露 `buyer_email`、`idempotency_key` 或审计/外发信息。

### 规格逐条对照
逐条核对 D3-01/04 / A2-02/06 只读成员 4 字段字面重开、跨租户与双 ID 强绑定、作者+当前指派+权限+店铺动态复核、8 类非手动/富化草稿屏蔽及 4 项 UUID 校验六项要求，7 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
