# A6：全渠道失败已有计数，运营台还缺告警与恢复

2026-12-13 · Dot5 定向核对 · 基线 `f814852c97fc22ce3cad07d2b356f2655e23a9d8` · `A6-FAILURE-ALERT-INTAKE-DOT5`

[通知中心验收](../../spec/modules/A6-通知中心.md#验收)要求所有渠道都失败时在运营台告警。主线已有单租户查询，但没有发现从查询到运营台的调用链。本次仅登记后续工作，不认定已告警、已送达或已部署，也不改变既有任务状态。

## 主线证据

1. [汇总触发器](../../../packages/db/migrations/1001_a6_delivery_rollup_lock.sql#L10)按租户和父通知归并渠道回执。[#303](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/303) 的 [worker 仓储](../../../packages/db-repositories/src/notification-failed-count.ts#L6)只在单租户只读事务中统计状态为 `FAILED` 的父通知，返回十进制字符串 `failedNotifications`。它不是渠道失败次数，也不随站内已读自动减少。
2. 在该提交跟踪的非测试 TypeScript 中查找 `readAllChannelsFailedCount`、`notification-failed-count` 和 `failedNotifications`，唯一直接调用在[单租户诊断脚本](../../../packages/db-repositories/scripts/notification-failed-count.ts#L15)，只输出计数或报错。[调度任务](../../../packages/scheduler/src/jobs.ts#L23)中的询盘超时与保留检查不消费该指标。在运营接口中也未找到直接查询该通知汇总的替代实现。
3. [运营导航](../../../apps/ops/src/components/ops-nav.ts)将 O44 指向 `/observability`。[页面](../../../apps/ops/src/app/%5Bsection%5D/page.tsx)通过查询参数选择[加载、空或异常](../../../apps/ops/src/components/ops-view-state.ts)；[三态面板](../../../apps/ops/src/components/ops-tristate.tsx)的重试切回空态。空态不能证明本次读到了零。

### 既有锁的边界

只重算文件 SHA-256 并逐一比对清单，三份完整哈希均一致。下表仅列前 12 位；未重跑旧用例。

| 已有证据 | 锁与摘要 | 范围 |
|---|---|---|
| [#355](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/355) [独立 SQL 契约](../../../packages/db-repositories/tests/a6-failed-notification-count-contract.test.ts#L46) | [清单](../../../.eng/test-locks/locks-a6-failed-count-accept-dot5-tests.json) `7b87a630e6fe` | 区分同一事件的多个收件人、回退、迟到失败与只读约束；不调用产品告警。 |
| [#303 的实际 worker 读取](../../../packages/db-repositories/tests/a6-all-failed-count-worker.test.ts#L61) | [清单](../../../.eng/test-locks/a6-all-failed-count-worker-tests.json) `6856d987899a` | 已读仍为 2，逐条回退送达后 2 → 1 → 0，对照租户仍为 1；不验证告警。 |
| [回执汇总](../../../packages/db/tests/a6-delivery-rollup-lock.test.ts) | [清单](../../../.eng/test-locks/locks-a6-delivery-rollup-lock-tests.json) `19e3d6d54547` | 送达优先与保留最早发送时间；并发分支限原生数据库。 |

排重：基线 705 项任务的编号、标题及验收条件和待归并分片中，无本专项。除上表计数工作外，`M-A6`、`M-I1`、`M-I6` 是模块总项。按新编号及“全渠道／告警”“通知／运营台／失败”“notification / alert”等词核对开放及已关闭 PR，未见相同交付；登记时后续业务编号的远端 Git-v2 领取引用不存在。认领前需再核对最新主线、PR 与远端租约。

## 后续：A6-ALL-CHANNELS-FAILED-OPS-ALERT

按[工位分工](../agents/dot-fleet-briefs.md#2-五条工作线)，由 **Dot2** 领取 A6 后端任务，沿用现有 worker 读取，提供授权范围内单租户的告警状态和恢复记录。Dot1 负责调度接入，Dot4 负责 O44 展示及真实重读；分别在所属工作线变更。Dot5 届时以新增锁测验收，不改原锁。登记不是代领。

以下是建议的离线验收场景，不是已有运行结果。用两个隔离的合成租户，从真实计数入口驱动；不外发、不重试递送、不计费。

| 同一租户连续采样 | 应有结果 |
|---|---|
| 0 → 2 → 2 → 1 | 初始无告警；出现一条活动告警，重复采样不重复创建，降到 1 只更新原告警。 |
| 1 → 读取失败 | 标明本次不可用，保留上次有效状态；超时、缺值或非法值不当作 0，不清除告警。首次读取就失败也不展示“无告警”。 |
| 成功读到 0 → 0 → 1 | 首次归零仅恢复一次，重复零不增记录；之后计数再次为正，开启新一轮。归零只说明当前无失败父通知，不证明全部送达。 |

另一租户的状态始终独立。按 [I1-08/09](../../spec/modules/I1-平台运营台.md) 限权并留痕；通知数据仅传规范化的单租户计数，不返回接收人、消息正文、渠道明细或原始错误。按 [I6-03](../../spec/modules/I6-可观测性-备份与安全工程.md) 进入工作时间队列；通知失败不等同于询盘丢失。
