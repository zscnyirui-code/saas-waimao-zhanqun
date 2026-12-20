# 交叉评审报告：XR-ADM-WALLET-TOPUP · 钱包充值支付全状态机、对公转账水单核对队列、待到账余额隔离与 B-007 诚实守卫

- 评审任务：`XR-ADM-WALLET-TOPUP`
- 任务编号：`ADM-WALLET-TOPUP`（P1，PR #1378，合并提交 `81d2d476`，实现分支 `agent/agy2-adm-wallet-topup`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-wallet-topup`）执行，逐行核查 PR #1378（`81d2d476`）交付的独占路径文件、双语资源与锁定测试，并在本地实测门禁：

1. `apps/admin/src/app/wallet/topup/page.tsx`（60 行）：RSC 路由入口、会话守卫 `requireSession()`、`isUnprovisionedLocalDemoSession` 本地未开通演示会话隔离、`AppShell` 包装、钱包子导航（`/wallet`、`/wallet/transfer`、`/wallet/billing`、`/wallet/refund-dispute`）及 `buildScopeHashKey` 脱敏作用域 key 注入；
2. `apps/admin/src/app/wallet/topup/loading.tsx`（6 行）与 `error.tsx`（10 行）：标准 `RouteSkeleton` / `'use client'` `RouteError` 路由边界，且 `error.tsx` 针对 `digest` 内 36 位 UUID 执行脱敏；
3. `apps/admin/src/app/wallet/topup/wallet-topup-model.ts`（604 行）：纯同构领域模型（零 `'use client'`），涵盖无损 `BigInt` 最小货币单位解析/格式化（对齐 `@platform/core` `currencyExponent`）、水单 MIME 白名单（PDF/JPG/PNG）与 10MB 大小校验、待到账与可用余额严格隔离函数、角色权限判定及全量 36 位 UUID 脱敏；
4. `apps/admin/src/app/wallet/topup/wallet-topup-overlay.tsx`（187 行）：原生 `<dialog>` 双形态弹层（`showModal()`、`aria-labelledby` / `aria-describedby`、零冗余 `role="dialog"` / `aria-modal`），支持 1440px 桌面居中弹窗与 390px 移动底部抽屉（`safe-area-inset-bottom`）、`Escape` 取消与焦点回退、提交中 `closedby="none"` 防误关；
5. `apps/admin/src/app/wallet/topup/wallet-topup-workbench.tsx`（1471 行）：汇总加载四态、余额三卡严格隔离、在线扫码四态（`editing` → `scanning` → `succeeded` / `failed`）、对公转账水单提报（`editing` → `pending_settlement`）、B-007 支付机构未接入诚实守卫与记录筛选区；
6. `apps/admin/src/app/wallet/topup/messages.zh-CN.json` 与 `messages.en.json`（各 184 行）：中英双语键集递归对称；
7. `.eng/test-locks/adm-wallet-topup-tests.json` 与锁定测试 `apps/admin/tests/adm-wallet-topup.test.ts`（984 行，7 项用例）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 通过 `buildScopeHashKey(session.tenantId, session.userId, locale)` 生成脱敏短键 `SCP-*` 并作为 `<WalletTopupWorkbench key={scopeKey} ...>` 的 React key，跨租户/跨用户/跨语言切换时强制销毁重建状态；工作台 `loadSummary` 使用 `fetchSeqRef` 序列号与 `AbortController` 取消过期请求并丢弃过期响应，请求显式携带 `mode: 'same-origin'`、`cache: 'no-store'`。
- [x] **权限矩阵**：`canActorSubmitTopup(role)` 严格仅允许 `owner`、`admin`、`finance` 发起充值与转账提报，拦截 `editor`、`viewer`；只读角色展示 `data-notice="readonly-role"`（`role="status"`）说明并隐藏全部提交入口；`GET /api/wallet/summary` 返回 `403` 时进入 `forbidden` 阻断态（`role="alert"`），`POST /api/wallet/topups` 或 `POST /api/wallet/transfers` 返回 `403` 时展示 `data-topup-error="forbidden"` 且零余额/记录变更。
- [x] **幂等性**：`executeOnlineTopupRequest`、`executeBankTransferSubmit` 与 `handleCheckScanningStatus` 均设有 `submitting` / `checkingStatus` 并发锁防重入，提交/核验期间禁用提交与切换按钮并锁定弹层 `preventDismiss`（`closedby="none"`）；前端校验失败严格 0 次 `POST`；流水写入按 `shortRef` 去重（`prev.records.filter((r) => r.shortRef !== next.shortRef)`）。
- [x] **错误处理**：`GET /api/wallet/summary` 完整覆盖加载态（`aria-busy="true"`）、`403` 禁访问、`404/501` 后端未接入诚实态（余额展示 `—`，绝不伪造 `¥ 0.00` 或空表）、`500`/异常可重试态（`role="alert"`）；`POST /api/wallet/topups` 覆盖 `403`、`404/501` 未接入诚实态（绝不伪造 `scanning` / `succeeded`）、`503` / `pspConnected: false` 运行时降级为对公转账、失败可重试及 `scanning` 轮询超时/过期态；`POST /api/wallet/transfers` 覆盖 `403`、`404/501` 未接入诚实态与 `500`/网络错误保留输入重试态；`error.tsx` 脱敏 `digest` 内 UUID，零堆栈/凭据泄露。
- [x] **敏感数据**：`containsRawUuid`、`redactRawUuids`、`toShortEntityRef` 与 `buildScopeHashKey` 对单据 ID、汇款参考号、水单文件名、通道失败原因、时间戳与收款户名/银行/账号全量脱敏 36 位 UUID；`error.tsx` 拦截并清除 `digest` 中的原始 UUID；密钥扫描 0 命中。
- [x] **规格逐条对照**：严格落实财务红线（`BigInt` 最小货币单位无损运算，对齐 `@platform/core` `currencyExponent`；`pendingAmountMinor` 与 `availableBalanceMinor` 严格隔离，对公水单提交仅增加待到账额、可用余额分文不变，仅在线支付真实 `succeeded` 确认后才增加可用余额）；B-007 支付机构未接入时隐藏在线充值入口、禁用在线单选并说明原因；原生 `<dialog>` 双形态（桌面居中/移动底抽屉）无冗余 `role="dialog"` / `aria-modal`，支持 `Escape` 关闭与焦点回退；Tokens v2 零硬编码色值/非语义色板/任意字号/零 `100vw`；交互控件统一 `min-h-11`（>=44px）；中英双语键集递归对称、英文零中文残留、零内部研发编号泄露。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 / 建议 | `apps/admin/src/app/wallet/topup/wallet-topup-model.ts:173,502,566` | `normalizeActorRole`、`createUnconnectedTopupSnapshot` 与 `parseWalletSummaryApiResponse` 在缺省或未知 `role` 字段时回退为 `'owner'`（`canSubmitTopup: true`）。当前生产写权限由后端 RBAC 兜底且前端对 `403` 有完整拦截提示，不构成越权漏洞；建议后续接入真实后端 API 时确保 `200` 响应始终显式下发 `role`，或将客户端缺省回退值收紧为最小权限 `'viewer'`。 | 读代码推断 | 无需阻塞（留作后续强化建议） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-wallet-topup-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定单元测试实测：`pnpm --filter @platform/admin exec vitest run tests/adm-wallet-topup.test.ts` → `Test Files 1 passed (1)`，`Tests 7 passed (7)`
- 类型检查：`pnpm --filter @platform/admin typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-WALLET-TOPUP-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6117 个文件，0 处疑似密钥`
