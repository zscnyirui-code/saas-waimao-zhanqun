# 独立交叉评审报告：D2-AUTO-ASSIGN-SQL

- **评审任务 ID**：`XR-D2-AUTO-ASSIGN-SQL`
- **原任务 ID**：`D2-AUTO-ASSIGN-SQL`（锁测清单 `.eng/test-locks/D2-AUTO-ASSIGN-SQL-tests.json`）
- **实现作者**：`dot5`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 询盘自动分配（`autoAssignInquiryInDb`）在真实 `0001-0510` 迁移表结构与 RLS 策略下的 `MANUAL` / `RULES` / `ROUND_ROBIN` 分配引擎、重复调用幂等性及跨租户隔离实现与锁定验收测试：
- `packages/db-repositories/tests/d2-auto-assign-sql.test.ts`
- `.eng/test-locks/D2-AUTO-ASSIGN-SQL-tests.json`
- `packages/db-repositories/src/index.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D2-AUTO-ASSIGN-SQL-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d2-auto-assign-sql.test.ts` → `1 passed (1)`、`4 passed (4)`（3791ms）

## 2. 六维必查项核验

### 租户隔离
在 `a` 与 `b` 双租户并存且均启用 `RULES` 模式时，以租户 `a` 调用 `autoAssignInquiryInDb(t.db, a, foreign)` 处理租户 `b` 的询盘返回 `null`，且租户 `b` 的询盘 `assignee_id` 与 `ASSIGN` 事件数均保持零变动。

### 权限矩阵
`RULES` 规则匹配时严格跳过无分配资格成员（如 `VIEWER` 角色、已停用 `SUSPENDED` 成员）及禁用规则（`enabled = false`），跨全部 `inquiry_item` 聚合品类并按 `position` 顺序命中首个合法在职销售。

### 幂等性
无论是 `RULES` 还是 `ROUND_ROBIN` 模式，对同一询盘二次调用 `autoAssignInquiryInDb` 均返回 `null`，既不覆盖已指派成员也不重复写入 `inquiry_event(type='ASSIGN')` 审计事件；`ROUND_ROBIN` 严格按无条件启用规则轮转并保持已分配记录稳定。

### 错误处理
默认 `MANUAL` 模式保持新询盘未分配且零事件；测试询盘（`is_test = true`）、`SPAM` 状态、非 `NEW` 状态（`IN_PROGRESS`）及已分配询盘均安全返回 `null` 且不产生副作用。

### 敏感数据
测试基于合成 UUID 与脱敏数据在独立本地数据库实例运行，无真实客户数据或敏感凭据泄漏。

### 规格逐条对照
逐条核对 D2-04 默认手动不分配、规则引擎多商品品类与国家组合匹配、轮询分配防重复及跨租户/测试单/非 NEW 单拦截四项要求，4 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
