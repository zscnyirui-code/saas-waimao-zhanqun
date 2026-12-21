# 独立交叉评审报告：D3-REPLY-TEMPLATE-RENAME-PG

- **评审任务 ID**：`XR-D3-REPLY-TEMPLATE-RENAME-PG`
- **原任务 ID**：`D3-REPLY-TEMPLATE-RENAME-PG`（锁测清单 `.eng/test-locks/D3-REPLY-TEMPLATE-RENAME-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 共享回复模板重命名（`renameManagedReplyTemplateInDb`）的单事务改名、以精确清单元数据名为基线的乐观并发控制、历史带空白遗留名与非 BMP 100 码点校验、同店同语种冲突隔离及审计回滚实现与锁定验收测试：
- `packages/db-repositories/tests/d3-reply-template-rename-pg.test.ts`
- `.eng/test-locks/D3-REPLY-TEMPLATE-RENAME-PG-tests.json`
- `packages/db-repositories/src/reply-template-rename.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D3-REPLY-TEMPLATE-RENAME-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d3-reply-template-rename-pg.test.ts` → `1 passed (1)`、`9 passed (9)`（5041ms）

## 2. 六维必查项核验

### 租户隔离
在单次 `{ tenantId, userId, actor: 'MEMBER' }` 事务内仅更新目标行 `name` 字段；对跨店或不存在模板返回 `not_found` 且两店状态零变更；绝不触碰 `reply_draft`、`outbound_message` 与 `event_outbox`。

### 权限矩阵
按当前店铺实时角色鉴权（即使 no-op 亦先鉴权）：在 `a` 店为 `SALES` 拒访、在 `ONBOARDING` 的 `b` 店为 `ADMIN` 放行；拒绝 `SALES`/`VIEWER`/`FINANCE`/`EDITOR`、停用成员、跨店成员与暂停店铺并抛出 `forbidden`。

### 幂等性
重放相同改名请求（即使携带旧 `expectedName` 且目标名已达成）幂等返回最新四字段且不改动 `updated_at`、`xmin` 或新增审计；同基线并发双编辑仅一方胜出并落 1 条 `reply_template.rename` 审计，另一方返回 `conflict`；审计写入失败时整笔事务回滚，恢复后重试精准成功一次。

### 错误处理
对历史带首尾空白遗留名（`legacy`）执行字面比对（传 `legacy.trim()` 报 `conflict`），同时对新旧名按去空白 Unicode 码点校验 100 上限（支持非 BMP 字符 `💡`/`𠮷`）；同店同语种重名冲突返回 `conflict`，异语种或异店铺允许同名；空 ID、空白名、101 码点、`\u0000` 与 `\ud800` 返回 `invalid_input`。

### 敏感数据
返回值仅暴露 `{ id, name, purpose, language }` 四字段不回显模板正文，审计日志 `metadata` 恒为 `{}`。

### 规格逐条对照
逐条核对 D3-07 / A2-02 共享模板单事务重命名与无文本审计、字面基线乐观锁与重放幂等、历史遗留名与 100 码点校验、同店同语种防重、按店角色鉴权及审计回滚六项要求，9 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
