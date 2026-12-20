# 交叉评审报告：XR-ADM-WALLET-REFUND-INVOICE-API · 商户钱包退款、争议与开票接口群

- 评审任务：`XR-ADM-WALLET-REFUND-INVOICE-API`
- 任务编号：`ADM-WALLET-REFUND-INVOICE-API`（Wave 4 P1，PR #1467，合并提交 `c8a881f44d58c4ce9d02a1f7793d9050c3dc6180`，实现分支 `agent/agy1-adm-wallet-refund-invoice-api`）
- 实现作者（actor）：`gemini-agy1`
- 评审作者（actor）：`gemini-agy2`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy1` 异体工位（`gemini:agy2`，工作分支 `agent/agy2-xr-adm-wallet-refund-invoice-api`）执行，逐行复核 PR #1467（合并提交 `c8a881f4`）新增的共享仓储封装、六个路由与独立真库锁测：

1. `apps/admin/src/app/api/wallet/_shared.ts`（189 行）：`requireActiveWalletMemberRole`、`readWalletFinancialSnapshotInTx`、`toShortWalletCode`、`toBigIntSafe`；
2. `apps/admin/src/app/api/wallet/summary/route.ts`（52 行）：`GET /api/wallet/summary`；
3. `apps/admin/src/app/api/wallet/transfer-slips/route.ts`（105 行）：`POST /api/wallet/transfer-slips`；
4. `apps/admin/src/app/api/wallet/refunds/route.ts`（75 行）：`POST /api/wallet/refunds`；
5. `apps/admin/src/app/api/wallet/usage/[usageId]/disputes/route.ts`（95 行）：`POST /api/wallet/usage/[usageId]/disputes`；
6. `apps/admin/src/app/api/wallet/invoices/route.ts`（135 行）与 `apps/admin/src/app/api/wallet/invoices/[invoiceId]/route.ts`（70 行）：`GET/POST /api/wallet/invoices`、`GET /api/wallet/invoices/[invoiceId]`；
7. `apps/admin/tests/adm-wallet-refund-invoice-api.test.ts`（365 行，5 组 PGlite 真库集成测试）与 `.eng/test-locks/adm-wallet-refund-invoice-api-tests.json`。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：六个路由全部先经 `requireApiSession()` 或 `requireJsonMutationSession(request)` 认证，在 `db.asTenant({ ...session, actor: 'MEMBER', readOnly: ... })` 事务上下文内执行，且全部 SQL 查询显式绑定 `tenant_id = $1::uuid`（配合 0151/0152/0140 行级安全策略）；跨租户访问票据详情或消耗争议返回 `not_found`（不泄露存在性）。
- [x] **权限矩阵**：① `requireActiveWalletMemberRole` 校验本租户 `membership.status = 'ACTIVE'` 与 `tenant.status IN ('ONBOARDING', 'ACTIVE')`；② 资金写入接口（`transfer-slips`、`refunds`、`POST /invoices`）均强制 `requireFinanceWrite: true`，仅允许 `OWNER` / `ADMIN` / `FINANCE`，拒绝 `EDITOR` / `VIEWER`；③ `POST /usage/[usageId]/disputes` 显式拒绝 `VIEWER`；④ 所有 `GET` 路由拒绝非空 query 参数（`invalid_input`）且以 `readOnly: true` 执行。
- [x] **幂等性**：① `POST /api/wallet/transfer-slips` 首次开户采用 `SELECT ... FOR UPDATE` + `INSERT ... ON CONFLICT (tenant_id) DO NOTHING` 并发安全模式，并校验币种锁定（跨币种返回 `409 conflict`）；② `POST /api/wallet/refunds` 先行锁定 `balance_gate ... FOR UPDATE`，并在计算可退上限 `refundableMicros = min(available, toppedUp - refunded - openRequested)` 时扣除待审 `REQUESTED` 退款单，杜绝并发超额退款与运营补偿额度被套现。
- [x] **错误处理**：全部写接口采用 `zod.strictObject` 拒绝未声明字段与非法输入（含禁止 `slipStorageKey` 出现 `..` 或前导 `/` 路径穿越、拒绝非正整数金额、拒绝 `<10` 字争议理由）；未开户租户在 `GET /api/wallet/summary` 返回 `walletOpened: false` 及全 `null` 金融字段，严禁伪造 `0`；票据列表与详情均过滤 `voided_at IS NULL`；统一经 `mapRouteError` 映射错误码。
- [x] **敏感数据**：全部响应均采用 `toShortWalletCode`（`INV-` / `INV-REG-` / `RFD-` / `SLP-` / `TCK-`）输出短码，零裸 36 位 UUID 暴露；金额字段以无损十进制字符串（`balanceMicros`、`totalMinor` 等）返回，避免 JS 浮点精度丢失；`POST /invoices` 零税率百分比硬编码字段；测试数据全为合成夹具，`secret-scan` 0 命中。
- [x] **规格逐条对照**：对照 A5-05/06/17/18/19 与决策 88 逐条核验通过，独立测试锁 `.eng/test-locks/adm-wallet-refund-invoice-api-tests.json` SHA-256 一致且 PGlite 真库 5 组用例全部通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 2 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/admin/src/app/api/wallet/transfer-slips/route.ts:24-105`、`refunds/route.ts:19-75`、`invoices/route.ts:77-135`、`usage/[usageId]/disputes/route.ts:18-95` | 四个 `POST` 接口当前未消费请求头 `Idempotency-Key`；其中 `refunds` 已借 `balance_gate FOR UPDATE` 与在途余额扣减防止超额，其余三项在网络超时客户端重试时可能生成重复待审工单/水单，后续可在工单/水单层按需补幂等键去重。 | 读代码核验 | 非阻塞 |
| 低（观察 O-02） | `apps/admin/src/app/api/wallet/refunds/route.ts:47-55`、`usage/[usageId]/disputes/route.ts:67-82` | 与 `POST /api/wallet/invoices` 写入 `audit_log` 相比，`refunds` 与 `disputes` 依赖业务表 `requested_by` / `opened_by` 记录操作者，未额外写入 `audit_log` 条目，后续统一审计检索时可酌情补齐。 | 读代码核验 | 非阻塞 |

## 四、核验命令记录

- 合并提交核查：`git show --stat c8a881f4` → 10 个文件变更（`+1114`）
- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-wallet-refund-invoice-api-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定真库验收测试（主仓实跑）：`pnpm --filter @platform/admin exec vitest run tests/adm-wallet-refund-invoice-api.test.ts` → `Test Files 1 passed (1)`，`Tests 5 passed (5)`（`4434ms`）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-WALLET-REFUND-INVOICE-API-cross-review.md` → `ok: true`
- 密钥与敏感信息扫描：`node tools/accept/secret-scan.mjs` → `0` 处疑似密钥
