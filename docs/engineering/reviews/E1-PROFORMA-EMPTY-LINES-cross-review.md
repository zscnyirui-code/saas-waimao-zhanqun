# 独立交叉评审报告：E1-PROFORMA-EMPTY-LINES

- **评审任务 ID**：`XR-E1-PROFORMA-EMPTY-LINES`
- **原任务 ID**：`E1-PROFORMA-EMPTY-LINES`（锁测清单 `.eng/test-locks/E1-PROFORMA-EMPTY-LINES-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅形式发票（Proforma Invoice）渲染器在已批准单据空明细行拒绝、免费样品零金额明细放行及冷静期优先级校验方面的实现与锁定验收测试：
- `packages/transactional-docs/tests/e1-proforma-empty-lines.test.ts`
- `.eng/test-locks/E1-PROFORMA-EMPTY-LINES-tests.json`
- `packages/transactional-docs/src/proforma.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/E1-PROFORMA-EMPTY-LINES-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/transactional-docs exec vitest run tests/e1-proforma-empty-lines.test.ts` → `1 passed (1)`、`15 passed (15)`（17ms）

## 2. 六维必查项核验

### 租户隔离
单据渲染为纯内存确定性函数，完整承接调用方快照中的 `quote.tenantId`、`quoteNumber` 与 `verificationQrToken`，不读取全局缓存或跨租户共享状态，输入对象在成功渲染与异常拒单路径下均保持完全不可变（`structuredClone` 严格一致）。

### 权限矩阵
草稿态（`DRAFT`）或未审批（`approvedByUserId === null`）快照一律归类为 `DRAFT_NOT_VALID_FOR_PAYMENT`，保留不可付款预览并强制屏蔽收款开户行、脱敏账号与防伪核验链接；已审批单据（`SENT`/`VIEWED`/`ACCEPTED`/`CONVERTED_TO_ORDER`/`EXPIRED`/`SUPERSEDED`）在空明细行下均被拒绝，不放行无明细的正式或过期单据。

### 幂等性
纯函数无外部时钟与 I/O 依赖，给定相同快照与 `nowIso`，HTML、纯文本与 `contentSha256`（`sha256(html)`）完全确定；免费样品单（`lines.length >= 1, unitPriceMinor: 0`）在截止时间前为 `OFFICIAL_ACTIVE`、到达 `deadline` 时准确切换为 `EXPIRED_QUOTE`。

### 错误处理
错误优先级清晰：`payoutAccountInCooldown === true` 优先抛出 `AppError('precondition_failed')`（即使空明细且已过期）；随后拦截已审批空明细行抛出 `AppError('invalid_input')`；最后使用 `BigInt` 累加行小计并经 `safeInt` 与 `totalAmountMinor` 校验，阻断金额不匹配与 `Number.MAX_SAFE_INTEGER` 汇总溢出。

### 敏感数据
非可付款草稿预览严格隐藏 `beneficiaryBankName`、`maskedBeneficiaryAccount` 与 `verificationUrl`，在 HTML 与纯文本中均包含 `DO NOT PAY` / `请勿付款` 警示，且所有动态字段均经 `escapeHtml` 转义。

### 规格逐条对照
逐条核对 E1-01 / E1-05 已审批单据必须含至少一条明细、草稿预览放行并隐匿收款户、零金额免费样品合规渲染、收款账户 24h 冷静期优先级及总额溢出校验全部要求，15 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
