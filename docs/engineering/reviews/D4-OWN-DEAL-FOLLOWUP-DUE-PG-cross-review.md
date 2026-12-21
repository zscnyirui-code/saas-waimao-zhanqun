# 独立交叉评审报告：D4-OWN-DEAL-FOLLOWUP-DUE-PG

- **评审任务 ID**：`XR-D4-OWN-DEAL-FOLLOWUP-DUE-PG`
- **原任务 ID**：`D4-OWN-DEAL-FOLLOWUP-DUE-PG`（锁测清单 `.eng/test-locks/D4-OWN-DEAL-FOLLOWUP-DUE-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 本人到期跟进商机列表查询（`listOwnDueDealFollowUpsInDb`）实现与锁定验收测试：
- `packages/db-repositories/tests/d4-own-deal-followup-due-pg.test.ts`
- `.eng/test-locks/D4-OWN-DEAL-FOLLOWUP-DUE-PG-tests.json`
- `packages/db-repositories/src/own-deal-followup-due.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D4-OWN-DEAL-FOLLOWUP-DUE-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/db-repositories exec vitest run tests/d4-own-deal-followup-due-pg.test.ts` → `1 passed (1)`、`9 passed (9)`（5866ms）

## 2. 六维必查项核验

### 租户隔离
在单次只读成员事务（`actor: 'MEMBER', readOnly: true`）中通过 `tenant t JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'` 与 `LEFT JOIN deal d ON d.tenant_id = t.id AND d.owner_membership_id = m.id` 强绑定当前租户与实际指派人；跨租户（`a` 与 `b`）、创建人（`owner`）及特权角色（`admin`）均无法读取他人名下商机，且 `SUSPENDED` 租户与停用成员互不影响另一租户的正常查询。

### 权限矩阵
SQL 层显式校验 `t.status IN ('ACTIVE', 'ONBOARDING')` 与 `app_member_can(t.id, 'inquiry.reply', 'write')`，并捕获 `asTenant` 抛出的非活跃成员错误映射为 `forbidden`；`VIEWER`、`FINANCE`、`EDITOR`、非本租户成员、停用租户及被临时停用（`SUSPENDED`）的成员均稳定抛出 `forbidden`，与有权限但无到期数据的空数组严格区分。

### 幂等性
查询严格只读且仅执行 1 条 SQL，按 `ORDER BY d.next_follow_up_on ASC, d.id ASC LIMIT 50` 稳定截取最早 50 条未结单且有跟进日的记录（高 ID 逾期项稳定排在截止日低 ID 之前）；经改期、转派、结单（`WON`）以及成员停用后恢复等状态变更后，后续读取均即时反映最新快照，且 `to_char(d.next_follow_up_on::timestamp, 'YYYY-MM-DD')` 在 `0001-01-01`、`2032-02-29`、`9999-12-31` 全区间保持纯公历日文本一致。

### 错误处理
入口使用 `assertUuidInput` 校验 `tenantId`/`userId`，并通过 `isoDateSchema.refine((day) => !day.startsWith('0000'))` 拦截空串、`0000-01-01`、平年 `2031-02-29`、`2032-04-31`、非补零日期、时间戳及五位年份，统一抛出 `AppError('invalid_input', ...)`；鉴权失败统一抛出 `AppError('forbidden', ...)`。

### 敏感数据
查询与返回类型 `OwnDueDealFollowUp` 严格仅投影 `{ id, expectedNextFollowUpOn }`，不返回商机标题、预测金额、币种或联系人等任何多余字段，最小化数据暴露面。

### 规格逐条对照
逐条核对 D4-02 / A2-02 / A2-05 单次只读查询、排除已结单/无日期/未指派商机、含截止日公历边界保真、50 条稳定排序截断、动态变更与停用恢复重检、权限矩阵及入参校验等全部要求，9 项锁定测试全部通过且锁测清单零篡改。结论 `APPROVED`。
