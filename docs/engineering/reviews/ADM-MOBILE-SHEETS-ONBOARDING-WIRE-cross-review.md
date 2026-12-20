# 交叉评审报告：XR-ADM-MOBILE-SHEETS-ONBOARDING-WIRE · 手机 /content 入口、OG08/OG09 弹层挂载与向导真库贯通

- 评审任务：`XR-ADM-MOBILE-SHEETS-ONBOARDING-WIRE`
- 任务编号：`ADM-MOBILE-SHEETS-ONBOARDING-WIRE`（Wave 4 P1 前端赛道，PR #1473，合并提交 `253e12be`，实现提交 `915c6ad2`，实现分支 `agent/agy2-adm-mobile-sheets-onboarding-wire`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-mobile-sheets-onboarding-wire`）执行，逐行核查 PR #1473（`915c6ad2`，11 个文件，`+557 / -5` 行）全部前端改动并在本地实测回归：

1. `apps/admin/src/components/more-sheet.tsx`（`+16` 行）：在手机端「更多」抽屉补齐 `/content` 内容工作台入口，配置 `SheetClose asChild`、`aria-current` 与 `min-h-11` 触控目标；
2. `apps/admin/src/components/mobile/more-grouped-cards.tsx`（`+36` 行）：在 M06 经营卡补齐 `/content` 入口，在账户卡挂载 `OG09` 快捷分享弹层（`MobileShareActionSheet`），并安全规范化 `shareUrl`；
3. `apps/admin/src/components/desktop/ops-wallet-workbench.tsx`（`+27` 行）：挂载 `OG08` 快捷选档充值弹层（`MobileTopupActionSheet`），选中档位后透传 `amountMinor` 至 `/wallet/transfer?amountMinor=<minor>`；
4. `apps/admin/src/app/onboarding/onboarding-wizard.tsx`（`+136` 行）：为向导页补齐显式按需触发的真库拉取按钮（`GET /api/merchant/facts`、`GET /api/releases`，零挂载自动请求）及 5 个真实子路由入口（`resume-import`、`fact-review`、`plan-estimate`、`first-fund`、`style-preview`）；
5. `apps/admin/src/app/onboarding/messages/{en,zh-CN}.json` 与 `apps/admin/src/components/mobile/messages/{en,zh-CN}.json`：中英双语文案完整对称，无硬编码裸字符串；
6. `apps/admin/tests/adm-mobile-sheets-onboarding-wire.test.ts`（`+271` 行，4 组用例）与 `.eng/test-locks/adm-mobile-sheets-onboarding-wire-tests.json`（SHA-256 锁单指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：向导页真库拉取均严格走当前登录会话态下的同源 BFF 接口（`/api/merchant/facts` 与 `/api/releases`，`cache: 'no-store'`），无跨租户参数透传；`MobileShareActionSheet` 的 `shareUrl` 通过正则 `/^https?:\/\//i` 严格约束 `origin`，防止协议注入或跨源泄露。
- [x] **权限矩阵**：所有写操作与敏感跳转均沿用服务端鉴权路由（`/wallet/transfer`、`/content` 与 5 个向导子路由），未在前端绕过角色门禁；充值弹层仅选择档位并导向对公水单提报页，不伪造服务端入账状态。
- [x] **幂等性**：向导页 `handleSyncLiveFacts` 与 `handleSyncLiveReleases` 均为显式点击触发的只读 `GET` 请求（挂载与切步零自动请求），具备 `factsSyncing` / `releasesSyncing` 防重入状态，重复点击无副作用。
- [x] **错误处理**：真库拉取完整区分非 2xx 响应与网络异常，使用 `role="alert"` 展示失败提示、`role="status"` 展示成功态；所有新增交互按钮与链接统一遵循 `min-h-11` 触控热区与 Tokens v2 语义类（`bg-danger-soft`、`text-danger`、`bg-ok-soft`、`text-ok`、`border-line`）。
- [x] **敏感数据**：请求头仅携带 `Accept: 'application/json'` 且禁用缓存（`cache: 'no-store'`），不持久化敏感事实至 `localStorage`；测试套件全部使用受控 mock 与合成数据，密钥扫描 0 命中。
- [x] **规格逐条对照**：完整兑现 `/content` 手机端双入口（`MoreSheet` + `MoreGroupedCards`）、`OG08` 充值选档弹层与 `OG09` 快捷分享弹层挂载、以及向导真库贯通与子路由跳转；锁单指纹、4/4 用例与 `@platform/admin` 类型检查全绿。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或低危缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | — | 手机端 `/content` 入口、`OG08`/`OG09` 弹层挂载、向导按需真库拉取与无障碍/Tokens v2 规范均符合要求，无缺陷。 | 读代码与本地 Vitest 实测 | — |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-mobile-sheets-onboarding-wire-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`pnpm --filter @platform/admin exec vitest run tests/adm-mobile-sheets-onboarding-wire.test.ts` → `1 passed (1)`，`4 passed (4)`（322ms）
- 类型检查：`pnpm --filter @platform/admin typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-MOBILE-SHEETS-ONBOARDING-WIRE-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
