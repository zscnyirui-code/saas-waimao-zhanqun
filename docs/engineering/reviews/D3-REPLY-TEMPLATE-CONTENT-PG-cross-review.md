# 独立交叉评审报告：D3-REPLY-TEMPLATE-CONTENT-PG

- **评审任务 ID**：`XR-D3-REPLY-TEMPLATE-CONTENT-PG`
- **原任务 ID**：`D3-REPLY-TEMPLATE-CONTENT-PG`（锁测清单 `.eng/test-locks/D3-REPLY-TEMPLATE-CONTENT-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 共享回复模板正文读写（`getManagedReplyTemplateContentInDb` / `updateManagedReplyTemplateContentInDb`）的只读成员查询、字面乐观锁更新（严格区分 `null` 与 `''` 及首尾空白）、既有销售草稿零联动冻结、并发互斥与审计回滚实现及锁定验收测试：
- `packages/db-repositories/tests/d3-reply-template-content-pg.test.ts`
- `.eng/test-locks/D3-REPLY-TEMPLATE-CONTENT-PG-tests.json`
- `packages/db-repositories/src/reply-template-content.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D3-REPLY-TEMPLATE-CONTENT-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d3-reply-template-content-pg.test.ts` → `1 passed (1)`、`11 passed (11)`（6640ms）

## 2. 六维必查项核验

### 租户隔离
读写均在单次 `{ tenantId, userId, actor: 'MEMBER' }` 事务内完成；管理员访问他店模板或不存在 ID 返回 `not_found` 且两店数据零变更；更新模板内容绝不改动既有 `reply_draft`、`inquiry`、`outbound_message`、`event_outbox` 或 `event_delivery`。

### 权限矩阵
严格要求当前店铺的 `OWNER`/`ADMIN` 角色（即使无变更 no-op 亦先鉴权）：在 `a` 店为 `SALES`、但在 `b` 店为 `ADMIN` 的同一用户仅可管理 `b` 店模板；`SALES`/`VIEWER`/`FINANCE`/`EDITOR`/停用成员及暂停店铺一律抛出 `forbidden`。

### 幂等性
字面乐观锁精确比对 `expectedSubject` 与 `expectedBody`（含首尾空白且严格区分 `null` 与 `''`）；匹配基线的 no-op 更新不递增 `xmin` 也不追加审计；同基线并发双编辑仅一方胜出并落 1 条 `reply_template.update_content` 审计，另一方返回 `conflict`；审计写入失败时整笔事务回滚并返回 `internal`。

### 错误处理
完整校验 500/20000 Unicode 码点上限（含非 BMP 字符 `💡`/`𠮷`），拒收越界、缺省、`NUL`（`\u0000`）、孤立代理项（`\ud800`）、空正文及非法 UUID 并抛出 `invalid_input` 且零写入。

### 敏感数据
审计记录 `metadata` 固定为 `{}`，只读读取严格返回 `{ id, subject, body }` 三字段且不产生冗余审计。

### 规格逐条对照
逐条核对 D3-07 / A2-02 共享模板内容单事务读写、字面乐观锁与并发冲突、既有销售草稿冻结不联动、按店铺实时角色鉴权、审计原子回滚及 Unicode 码点与异常字符校验六项要求，11 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
