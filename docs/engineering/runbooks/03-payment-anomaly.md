# Runbook 03 · 支付回调积压与结算异常应急手册（I6-11）

- **严重级别**：`P1_PAGE_IMMEDIATELY_24X7`（24×7 立即唤醒值班与财务运营）
- **触发条件**：支付机构（Airwallex / Hyperswitch+PayPal）Webhook 验签失败率飙升、回调积压超过 15 分钟未入账、或每日钱包余额闸对账（`reconcileDaily` / `A5-25`）检出账实不一致。

## 1. 核心安全铁律
1. **平台不触碰贸易货款本金**（`E2-05`），且任何日志/工单中**严禁记录银行卡号、CVV 或完整收款账号**（`assertNoCardholderData`）。
2. 所有补单与重放必须走带唯一 `eventId` / `idempotencyKey` 的幂等入口（`ingestPaymentEvent` / `topup`），绝不手工 `UPDATE` 账本余额字段。

## 2. 排查与恢复步骤
1. **验签失败激增**：核查支付渠道 Webhook 签名密钥是否处于轮换窗口（支持新旧双密钥平滑验签），排除外部伪造重放攻击。
2. **回调丢失或延迟**：立即触发小时级主动补单巡检任务（`PAYMENT_HOURLY_RECONCILE`，对应 `E3-07`），由服务端主动向支付机构查询 `PENDING` 超过 30 分钟的收款单真实状态并幂等入账。
3. **收款账户异常篡改告警**：若触发收款账户指纹变更告警（`E2-08`），保持 24 小时冷静期锁定（新单禁止使用未满冷静期账户），人工电话/二次验证核实商户所有者本人意愿。
4. **钱包账实偏差**：运行 `reconcileDaily`，定位 `gateLedgerMismatches` 租户，凭运营工单号通过 `ops.postDisputeAdjustment` 追加审计冲正条目并留痕。
