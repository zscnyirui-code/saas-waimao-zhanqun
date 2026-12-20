# 交叉评审报告：ADM-WALLET-REFUND-DISPUTE · 钱包未用余额原路退回、单笔消耗账单争议与超额授权工作台

- 任务编号：`ADM-WALLET-REFUND-DISPUTE`（关联评审任务：`XR-ADM-WALLET-REFUND-DISPUTE`）
- 关联 PR：`#1364`（合并提交 `5d6b59b6615198bad0483b49bc0c6d9c1c3a0185`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 必查六维清单（J2-04）

- [x] **租户隔离**：前端工作台无数据库表变更；`apps/admin/src/app/wallet/refund-dispute/page.tsx:17-21` 在服务端调用 `requireSession()`，并使用 `buildScopeHashKey(session.tenantId, session.userId, locale)` 生成不含原始 UUID 的 FNV-1a 作用域哈希作为 `<WalletRefundDisputeWorkbench key={scopeKey} />` 的重挂载键，跨租户/用户/语言切换强制隔离并清空内存状态；客户端所有 `fetch` 请求均使用 `mode: 'same-origin'` 与 `cache: 'no-store'`，不经请求体透传租户 ID。
- [x] **权限矩阵**：未登录会话在 `page.tsx` 经 `requireSession()` 重定向至 `/login`；未开通本地演示会话渲染温和 `<LocalDemoNotice />`（无 `role="alert"`）并保留 `/wallet`、`/wallet/billing`、`/wallet/cost-cap`、`/wallet/transfer` 导航；接口返回 HTTP `403` 时切换至 `data-workbench-state="forbidden"`（`role="alert"`）并隐藏全部高敏操作入口；B-007 未接入守卫在 `GET` 返回 `404`/`501`/`503` 或 `pspConnected: false` 时严格隐藏自动原路退回按钮；原路退回提交前强制通过 `OX01` 6 位 TOTP `StepUpDialog` 二次验证并携带 `X-Step-Up-Code` 请求头。
- [x] **幂等性**：`wallet-refund-dispute-workbench.tsx` 使用 `submittingRefund`、`submittingDispute`、`submittingOverage` 三个提交态互斥锁禁用操作按钮并设置 `preventDismiss={submitting*}`，防止连点重复提交；`loadSnapshot` 使用 `fetchSeqRef` 与 `AbortController` 拦截过期竞态响应；账单流水提交争议后置 `status: 'DISPUTED'` 且 `canDispute: false`，超额授权审批完成后隐藏 `PENDING_AUTH` 操作入口。
- [x] **错误处理**：具备 `loading.tsx`（`<RouteSkeleton section="wallet" layout="table" />`）与 `'use client'` `error.tsx`（`<RouteError section="wallet" />`），边界错误屏蔽原始数据库 URL 与 SQL 栈信息；`GET` 500/网络异常渲染 `data-slot="wallet-load-error"` 并支持 `min-h-11` 重试恢复；`POST /api/wallet/refunds` 返回 `401` 或 `503`/`pspConnected: false` 时诚实拦截降级，绝不扣减余额或伪造退款回执；`POST /api/wallet/disputes` 返回 `404`/`501`/`503` 或失败时保留用户输入并展示错误提示。
- [x] **敏感数据**：`wallet-refund-dispute-model.ts` 通过 `toShortEntityRef` 与 `redactRawUuids` 全局将 36 位原始 UUID 确定性脱敏为短编号；`sourceRoutes` 仅展示掩码账户（如 `**** 4821`）；`error.tsx` 与双语字典均无密钥、连接串或内部研发编号泄漏；`messages.en.json` 全量零中文残留且与 `messages.zh-CN.json` 键名 100% 递归对称。
- [x] **规格逐条对照**：独占目录 `apps/admin/src/app/wallet/refund-dispute/` 8 个文件完整；纯领域模型 `wallet-refund-dispute-model.ts` 零 `'use client'`；全程采用 `BigInt` 最小货币单位计算（兼容多币种小数位），`pendingArrivalMinor` 与 `frozenHoldMinor`（及 `nonRefundableGrantMinor`）严禁计入可用与可退余额；`refund-dispute-overlay.tsx` 使用原生 `<dialog>` + `showModal()`，无冗余 `role="dialog"` / `aria-modal`，兼容 1440px 居中模态与 390px 移动底部弹层双形态（含 `safe-area-inset-bottom`、`aria-hidden="true"` 拖拽手柄与 `min-h-11` 触控目标）；Tokens v2 零硬编码色值、零 `100vw`、零非语义色板；锁定测试文件 SHA-256 核验通过。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| P3（建议，非阻断） | `apps/admin/src/app/wallet/refund-dispute/wallet-refund-dispute-workbench.tsx:441-443` | `executeOverageDecision` 在 `POST /api/wallet/holds/[id]/decision` 返回 `404`/`501`/`503` 时会使用默认时间戳继续执行本地状态归档回读；当前符合 B-007 前端工作台与锁定测试⑧预期，后续真实后端接口上线后建议改为严格依赖服务端确认，与退款/争议接口保持一致。 | 读代码推断 | 后续集成加固项（不影响当前 APPROVED） |
| P3（建议，非阻断） | `apps/admin/src/app/wallet/refund-dispute/wallet-refund-dispute-workbench.tsx:200` | `useEffect` 依赖项包含整个 `props` 对象（`[props, loadSnapshot]`），父组件重渲染时对象引用变化可能在 `autoFetch: true` 场景下触发多余请求；建议后续收窄为 `[shouldAutoFetch, loadSnapshot]`。 | 读代码推断 | 后续维护优化项（不影响当前 APPROVED） |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-wallet-refund-dispute-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`（PASS）
- 单元测试（复用主仓依赖）：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-wallet-refund-dispute.test.ts)` → `Test Files 1 passed (1)`, `Tests 9 passed (9)`（PASS）
- 类型检查（复用主仓依赖）：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → 退出码 `0`（PASS）
- 评审报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-WALLET-REFUND-DISPUTE-cross-review.md` → `{"ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": []}`（PASS）
- 密钥与敏感信息扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6139 个文件，0 处疑似密钥`（PASS）
