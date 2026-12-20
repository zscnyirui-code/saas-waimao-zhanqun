# 交叉评审报告：XR-ADM-COST-CAP-DIALOG · 额度 1.5x 成本上限确认弹窗、暂停恢复与放行回执（UI-OV-11a / P1）

- 评审任务：`XR-ADM-COST-CAP-DIALOG`
- 任务编号：`ADM-COST-CAP-DIALOG`（P1，PR #1344，合并提交 `d21af0c9`，实现分支 `agent/agy2-adm-cost-cap-dialog`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-cost-cap-dialog`）执行，逐行核查 PR #1344（`d21af0c9`）在 `apps/admin/src/app/wallet/cost-cap/` 目录下的全部实现文件与锁定测试套件，并在本地实测回归：

1. `apps/admin/src/app/wallet/cost-cap/page.tsx`（54 行）：强制 `dynamic = 'force-dynamic'`、`requireSession()` 鉴权、`isUnprovisionedLocalDemoSession` 未开通演示会话守卫、`buildScopeHashKey(session.tenantId, session.userId, locale)` 短码化 React `key` 隔离与 `/wallet`、`/wallet/billing`、`/wallet/transfer` 钱包三级导航；
2. `apps/admin/src/app/wallet/cost-cap/wallet-cost-cap-model.ts`（450 行）：RSC-safe 纯领域模型（无 `'use client'`），全程使用 `BigInt` 整数分（CNY minor units）精确运算，包含 `isExceeding150Cap`（交叉相乘 `E * 2n > B * 3n` 零浮点误差）、`parseYuanToMinorCentsBigInt`、`formatMinorCents`、`redactRawUuids` / `containsRawUuid`、`validateCapApprovalInput` 与 `applyCostCapDecision` 状态机；
3. `apps/admin/src/app/wallet/cost-cap/cost-cap-confirm-dialog.tsx`（202 行）：复用共用原生 `<dialog>` + `showModal()` 原语，不叠加冗余 `role="dialog"` / `aria-modal`，含风险勾选框、新预算上限输入与快捷预设按钮、`aria-invalid` + `aria-describedby` + `role="alert"` 无障碍校验及 `preventDismiss={submitting}`；
4. `apps/admin/src/app/wallet/cost-cap/wallet-cost-cap-workbench.tsx`（724 行）：涵盖诚实降级提示（外部计费未接通 & 免费建站/询盘不受影响）、最新放行/暂停/中止回执、四项汇总指标、执行前 1.5x 预检评估器、按量任务成本上限守卫队列与二次确认弹窗联动；
5. `apps/admin/src/app/wallet/cost-cap/error.tsx`（7 行）与 `loading.tsx`（5 行）：复用统一 `RouteError` / `RouteSkeleton` 路由边界；
6. `apps/admin/src/app/wallet/cost-cap/messages.zh-CN.json` 与 `messages.en.json`（各 124 行，98 键 100% 对称，英文零中文残留）；
7. `apps/admin/tests/adm-cost-cap-dialog.test.ts`（770 行，7 项锁定测试）；
8. `.eng/test-locks/adm-cost-cap-dialog-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 第 17–21 行强制执行 `requireSession()`，并仅通过 `buildScopeHashKey(session.tenantId, session.userId, locale)` 生成不可逆短码 `SCP-XXXXXX` 作为客户端工作台 React `key`，不向客户端或 DOM 透传原始 `tenantId` / `userId`；领域模型中所有任务引用与范围标签均经过 `toShortJobRef` / `redactRawUuids` 处理，无跨租户参数拼接或硬编码租户标识。
- [x] **权限矩阵**：未开通演示会话经 `isUnprovisionedLocalDemoSession(session)` 拦截并渲染 `<LocalDemoNotice locale={locale} />`；工作台与领域状态机严格区分 `externalBillingConnected`（仅当 `billingConnected && pspConnected` 为真），未接通外部计费/支付网关时诚实展示 `UNCONNECTED_NO_CHARGE` 声明且不产生真实扣款或冻结额；超 1.5x 成本上限任务在调用 `RESUME_WITHIN_CAP` 时由纯领域守卫强制返回 `REQUIRES_SECONDARY_CONFIRM` 并重新拉起二次确认弹窗，杜绝经暂停后绕过确认。
- [x] **幂等性**：`executeDecision` 与弹窗确认/拒绝处理函数均以 `submittingDecision` 互斥锁防止重复提交，提交期间禁用全部操作按钮并设置 `preventDismiss={submitting}`；`buildDeterministicCostCapReceiptRef` 生成确定性回执短码；预检评估器以 `prev.filter((item) => item.shortRef !== createdJob.shortRef)` 去重插入。
- [x] **错误处理**：弹窗提交回调返回空 `receiptRef` / 空 `actedAt` 或抛出异常时，绝不推进任务状态或伪造回执，而是在弹窗内或队列顶部渲染 `role="alert"` 错误提示；`parseYuanToMinorCentsBigInt` 严格校验空值、非法格式、非正数及超过 `MAX_COST_CAP_CENTS`（一亿元上限）的数值；预检表单与确认弹窗均使用 `aria-invalid`、`aria-describedby` 与 `role="alert"` 明确报出字段级错误；`error.tsx` 复用 `RouteError` 兜底。
- [x] **敏感数据**：`wallet-cost-cap-model.ts` 全局提供 `RAW_UUID_TEST_RE` / `redactRawUuids` / `toShortJobRef` / `buildScopeHashKey` / `buildDeterministicCostCapReceiptRef`，对任务标题、范围标签、时间戳、回执引用及合成 ID 全面脱敏拦截，确保 DOM 中零 36 位原始 UUID 泄漏；金额格式化全程基于 `BigInt` 整数分，无浮点精度漂移。
- [x] **规格逐条对照**：完整落实 UI-OV-11a 规格（1.5x 成本上限熔断、`OX10`/`OXCAP` 原生 `<dialog>` 二次确认、`OXSTOP` 一键暂停与拒绝中止释放冻结额为 `0`、`OXRES` 确认后恢复放行及诚实回执）；Tokens v2 扫描零硬编码十六进制色值、零 `100vw`；全部交互按钮与表单控件具备 `min-h-11`（`>=44px`）触控热区；`zh-CN` / `en` 各 98 个键 100% 对称，英文零中文残留。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或低危阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 信息（非阻塞） | `apps/admin/src/app/wallet/cost-cap/wallet-cost-cap-workbench.tsx:104-113` | 组件内使用 `if (appliedProps !== props)` 做渲染期状态重置，依赖父组件引用稳定性；若未来上游父组件以新对象字面量重渲染但字段值未变，可能意外重置预检或弹窗状态。建议后续接入真实后端数据时改为按关键标量字段（如 `scopeKey` / `jobs`）比较。 | 读代码推断 | 无需阻塞合并 |
| 信息（非阻塞） | `apps/admin/src/app/wallet/cost-cap/wallet-cost-cap-model.ts:209, 310`；`wallet-cost-cap-workbench.tsx:154, 172, 288` | 未接入 `onDecideCostCap` 回调或未提供 `updatedAt` 时使用固定兜底时间戳 `'2026-12-16T08:30:00Z'` / `'2026-12-16 08:30 UTC'`，利于确定性测试但正式上线接通时应确保由服务端返回真实时间戳。 | 读代码推断 | 无需阻塞合并 |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-cost-cap-dialog-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-cost-cap-dialog.test.ts)` → `Test Files 1 passed (1)`，`Tests 7 passed (7)`（5.71s）
- 类型检查：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → 退出码 `0`（零错误）
- 硬编码色值与 `100vw` 扫描：`grep -rnE '#[0-9a-fA-F]{3,8}\b|100vw' apps/admin/src/app/wallet/cost-cap/` → `NONE`
- 双语键对称与中文残留校验：`messages.zh-CN.json` vs `messages.en.json` → 各 98 键，`onlyZh: []`，`onlyEn: []`，`zhInEn: []`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-COST-CAP-DIALOG-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6155 个文件，0 处疑似密钥`
