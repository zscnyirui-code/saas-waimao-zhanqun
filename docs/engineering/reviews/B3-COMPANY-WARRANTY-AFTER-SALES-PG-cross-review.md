# 独立交叉评审报告：B3-COMPANY-WARRANTY-AFTER-SALES-PG

- **评审任务 ID**：`XR-B3-COMPANY-WARRANTY-AFTER-SALES-PG`
- **原任务 ID**：`B3-COMPANY-WARRANTY-AFTER-SALES-PG`（锁测清单 `.eng/test-locks/B3-COMPANY-WARRANTY-AFTER-SALES-PG-tests.json`）
- **实现作者**：`codex`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅企业质保与售后条款原子维护实现及锁定验收测试：
- `packages/db-repositories/tests/b3-company-warranty-after-sales-pg.test.ts`
- `.eng/test-locks/B3-COMPANY-WARRANTY-AFTER-SALES-PG-tests.json`
- `@platform/db-repositories/company-warranty-after-sales`（`setMerchantCompanyWarrantyAfterSales`）

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/B3-COMPANY-WARRANTY-AFTER-SALES-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/b3-company-warranty-after-sales-pg.test.ts` → `1 passed (1)`、`9 passed (9)`（5.55s）

## 2. 六维必查项核验

### 租户隔离
`setMerchantCompanyWarrantyAfterSales` 严格在当前租户 `company_profile` 上原子更新 `warranty` 与 `after_sales` 两键，保留相邻贸易条款并完全隔离其他租户记录。

### 权限矩阵
`EDITOR`/`OWNER` 可原子修改两项条款；`VIEWER`、停用成员（`SUSPENDED`）与跨租户成员均被拦截拒绝；读取继续复用 `fact.manage` 读权限。

### 幂等性
一次提交双字段更新后重复重试返回 `changed: false`，不改动 `updated_at` 且不写重复审计；支持清理旧 JSON `null` 键且审计 `metadata.fields` 精确记录实际发生变更的字段子集。

### 错误处理
任一前置预期值（`expectedWarranty` 或 `expectedAfterSales`）不匹配时整笔原子拒绝（`AppError('conflict')`），绝不产生半次更新或脏审计日志。

### 敏感数据
审计日志（`action = 'company_profile.warranty_after_sales.set'`）仅记录 `actor_id`、`target_type: 'COMPANY_PROFILE'`、`target_id` 与变更字段名列表 `fields`，不复制条款正文。

### 规格逐条对照
逐条核对 B3-02 双字段原子更新、任一冲突整笔回滚、旧 JSON null 键清除、精准字段审计与权限隔离要求，9 项锁定集成测试全部通过且锁测零篡改。结论 `APPROVED`。
