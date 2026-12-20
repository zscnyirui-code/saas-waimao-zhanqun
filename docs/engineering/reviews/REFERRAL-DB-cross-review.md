# 独立交叉评审报告：REFERRAL-DB

- **评审任务 ID**：`XR-REFERRAL-DB`
- **原任务 ID**：`REFERRAL-DB`（合入 PR `#1438`，合入提交 `4ecd96ac`，实现提交 `93eeb93c`）
- **实现作者**：`gemini-swarm`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-19`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅推荐返利数据库迁移与 PostgreSQL 仓储实现及锁定测试：
- `packages/db-repositories/src/referral.ts`
- `packages/db/migrations/1015_i7_referral.sql`
- `packages/db-repositories/tests/i7-referral-pg.test.ts` 与 `.eng/test-locks/referral-db-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/referral-db-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/i7-referral-pg.test.ts` → `1 passed (1)`、`14 passed (14)`（6.92s）

## 2. 六维必查项核验

### 租户隔离
商户读模型 `getMyReferralSummaryInDb` 严格运行在 `db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true })` 上下文中，并按 `tenant_id = $1` 限定所有聚合与列表查询；运营台写/读操作均走 `db.asPlatform({ staffId, reason })`，并强制 `assertUuidInput` 与 `assertReason`（4–500 字符）审计校验。

### 权限矩阵
`getMyReferralSummaryInDb` 在 SQL 中显式校验 `membership.status = 'ACTIVE'` 与 `app_member_can(t.id, 'wallet.manage', 'read')`，无权限或非活跃成员均统一抛出 `AppError('forbidden')`；平台返利比例调整仅限运营侧 `setReferralShareRateInDb`，且禁止非法 `shareBps`（限定 `0..10000` 整数）或非法时间戳。

### 幂等性
`accrueReferralSharesInTx` 对消耗计提（`USAGE`）与冲回（`ADJUSTMENT`）均使用 `NOT EXISTS` 过滤与 `ON CONFLICT DO NOTHING` 唯一键保护，重复执行不产生重复计提；`payoutReferralCreditsInTx` 对单租户发放使用 `SELECT 1 FROM balance_gate WHERE tenant_id = $1 FOR UPDATE` 串行排他锁，并基于待发计提 ID 列表生成确定性 `idempotency_key`，确保每笔计提最多发放一次。

### 错误处理
`bindReferralAtSignupInTx` 使用 `SAVEPOINT referral_bind` 包裹绑定写入，捕获 SQLSTATE `RF001..RF007` 与 `23505` 后回滚到保存点并返回结构化 `ReferralBindFailure`，确保推荐码无效、自推或超窗绝不阻断租户注册开通；`payoutReferralCreditsInTx` 同样以单租户 `SAVEPOINT referral_payout` 隔离异常（停用、未开钱包、缺汇率等），单租户跳过不影响同批次其他推荐人发放。

### 敏感数据
商户侧 `referred` 列表只返回数据库脱敏字段 `referred_label`（映射为 `maskedName`），不暴露被推荐商户真实全称或账务明细；无任何明文密钥或凭据输出。

### 规格逐条对照
`normalizeReferralCode` 规范化 8 位十六进制推荐码；发放净额使用 `BigInt` 累加并在 `net <= 0n` 时结转不倒扣钱包；发放资金写入 `wallet_ledger` 的 `REFERRAL_CREDIT` 不可退类别。全部 14 项 PostgreSQL 集成锁测通过，未发现高危、中级或低级阻塞缺陷，结论 `APPROVED`。
