# 独立交叉评审报告：E1-QUOTE-LINE-BOUNDS

- **评审任务 ID**：`XR-E1-QUOTE-LINE-BOUNDS`
- **原任务 ID**：`E1-QUOTE-LINE-BOUNDS`（锁测清单 `.eng/test-locks/E1-QUOTE-LINE-BOUNDS-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅报价草稿创建与修订（`createQuoteDraft` / `reviseQuote`）中行项目描述 Unicode 码点上限（2000）与数量 11 位整数上限（`99_999_999_999`，对齐 `0610 quote_line` `numeric(14,3)`）的实现及锁定验收测试：
- `packages/trade-payments/tests/e1-quote-line-bounds.test.ts`
- `.eng/test-locks/E1-QUOTE-LINE-BOUNDS-tests.json`
- `packages/trade-payments/src/payout-and-quotes.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/E1-QUOTE-LINE-BOUNDS-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/trade-payments exec vitest run tests/e1-quote-line-bounds.test.ts` → `1 passed (1)`、`6 passed (6)`（18ms）

## 2. 六维必查项核验

### 租户隔离
草稿创建、修订与序号生成均严格绑定单租户上下文 `tenantId`，本地沙箱测试与存储快照隔离无跨租户泄露。

### 权限矩阵
保留原有角色权限拦截（`VIEWER` 创建草稿稳定抛出 `forbidden`），仅授权角色可在活跃锁定收款账户下新建或修订报价草稿。

### 幂等性
`validateAndSumQuoteLines` 按 `[...description].length <= 2000`（裁剪首尾空白后以 Unicode 码点计数而非 UTF-16 码元，支持 `1999 * '灯' + '💡'`）及 `1 <= quantity <= 99_999_999_999` 校验，在新建与修订两条路径行为完全一致，合法上限汇总结果与版本演进（`v1 -> v2`）精确可复现。

### 错误处理
超出 2000 码点、12 位数量（即使单价为 0）、非正整数数量或负/非整数单价均在分配单号及作废旧版前抛出 `validation_failed`，总金额超 `Number.MAX_SAFE_INTEGER` 抛出 `invalid_input`；失败时不消耗报价编号、不作废原草稿亦不写入审计日志，合法重试顺接 `QT-2031-0001` 或 `version: 2`。

### 敏感数据
`validateAndSumQuoteLines` 入口调用 `assertNoCardholderData(rawLines)` 阻断卡号等支付敏感字段写入明细，且测试断言不打印签名链接。

### 规格逐条对照
逐条核对 E1-01 / E1-07 对齐 `0610 quote_line` 的 2000 Unicode 码点与 11 位数量上限、整数单价与安全整数总额、权限矩阵以及新建/修订原子零副作用拒绝，6 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
