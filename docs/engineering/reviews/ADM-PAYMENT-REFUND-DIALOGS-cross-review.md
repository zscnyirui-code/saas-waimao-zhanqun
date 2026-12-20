# 交叉评审报告：XR-ADM-PAYMENT-REFUND-DIALOGS · 收款原路退款、OX01 TOTP 门禁、线下水单二步对账、24h 冷静期与 PSP 诚实态工作台

- 评审任务：`XR-ADM-PAYMENT-REFUND-DIALOGS`
- 任务编号：`ADM-PAYMENT-REFUND-DIALOGS`（P1，PR #1367，合并提交 `d6407cc2`，实现作者 `gemini-agy2`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-payment-refund-dialogs`）执行，逐行核查 PR #1367（`d6407cc2`）交付的独占路径文件、双语资源与锁定测试，并在本地实测门禁：

1. `apps/admin/src/app/payments/refund-payout/page.tsx`（54 行）：RSC 路由入口、`requireSession()` 会话守卫、`isUnprovisionedLocalDemoSession` 未开通本地演示会话隔离、`AppShell` 挂载与 `buildScopeHashKey` 作用域键注入；
2. `apps/admin/src/app/payments/refund-payout/loading.tsx`（43 行）与 `error.tsx`（55 行）：骨架屏加载边界（`aria-busy="true"`、`motion-reduce:animate-none`）与客户端错误边界（`SAFE_DIGEST_RE` 白名单脱敏 `digest`、零堆栈/租户信息泄露、提供重试与返回 `/payments` 入口）；
3. `apps/admin/src/app/payments/refund-payout/refund-payout-model.ts`（795 行）：纯同构领域模型（零 `'use client'`），封装 `BigInt` 最小货币单位解析/格式化（支持 0/2/3 位小数币种及 >53 位超大整数）、`validateOx01TotpCode` 6 位 TOTP 格式校验、`validatePaymentRefundInput` 退款上限校验、`validateBankSlipReconcileInput` 水单核销与二步确认校验、`evaluatePayoutAccountCooldown` 24 小时防诈冷静期（缺失时间戳失败关闭）、`deriveChannelAndSandboxStatus` 诚实通道与 RM45/RM46/RM47 沙箱三项回执推导及 36 位 UUID 全局脱敏；
4. `apps/admin/src/app/payments/refund-payout/refund-payout-overlay.tsx`（185 行）：原生 `<dialog>` 桌面居中模态 + 移动底部弹层双形态无障碍容器（`showModal()`、`aria-labelledby`/`aria-describedby`、零冗余 `role="dialog"`/`aria-modal`、`closedby` 锁定、Escape 关闭与焦点回退、`safe-area-inset-bottom`、流体宽度避免 `100vw`）；
5. `apps/admin/src/app/payments/refund-payout/refund-payout-workbench.tsx`（1704 行）：工作台主容器，涵盖顶部诚实通道横幅（`PSP_LIVE` / `PSP_SANDBOX` / `OFFLINE_MANUAL` / `B007_UNCONNECTED`）、分区 1 已入账收款原路退款与回执、分区 2 线下银行水单二步核销队列与回执、分区 3 收款/提现银行账户与 24h 冷静期锁定卡片、以及弹窗 A~F（沙箱检查 OT03、退款 OT06、TOTP 二次验证门禁 OX01/RM43/RM44、水单核销 OX02、修改收款账户 OX03、发起收款/提现请求 OT05）；
6. `apps/admin/src/app/payments/refund-payout/messages.zh-CN.json` 与 `messages.en.json`（各 276 行）：中英双语字典键集递归对称，英文词典无残留中文字符；
7. `.eng/test-locks/adm-payment-refund-dialogs-tests.json` 与锁定测试 `apps/admin/tests/adm-payment-refund-dialogs.test.ts`（1243 行，10 项用例）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 通过 `requireSession()` 鉴权并由 `buildScopeHashKey(session.tenantId, session.userId, locale)` 生成作用域 `key` 挂载 `<PaymentRefundPayoutWorkbench key={scopeKey} locale={locale} />`，确保切换租户/用户/语言时完整卸载重建并清空内存状态；未开通本地演示会话由 `isUnprovisionedLocalDemoSession` 拦截渲染 `LocalDemoNotice`；客户端请求不透传自定义 `tenantId`，依赖服务端会话隔离。
- [x] **权限矩阵**：总览加载 `loadOverview` 对 HTTP `403` 独立呈现 `forbidden` 受限告警态（`role="alert"`）；高危写操作（退款 `POST /api/payments/refunds` 与修改收款账户 `PUT /api/payments/payout-account`）在客户端强制经过 OX01 6 位 TOTP 二次验证门禁且服务端返回 `401`/`403` 时回落为 RM44 拒绝态。
- [x] **幂等性**：`stepUpSubmitting`、`reconcileSubmitting`、`createRequestSubmitting` 三组并发防重入锁在提交期间禁用按钮并开启 `<dialog>` 的 `preventDismiss`（`closedby="none"` + `cancel` 事件 `preventDefault()`），防止重复点击或中途关闭造成状态不一致；OX01 校验失败时保证 0 写请求发出。
- [x] **错误处理**：加载态区分 `loading`、`ready`、`forbidden`（403）、`error`（500/网络异常，提供 `retry-load`）；`404`/`501`/`503` 及 `b007Connected === false` 诚实降级为 `B007_UNCONNECTED` 未接入态（绝不伪装成空列表或正式已接入）；表单校验错误通过 `aria-invalid` 与 `role="alert"` 即时播报；`error.tsx` 对 `digest` 执行白名单校验且绝不泄露 `error.message` 或堆栈。
- [x] **敏感数据**：`redactRawUuids`、`toShortEntityRef` 全链路脱敏 36 位原始 UUID（页面与卡片仅展示 `PAY-`/`RFD-`/`SLP-`/`ACC-`/`QTE-`/`RCP-` 短引用）；收款银行账户仅展示掩码尾号（`**** ${accountLast4}`）；`error.tsx` 过滤非安全 `digest`；密钥扫描 6130 个文件 0 命中。
- [x] **规格逐条对照**：完整覆盖 OT06 `BigInt` 退款金额校验（0/2/3 位小数与超大整数）、OX01 6 位 TOTP 二次验证门禁与 RM43/RM44 拒绝态 0 请求保证、OX02 线下水单凭证勾选与要素二步防误触核销、OX03/OT05 收款账户 24 小时防诈冷静期锁定（含缺失时间戳失败关闭）、OT03/RM45-RM47 沙箱三项回执与切正式门禁；Tokens v2 正则核查零硬编码 hex/rgb/hsl、零非语义 Tailwind 色板、零 `100vw`；原生 `<dialog>` 零冗余 `role="dialog"`/`aria-modal`；全量交互按钮满足 `min-h-11`（>=44px）；双语字典递归对称且英文无中文残留。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 / 建议 | `apps/admin/src/app/payments/refund-payout/refund-payout-workbench.tsx:297-306,398-411,458-471,533-542` | 四处写请求（水单核销、原路退款、修改收款账户、发起提现/收款请求）已具备前端并发锁防重入，但未附带显式 `Idempotency-Key` 请求头；建议对接真实持久化后端时配套幂等键生成与重试复用。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/payments/refund-payout/refund-payout-workbench.tsx:42-49,175-206` | `PaymentRefundPayoutWorkbench` 未接收 `canWrite`/`userRole` 权限开关，只读角色（viewer）在页面初始加载返回 200 时仍可打开退款/核销/修改账户弹窗并在提交后才被服务端 `403` 拦截；建议后续下发角色能力字段并提前置灰写按钮。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/payments/refund-payout/refund-payout-workbench.tsx:435-438,473-476` | OX01 二次验证提交时，非 `401`/`403` 的服务端异常（如 `500`/网络断连）同样统一映射为 `RM44` 拒绝态；虽符合失败关闭原则，但建议后续在文案或状态上区分“验证码核验失败”与“服务端暂不可用”，便于排障。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/payments/refund-payout/refund-payout-workbench.tsx:112-119,1407` | 第 112-119 行在渲染期间响应 `initialSnapshot` 引用变化直接调用 `setSnapshot`/`setLoadState`；第 1407 行水单二步确认摘要展示原始 `${receivedCurrency} ${receivedAmountMajor}` 而非标准化金额格式。建议后续在重构时收敛至受控/派生状态并统一复用 `formatExactMinorAmount`。 | 读代码推断 | 无需阻塞（留作后续强化建议） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-payment-refund-dialogs-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定单元测试实测（复用主仓同提交依赖）：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-payment-refund-dialogs.test.ts)` → `Test Files 1 passed (1)`，`Tests 10 passed (10)`
- 类型检查（复用主仓同提交依赖）：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → 零错误通过（`TSC_OK`）
- Tokens v2 / 无障碍 / 双语字典静态核查：零 hex/rgb/hsl、零非语义色板、零 `100vw`、零冗余 `role="dialog"`/`aria-modal`、中英字典键集递归对称（`SYMMETRIC`）、英文无中文残留（`NONE`）
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6132 个文件，0 处疑似密钥`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-PAYMENT-REFUND-DIALOGS-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
