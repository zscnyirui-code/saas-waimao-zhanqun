# 交叉评审报告：XR-QUOTE-PAY-AC-CHECKOUT-STATES · 买家付款段 13 状态模板、离站确认原生 dialog、防诈核验三态、水单失败保值与外部白名单链接守卫

- 评审任务：`XR-QUOTE-PAY-AC-CHECKOUT-STATES`
- 任务编号：`QUOTE-PAY-AC-CHECKOUT-STATES`（P1，PR #1373，合并提交 `6c3414e8`，实现分支 `agent/agy2-quote-pay-ac-checkout-states`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-quote-pay-ac-checkout-states`）执行，逐行核查 PR #1373（`6c3414e8`）新增与修改的实现及独立锁定测试套件，并在本地实测回归：

1. `apps/renderer/src/buyer-quote-ac-checkout.ts`（`+1653` 行）：13 态（`pay` / `air` / `paypal` / `verify` / `mismatch` / `flagged` / `wire` / `prooffail` / `proof` / `pending` / `external` / `externalreturn` / `blocked`）买家付款段模块化渲染器、外部白名单链接校验器（`validateExternalPaymentUrl`）、可信 PSP HTTPS 地址解析器（`parseTrustedPspHttpsUrl`）、内部安全链接净化器（`sanitizeInternalHref`）、原生 `<dialog>` 离站确认、防诈骗银行核验三态适配器（`renderBuyerBankVerifyAcPage`）以及多语对称文案（`en` / `zh-CN` / `zh-TW` / `ar`）；
2. `apps/renderer/src/buyer-pages-templates.ts`（`+75` 处调整）：将 `MilestoneCheckoutPageInput` / `AntiFraudBankVerifyPageInput` 扩展继承自新类型，并在传入 UI-PAY-02 状态参数或 `verifyState` 时分派至 `renderBuyerCheckoutAcPage` / `renderBuyerBankVerifyAcPage`，未传新参数时 100% 保持既有 P02 / P03 输出向后兼容；
3. `apps/renderer/src/index.ts`（`+1` 行）：导出 `./buyer-quote-ac-checkout.ts`；
4. `apps/renderer/tests/quote-ac-checkout-states.test.ts`（`+793` 行，12 项 happy-dom 锁定测试，覆盖 13 态专属 H1 与唯一主操作按钮、`auditBuyerTemplateHtml` 0 违规、E3-02 离站确认原生 `<dialog>` 与焦点回退、B-007 未连接诚实禁用态、防诈骗核验三态、P05 水单上传预览与 `prooffail` 完整保留附言、外部白名单 HTTPS 守卫、三语对称与向后兼容）；
5. `.eng/test-locks/quote-pay-ac-checkout-states-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：所有站内动作链接（`checkoutHomeHref`、`returnToCheckoutHref`、`verifyAccountHref`、`reportMismatchHref`、`reportSiteHref`、`contactSafeHref`、`paymentStatusHref`、`wireSlipUploadAction`、`mismatchReportAction` 及 `buildSanitizedSafeShell` 中的 `languageSwitchHrefs`）均经 `sanitizeInternalHref` 过滤，仅允许同源相对路径（`/` 且非 `//`）或 `#` 锚点；`validateExternalPaymentUrl` 要求非空商户白名单域名配置，拒绝通配符/路径/端口/协议头/空白字符，并严格按 `hostname === domain || hostname.endsWith('.' + domain)` 校验以防前缀/后缀子域欺骗；法定主体 `legalEntityName`、`piNumber`、`bankWire` 等均按入参渲染并经过 `escapeHtml` 转义。
- [x] **权限矩阵**：全页强制 `<meta name="robots" content="noindex, nofollow">`，`buildSanitizedSafeShell` 禁用底部悬浮条（`includeStickyMobileBar: false`）并清空 `whatsappHref`；B-007 无支付通道凭据（`pspConnected === false`）时，Airwallex / PayPal 触发按钮均置为 `disabled aria-disabled="true" data-psp-unconnected="true"` 且不输出任何外跳地址，仅开放银行电汇核验与水单前端校验；`flagged` 态彻底隐藏银行账号、SWIFT、水单上传表单及 PSP 触发器，仅保留差异回执号与安全联系入口；`blocked` 态不输出任何外链 `href` 或 `form[action]`。
- [x] **幂等性**：银行水单前端校验在 `data-checkout-state="prooffail"` 或 `aria-invalid="true"` 时通过 `e.preventDefault()` 拦截表单重复/非法提交；`pending` 态展示提交回执号并提示勿重复汇款，仅提供查看核销进度入口；`externalreturn` 态明确告知最终到账以签名通知为准、确认前请勿重复发起付款；原生 `<dialog>` 在 `close` 事件中重置 `dialog.returnValue = ''` 并恢复焦点至触发按钮 `lastInvoker`。
- [x] **错误处理**：`validateExternalPaymentUrl` 明确区分 5 种拦截原因（`missing_url` / `empty_allowlist` / `invalid_url` / `insecure_protocol` / `domain_not_allowlisted`），在请求 `state="external"` 但校验未通过时强制降级渲染 `blocked` 态；`parseTrustedPspHttpsUrl` 安全捕获 `URL` 解析异常并回退为 `connected: false`；`prooffail` 态通过 `role="alert"` 面板、`aria-invalid="true"` 与 `aria-describedby="wire-error-panel"` 播报错误并 100% 保留买家已填写的 `remittanceMemo`；`mismatch` 表单联动校验 `blur`/`input`/`invalid` 并通过 `#checkout-live-region` 礼貌播报。
- [x] **敏感数据**：全页严格遵循 PCI-DSS 零卡号经手承诺（无 `autocomplete="cc-number"`，主收银台、外链确认与 `<dialog>` 均提示卡号仅在支付机构页面输入）；`escapeHtml` 转义 HTML 特殊字符并中和 `on*=` 事件属性；`previewDataUrl` 仅允许 `data:image/*;base64,`；`flagged` 态隐藏敏感收款账户信息；`blocked` 态整页严禁回显未授权外部 URL 子串；补充 CSS 严格采用 Tokens v2 变量（零硬编码十六进制色值、零 `100vw`）；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整导出 `BUYER_CHECKOUT_AC_STATES`（13 态）、`BUYER_BANK_VERIFY_STATES`（3 态）及 `DEFAULT_MAX_WIRE_PROOF_BYTES`（10 MB）；每个状态均具备专属 `<h1>`、唯一 `[data-primary-action]` 及 `auditBuyerTemplateHtml` 0 违规（零第三方脚本）；原生 `<dialog closedby="any" aria-labelledby="checkout-leave-dialog-title">` 无冗余 `role`/`aria-modal`，含 `overscroll-behavior: contain` 及 `closedBy` 不支持时的点击背景关闭兜底；水单输入含 `accept="image/*,application/pdf"` 与 `capture="environment"`；`en` / `zh-CN` / `zh-TW`（零简体残留）与 `ar`（RTL）对称完备；未传扩展字段时 100% 保持既有 P02 / P03 向后兼容。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或低危缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | — | 13 状态渲染、原生 `<dialog>` 离站确认与焦点回退、B-007 未连接诚实禁用态、防诈骗核验三态、P05 水单校验与失败保值、外部白名单 HTTPS 守卫及向后兼容性均完备，无缺陷。 | 读代码与本地测试实测 | — |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/quote-pay-ac-checkout-states-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`pnpm --filter @platform/renderer exec vitest run tests/quote-ac-checkout-states.test.ts` → `1 passed (1)`，`12 passed (12)`
- 类型检查：`pnpm --filter @platform/renderer typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/QUOTE-PAY-AC-CHECKOUT-STATES-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
