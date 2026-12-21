# 独立交叉评审报告：D4-OWN-DEAL-STAGE-PG

- **评审任务 ID**：`XR-D4-OWN-DEAL-STAGE-PG`
- **原任务 ID**：`D4-OWN-DEAL-STAGE-PG`（锁测清单 `.eng/test-locks/D4-OWN-DEAL-STAGE-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 本人单条商机当前阶段查询（`getOwnDealStageInDb`）实现与锁定验收测试：
- `packages/db-repositories/tests/d4-own-deal-stage-pg.test.ts`
- `.eng/test-locks/D4-OWN-DEAL-STAGE-PG-tests.json`
- `packages/db-repositories/src/own-deal-stage.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D4-OWN-DEAL-STAGE-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/db-repositories exec vitest run tests/d4-own-deal-stage-pg.test.ts` → `1 passed (1)`、`8 passed (8)`（4652ms）

## 2. 六维必查项核验

### 租户隔离
在单次只读成员事务（`actor: 'MEMBER', readOnly: true`）中通过 `tenant t JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'` 与 `LEFT JOIN deal d ON d.tenant_id = t.id AND d.owner_membership_id = m.id AND d.id = $3` 精确限定租户与当前指派人；跨租户（`active` 与 `onboarding`）、创建人（`owner`）、管理员（`admin`）及不存在的商机 ID 均返回 `null` 不越权泄露。

### 权限矩阵
SQL 层强制校验 `t.status IN ('ACTIVE', 'ONBOARDING')` 与 `app_member_can(t.id, 'inquiry.reply', 'write')`，并在捕获 `asTenant` 非活跃成员异常时统一映射为 `forbidden`；`VIEWER`、`FINANCE`、`EDITOR`、非本租户成员、停用租户及被临时停用的成员均稳定抛出 `forbidden`，与有权限但未命中的 `null` 明确区分。

### 幂等性
单条只读 SQL 覆盖全部 6 种持久化商机阶段（`NEW`、`IN_PROGRESS`、`QUOTED`、`NEGOTIATING`、`WON`、`LOST`），包含已结单及重开流转（`WON -> NEGOTIATING`、`LOST -> IN_PROGRESS`）以及指派人清空/转派与成员停用恢复等场景，重复读取均无副作用且实时一致。

### 错误处理
入口使用 `assertUuidInput` 严格校验 `tenantId`、`userId` 与 `dealId`，空串与非法 UUID 均稳定抛出 `AppError('invalid_input', ...)`；鉴权失败统一抛出 `AppError('forbidden', ...)`。

### 敏感数据
返回结构 `OwnDealStage` 严格仅投影 `{ id, stage }`，不返回金额、币种、下次跟进日、商机标题或联系人信息，满足最小字段暴露原则。

### 规格逐条对照
逐条核对 D4-02 / R-115 / A2-02 / A2-05 单次只读查询、全阶段（含结单与重开）可见性、指派转移一致性、权限矩阵、停用恢复重检及 UUID 入参校验全部要求，8 项锁定测试全部通过且锁测清单零篡改。结论 `APPROVED`。
