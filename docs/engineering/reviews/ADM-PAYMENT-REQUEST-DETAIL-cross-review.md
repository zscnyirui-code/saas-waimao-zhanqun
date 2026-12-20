# 交叉评审报告：XR-ADM-PAYMENT-REQUEST-DETAIL · D26 收款单详情、24 态操作矩阵、角色与 OX01 门禁、RD26/B-008 诚实态工作台

- 评审任务：`XR-ADM-PAYMENT-REQUEST-DETAIL`
- 任务编号：`ADM-PAYMENT-REQUEST-DETAIL`（P1，PR #1371，合并提交 `96142d78`，实现分支 `agent/agy2-adm-payment-request-detail`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-payment-request-detail`）执行，逐行核查 PR #1371（`96142d78`）交付的独占路径文件、双语资源与锁定测试，并在本地实测门禁：

1. `apps/admin/src/app/quotes/payments/[requestId]/page.tsx`（97 行）：RSC 路由入口、会话守卫 `requireSession()`、`isUnprovisionedLocalDemoSession` 本地未开通演示会话隔离、`AppShell` 包装、`buildScopeHashKey` 作用域键注入，以及服务端通过 `db.asTenant` + `readPaymentRequestStatus` 预读状态与成员角色；
2. `apps/admin/src/app/quotes/payments/[requestId]/loading.tsx`（44 行）与 `error.tsx`（55 行）：骨架屏加载边界（`aria-busy="true"`、`motion-reduce:animate-none`）与客户端错误边界（`SAFE_DIGEST_RE` 白名单脱敏、零堆栈/凭据/UUID 泄露、提供重试与返回链接）；
3. `apps/admin/src/app/quotes/payments/[requestId]/payment-request-detail-model.ts`（635 行）：纯同构领域模型（零 `'use client'`），封装 `BigInt` 整数最小货币单位解析/本地化格式化（支持 0/2/3 位小数与超 `MAX_SAFE_INTEGER` 大额）、36 位 UUID 确定性短码脱敏、状态时间线推导、角色与 RD26/B-008 通道门禁及 OX01 6 位 TOTP 校验；
4. `apps/admin/src/app/quotes/payments/[requestId]/payment-request-detail-overlay.tsx`（192 行）：原生 `<dialog>` 桌面居中模态 + 移动底部弹层双形态容器（`showModal()`、`aria-labelledby`/`aria-describedby`、零冗余 `role="dialog"`/`aria-modal`、`closedby` 锁定、Escape 关闭与焦点归还、`safe-area-inset-bottom`）；
5. `apps/admin/src/app/quotes/payments/[requestId]/payment-request-detail-workbench.tsx`（1479 行）：D26 主工作台、详情接口 404/501 诚实降级与 `/status` 可见性节流轮询、6×4=24 个操作态完整变体矩阵（`data-pr-action × data-pr-state`）、角色门禁、高危动作（`edit` / `cancel`）双重确认 + OX01 TOTP 验证、RD26/B-008 横幅与审计事件日志；
6. `apps/admin/src/app/quotes/payments/[requestId]/messages.zh-CN.json` 与 `messages.en.json`（各 257 行）：中英双语键集递归对称；
7. `.eng/test-locks/adm-payment-request-detail-tests.json` 与锁定测试 `apps/admin/tests/adm-payment-request-detail.test.ts`（1116 行，9 项用例）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 通过 `requireSession()` 鉴权并由 `buildScopeHashKey(session.tenantId, session.userId, requestId, locale)` 生成作用域 `key` 挂载 `<PaymentRequestDetailWorkbench key={scopeKey} ... />`，切换租户/用户/单据/语言时完整卸载重建并清空内存状态；服务端成员角色查询使用 `db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, ...)` 并显式绑定 `tenant_id` 与 `user_id`；未开通本地演示会话由 `isUnprovisionedLocalDemoSession` 拦截渲染 `LocalDemoNotice`；客户端不透传自定义 `tenantId`。
- [x] **权限矩阵**：`evaluatePaymentRequestActionGates` 严格区分角色与动作：`offline`（标记线下收款）限定 `OWNER`/`ADMIN`/`FINANCE`，`SALES`/`EDITOR`/`VIEWER` 按钮禁用并关联 `data-pr-permission-reason="offline"` 与 `aria-describedby`；`VIEWER`/`EDITOR` 只读角色禁用全部写动作（`share`/`remind`/`edit`/`offline`/`cancel`）；高危动作 `edit` 与 `cancel` 必须勾选二次确认并通过 OX01 6 位数字 TOTP 验证，失败时 0 写请求发出。
- [x] **幂等性**：执行动作期间将弹层状态切为 `loading` 并设置 `preventDismiss={activeState === 'loading'}`（`closedby="none"` + `cancel` 事件 `preventDefault()`），禁用提交与关闭按钮以防重入；失败进入 `error` 态后保留用户输入供安全重试，成功进入 `receipt` 态展示脱敏回执短编号（`RCP-******` / `PRQ-******`）；`document.hidden === true` 时暂停状态轮询并在恢复可见时同步一次。
- [x] **错误处理**：完整覆盖 `loading`、`forbidden`（403）、`unconnected`（详情与 `/status` 均 404/501 时诚实提示未接入，绝不伪造成功或假空）、`detail-unconnected`（详情 501 但 `/status` 200 时显式降级提示）与 `error`（500/网络异常可重试）；写接口非 2xx/网络异常与剪贴板拒绝统一进入 `error` 态并支持重试；`error.tsx` 仅放行匹配 `SAFE_DIGEST_RE` 的 `digest`，不泄露堆栈、凭据或 UUID。
- [x] **敏感数据**：`toShortEntityRef` 与 `redactRawUuids` 对全部 36 位原始 UUID 做确定性 FNV-1a 短码脱敏（`PRQ-`/`QTE-`/`EVT-`/`RCP-`/`SCP-`/`REF-`）；OX01 TOTP 输入使用 `inputMode="numeric"`、`autoComplete="one-time-code"`、`maxLength={6}`，通过 `X-Step-Up-Code` 请求头传递且不拼入 URL 查询参数，每次打开弹窗重置为空；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整覆盖 `BigInt` 整数最小货币单位按语言与币种无损格式化（`zh-CN` 货币符号、`en` ISO 3 位代码、0/2/3 位小数及 `> MAX_SAFE_INTEGER` 整数）、D26 金额/里程碑/到期日/E3-03 链接属性/时间线/事件日志、6×4=24 个操作态矩阵（`copy`/`share`/`remind`/`edit`/`offline`/`cancel` × `confirm`/`loading`/`error`/`receipt`）、RD26 受限横幅（含 `/settings/payments` 指引并禁用 `share`/`remind`）、B-008 发信未连接诚实提示及轮询可见性节流。Tokens v2 零硬编码 hex/rgb/hsl、零非语义 Tailwind 色板、零 `100vw`；原生 `<dialog>` 零冗余 ARIA、全部交互控件 `min-h-11`（>=44px）、双语键集递归对称且英文零中文残留。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 / 建议 | `apps/admin/src/app/quotes/payments/[requestId]/page.tsx:36,39-40`、`payment-request-detail-model.ts:380`、`payment-request-detail-workbench.tsx:193,231-234` | 服务端未查到成员角色或接口未下发 `viewerRole` 时，缺省回退为 `'FINANCE'`；`page.tsx` 与 `status-only` 降级分支中 `b007Connected`/`b008Connected` 缺省回退为 `true`。虽服务端 `401`/`403` 可阻止真实越权，但建议后续对接真实后端时确保响应显式下发字段，并将客户端缺省值收紧为最小权限 `'VIEWER'` / `false`。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/quotes/payments/[requestId]/payment-request-detail-workbench.tsx:454-495` | `share`/`remind`/`edit`/`offline`/`cancel` 五个写请求已做前端 `loading` + `preventDismiss` 防重入锁，但未附带显式 `Idempotency-Key` 请求头；建议后端接入真实资金写接口时配套幂等键校验与客户端重试复用。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/quotes/payments/[requestId]/payment-request-detail-workbench.tsx:1033-1038` | 状态时间线 `<ol>` 节点通过 `data-timeline-status={node.state}` 标识当前步骤，未显式附加 `aria-current="step"`；建议在 `node.state === 'current'` 时补充 `aria-current="step"` 以增强读屏器体验。 | 读代码推断 | 无需阻塞（留作后续强化建议） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-payment-request-detail-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定单元测试实测：`pnpm --filter @platform/admin exec vitest run tests/adm-payment-request-detail.test.ts` → `Test Files 1 passed (1)`，`Tests 9 passed (9)`
- 类型检查：`pnpm --filter @platform/admin typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-PAYMENT-REQUEST-DETAIL-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6122 个文件，0 处疑似密钥`
