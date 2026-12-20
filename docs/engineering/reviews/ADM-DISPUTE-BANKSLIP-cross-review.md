# 独立交叉评审报告：ADM-DISPUTE-BANKSLIP

- **评审任务 ID**：`XR-ADM-DISPUTE-BANKSLIP`
- **原任务 ID**：`ADM-DISPUTE-BANKSLIP`（P1，PR `#1354`，合并提交 `cbeaa9b1`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

已完整审阅以下实现、文案与锁定测试文件：
- `apps/admin/src/app/finance/disputes/page.tsx`
- `apps/admin/src/app/finance/disputes/loading.tsx`
- `apps/admin/src/app/finance/disputes/error.tsx`
- `apps/admin/src/app/finance/disputes/dispute-bankslip-model.ts`
- `apps/admin/src/app/finance/disputes/dispute-bankslip-workbench.tsx`
- `apps/admin/src/app/finance/disputes/refund-confirm-dialog.tsx`
- `apps/admin/src/app/finance/disputes/messages.zh-CN.json`、`apps/admin/src/app/finance/disputes/messages.en.json`
- `apps/admin/tests/adm-dispute-bankslip.test.ts` 与 `.eng/test-locks/adm-dispute-bankslip-tests.json`

## 2. J2-04 六维清单核验

| 维度 | 核验结论 | 证据与要点 |
| --- | --- | --- |
| 租户隔离 | 通过 | `page.tsx` 声明 `export const dynamic = 'force-dynamic'` 并先执行 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 守卫；未开通本地演示会话渲染 `<LocalDemoNotice />`。向客户端仅透传哈希短码 `workspaceRef`（`WSP-XXXXXX`）与作用域键 `key={scopeKey}`（`SCP-XXXXXX`），零原始租户/用户 UUID 泄漏；所有 `GET` 请求均使用 `cache: 'no-store'` 且无客户端可控租户参数。 |
| 权限矩阵 | 通过 | `FINANCE_WRITE_ROLES` 严格限定 `['owner', 'finance']`，`canManageFinanceDisputes` 与 `isExplicitlyForbiddenRole` 大小写无关匹配。显式非财务角色或任意 `GET`/`POST` 返回 `401`/`403` 时进入 `[data-state="finance-forbidden"]`，清空内存数据、关闭弹窗并彻底移除全部举证、核销与退款写入按钮。 |
| 幂等性 | 通过 | `reqSeqRef` 防止并发刷新竞态覆盖最新队列状态；提交举证、水单核销、退款授权均设有独立加载锁（`submittingDisputeRef`、`writingOffSlipRef`、`submittingRefund`）与状态机锁定（`under_review` / `ALREADY_RECONCILED` / `awaiting_issuer_receipt`），防止前端重复提交；模态框提交中设置 `preventDismiss={submitting}`。 |
| 错误处理 | 通过 | `loading.tsx`（`RouteSkeleton`，`aria-busy="true"`）与 `'use client' error.tsx`（`RouteError`）边界完整，不泄漏堆栈或数据库凭据。`GET`/`POST` 显式区分 `401`/`403` 无权态、`404`/`501` 后端未接通诚实降级态、非法 JSON/异常响应体与网络故障，绝不伪造已提交或已退款到账；表单采用 `noValidate`、`aria-invalid`、`aria-describedby` 与 `role="alert"` 实时报错。 |
| 敏感数据 | 通过 | `containsRawUuid`、`redactRawUuids`、`toShortFinanceRef` 对争议标签、订单号、付款方、银行附言、签收单号、举证摘要、核销备注、退款原因执行全量 36 位 UUID 脱敏。`secret-scan.mjs` 扫描 6,143 个文件检出 0 处疑似密钥；中英双语键集对称、英文零中文残留、零内部研发代号泄漏。 |
| 规格逐条对照 | 通过 | 8 个独占文件齐全；纯领域模型零 `'use client'` 且全程使用 `BigInt` 整数最小货币单位（结合 `@platform/core` 的 `currencyExponent` / `isCurrencyCode`）支持多币种零浮点误差；拒付超截止时间（`deadline_passed`）强拦截提交并诚实标注人工录入；水单表格为单一语义化响应式表格（`<caption className="sr-only">`、`th scope="col"`、`th scope="row"`、移动端卡片折行），完整覆盖 5 类阻断原因；退款使用原生 `<dialog>` 二次确认（零冗余 `role="dialog"` / `aria-modal`），超额 1 分实时拦截，成功后进入 `awaiting_issuer_receipt`；全面遵循 Tokens v2 语义色板与 `min-h-11`（≥44px）触控目标。 |

## 3. 发现清单表

| 编号 | 级别 | 位置 | 说明与建议 | 是否阻塞 |
| --- | --- | --- | --- | --- |
| F-01 | LOW | `apps/admin/src/app/finance/disputes/page.tsx:51` | 未向 `DisputeBankslipWorkbench` 传递服务端 `actorRole`（当前仅依赖客户端接口返回 `401`/`403` 切换无权态）。后续会话类型稳定暴露角色字段时可透传，以减少非财务角色首屏加载闪烁；后端鉴权仍为权威防线。 | 否 |
| F-02 | LOW | `apps/admin/src/app/finance/disputes/dispute-bankslip-workbench.tsx:323,391,503` | 三处 `POST` 写请求尚未附带 `Idempotency-Key` 请求头；待真实后端写端点联调接通时，建议为每次写入意图补齐幂等键头以防网络重试导致重复入账或重复退款指令。 | 否 |

## 4. 核验命令实测记录

在工作树 `/working_dir/c_0d439532830842d6/worktrees/xr-adm-dispute-bankslip`（基于 `1ab7b535`）及主仓同提交依赖下实跑：

1. 测试锁校验：
   - `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-dispute-bankslip-tests.json`
   - 结果：`{ "ok": true, "checked": 1, "mismatches": [] }`
2. 单元测试与类型检查：
   - `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-dispute-bankslip.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - 结果：`Test Files 1 passed (1)`、`Tests 8 passed (8)`（4.16s），`tsc --noEmit` 退出码 `0`
3. 密钥扫描：
   - `node tools/accept/secret-scan.mjs`
   - 结果：`密钥扫描：扫了 6143 个文件，0 处疑似密钥`
4. 评审报告校验：
   - `node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-DISPUTE-BANKSLIP-cross-review.md`
   - （写入后立即执行验证）
