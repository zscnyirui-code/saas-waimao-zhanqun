# 交叉评审报告：XR-QUOTE-PAY-AC-OUTCOME-STATES · 买家结果与链接失效段 7 状态模板、无障碍轮询提示、收据 PDF 下载与三失效态隐私防重付守卫

- 评审任务：`XR-QUOTE-PAY-AC-OUTCOME-STATES`
- 任务编号：`QUOTE-PAY-AC-OUTCOME-STATES`（P1，PR #1375，合并提交 `c2ae84ad`，实现分支 `agent/agy2-quote-pay-ac-outcome-states`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-quote-pay-ac-outcome-states`）执行，逐行核查 PR #1375（`c2ae84ad`）新增与修改的实现及独立锁定测试套件，并在本地实测回归：

1. `apps/renderer/src/buyer-quote-ac-outcome.ts`（`+823` 行）：7 态（`processing` / `failed` / `paid` / `receipt` / `link_expired` / `link_disabled` / `link_used`）买家支付结果与链接失效段模块化渲染器、敏感失败原因与返回码脱敏函数（`sanitizePaymentFailureReason` / `sanitizeFailureCode`）、安全链接净化器（`sanitizeSafeActionHref`）、A4 电子收款回执与平台防篡改核验二维码占位 SVG；
2. `apps/renderer/src/buyer-pages-templates.ts`（`+45 / -17` 行）：扩展 `PaymentOutcomeReceiptPageInput` 类型并分派 UI-PAY-03 七态及扩展字段至 `renderBuyerOutcomeAcPage`，保留既有 P04 三态（`paid` / `pending_verification` / `expired_or_failed`）100% 向后兼容；
3. `apps/renderer/src/index.ts`（`+1` 行）：导出 `./buyer-quote-ac-outcome.ts`；
4. `apps/renderer/tests/quote-ac-outcome-states.test.ts`（`+504` 行，8 项 happy-dom 锁定测试，覆盖 7 态唯一主操作与审计、`processing` 无障碍轮询提示与零自动跳转、`failed` 敏感信息脱敏、`paid`/`receipt` PDF 下载与 A4 打印、三失效态隐私防重付红线、多语对称与向后兼容）；
5. `.eng/test-locks/quote-pay-ac-outcome-states-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：所有动作链接（`contactSalesHref`、`statusRefreshHref`、`statusEndpointPath`、`retryCheckoutHref`、`receiptViewHref`、`receiptPdfHref`、`orderProgressHref`）均经 `sanitizeSafeActionHref` 过滤，仅允许同源相对路径（`/` 且非 `//`）、锚点 `#` 或 `mailto:` 协议，拦截协议相对外链与伪协议；收款法定主体 `legalEntityName`、买方企业 `buyerCompany` 及 `verificationPath` 均按入参显式渲染并经过 `escapeHtml` 转义。
- [x] **权限矩阵**：页面统一为买家支付结果页（`P04_PAYMENT_OUTCOME`），强制 `<meta name="robots" content="noindex, nofollow">` 且 `includeStickyMobileBar: false`；不暴露任何后台管理控件；三种失效态（`link_expired` / `link_disabled` / `link_used`）仅渲染单个中性“联系销售重新发链接”主按钮（`data-primary-action="contact-sales-reissue"`），零付款按钮、零 `<form>`、零输入控件；`processing` 态不暴露立即重试扣款入口。
- [x] **幂等性**：`processing` 态在 `role="status"` + `aria-live="polite"` + `aria-atomic="true"` 区域明确提示“正在向支付机构确认结果，请勿关闭页面或重复发起付款…”，严禁任何自动跳转（零 `meta http-equiv="refresh"`、零 `window.location` / `location.href` / `setTimeout` / `setInterval`），仅提供手动刷新查看最新状态按钮；`paid` 与 `receipt` 态无重复付款按钮；`link_used` 态禁用付款入口防止重复扣款。
- [x] **错误处理**：`failed` 态使用 `role="alert"` 展示失败原因摘要与机构返回码；`sanitizePaymentFailureReason` 拦截空值、超长文本（限 240 字符）及敏感异常模式并回退为中性安全文案；`sanitizeFailureCode` 校验 `/^[A-Za-z0-9_:-]{2,36}$/` 并剔除连续 8 位以上数字及密钥前缀；缺失或非法链接参数由 `sanitizeSafeActionHref` 安全回退至页内锚点或默认路径。
- [x] **敏感数据**：`SENSITIVE_FAILURE_PATTERNS` 自动脱敏 12–19 位银行卡号 PAN、`cvv`/`cvc`/`cid`/`cvv2`/`pan`/`card_number`/`track1`/`track2`、调用堆栈、`Error:`、`node_modules`、内部路径、SQL 语句、`SQLSTATE`、`*.[jt]sx?:\d+:\d+` 及 `sk_live_` / `sk_test_` / `rk_live_` / `rk_test_` / `whsec_` / `pk_live_` / `Bearer` 凭证；三种失效态 HTML 全文（含 title / meta description / 正文 / 属性）严禁泄露金额、SKU、产品描述、买方公司、交易号、收据号、PDF 下载链接及收银台重试链接；样式块严格采用 Tokens v2 CSS 变量（零硬编码十六进制色值、零 `100vw`）；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整导出 `BUYER_OUTCOME_AC_STATES`（7 态）与 `BUYER_OUTCOME_INVALIDATED_STATES`（3 失效态）；每个状态均含专属 `<h1>`、唯一 `[data-primary-action]` 及 `auditBuyerTemplateHtml` 0 违规（零第三方脚本与外链资源）；`receipt` 态含收据编号、防篡改核验二维码占位 SVG、A4 `@media print` / `210mm` 样式、带 `download` 属性的收据 PDF 链接及打印按钮；完整对称支持 `en` / `zh-CN` / `zh-TW`（零简体残留）与 `ar`（RTL 兜底），具备 `--bt-container-max: 1280px`、`--bt-target-min: 44px`、`prefers-reduced-motion` 降级；未传 UI-PAY-03 扩展字段时 `renderPaymentOutcomeReceiptPage` 100% 保持既有三态向后兼容。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或低危缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | — | 代码结构清晰，7 状态渲染、无障碍轮询与零自动跳转、敏感错误脱敏、三失效态隐私防重付守卫、A4 收据与多语对称均完备，且向后兼容既有 P04 三态，无缺陷。 | 读代码与本地测试实测 | — |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/quote-pay-ac-outcome-states-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`pnpm --filter @platform/renderer exec vitest run tests/quote-ac-outcome-states.test.ts` → `1 passed (1)`，`8 passed (8)`
- 类型检查：`pnpm --filter @platform/renderer typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/QUOTE-PAY-AC-OUTCOME-STATES-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
