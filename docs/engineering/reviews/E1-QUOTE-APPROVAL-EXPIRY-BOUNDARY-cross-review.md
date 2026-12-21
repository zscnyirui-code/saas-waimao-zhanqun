# 独立交叉评审报告：E1-QUOTE-APPROVAL-EXPIRY-BOUNDARY

- **评审任务 ID**：`XR-E1-QUOTE-APPROVAL-EXPIRY-BOUNDARY`
- **原任务 ID**：`E1-QUOTE-APPROVAL-EXPIRY-BOUNDARY`（锁测清单 `.eng/test-locks/E1-QUOTE-APPROVAL-EXPIRY-BOUNDARY-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅商户人工审批发送报价单（`approveAndSendQuote`）在有效期精确毫秒边界的准入与原子拒绝实现及锁定验收测试：
- `packages/trade-payments/tests/e1-quote-approval-expiry-boundary.test.ts`
- `.eng/test-locks/E1-QUOTE-APPROVAL-EXPIRY-BOUNDARY-tests.json`
- `packages/trade-payments/src/payout-and-quotes.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/E1-QUOTE-APPROVAL-EXPIRY-BOUNDARY-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/trade-payments exec vitest run tests/e1-quote-approval-expiry-boundary.test.ts` → `1 passed (1)`、`3 passed (3)`（21ms）

## 2. 六维必查项核验

### 租户隔离
`approveAndSendQuote` 入口通过 `requireTenantId(ctx.tenantId)` 提取租户上下文，并校验 `quote.tenantId === tenantId` 与收款账户 `account.tenantId === tenantId`，严格隔离跨租户报价审批。

### 权限矩阵
显式执行 `assertCan({ role: ctx.role, grants: ctx.grants }, 'quote.send', 'write')` 校验人工发单权限，由授权审批人（`ADMIN`）完成审批后将 `approvedByUserId` 记录为 `ctx.userId`，并要求关联收款账户处于 `ACTIVE_LOCKED` 状态。

### 幂等性
到期判断采用 `store.now().getTime() >= Date.parse(quote.validUntilIso)`：在 `T - 1ms` 成功置为 `SENT` 并仅追加 1 条 `quote.sent` 审计；在 `T + 0ms` 与 `T + 1ms` 及随后重试均稳定抛出 `invalid_state`，草稿所有字段、版本总数与审计日志均保持零变更。

### 错误处理
状态机校验顺序严谨：先检存在性与租户归属（`not_found`），再检 `DRAFT` 状态与精确有效期边界（`invalid_state`），再检收款账户锁定状态（`precondition_failed`），所有异常均在状态变更与写审计之前抛出，无半提交副作用。

### 敏感数据
仅在审计元数据中记录 `quoteNumber` 与 `version`，测试与审计记录均不打印或泄露签名查看链接与收款凭据。

### 规格逐条对照
逐条核对 E1-01 / E1-04 / E1-09 人工审批精确截止毫秒语义（`T - 1ms` 放行并记审计，`T + 0ms` / `T + 1ms` 及重试原子拒绝且零副作用），3 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
