# ADM-WALLET 商户后台钱包页面 · 实现规格

模块 A5（`docs/spec/modules/A5-钱包与按量计费.md`），方案 V4.4 §5 域 A。数据库：`0150_a5_price_fx.sql`、`0151_a5_wallet_ledger.sql`、`0152_a5_budget_invoice_outbox.sql`。
本任务只做商户侧的页面和仓库：看余额与流水、开钱包、转账充值的申报、预算、退款申请、用量明细与导出、价目表、发票与收据。
入账、冲正、退款审批、补偿是运营台（I1-03）的事；在线充值通道（Stripe / Airwallex）与 Lago 适配器另有任务，本任务不接，页面只说明“通道开通前用转账”。

## A. 仓库 `apps/admin/src/server/wallet.ts`

通则：

- 全部经 `asMember(db, session, fn)`；租户号、用户号只取会话；SQL 参数化，PGlite 要显式 `::type`。
- 权限（`packages/core` 的 `accessOf`）：读 = `wallet.manage` 至少可读（所有者、管理员、财务）；写 = `wallet.manage` 可写（所有者、财务）；退款申请 = `refund.create` 可写（所有者、财务）。其余角色（编辑、业务、只读）读写都是 `forbidden`。非成员、停用成员 `forbidden`。
- 金额：库里钱包金额是钱包币种的 micros（`bigint`），充值金额是最小货币单位（`amount_minor`）。入参的金额一律是**钱包币种的十进制字符串**（如 `"12.50"`），用 core 的 `microsFromMajor` / `fromMajor` 解析；解析失败、负数、超过上限都是 `invalid_input`。返回值里 micros 和 minor 都是 `number`。
- 错误映射同其他模块：42501 → `forbidden`；23505 → `conflict`；23514 带 “violates check constraint” → `invalid_input`，否则 `precondition_failed`；P0001 → `precondition_failed`；23503/22P02/23502/22007/22008 → `invalid_input`。
- 不返回：`auto_topup_payment_ref_enc`、`slip_storage_key`（只给 `hasSlip`）、`payout_account_enc`、`staff_id`、`credited_by`、`decided_by`（员工身份不给商户看）。
- 时间口径：“本月”“今天”按 UTC。
- 审计（`audit_log`，`actor_type = 'USER'`）：`wallet.open`、`wallet.settings`、`topup.declare`、`refund.request`、`budget.set`、`budget.clear`。metadata 不放银行账号、水单、备注全文。

| # | 函数 | 要点 |
|---|---|---|
| 0 | `walletCapabilities(db, s)` | `{ canRead, canManage, canRefund }`；无读权限的角色返回三个 false（不抛错） |
| 1 | `getWallet(db, s)` | 没开钱包返回 `null`。否则 `{ id, currency, remittanceCode, balanceMicros, heldMicros, availableMicros, lowBalanceThresholdMicros, estimateConfirmThresholdMicros, lowBalance, autoTopup: { enabled, thresholdMicros, amountMinor, monthlyCapMinor }, monthUsedMicros, daysLeft, createdAt }`。`lowBalance` = 阈值 > 0 且可用余额 < 阈值。`monthUsedMicros` = 本月 USAGE 流水金额之和的绝对值。`daysLeft` = 可用余额 ÷ 近 30 天日均消耗，向下取整；近 30 天没有消耗为 `null` |
| 2 | `openWallet(db, s, currency)` | 写权限。`currency` 必须是 `WALLET_CURRENCIES` 之一，否则 `invalid_input`；已开过 → `conflict`（币种开户后不可改，A5-05）。`created_by` 记本人；附言码由数据库生成。返回钱包 id |
| 3 | `updateWalletSettings(db, s, { lowBalanceThreshold?, estimateConfirmThreshold? })` | 写权限。两项都是十进制字符串；`estimateConfirmThreshold` 可为 `null`（用平台默认）；`lowBalanceThreshold` 不能为 `null`，`"0"` 表示不提醒。每项 0 ～ 10,000,000（钱包币种）。都没给 → `invalid_input`；没开钱包 → `precondition_failed`。审计 `metadata.fields` |
| 4 | `listLedger(db, s, { kind?, page?, pageSize? })` | 读权限。按 `seq` 倒序；`pageSize` 默认 20、最大 100；`kind` 为五种之一。条目 `{ id, seq, kind, amountMicros, balanceAfterMicros, createdAt, taskKey, topupMethod, reason }`：`taskKey` 取自对应的 usage_charge 或 hold；`topupMethod` 取自对应的 topup；`reason` 只在 ADJUSTMENT、COMPENSATION 给。返回 `{ items, total, page, pageSize }`；没开钱包返回空列表 |
| 5 | `usageSummary(db, s, { month? })` | 读权限。`month` 为 `YYYY-MM`，默认当前 UTC 月，格式不对 `invalid_input`。按 `usage_charge.occurred_at` 落在该月汇总：`{ month, totalMicros, model: micros, thirdParty: micros, retryMicros, blockedMicros, byScope: [{ scope, micros }]（scope 可为 null，按金额倒序）, byTask: [{ taskKey, micros, count }]（按金额倒序，最多 20） }` |
| 6 | `listUsage(db, s, { month?, kind?, scope?, page?, pageSize? })` | 读权限。按 `occurred_at` 倒序；`pageSize` 默认 50、最大 200；`kind` 为 MODEL/THIRD_PARTY；`scope` 为四个预算项之一或 `none`（没有 budget_scope 的）。条目 `{ id, occurredAt, kind, taskKey, scope, code, provider, model, feeType, unit, inputTokens, outputTokens, cachedTokens, quantity, isRetry, isBlocked, costMicros, markupBps, priceMicros, fxRate (string|null), amountMicros, user: { id, name } | null }` |
| 7 | `exportUsageCsv(db, s, { month? })` | 读权限。表头固定：`occurred_at,kind,task,scope,code,provider,model,input_tokens,output_tokens,cached_tokens,quantity,retry,blocked,price_usd,fx_rate,amount,currency`；金额写十进制字符串。以 `= + - @ \t \r` 开头的单元格前面加 `'`；含逗号、引号、换行的加引号转义。最多 10,000 行 |
| 8 | `listTopups(db, s, { page?, pageSize? })` | 读权限。按 `created_at` 倒序，默认 20、最大 100。条目 `{ id, method, status, amountMinor, feeMinor, creditedMicros, bankReference, hasSlip, note, isAuto, createdAt, creditedAt, createdBy: { id, name } | null }` |
| 9 | `declareTransfer(db, s, { amount, note? })` | 写权限。登记一笔转账充值（`method = MANUAL`、`status = PENDING`、`created_by` 本人），等运营对着银行流水入账。`amount` 是钱包币种的十进制字符串，按币种的小数位解析（VND 0 位，其余 2 位），多余小数 `invalid_input`；不低于 10 美元等值：美元钱包 ≥ 10；其他币种按最新一版 `fx_rate`（`effective_date` 最大）折算 `ceil(10 × rate)`（以该币种的主单位计），没有汇率时只要求 > 0；上限 1,000,000 美元等值同理（没有汇率不设上限）。`note` ≤ 500 字。同一租户 PENDING 的转账申报最多 5 笔，第 6 笔 `precondition_failed`。没开钱包 `precondition_failed`。返回 id |
| 10 | `listRefunds(db, s)` | 读权限。按 `created_at` 倒序。条目 `{ id, status, requestedMicros, approvedMicros, feeMinor, payoutMinor, route, reason, decisionNote, topupId, createdAt, decidedAt, paidAt }` |
| 11 | `refundable(db, s)` | 读权限。`{ availableMicros, toppedUpMicros, refundedMicros, pendingMicros, refundableMicros }`：充值与退款只算没被冲正的流水；`pendingMicros` = REQUESTED 申请之和（批准时数据库立即记退款流水，所以 APPROVED 已算进 refunded）；`refundableMicros = max(0, min(available, toppedUp − refunded − pending))`（补偿额度不可退，决策 88）。没开钱包全为 0 |
| 12 | `requestRefund(db, s, { amount, reason?, topupId? })` | `refund.create` 写权限。`amount` 同 #3 的十进制解析，必须 > 0 且 ≤ `refundableMicros`，否则超出 → `precondition_failed`；已有一笔 REQUESTED 的申请 → `conflict`；`topupId` 给了就必须是本租户 CREDITED 的充值，否则 `invalid_input`；`reason` ≤ 1000 字。`requested_by` 本人。返回 id |
| 13 | `getBudgets(db, s)` | 读权限。固定七格：`TOTAL/SOCIAL/INQUIRY/SITE_CHAT/WEEKLY_REPORT` 的 MONTHLY，加 `INQUIRY/SITE_CHAT` 的 DAILY。每格 `{ scope, period, limitMicros | null, usedMicros }`；used 按 usage_charge（MONTHLY 本月、DAILY 今天；TOTAL 是全部消耗，其余按 budget_scope）。另给 `heldMicros`：同口径 ACTIVE hold 之和 |
| 14 | `setBudget(db, s, { scope, period, limit })` | 写权限。scope/period 必须是上面七格之一，否则 `invalid_input`；`limit` 为十进制字符串（0 ～ 10,000,000）或 `null`（删除这一格，没有这一格时 `invalid_transition`）；与现值相同 `invalid_transition`。没开钱包 `precondition_failed`。`updated_by` 本人。审计 `budget.set` / `budget.clear` |
| 15 | `getPriceList(db, s)` | 读权限。当前生效的已发布版本（`a5_price_list_in_effect(now())`），`{ version, markupBps, effectiveFrom, changeNote, items: [...], upcoming: { version, effectiveFrom, containsIncrease, changeNote } | null }`；条目带原价与商户价两列（token 类按每百万 token，其余按单价）。没有已发布的版本返回 `null` |
| 16 | `listInvoices(db, s)` | 读权限。`invoice_ref` 按 `issued_at` 倒序：`{ id, docType, number, currency, totalMinor, taxMinor, issuedAt, periodStart, periodEnd, topupId, hasFile, voided }` |

## B. 页面

导航已有 `/wallet`（钱包与用量）。四个子页用页内切换（同营销页）。

| 路径 | Figma | 内容 |
|---|---|---|
| `/wallet` | D17 `10:1362` | 四张统计卡（当前余额与预计可用天数、本月已用与总预算占比、低余额提醒、发票数）；用量构成（本月按预算项）；流水表（分页、按类型筛选，手机端卡片）；没开钱包时显示开钱包表单（选币种，说明开户后不可改）。右上“充值”“预算”跳到对应区块 |
| `/wallet/topup` | D17 衍生 | 转账充值说明（收款账户由运营提供，附言码醒目可复制）、申报转账表单、充值记录、退款申请与记录（可退金额说明补偿额度不可退）、钱包设置（低余额阈值、预估确认阈值） |
| `/wallet/usage` | D17 衍生 | 按月汇总（模型 / 第三方、重试与被拦下的照实计费）、按功能排行、明细表（筛选：月份、类别、预算项）、导出 CSV；预算七格（已用 / 上限、进度条、编辑） |
| `/wallet/invoices` | D30 `27:2461` | 发票与收据列表、价目表（当前版本、加价率、原价与商户价、第三方按次费用、下一版预告与涨价提前 30 天说明）。**与 Figma 的差异**：D30 画了“套餐与月费”，与方案 A5-01（没有套餐、没有功能墙）冲突，按方案以价目表代替，不做套餐卡 |

前端：沿用 `components/ui`（shadcn + Radix），表单用 server action + `useActionState`，结果 `aria-live` 播报；金额用 `Intl.NumberFormat` 按钱包币种显示；手机 390 宽不横向滚动。

## C. 安全预审结果

已修（应用层）：待入账转账计数前锁钱包行（并发不超过 5 笔）；充值上下限按 8 位小数汇率用 BigInt 计算（浮点曾让上限少 1 个主单位）；金额超出 JS 安全整数时明确报错；钱包行不再 `SELECT *`（扣款授权密文不进内存）。回归测试 `apps/admin/tests/adm-wallet-review.test.ts`。
需迁移的兜底记为 FIX-A5-WALLET-DB：退款申请每租户一笔 REQUESTED 的部分唯一索引、待入账转账上限的数据库触发器。待所有者确认：钱包设置与预算上限 10,000,000 对所有币种相同，越南盾钱包只有约 400 美元，是否改为按美元等值。
未在真库验证（PGlite 单连接，事务不交错）。
