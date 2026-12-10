# A6 / D1：新询盘的商户通知何时算送达？

**待所有者裁定。** 本文只记录现状与选项，不改代码、锁定测试、计费或线上状态。不需要在本 PR 提供生产凭据。

## 已核实的现状

- [A6-06](../../spec/modules/A6-通知中心.md) 要求记录逐渠道送达状态、推送失败后回退邮件；[D1-08](../../spec/modules/D1-询盘入口.md) 的买家回执是另一件事。[`submitInquiry`](../../../packages/crm-inquiries/src/types.ts#L89-L95) 返回 `merchantNotified` 和 `notificationChannel`，但[公开表单响应](../../../apps/storefront-worker/src/api.ts#L153-L163) 不暴露这两个字段。
- [D1 当前实现](../../../packages/crm-inquiries/src/spam-and-intake.ts#L338-L364) 在钱包有余且扣费成功时返回 `true / PAID_PUSH`；余额为零、余额不足或预算用尽时返回 `true / EMAIL_FREE`。这个函数没有投递商户通知或记录送达。当前 [CRM 接线](../../../packages/orchestration/src/index.ts#L433-L439) 未注入商户收件人解析或投递回执；[买家沙箱邮件](../../../packages/crm-inquiries/src/spam-and-intake.ts#L320-L336) 不能视为商户回执。[幂等重放](../../../packages/crm-inquiries/src/spam-and-intake.ts#L399-L411) 返回保存的旧标记。

### 本地沙箱演练

用实际 `submitInquiry`、本地邮件适配器与模拟钱包提交普通询盘。只使用合成数据，未联系真实收件人或发生真实扣费。

| 模拟可用余额 | 服务返回 | 沙箱观察 |
| --- | --- | --- |
| 0 | `true / EMAIL_FREE` | 只有一封买家回执；没有商户通知或模拟扣费 |
| 5,000 微美元 | `true / PAID_PUSH` | 仍只有买家回执；没有商户通知，模拟钱包记录 1,000 微美元扣费 |

重放同一幂等键时，两种情况都保持 `true`，没有新增邮件或模拟扣费。此结果不代表已核查线上送达或真实钱包流水。

### 为什么必须先裁定

[CRM 验收](../../../packages/crm-inquiries/tests/crm-inquiries.test.ts#L433-L457) 已锁定上述两组 `true / 渠道` 断言；[运行时集成验收](../../../packages/orchestration/tests/orchestration.test.ts#L1515-L1519) 也锁定 `true / EMAIL_FREE`。两份锁清单均核验通过。未经批准把 `true` 改成待送达会改变既有服务契约，且与锁定断言冲突。[J2-03](../MULTI-MODEL-COLLAB.md#j2-03--先写验收测试测试作者--实现者) 要求先裁定，再由测试作者或总控同步更新测试、锁清单与规格裁定。[B-008](../../../BLOCKERS.md) 的渠道配置另行跟踪，不替代本决定，也不阻塞后续沙箱验收。

## 请所有者选择一项

1. **确认送达才返回 `true`（推荐）。** `merchantNotified` 只表示有依据的商户送达结果；缺收件人、缺渠道或尚无可核验回执时为 `false`，单独记录待处理、失败与回退结果。只允许对有可核验结果的成功付费投递结算，免费回退不扣费。这样调用方不会把选路或扣费误报成已通知。代价是既有服务调用方须迁移，并按 J2-03 更新锁定验收。
2. **保留旧字段的兼容行为，新增明确的投递状态。** 约定 `merchantNotified` 只表示已选择通知渠道，不可再把它作为送达或结算依据；新增商户投递回执和独立计费状态，由使用方迁移后再考虑淘汰旧字段。兼容成本较低，但迁移期间要维护两套语义。

裁定后另开实现任务：独立沙箱验收商户与买家收件人区分、确认前不结算、失败后免费回退，同一幂等键不重复投递或扣费。真实渠道切换不在本文范围内。
