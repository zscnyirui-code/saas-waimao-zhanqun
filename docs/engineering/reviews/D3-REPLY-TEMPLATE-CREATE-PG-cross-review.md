# 独立交叉评审报告：D3-REPLY-TEMPLATE-CREATE-PG

- **评审任务 ID**：`XR-D3-REPLY-TEMPLATE-CREATE-PG`
- **原任务 ID**：`D3-REPLY-TEMPLATE-CREATE-PG`（锁测清单 `.eng/test-locks/D3-REPLY-TEMPLATE-CREATE-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 租户共享回复模板创建（`createManagedReplyTemplateInDb`）的单事务落库与四字段最小返回、按店 `OWNER`/`ADMIN` 鉴权、去空白同名冲突（跨用途防重、跨语言/跨店独立）、并发防 upsert 及审计失败回滚实现与锁定验收测试：
- `packages/db-repositories/tests/d3-reply-template-create-pg.test.ts`
- `.eng/test-locks/D3-REPLY-TEMPLATE-CREATE-PG-tests.json`
- `packages/db-repositories/src/managed-reply-template.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D3-REPLY-TEMPLATE-CREATE-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d3-reply-template-create-pg.test.ts` → `1 passed (1)`、`9 passed (9)`（4986ms）

## 2. 六维必查项核验

### 租户隔离
在单次 `{ tenantId, userId, actor: 'MEMBER' }` 事务内创建模板并写入 `reply_template.create` 审计；新建模板仅对本店销售清单可见，对他店完全隔离，且零触碰 `reply_draft`、`outbound_message` 与 `event_outbox`。

### 权限矩阵
严格按当前店铺的 `OWNER`/`ADMIN` 角色放行（在 `a` 店为 `SALES` 拒访、在 `ONBOARDING` 的 `b` 店为 `ADMIN` 放行），拒绝 `SALES`/`VIEWER`/`EDITOR`/`FINANCE`、停用成员、跨店成员与暂停店铺且零写入。

### 幂等性
同店同语言去首尾空白同名（即使不同 `purpose`）抛出 `AppError('conflict')` 并保留原记录；不同语言或不同店铺允许同名独立创建；并发双提交严格仅成 1 条模板与 1 条审计，另 1 路返回 `conflict` 绝不静默 upsert；审计约束失败时整笔事务回滚，恢复后重试精准落库。

### 错误处理
完整覆盖 0540 合法用途及 100/500/20000 非 BMP 字符（`🪴`）满额边界；拒绝非法 `purpose`、非 BCP-47 `language`（如 `en_US`/`EN`）、空白名/正文、越界字段、`\u0000`、孤立代理项 `\ud800` 及空 ID 并返回 `invalid_input`。

### 敏感数据
创建返回值仅暴露 `{ id, name, purpose, language }` 四字段（不回显模板正文），`conflict` 异常不泄漏正文、占位变量、唯一索引名或 Postgres 错误码 `23505`，审计 `metadata` 恒为 `{}`。

### 规格逐条对照
逐条核对 D3-07 / A2-02 共享模板单事务创建与四字段投影、按店 `OWNER`/`ADMIN` 鉴权、去空白同名冲突脱敏、并发互斥、审计原子回滚及 100/500/20000 码点校验六项要求，9 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
