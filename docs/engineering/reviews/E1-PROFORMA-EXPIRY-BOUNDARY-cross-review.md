# 独立交叉评审报告：E1-PROFORMA-EXPIRY-BOUNDARY

- **评审任务 ID**：`XR-E1-PROFORMA-EXPIRY-BOUNDARY`
- **原任务 ID**：`E1-PROFORMA-EXPIRY-BOUNDARY`（锁测清单 `.eng/test-locks/E1-PROFORMA-EXPIRY-BOUNDARY-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅形式发票（Proforma Invoice）过期时间精确毫秒边界判定（`resolveStatusBanner`）及多时区等价时间戳一致性实现与锁定验收测试：
- `packages/transactional-docs/tests/e1-proforma-expiry-boundary.test.ts`
- `.eng/test-locks/E1-PROFORMA-EXPIRY-BOUNDARY-tests.json`
- `packages/transactional-docs/src/proforma.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/E1-PROFORMA-EXPIRY-BOUNDARY-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/transactional-docs exec vitest run tests/e1-proforma-expiry-boundary.test.ts` → `1 passed (1)`、`14 passed (14)`（15ms）

## 2. 六维必查项核验

### 租户隔离
纯函数无状态渲染，完全基于单次传入的 `quote.tenantId` 与业务快照计算横幅状态，不依赖全局时区或跨租户缓存；成功渲染与异常抛错均保证输入快照零原地修改。

### 权限矩阵
`DRAFT` 与未审批（`approvedByUserId === null`）单据在任何时间点（含超期后）均严格保持 `DRAFT_NOT_VALID_FOR_PAYMENT`，不会误升格为正式或已过期单据；`EXPIRED` 与 `SUPERSEDED` 在截止时间前亦保持 `EXPIRED_QUOTE`。

### 幂等性
通过 `Date.parse` 将 `validUntilIso` 与 `nowIso` 统一换算为 UTC 毫秒时间戳：未接受报价（`SENT`/`VIEWED`）在截止前 1ms 为 `OFFICIAL_ACTIVE`，在恰好等于截止毫秒及之后 1ms 均为 `EXPIRED_QUOTE`，且 `+08:00` 与等价 `-08:00` 时区输入产出完全一致的 HTML、纯文本与 `contentSha256`；`ACCEPTED` 与 `CONVERTED_TO_ORDER` 保留严格超期（`validUntilMs < referenceNowMs`）规则。

### 错误处理
保留既有的风控与一致性校验顺序：`payoutAccountInCooldown === true` 优先抛出 `AppError('precondition_failed')`，总额不匹配抛出 `AppError('invalid_input')`，且异常路径下输入对象不被污染。

### 敏感数据
非生效横幅（`EXPIRED_QUOTE` / `DRAFT_NOT_VALID_FOR_PAYMENT`）在 HTML 与纯文本中均不包含 `OFFICIAL ACTIVE PROFORMA INVOICE` / `正式生效单据` 误导文案，草稿态继续隐匿收款账号与核验链接，且有效截止原文 `validUntilIso` 经 `escapeHtml` 安全输出。

### 规格逐条对照
逐条核对 E1 未接受报价精确到期毫秒判定、跨时区等价时间戳输出一致、`ACCEPTED`/`CONVERTED_TO_ORDER` 严格超期语义保留、草稿/过期状态守恒及冷静期优先错误校验，14 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
