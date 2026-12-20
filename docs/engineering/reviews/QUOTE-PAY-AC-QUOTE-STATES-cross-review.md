# 交叉评审报告：XR-QUOTE-PAY-AC-QUOTE-STATES · 买家报价段 7 状态模板、原生 dialog 接受确认、修订回执、失效隐私保护、样品单与 A4 打印预览

- 评审任务：`XR-QUOTE-PAY-AC-QUOTE-STATES`
- 任务编号：`QUOTE-PAY-AC-QUOTE-STATES`（P1，PR #1368，合并提交 `c9029555`，实现分支 `agent/agy2-quote-pay-ac-quote-states`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-quote-pay-ac-quote-states`）执行，逐行核查 PR #1368（`c9029555`）新增与修改的实现及独立锁定测试套件，并在本地实测回归：

1. `apps/renderer/src/buyer-quote-ac-states.ts`（`+1165` 行）：7 态（`open` / `accept_confirm` / `revision_form` / `revision_recorded` / `superseded` / `expired` / `revoked`）买家报价段多状态渲染器、`standard` / `sample` 双版式（E1-02）、`qpdf` / `qpdfcn` / `pipdf` A4 打印预览（`@media print`、`210mm` 版心、平台核验二维码占位 SVG）、原生 `<dialog>` 接受确认与 PI 状态流转、以及多语对称文案（`en` / `zh-CN` / `zh-TW` / `ar`）；
2. `apps/renderer/src/buyer-pages-templates.ts`（`+77/-37` 行）：将 `BuyerQuotePiPageInput` 扩展继承自 `BuyerQuoteAcPageInput`，导出 `renderBuyerShellDocument`（支持 `extraCss`），并在传入 `state` / `variant` / `printMode` / `piAccepted` 时分派至 `renderBuyerQuoteAcPage`，未传新参数时 100% 保持既有 P01 输出向后兼容；
3. `apps/renderer/src/index.ts`（`+1` 行）：导出 `./buyer-quote-ac-states.ts`；
4. `apps/renderer/tests/quote-ac-states.test.ts`（`+528` 行，10 项 happy-dom 锁定测试，覆盖 7 态专属 H1 与唯一主操作按钮、`auditBuyerTemplateHtml` 0 违规、`expired`/`revoked` 零金额与零 SKU 泄露红线、`superseded` 禁用旧版操作、修订表单无障碍与回执号、原生 `<dialog>` 焦点回退与 PI 流转、`sample` 简化版式、A4 打印预览、三语对称与向后兼容）；
5. `.eng/test-locks/quote-pay-ac-quote-states-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：所有外部/站内链接入参（`contactSafeHref`、`checkoutHref`、`pdfHref`、`revisionActionHref`、`openQuoteHref`、`latestQuoteHref`、`revisionFormAction`）均经 `sanitizeHref` 协议过滤（仅放行 `https:`/`http:`/`mailto:`/`tel:`/`/`/`#`）并在输出处执行 `escapeHtml` 转义；`legalEntityName`、`buyerCompany`、`quoteNo`、`versionLabel`、`piNumber` 等租户/单据字段均严格按入参渲染且经过转义，无跨租户硬编码或状态串扰。
- [x] **权限矩阵**：全页强制 `<meta name="robots" content="noindex, nofollow">`；`expired` / `revoked` / `superseded` / `revision_recorded` / 打印预览态均关闭移动端悬浮条（`includeStickyMobileBar: false`）；`expired` 与 `revoked` 中性安全页仅渲染唯一 `data-contact-safe-cta="true"` 入口，不渲染接受/付款/修订按钮；`superseded` 仅保留 `data-open-latest-quote="true"` 最新版跳转，不暴露旧版本接受或付款触发器。
- [x] **幂等性**：`superseded` 明确提示旧版本操作已关闭以防重复或按旧价付款；原生 `<dialog>` 在 `close` 事件中立即清空 `dialog.returnValue = ''`，取消/关闭时维持 `data-quote-stage="quote"` 并将焦点恢复至触发按钮 `lastInvoker`；仅 `confirm` 分支切换至 `data-quote-stage="pi"`、展开 `[data-pi-confirmed-panel]` 并聚焦 `[data-pi-checkout-cta]`。
- [x] **错误处理**：`revision_form` 启用 `novalidate` 并为数量（`min="1" step="1"`）、交期、备注三类必填字段配置初始 `aria-invalid="false"` 与 `data-error`，通过内联脚本监听 `blur` / `input` / `invalid` 联动切换 `.user-invalid-fallback`、`aria-describedby` 与 `#quote-rev-live-region`（`aria-live="polite"`）播报；可选字段（`lineItems`、`milestones`、`currency`、`grandTotal`、`supersededByVersion`、`revisionReceiptCode`）均提供安全默认值回退；`<dialog>` 内联脚本包含 `closedBy` 不支持时的背景点击关闭兜底。
- [x] **敏感数据**：`expired` 与 `revoked` 分支在函数入口（第 809 行）提前返回，不读取也不输出任何 `lineItems`、`grandTotal`、`milestones`、`buyerCompany`、`quoteNo`、`versionLabel`、`piNumber`、`termsSummary` 或 `sampleFreightLabel`，且不注入任何 `inlineJs`，彻底杜绝 `<title>`、`<meta>`、正文、属性或脚本泄露金额与 SKU；`escapeHtml` 覆盖 HTML 特殊字符并中和 `on*=` 事件属性；`stateSummaryNote` 经 `JSON.stringify` 并转义 `<`/`>`；补充样式 `QUOTE_AC_EXTRA_CSS` 严格使用 Tokens v2 变量（零硬编码十六进制色值、零 `100vw`）。
- [x] **规格逐条对照**：完整导出 `BUYER_QUOTE_AC_STATES`（7 态）、`BUYER_QUOTE_VARIANTS`（`standard` / `sample`）、`BUYER_QUOTE_PRINT_MODES`（`qpdf` / `qpdfcn` / `pipdf`）；原生 `<dialog id="quote-accept-dialog" closedby="any" aria-labelledby="quote-accept-dialog-title">` 无冗余 `role`/`aria-modal` 且含 `overscroll-behavior: contain`；打印视图含 `@page { size: A4; margin: 12mm; }`、`@media print`、`max-inline-size: 210mm` 及平台防篡改核验二维码占位 SVG（`role="img"` + `<title>`）；`en` / `zh-CN` / `zh-TW`（可见文案零简体残留）与 `ar`（RTL）对称完备；未传扩展字段时 `renderBuyerQuotePiPage` 100% 保持既有 P01 向后兼容。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或低危阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | — | 7 状态渲染、原生 `<dialog>` 接受确认与焦点回退、修订表单无障碍与回执、`superseded` 旧版禁用、`expired`/`revoked` 隐私红线、`sample` 版式、A4 打印预览与向后兼容性均完备，无阻塞缺陷。 | 读代码与本地测试实测 | — |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/quote-pay-ac-quote-states-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`vitest run --root apps/renderer tests/quote-ac-states.test.ts`（借用主仓只读 `node_modules` 软链，因工作树磁盘 `/usr/local` 满载 `ENOSPC` 无法执行 `pnpm install`）→ `Test Files 1 passed (1)`，`Tests 10 passed (10)`（2.16s）
- 类型检查：`tsc -p apps/renderer/tsconfig.json --noEmit` → `TSC_EXIT=0` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/QUOTE-PAY-AC-QUOTE-STATES-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6127 个文件，0 处疑似密钥`
