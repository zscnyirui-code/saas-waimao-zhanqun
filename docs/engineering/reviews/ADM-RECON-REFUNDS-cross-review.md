# 交叉评审报告：XR-ADM-RECON-REFUNDS · 商户后台对账流水、水单核销三态、无损 BigInt 退款上限与 OX01 二次验证

- 评审任务：`XR-ADM-RECON-REFUNDS`
- 任务编号：`ADM-RECON-REFUNDS`（P1，PR #1376，合并提交 `b13eacfa`，实现分支 `agent/agy2-adm-recon-refunds`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-recon-refunds`）执行，逐行核查 PR #1376（`b13eacfa`）交付的独占路径文件、双语资源与锁定测试，并在本地实测门禁：

1. `apps/admin/src/app/quotes/reconciliation/page.tsx`（55 行）：RSC 路由入口、会话守卫 `requireSession()`、`isUnprovisionedLocalDemoSession` 本地未开通演示会话隔离、`AppShell` 包装与 `buildScopeHashKey` 作用域键注入；
2. `apps/admin/src/app/quotes/reconciliation/loading.tsx`（44 行）与 `error.tsx`（56 行）：骨架屏加载边界（`aria-busy="true"`、`motion-reduce:animate-none`）与客户端错误边界（`digest` 白名单脱敏、零堆栈/凭据/UUID 泄露、提供重试与返回链接）；
3. `apps/admin/src/app/quotes/reconciliation/reconciliation-model.ts`（623 行）：纯同构领域模型（零 `'use client'`），封装 `BigInt` 最小货币单位解析/格式化、四档筛选计数、RD13/RD14 水单校验、RD27 退款上限与角色授权、OX01 TOTP 格式校验、RD28 时间线阶段推导与 UUID/银行账号尾号脱敏；
4. `apps/admin/src/app/quotes/reconciliation/reconciliation-overlay.tsx`（186 行）：原生 `<dialog>` 桌面居中模态 + 移动底部弹层双形态容器（`showModal()`、`aria-labelledby`/`aria-describedby`、零冗余 `role="dialog"`/`aria-modal`、`closedby` 锁定、Escape 关闭与焦点回退、`safe-area-inset-bottom`）；
5. `apps/admin/src/app/quotes/reconciliation/reconciliation-workbench.tsx`（1580 行）：D40 四态、四档流水筛选、RD13/RD14/RD15 水单核销与脱敏回执、RD27 退款工作台、B-007 未连接 PSP 横幅、RD43/RD44 OX01 二次验证与 RD28 机构回执时间线；
6. `apps/admin/src/app/quotes/reconciliation/messages.zh-CN.json` 与 `messages.en.json`（各 243 行）：中英双语键集递归对称；
7. `.eng/test-locks/adm-recon-refunds-tests.json` 与锁定测试 `apps/admin/tests/adm-recon-refunds.test.ts`（1109 行，7 项用例）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 通过 `requireSession()` 鉴权并由 `buildScopeHashKey(session.tenantId, session.userId, locale)` 生成作用域 `key` 挂载 `<ReconciliationWorkbench key={scopeKey} locale={locale} />`，确保切换租户/用户/语言时完整卸载重建并清空内存状态；未开通本地演示会话由 `isUnprovisionedLocalDemoSession` 拦截渲染 `LocalDemoNotice` 且 0 业务请求；客户端不透传自定义 `tenantId`，依赖会话态服务端隔离。
- [x] **权限矩阵**：`canRoleInitiateRefund(role, explicitPermission)` 严格限定 `OWNER` 或 `FINANCE`（且尊重 `explicitPermission === false`）；`SALES`/`VIEWER` 渲染 `data-role-gate="blocked"` 说明、禁用行内与表单退款按钮并通过 `aria-describedby` 关联受限说明。
- [x] **幂等性**：`matchSubmitting` 与 `refundSubmitting` 防重入锁在提交期间禁用按钮并设置弹窗 `preventDismiss`（`closedby="none"` + `cancel` 事件 `preventDefault()`），防止重复发起或中途关闭造成状态不确定；OX01 未通过或取消时严格 0 次 `POST /api/payment-requests/[id]/refunds`。
- [x] **错误处理**：工作台完整覆盖 `loading`（骨架屏）、`forbidden`（403）、`unconnected`（404/501/503 诚实未接入态，绝不伪装为空表）、`error`（500/网络异常可重试）及 `ready` 空表/筛选空态；退款接口 `401`/`403` 在弹窗内渲染 RD44 验证失败告警并保持弹窗打开，非 2xx/网络异常展示 `SUBMIT_FAILED` 告警；`error.tsx` 仅放行匹配 `SAFE_DIGEST_RE` 的 `digest`。
- [x] **敏感数据**：`toShortReconRef`、`redactRawUuids`、`maskPayerSummary` 全链路脱敏 36 位原始 UUID 与付款方长账号（仅保留 `••••` 后 4 位字母数字）；TOTP 动态码使用 `inputMode="numeric"`、`autoComplete="one-time-code"`、`maxLength={6}`，通过 `X-Step-Up-Code` 请求头传递（不拼入 URL 查询参数），每次打开弹窗重置为空；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整覆盖 `BigInt` 整数最小货币单位（0/2/3 位小数与超 `MAX_SAFE_INTEGER` 大额）无损核算、四档筛选（`ALL` / `UNMATCHED` / `MATCHED` / `AUTO_LOCKED`）、RD13/RD14/RD15 水单核销与脱敏回执、RD27 退款余额上限与角色拦截、B-007 未连接 PSP 诚实提示、RD43/RD44 OX01 原生 `<dialog>` 6 位 TOTP 二次验证、RD28 三阶段时间线（`aria-current="step"`）。Tokens v2 零硬编码 hex/rgb/hsl、零非语义 Tailwind 色板、零 `100vw`；1440 桌面 `<table>` + 390 移动卡片双形态、`min-h-11`（>=44px）触控目标、双语键集递归对称且零英文中文残留与内部编号泄露。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 / 建议 | `apps/admin/src/app/quotes/reconciliation/reconciliation-model.ts:362-367`、`apps/admin/src/app/quotes/reconciliation/reconciliation-workbench.tsx:224,226` | `normalizeActorRole` 与 `loadLedgerTransactions` 在服务端未下发 `actorRole` 时缺省回退为 `'FINANCE'`，且 `loadLedgerTransactions` 在未下发 `pspConnected` 时缺省回退为 `true`（而 `normalizeReconciliationSnapshot` 缺省为 `false`）。虽服务端 `401`/`403` 可阻止真实越权，但建议后续对接真实后端时确保响应显式下发字段，并将客户端缺省值收紧为最小权限 `'VIEWER'` / `false`。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/quotes/reconciliation/reconciliation-workbench.tsx:453,565` | `POST /api/merchant/ledger/matches` 与 `POST /api/payment-requests/[id]/refunds` 已做前端并发锁防重入，但未附带显式 `Idempotency-Key` 请求头；建议后端接入真实资金写接口时配套幂等键校验与客户端重试复用。 | 读代码推断 | 无需阻塞（留作后续强化建议） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-recon-refunds-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定单元测试实测：`pnpm --filter @platform/admin exec vitest run tests/adm-recon-refunds.test.ts` → `Test Files 1 passed (1)`，`Tests 7 passed (7)`
- 类型检查：`pnpm --filter @platform/admin typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-RECON-REFUNDS-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6117 个文件，0 处疑似密钥`
