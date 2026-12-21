# 独立交叉评审报告：D2-RETENTION-PREVIEW

- **评审任务 ID**：`XR-D2-RETENTION-PREVIEW`
- **原任务 ID**：`D2-RETENTION-PREVIEW`（锁测清单 `.eng/test-locks/D2-RETENTION-PREVIEW-tests.json`）
- **实现作者**：`codex`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 询盘数据留存演练预览（`previewInquiryRetentionInDb`）的含边界日期筛选、关联报价单保护、租户隔离、默认 100 / 上限 200 分页约束、零写库副作用及非法日历/分页参数校验实现与锁定验收测试：
- `packages/db-repositories/tests/d2-retention-preview.test.ts`
- `.eng/test-locks/D2-RETENTION-PREVIEW-tests.json`
- `packages/db-repositories/src/inquiry-retention-preview.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D2-RETENTION-PREVIEW-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d2-retention-preview.test.ts` → `1 passed (1)`、`3 passed (3)`（5617ms）

## 2. 六维必查项核验

### 租户隔离
在 `a`、`b`、`large` 三租户并存时，查询严格绑定入参 `tenantId`，`a` 与 `b` 的到期候选集完全独立不串单；演练预览前后通过 `inquiry` 全表及 `inquiry_event` / `audit_log` / `quote` 行数快照校验零修改数据库。

### 权限矩阵
通过公开子路径 `@platform/db-repositories/inquiry-retention-preview` 与真实 `0001-0610` 迁移及 RLS 执行，仅依据库内持久化 `pii_purge_after` 策略日期筛查，自动跳过存在关联 `quote` 记录的询盘。

### 幂等性
按 `(pii_purge_after ASC, id ASC)` 确定性输出候选列表，默认上限 100 条、显式允许上限 200 条且前 100 条与全量前 100 条完全一致，重复调用稳定输出相同结果。

### 错误处理
严格校验真实公历日期（拒收非闰年 `2027-02-29`、`2028-02-30`、`2028-13-01`、缺零日期与带时间戳字符串）以及 `limit` 整数范围 `[1, 200]`（拒收 `0`、负数、小数、`201`、`NaN`、`Infinity`），防止误导性空预览。

### 敏感数据
预览结果严格限定在 `{ inquiryId, purgeAfter }` 两字段，绝不输出 `buyer_email` 或 `message` 等敏感字段。

### 规格逐条对照
逐条核对 D2-11 含边界日期筛查、关联报价单豁免、租户隔离、零写库干跑、100/200 上限控制及严格公历/上限校验六项要求，3 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
