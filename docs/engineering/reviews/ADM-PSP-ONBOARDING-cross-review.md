# 交叉评审报告：XR-ADM-PSP-ONBOARDING · 收款渠道只写掩码凭据、沙箱 Webhook 诊断、RD45 门禁与 OX01 切正式工作台

- 评审任务：`XR-ADM-PSP-ONBOARDING`
- 任务编号：`ADM-PSP-ONBOARDING`（P1，PR #1372，合并提交 `7fadfd05`，实现分支 `agent/agy2-adm-psp-onboarding`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-psp-onboarding`）执行，逐行核查 PR #1372（`7fadfd05`）交付的独占路径文件、双语资源与锁定测试，并在本地实测门禁：

1. `apps/admin/src/app/settings/payments/page.tsx`（55 行）：RSC 路由入口、`requireSession()` 会话守卫、`isUnprovisionedLocalDemoSession` 本地未开通演示会话隔离、`AppShell` 包装与 `buildScopeHashKey` 作用域键注入；
2. `apps/admin/src/app/settings/payments/loading.tsx`（6 行）与 `error.tsx`（8 行）：复用共享 `RouteSkeleton` / `RouteError` 边界（`aria-busy="true"`、脱敏错误展示、零堆栈/凭据/UUID 泄露、支持重试与返回 `/settings`）；
3. `apps/admin/src/app/settings/payments/psp-onboarding-model.ts`（533 行）：纯同构领域模型（零 `'use client'`），封装四渠道常量、必选 Webhook 清单、只写不读密钥掩码化与 `sanitizeStoredSecretMask` 强制二次脱敏、HTTPS 白名单回跳 URL 与开放重定向拦截、`B-007`/`RD46`/`RD47` 诊断推导、`RD45` 三项门禁评估、`OX01` 6 位 TOTP 格式校验与 36 位 UUID 确定性脱敏；
4. `apps/admin/src/app/settings/payments/psp-onboarding-overlay.tsx`（186 行）：原生 `<dialog>` 桌面居中模态 + 移动底部弹层双形态容器（`showModal()`、`aria-labelledby`/`aria-describedby`、零冗余 `role="dialog"`/`aria-modal`、`closedby` 锁定、Escape 关闭与焦点回退、`safe-area-inset-bottom`）；
5. `apps/admin/src/app/settings/payments/psp-onboarding-workbench.tsx`（1366 行）：加载/无权/错误/未接入四态、四渠道（Airwallex / Stripe / PayPal / 线下对公电汇 Wire）只写掩码凭据表单、HTTPS 回跳校验、`B-007`/`RD46`/`RD47` 沙箱 Webhook 诊断、`RD45` 三项门禁与 `OX01` TOTP 二次验证切正式；
6. `apps/admin/src/app/settings/payments/messages.zh-CN.json` 与 `messages.en.json`（各 198 行）：中英双语键集递归对称；
7. `.eng/test-locks/adm-psp-onboarding-tests.json` 与锁定测试 `apps/admin/tests/adm-psp-onboarding.test.ts`（1022 行，8 项用例）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 通过 `requireSession()` 鉴权并由 `buildScopeHashKey(session.tenantId, session.userId, locale)` 生成作用域 `key` 挂载 `<PspOnboardingWorkbench key={scopeKey} locale={locale} />`，确保切换租户/用户/语言时完整卸载重建并清空内存状态；未开通本地演示会话由 `isUnprovisionedLocalDemoSession` 拦截渲染 `LocalDemoNotice` 且 0 业务请求；客户端请求不透传自定义 `tenantId`，依赖服务端会话态隔离。
- [x] **权限矩阵**：路由受 `requireSession()` 保护；`GET /api/merchant/psp/connections` 返回 `403` 时工作台诚实切换至 `forbidden` 无权态（`role="alert"`）；切正式在 `RD45` 三项门禁未全绿前严格 `disabled` 且 `aria-describedby` 指向阻断原因，服务端返回 `401`/`403` 时在 `OX01` 弹窗内提示失败并保持弹窗打开、不切换 `LIVE` 状态。
- [x] **幂等性**：`savingCredentials`、`sandboxTesting`、`goLiveSubmitting` 三处均具备并发防重入锁；切正式提交期间弹窗 `preventDismiss={goLiveSubmitting}`（`closedby="none"` 且拦截 `cancel` 与外部点击），防止重复提交或中途关闭；`OX01` 格式或核验失败确保 0 请求发往 `POST /api/merchant/psp/connections/[id]/go-live`。
- [x] **错误处理**：工作台完整覆盖 `loading`、`forbidden`（403）、`error`（500/网络异常可重试 `retry-load`）与 `ready`；后端 `404`/`501`/`503` 时诚实渲染 `data-backend-status="unconnected"` 横幅与本地草稿校验反馈，绝不伪造成功；`B-007` 无平台沙箱凭据时按钮禁用并诚实显示“待平台开通”；`RD46` 清晰列出缺失必选 Webhook 事件与修复步骤；`error.tsx` 复用脱敏 `RouteError`。
- [x] **敏感数据**：API 密钥、Webhook 密钥与线下对公电汇账号输入严格使用 `type="password"`、`autoComplete="off"`、`spellCheck={false}`，保存后立即调用 `clearPlaintextInputs()` 清空明文输入；`sanitizeStoredSecretMask` 强制掩码化（即使服务端误回传明文也仅保留 `•••• •••• ••••` + 后 4 位）；`validateWhitelistReturnUrl` 仅允许 `https://` 公网域名并拦截 `http://`、`javascript:`、`//`、`\`、userinfo、`localhost`/IPv4/IPv6/通配符、路径穿越及常见开放重定向查询参数；`toShortPspRef` / `redactRawUuids` 确定性脱敏 36 位原始 UUID；`OX01` TOTP 通过 `X-Step-Up-Code` 请求头传递且每次打开弹窗重置为空。
- [x] **规格逐条对照**：完整覆盖 Airwallex / Stripe / PayPal / 线下对公电汇（Wire）四渠道、只写掩码凭据、`B-007` / `RD46` / `RD47` 沙箱 Webhook 完整性诊断、`RD45` 三项门禁与 `aria-describedby`、`OX01` 原生 `<dialog>` 双形态与 Escape 焦点回退。Tokens v2 零硬编码 hex/rgb/hsl、零非语义 Tailwind 色板、零 `100vw`；全部交互控件满足 `min-h-11`（>=44px）触控目标；双语键集递归对称且英文零中文残留与内部编号泄露。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 / 建议 | `apps/admin/src/app/settings/payments/psp-onboarding-workbench.tsx:223,315,404` | `PUT /api/merchant/psp/connections`、`POST .../sandbox-test` 与 `POST .../go-live` 已做前端防重入锁，但未附带显式 `Idempotency-Key` 请求头；建议后端接入真实资金配置写接口时配套幂等键校验与重试复用。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/settings/payments/psp-onboarding-workbench.tsx:99-110` | 渲染期间通过对比 `prevInitialSnapshotRef.current !== initialSnapshot` 同步调用 `setState` 重置表单状态。虽符合 React 派生状态模式（仅在父级传入新引用时触发），建议后续重构时改为 `key` 或 `useEffect` 以降低阅读心智负担。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/settings/payments/psp-onboarding-workbench.tsx:973,1258-1267` | 前端未显式依据角色（如 `OWNER` vs `SALES`/`VIEWER`）前置禁用保存或切正式按钮，目前依赖服务端 `403` 拦截与 `forbidden` 态；建议后续权限接口完备后补充 UI 层只读提示。 | 读代码推断 | 无需阻塞（留作后续强化建议） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-psp-onboarding-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定单元测试实测：`pnpm --filter @platform/admin exec vitest run tests/adm-psp-onboarding.test.ts` → `Test Files 1 passed (1)`，`Tests 8 passed (8)`
- 类型检查：`pnpm --filter @platform/admin typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-PSP-ONBOARDING-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6122 个文件，0 处疑似密钥`
