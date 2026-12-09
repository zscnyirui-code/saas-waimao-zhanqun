# FIX-FRZ-06-AMT-B 收款金额裁定余项 · 实现规格

依据：所有者 2026-12-03 裁定（收款成功必须带金额币种、不符拒收不入账，见 FIX-FRZ-06-AMT）；FIX-FRZ-06-AMT 三轮审查留下的余项。
范围只含下面 A–D 四项；任务备注里的其他低级余项（G4、W3、P-1..P-3 等）不在本任务内。

## A. 适配器会话带“实收金额币种”

`packages/adapters/src/types.ts` 的 `HostedPaymentSession` 新增两个只读字段：

- `settledAmountMinor: number | null`：支付机构回调确认的实收金额（最小货币单位整数）。
- `settledCurrency: string | null`：实收币种（三位大写）。

规则：

1. A1 新建会话（`createHostedCheckout`）时两者为 `null`；`amountMinor`、`currency` 仍是“应收”。
2. A2 沙盒适配器 `handleWebhook` 受理一条 `SUCCEEDED` 回调时，把回调里的 `amountMinor` 与规整后的 `currency`（去空白、大写）写入这两个字段。被拒收的回调（缺金额、金额或币种不符、非法迁移）不得改动它们。
3. A3 `FAILED` 回调不写实收字段（保持 `null`）。
4. A4 会话进入 `REFUNDED`（回调或 `refundPayment` 全额退完）时保留原实收字段不变。
5. A5 其他实现 `PaymentAdapter` 的地方（如 `packages/orchestration`）同步补齐字段，编译通过。

## B. 对账按实收金额核对

`packages/trade-payments/src/milestones-and-reconcile.ts` 的 `reconcilePendingPaymentsWithAdapter`：

1. B1 `SUCCEEDED` 分支改为比较 `session.settledAmountMinor` / `session.settledCurrency` 与收款请求的 `amountMinor` / `currency`（币种大小写不敏感）。实收字段缺失（`null`、非安全整数、非字符串）或不符：跳过该单，不改状态、不记流水、不计数、不抛错。会话的应收回显 `session.amountMinor` / `session.currency` 仍须与请求一致（已锁定的 FIX-FRZ-06-AMT 用例要求，二者与实收字段同时核对，任一不符即跳过）。
2. B2 `REFUNDED` 分支同样要求实收字段存在且与请求一致（证明这笔先成功收过款）才处理；否则跳过，规则同 B1。
3. B3 `REFUNDED` 分支处理时记流水（若无）、状态置 `REFUNDED`、计数，并写一条审计 `payment.reconciled_refunded_from_adapter`（metadata 带 `externalRef`、`amountMinor`）。
4. B4 只处理本租户的 `PENDING` / `PROCESSING` 单，幂等：重复对账不重复记流水、不重复计数（原有行为保持）。

## C. payment_event 库层金额约束

新迁移 `packages/db/migrations/0975_payment_event_amount_guard.sql`（只增，不改旧迁移）：

1. C1 `kind = 'PAYMENT_SUCCEEDED'` 的事件必须带 `amount_minor` 与 `currency`（缺一即拒，错误码 23514）。
2. C2 `PAYMENT_SUCCEEDED` 且 `payment_request_id` 非空时，`amount_minor` 必须等于该收款请求的 `amount_minor`（币种已由原触发器核对），不等即拒（23514）。
3. C3 `REFUND_SUCCEEDED` 且 `payment_request_id` 非空、带金额时，金额不得超过收款请求的 `amount_minor`（23514）。
4. C4 用替换 `trg_payment_event_guard()` 函数体实现（保留原有连接一致、币种一致、`received_at` 由库盖的逻辑），表仍只增不改，RLS 与权限不变。
5. C5 其他 `kind`（失败、争议、OTHER 等）不受新约束影响，可不带金额。

## D. 证据与未验证项

- 测试一律 PGlite；PR 与变更记录写明“未在真库验证”，不标 verified。
- 真实支付机构适配器不存在（沙盒），不得写成真实集成。
