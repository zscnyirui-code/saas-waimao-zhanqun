# 交叉评审报告：XR-ADM-PRIVACY-DSAR-UI · 商户后台数据主体请求四类办理、二次验证、法律保留阻断与 90 天恢复期专页

- 评审任务：`XR-ADM-PRIVACY-DSAR-UI`
- 任务编号：`ADM-PRIVACY-DSAR-UI`（P1，PR #1398，合并提交 `244154ed`，实现分支 `agent/agy2-adm-privacy-dsar-ui`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-privacy-dsar-ui`）执行，逐行核查 PR #1398（`244154ed`）交付的独占路径文件、双语资源与锁定测试，并在本地实测门禁：

1. `apps/admin/src/app/settings/privacy-dsar/page.tsx`（66 行）：RSC 路由入口、会话守卫 `requireSession()`、`isUnprovisionedLocalDemoSession` 本地未开通演示会话隔离、`AppShell` 包装与 36 位 UUID 脱敏短标识注入；
2. `apps/admin/src/app/settings/privacy-dsar/loading.tsx`（5 行）与 `error.tsx`（7 行）：标准 `RouteSkeleton` / `RouteError` 路由边界；
3. `apps/admin/src/app/settings/privacy-dsar/privacy-dsar-model.ts`（515 行）：纯同构领域模型（零 `'use client'`、零 `node:` 依赖）；
4. `apps/admin/src/app/settings/privacy-dsar/privacy-dsar-dialogs.tsx`（479 行）：原生 `<dialog>` 删除确认（90 天冷静恢复期必勾）与 6 位动态码二次验证弹窗；
5. `apps/admin/src/app/settings/privacy-dsar/privacy-dsar-workbench.tsx`（1402 行）：四类请求菜单、五态详情回执、列表状态闭环与桌面/移动响应式渲染；
6. `apps/admin/src/app/settings/privacy-dsar/messages.zh-CN.json` 与 `messages.en.json`（各 252 行）：中英双语键集递归对称；
7. `.eng/test-locks/adm-privacy-dsar-ui-tests.json` 与锁定测试 `apps/admin/tests/adm-privacy-dsar-ui.test.ts`（1200 行，9 项用例）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 通过 `buildDsarAccountSummary` 将 `tenantId` / `userId` 脱敏为 `ORG-*` / `ACT-*` 短标识并生成 `scopeKey`，挂载 `<PrivacyDsarWorkbench key={accountSummary.scopeKey} ...>`；工作台内部同时通过 `useEffect` 重置状态、`latestScopeRef` 与 `AbortController` 阻断跨租户/跨账号切换时的过期响应串数据。
- [x] **权限矩阵**：`canInitiateErasure(role)` 严格限定 `role === 'owner'`，非 owner（`admin`/`editor`/`sales`/`finance`/`viewer`）选择 `erasure` 时展示 `forbidden` 无权说明且无提交按钮、零写请求；若服务端 `POST` 返回 `403` 立即切换为 `forbidden`（或 `erasureForbidden`）阻断状态。
- [x] **幂等性**：列表提交表单（`lookup` / `rectification`）与二次验证弹窗（`portability` / `erasure`）均通过 `composerBusy` / `stepUpBusy` 防重入并发锁与 `aria-busy` 阻止重复提交，并在弹窗提交中锁定 `closedby="none"` 与取消按钮，避免中途关闭造成状态不确定；取消或校验失败严格 0 次 `POST /api/privacy/requests`。
- [x] **错误处理**：列表与详情均完整覆盖 `500`（`load_error` + `role="alert"` + 重试按钮）、`501/404`（`unconnected` 诚实降级态，绝不伪造“历史导出任务 0 条”）、`403`（`forbidden` 零写入口）与空列表诚实态；`error.tsx` 复用 `RouteError` 零堆栈/凭据/UUID 泄露；动态码连续 5 次校验失败或返回 `429` 自动进入锁定禁用态。
- [x] **敏感数据**：`toShortDsarRef` 与 `redactRawUuids` 全链路脱敏 36 位 UUID；`sanitizeDownloadUrl` 仅允许单斜杠相对路径或 `https:` 签名链接（拒绝 `//` 与非法协议）；`ready` 态显式展示下载链接过期时间（UTC）并自动隐藏过期下载链接；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整交付四类请求（`lookup` / `portability` / `rectification` / `erasure`）+「暂不处理」返回、所有者专属 `erasure` 90 天冷静恢复期提示与必勾确认、高敏操作原生 `<dialog>` 6 位动态码二次验证（`showModal()`、`aria-labelledby`、`aria-describedby`，零冗余 `role="dialog"`/`aria-modal`）、五态详情（`pending` 倒计时、`ready` 签名下载、`partial` 未含类别与原因、`legal_hold` 禁用擦除并指向 `/legal-hold`、`denied` 合规理由）。Tokens v2 零硬编码色值/零任意字号/零 `100vw`、全控件 `min-h-11`（>=44px）、1440 桌面 `<table>` 与 390 移动卡片零横向溢出、双语键集 100% 递归对称且零内部编号泄露。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 / 建议 | `apps/admin/src/app/settings/privacy-dsar/privacy-dsar-model.ts:130,170,420` | `parseDsarActorRole` / `buildDsarAccountSummary` / `resolveDsarCollectionFromHttp` 的缺省 `fallbackRole` 为 `'owner'`。当前 `canSubmitNewRequests` 在列表加载完成前禁止渲染菜单，且后端 `POST` 返回 `403` 时会立即降级为非 owner，不构成越权风险；建议后续接入真实后端 API 时确保 `200` 响应始终显式下发 `actorRole`（或将客户端缺省回退值收紧为最小权限 `'viewer'`）。 | 读代码推断 | 无需阻塞（留作后续强化建议） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-privacy-dsar-ui-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定单元测试实测：`pnpm --filter @platform/admin exec vitest run tests/adm-privacy-dsar-ui.test.ts` → `Test Files 1 passed (1)`，`Tests 9 passed (9)`
- 类型检查：`pnpm --filter @platform/admin typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-PRIVACY-DSAR-UI-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6113 个文件，0 处疑似密钥`
