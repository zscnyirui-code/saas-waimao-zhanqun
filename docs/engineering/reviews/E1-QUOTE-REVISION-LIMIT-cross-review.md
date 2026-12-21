# 独立交叉评审报告：E1-QUOTE-REVISION-LIMIT

- **评审任务 ID**：`XR-E1-QUOTE-REVISION-LIMIT`
- **原任务 ID**：`E1-QUOTE-REVISION-LIMIT`（锁测清单 `.eng/test-locks/E1-QUOTE-REVISION-LIMIT-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅报价修订版本号上限（1..999，拒绝第 1000 版以对齐 `0610` 数据库约束）在 `reviseQuote` 中的实现及锁定验收测试：
- `packages/trade-payments/tests/e1-quote-revision-limit.test.ts`
- `.eng/test-locks/E1-QUOTE-REVISION-LIMIT-tests.json`
- `packages/trade-payments/src/payout-and-quotes.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/E1-QUOTE-REVISION-LIMIT-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/trade-payments exec vitest run tests/e1-quote-revision-limit.test.ts` → `1 passed (1)`、`3 passed (3)`（122ms）

## 2. 六维必查项核验

### 租户隔离
在达到第 999 版边界时，跨租户修订请求（`other` 租户）仍优先按归属隔离返回 `not_found`，不泄露原租户报价单版本号或上限状态。

### 权限矩阵
边界条件下仍严格保持既有权限优先级：`VIEWER` 角色尝试修订第 999 版时优先抛出 `forbidden`，未因上限校验提前泄露资源状态。

### 幂等性
同一报价单号下连续 998 次修订至 `v999` 全部成功，旧版准确置为 `SUPERSEDED`、仅 `v999` 保持 `DRAFT` 且审计事件数精确为 999；超过 `v999` 的修订请求及随后的重复重试均稳定返回 `invalid_state`，`quotesById`、`quoteSequenceByTenantYear` 与 `audit` 全量快照零变化。

### 错误处理
严格保留“权限（`forbidden`）→ 租户存在性（`not_found`）→ 旧版状态（`invalid_state`）→ 明细行与安全整数总额校验（`validation_failed`/`invalid_input`）→ 版本上限（`invalid_state`）”的清晰错误优先级，所有失败路径均在作废 `v999` 或创建新版本之前短路返回。

### 敏感数据
测试与错误路径不暴露草稿签名令牌，审计元数据仅记录 `quoteNumber`、`previousQuoteId`、`previousVersion`、`version` 与 `totalAmountMinor`。

### 规格逐条对照
逐条核对 E1-07 / E1-09 对齐 `0610` 修订版本上限（1..999）、权限/租户/状态/行校验优先级守恒以及第 1000 版及重试原子零副作用拒绝，3 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
