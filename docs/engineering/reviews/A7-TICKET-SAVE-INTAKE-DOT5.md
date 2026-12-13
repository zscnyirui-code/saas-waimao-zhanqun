# A7 普通工单：创建工单时，首条消息保存在哪里？

2026-12-13 · Dot5 · `A7-TICKET-SAVE-INTAKE-DOT5` · 基线 `1566d77d624c5c88013e35456c4bee068be68abc`

**没有找到把商户的普通咨询和首条消息一起写入数据库的应用入口。** 现有诊断能返回工单号，数据库也能保存工单，但两者尚未接通。只用进程内的工单号，不足以保证商户换一次会话还能查到原问题。本次只登记写入任务，不改实现，也不对线上数据或实际投递作判断。

## 哪些路径已有证据

| 路径 | 查到的行为 | 与普通咨询的区别 |
|---|---|---|
| [诊断转人工](../../../packages/orchestration/src/help-and-diagnostics.ts#L426) | `escalateSupportTicket` 接收标题、可选域名，生成编号，将带诊断快照的 `OPEN` 对象放入[进程内 Map](../../../packages/orchestration/src/help-and-diagnostics.ts#L126)，另记 `support.ticket_escalated` 审计。 | [参数](../../../packages/orchestration/src/types.ts#L208)没有普通咨询的分类、优先级和首条正文。审计记录不等于保存工单。 |
| [工单表](../../../packages/db/migrations/0140_a7_support.sql#L14)与[消息表](../../../packages/db/migrations/0140_a7_support.sql#L94) | 以租户和工单编号关联；商户以本人名义提交和追加消息。仅平台员工回复时触发首次响应计时记录。 | [现有 SQL 验收](../../../packages/db/tests/sql/0140_a7_support.sql#L30)直接插入测试记录，不是商户接口串联两次写入。 |
| [后台帮助入口](../../../apps/admin/src/app/api/help/guides/route.ts#L17) | 按上下文和语言[只读已发布指南](../../../apps/admin/src/server/help-guides.ts#L9)。 | 没有接收咨询或保存消息。 |
| [#302 本人工单进度草稿](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/302) | `GET /api/support/tickets/[ticketId]/status` 以已有编号读取本人提交的工单状态及两个可空的首次响应时间字段。 | 不是创建入口。按[工作线分配](../agents/dot-fleet-briefs.md#L228)，特殊类别读取规则仍由原工作线处理。此处不扩大读取范围，也不依赖该草稿合入。 |

在基线 `apps/*/src` 和 `packages/*/src` 核对上述函数的调用、`ticket_message` 和对 `ticket` 的直接 SQL，未见普通工单与首条消息的持久化提交路径。[A7-02](../../spec/modules/A7-帮助与支持.md#L20) 还要求截图、邮件进度和 Chatwoot 同步；这些不是本次登记的交付物。

## 排重与已有测试

下列四份测试的 SHA-256 与锁定清单逐字节计算结果一致（列前 12 位）。本次只核对源码和摘要，未重跑旧用例。

| 已有测试 | 锁与摘要 | 能说明什么 |
|---|---|---|
| [诊断转人工](../../../packages/orchestration/tests/orchestration.test.ts#L848) | [锁](../../../.eng/test-locks/locks-orchestration-tests.json) `53c6a6bfa6cb` | 返回带四项诊断的对象。 |
| [#542](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/542) [快照和审计](../../../packages/orchestration/tests/a7-support-snapshot-audit-dot5.test.ts#L64) | [锁](../../../.eng/test-locks/locks-a7-support-snapshot-audit-dot5-tests.json) `69ddbf9d97e1` | 分租户比较本地快照与审计，不覆盖数据库保存。 |
| [#400](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/400) [成员租户状态](../../../packages/db-repositories/tests/a2-member-tenant-state.test.ts) | [锁](../../../.eng/test-locks/a2-member-tenant-state-tests.json) `ecd96c6387c7` | [当前事务的状态快照](../../../packages/db-repositories/src/member-tenant-state.ts#L4)不替代工单写权限判断。 |
| [上下文指南](../../../apps/admin/tests/a7-guides-by-context.test.ts) | [锁](../../../.eng/test-locks/locks-a7-guides-by-context-tests.json) `174dc7f2d4eb` | 只覆盖帮助文章读取。 |

按两个新编号及“商户／工单／提交”“工单／持久化”、`ticket_message`、`escalateSupportTicket` 核对开放与关闭 PR、基线 741 项任务及待归并分片，未见同范围独立实现任务。[#200](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/200) 和 [#215](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/215) 是设计演练；[#701](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/701) 是诊断表单重试，[#699](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/699) 是运营复核审计。登记时下述业务编号无远端 Git-v2 租约，实际领取前应重新排重。

## 后续验收：A7-MERCHANT-TICKET-CREATE-PG

按[分工](../agents/dot-fleet-briefs.md#L84)，由 **Dot2** 提供商户写接口和持久化，**Dot4** 另接后台界面。以下是后续锁测条件，不是本次测试结果：

1. 隔离库加载完整迁移（基线 79 份），建立两个合成租户。商户通过实际后台接口提交普通 `GENERAL` 或 `SITE` 咨询，提供标题、优先级、正文及重试标识。服务端从合法会话取得当前租户和本人，在写事务内按既有规则复核资格和权限。
2. 同一事务创建一张 `ADMIN` 来源的 `OPEN` 工单及一条同租户、同编号、本人署名的 `USER` 消息，保存选定分类和优先级。只回编号和状态。用独立库会话核对关联和内容；审计能关联操作者与工单，不含标题、正文或附件。本人提交不算平台首次响应。
3. 同一租户同一成员换合法会话重试相同请求，返回原编号，工单与首条消息仍各一条；同键内容冲突不得覆盖。另一租户独立提交时不复用前一租户的记录。不要把供 Chatwoot 同步的 `external_ref` 当作重试键。
4. 在隔离夹具中模拟首条消息写入失败，确认工单一并回滚，没有虚假的成功审计，修复后能正常重试。不接特殊工单、平台代建、截图、外发或 Chatwoot；不据此宣称已经满足一个工作日内首次响应的目标。
