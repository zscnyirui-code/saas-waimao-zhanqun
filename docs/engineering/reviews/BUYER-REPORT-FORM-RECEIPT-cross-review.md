# 交叉评审报告：XR-BUYER-REPORT-FORM-RECEIPT · 买家站三语 /report 合规举报表单、同源人机验证与脱敏回执渲染器

- 评审任务：`XR-BUYER-REPORT-FORM-RECEIPT`
- 任务编号：`BUYER-REPORT-FORM-RECEIPT`（P0，PR #1399，合并提交 `5552e6e1`，实现分支 `agent/agy2-buyer-report-form-receipt`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-buyer-report-form-receipt`）执行，逐行核查 PR #1399（`5552e6e1`）新增的模块化渲染器与独立锁定测试套件，并在本地实测回归：

1. `apps/renderer/src/buyer-report-form-receipt.ts`（`+944` 行）：三态（`form` / `validation_error` / `receipt` 及 `reportok` 别名）合规举报表单渲染器、本地化路由与零 `/_api/*` 死链净化器、UUID v4 确定性派生与 `RPT-XXXX-XXXX` 脱敏短码生成器、MWG 无障碍错误播报增强内联脚本；
2. `apps/renderer/tests/buyer-report-form-receipt.test.ts`（`+554` 行，8 项 happy-dom 锁定测试，含跨包 `storefront-worker` 与 `db-repositories` 契约核验、死链硬守卫、脱敏短码断言、XSS 转义与四语对称校验）；
3. `.eng/test-locks/buyer-report-form-receipt-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`sanitizeCanonicalSiteDisplay` 仅保留合法 `http:`/`https:` 的 `origin/` 并对非法 URL 回退 `https://storefront.invalid/`；全部导航链接（`reportSiteHref`、`homeHref`、`returnToPageHref`、`submitAnotherReportHref`、`languageSwitchHrefs`）经 `sanitizeBuyerReportNavHref` 拦截 `/_api/*`、协议相对外链（`//...`）及伪协议，严格限定在当前站点与对应语种路由；`normalizeBuyerReportSubmissionUuid` 按 `(rawSubmissionId, safeSiteUrl)` 确定性派生合法 UUID v4。
- [x] **权限矩阵**：页面定位为买家站公开合规举报入口（`/report`），设置 `<meta name="robots" content="noindex, nofollow">` 与 `includeStickyMobileBar: false`，不暴露任何后台管理控件或越权操作；举报人联系邮箱为选填项并明确提示绝不向被举报商户披露；内置同源人机验证槽位（`data-same-origin-turnstile-slot="true"`、`cf-turnstile-response` / `verificationToken`），零第三方脚本与外链资源。
- [x] **幂等性**：表单隐藏字段 `submissionId` 为严格 UUID v4，对齐后端 `acceptFooterReportInDb` 与 `POST /_api/report` 幂等契约；`maskBuyerReportReceiptCode` 基于 SHA-256 将 36 位 UUID 确定性脱敏为 `RPT-XXXX-XXXX`（大小写不敏感、避开原始分段碰撞）；前端提交监听器在 `checkValidity()` 通过后禁用提交按钮以防重复提交。
- [x] **错误处理**：`validation_error` 态完整保留已选分类、违规说明与邮箱草稿（均经 `escapeHtml` 转义及 `on*=` 净化）；`resolveValidationFieldErrors` 结合显式错误与字段推断（8 类枚举、`details` 10–500 字符、可选邮箱格式且 ≤320 字符），并对错误文案执行 `redactEmbeddedUuids`；顶部 `role="alert"` 错误摘要锚点跳转至对应字段，各字段通过 `aria-invalid` + `aria-describedby` + `data-error-active` 精准关联错误提示，渐进增强脚本通过单个防抖 `aria-live="polite"` 区域同步播报；全页 `<a href>` 硬守卫消除 GET `/_api/*` 405 死链风险。
- [x] **敏感数据**：`receipt` / `reportok` 态仅通过 `role="status"` + `aria-live="polite"` 播报脱敏短码 `RPT-XXXX-XXXX`，绝不暴露 36 位原始 UUID 或其分段；`redactEmbeddedUuids` 同时净化页壳元数据（品牌、主体、地址、邮箱）及 `receivedAtLabel`；`turnstileSiteKey` 受 `/^[A-Za-z0-9_-]{4,128}$/` 校验，`verificationToken` 限长 2048；组件样式仅使用 Tokens v2 变量（零硬编码十六进制色值），全页零内部研发编号（`UI-BY-04`、`BUYER-REPORT-FORM-RECEIPT`、`FRZ09`、`T02`、`BX`）泄露；密钥扫描 0 命中。
- [x] **规格逐条对照**：跨包核验 `apps/storefront-worker/src/api.ts`（`POST /_api/report`、`handleFooterReport`、`category`、`submissionId`）与 `packages/db-repositories/src/footer-report-intake.ts` 的 8 类举报枚举完全一致；完整覆盖 `en` / `zh-CN` / `zh-TW`（零简体残留）/ `ar`（RTL）与 3 套主题预设、`--bt-container-max: 1280px`、`--bt-target-min: 44px`、零 `100vw` 及 `auditBuyerTemplateHtml` 100% 通过。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或低危缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | — | 代码结构清晰，三态渲染、死链硬守卫、UUID 脱敏、XSS 防护、MWG 无障碍错误播报与多语对称均完备，无缺陷。 | 读代码与本地测试实测 | — |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/buyer-report-form-receipt-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`pnpm --filter @platform/renderer exec vitest run tests/buyer-report-form-receipt.test.ts` → `1 passed (1)`，`8 passed (8)`
- 类型检查：`pnpm --filter @platform/renderer typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/BUYER-REPORT-FORM-RECEIPT-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
