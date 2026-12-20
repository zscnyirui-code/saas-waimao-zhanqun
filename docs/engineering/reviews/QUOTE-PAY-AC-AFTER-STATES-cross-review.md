# 交叉评审报告：XR-QUOTE-PAY-AC-AFTER-STATES · 买家售后与尾款段 12 状态模板、五阶段里程碑与脱敏运单、无损退款确认单 PDF、争议隐私剥离与尾款四态

- 评审任务：`XR-QUOTE-PAY-AC-AFTER-STATES`
- 任务编号：`QUOTE-PAY-AC-AFTER-STATES`（P1，PR #1377，合并提交 `2b8a9b5d`，实现分支 `agent/agy2-quote-pay-ac-after-states`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-quote-pay-ac-after-states`）执行，逐行核查 PR #1377（`2b8a9b5d`）新增与修改的源码及锁定测试套件，并在本地实测回归：

1. `apps/renderer/src/buyer-quote-ac-after.ts`（`+1765` 行）：覆盖 `after` / `refund` / `fullrefund` / `refundpdf` / `dispute` / `tracking` / `balance` / `shipped` / `complete` / `balpay` / `balpending` / `balpaid` 共 12 态及 `p6refund` 变体，包含 5 阶段里程碑时间线、`sanitizeTrackingNumber` 脱敏运单校验、`formatMinorUnitsMajor` 无损金额格式化、`stripMerchantDisputeInternals` 争议内部字段白名单剥离、尾款四态与原生 `<dialog closedby="any" aria-labelledby>` 离站确认脚本；
2. `apps/renderer/src/buyer-pages-templates.ts`（`+19` / `-3` 行）：新增 `OrderProgressAfterPageInput` 与 `renderOrderProgressAfterPage`，并在 `renderPaymentOutcomeReceiptPage` 中向后兼容分派 `BUYER_AFTER_AC_STATES`；
3. `apps/renderer/src/index.ts`（`+1` 行）：导出 `./buyer-quote-ac-after.ts`；
4. `apps/renderer/tests/quote-ac-after-states.test.ts`（`+573` 行，9 项 happy-dom 锁定测试）与 `.eng/test-locks/quote-pay-ac-after-states-tests.json`（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`quoteToken` 路由段经 `/^[A-Za-z0-9_-]{3,64}$/` 校验（非法值回退 `'order'`）；全部站内链接（`orderRoutePath`、`contactSalesHref`、`disputeSupportHref`、`refundPdfHref`、`refundViewHref`、`statusRefreshHref`、`statusEndpointPath`、`balanceCheckoutHref`、`wireTransferHref`、`verifyAccountHref`、`receiptViewHref`、`receiptPdfHref`）统一经 `sanitizeSafeInternalHref` 过滤，仅放行单斜杠相对路径 `/...`、锚点 `#...` 及 `mailto:`，拦截协议相对外链（`//...`）与伪协议；托管支付域名经 `parseTrustedHostedPspUrl` 严格校验 `https:` 及 `checkout.airwallex.com` / `www.paypal.com` 归属域名。
- [x] **权限矩阵**：全部 12 态均强制设置 `noindex: true`（`<meta name="robots" content="noindex, nofollow">`）与 `includeStickyMobileBar: false`，不暴露任何后台管理控件或越权入口；`dispute` 与 `balpending` 态不渲染任何支付触发按钮（无 `[data-leave-trigger]`）；`balpay` 态按 `pspConnected !== false` 与单通道开关控制启用状态，未连接时诚实展示 B-007 提示、禁用外跳按钮、省略 `<dialog>` 并降级至银行电汇（T/T）作为主操作。
- [x] **幂等性**：`balpending` 态零自动跳转（无 `meta refresh`、`window.location`、`location.*`、`setTimeout`、`setInterval`），仅提供 `data-manual-status-refresh="true"` 手动刷新入口并携带 `role="status"` + `aria-live="polite"`；`balpay` 态跳付前必须经原生 `<dialog id="balance-leave-dialog" closedby="any" aria-labelledby="balance-leave-dialog-title">` 二次确认（外跳链接含 `rel="noopener noreferrer"`），关闭后焦点精确归还触发按钮。
- [x] **错误处理**：非法/缺失币种安全回退 `'USD'`；`safeInt` 与 `Math.max(0, ...)` 防护异常负余额或负留存额；`sanitizeTrackingNumber` 对超长、非法字符或疑似敏感信息返回 `null` 并显示 `waybillPendingPlaceholder`；`bankTailDigits` 不合规时回退 `'0000'`；未识别 `locale` 安全回退 `en`；全部动态文案经 `escapeHtml` 转义并中和 `on*=` 属性。
- [x] **敏感数据**：`sanitizeTrackingNumber` 严格校验运单字符集 `^[A-Za-z0-9][A-Za-z0-9 ._/-]{2,63}$`，拦截 13–19 位银行卡号 PAN、`sk_`/`rk_`/`whsec_`/`pk_` 密钥前缀、`Bearer`/`http`/`https`/`node_modules` 及脚本注入，支持 `maskMiddle: true` 中间位脱敏掩码；`stripMerchantDisputeInternals` 采用白名单仅提取 `disputeCaseRef` 与 `disputeOpenedAtLabel`，100% 剥离 `evidenceChecklist`、`evidence_checklist`、`merchantDefenseMaterials`、`defenseMaterials`、`internalRiskScore`、`riskScore`、`merchantNotes`、`internalNotes`、`merchantRemark`、`evidenceDueAt`、`evidence_due_at`、`chargebackRate` 等商户侧内部字段，且争议文案保持客观中性（无指控性用词）；页面零卡号采集表单并显式提示 PCI-DSS 承诺；样式仅使用 Tokens v2 变量（零硬编码十六进制色值），`auditBuyerTemplateHtml` 0 违规且零第三方外链脚本/资源。
- [x] **规格逐条对照**：完整导出 `BUYER_AFTER_AC_STATES`（12 态）与 `BUYER_ORDER_MILESTONE_STAGES`（`deposit` → `production` → `balance` → `shipped` → `complete`），`p6refund` 变体完整落地；`formatMinorUnitsMajor` 基于 `@platform/core` 整数金额运算无损处理 `USD`（2 位）、`JPY`（0 位）、`BHD`（3 位）货币；`refundpdf` 含 A4 打印布局（`210mm`、`@page`、`@media print`）、下载链接、打印按钮及核验二维码 SVG 占位；`en` / `zh-CN` / `zh-TW`（零简体残留）/ `ar`（RTL）文案对称，`--bt-container-max: 1280px`、`--bt-target-min: 44px`、零 `100vw` 且含 `prefers-reduced-motion: reduce` 降级。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或低危缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | — | 12 态完整矩阵、五阶段里程碑、运单脱敏拦截、无损金额格式化、争议内部字段白名单剥离、尾款四态安全语义与四语对称均实现完备，无缺陷。 | 读代码与本地测试实测 | — |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/quote-pay-ac-after-states-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`pnpm --filter @platform/renderer exec vitest run tests/quote-ac-after-states.test.ts` → `1 passed (1)`，`9 passed (9)`
- 类型检查：`pnpm --filter @platform/renderer typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/QUOTE-PAY-AC-AFTER-STATES-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
