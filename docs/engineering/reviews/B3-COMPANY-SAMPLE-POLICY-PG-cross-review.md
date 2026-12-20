# 独立交叉评审报告：B3-COMPANY-SAMPLE-POLICY-PG

- **评审任务 ID**：`XR-B3-COMPANY-SAMPLE-POLICY-PG`
- **原任务 ID**：`B3-COMPANY-SAMPLE-POLICY-PG`（锁测清单 `.eng/test-locks/B3-COMPANY-SAMPLE-POLICY-PG-tests.json`）
- **实现作者**：`codex`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅企业样品政策保存、清除与并发保护实现及锁定验收测试：
- `packages/db-repositories/tests/b3-company-sample-policy-pg.test.ts`
- `.eng/test-locks/B3-COMPANY-SAMPLE-POLICY-PG-tests.json`
- `@platform/db-repositories/company-sample-policy`（`setMerchantCompanySamplePolicy`）

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/B3-COMPANY-SAMPLE-POLICY-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/b3-company-sample-policy-pg.test.ts` → `1 passed (1)`、`8 passed (8)`（5.20s）

## 2. 六维必查项核验

### 租户隔离
`setMerchantCompanySamplePolicy` 仅作用于当前租户 `company_profile.trade_terms` 的 `sample_policy` 键，不改动相邻贸易条款或其他租户记录。

### 权限矩阵
`VIEWER`、停用成员（`SUSPENDED`）及仅属于另一租户的成员均被拒绝写入；合法成员读取继续复用 `app_member_can(tenant_id, 'fact.manage', 'read')`。

### 幂等性
保存原文（含多行与前后空格）后重复提交相同变更返回 `changed: false`，不更新 `updated_at` 且不写重复审计；传入 `null` 仅删除 `sample_policy` 键，重复清除同样幂等返回 `changed: false`。

### 错误处理
基于 `expectedSamplePolicy` 实施乐观并发保护，并正确处理无档案行与旧畸形 JSON 结构，避免半写或静默覆盖。

### 敏感数据
审计日志（`action = 'company_profile.sample_policy.set'`）仅记录 `actor_id`、`target_type: 'COMPANY_PROFILE'`、`target_id` 与 `{ field: 'sample_policy', operation: 'set' | 'clear' }`，不落盘政策正文。

### 规格逐条对照
逐条核对 B3-02 原文保真、清除删键、幂等重试、权限隔离与并发保护要求，8 项锁定集成测试全部通过且锁测零篡改。结论 `APPROVED`。
