# A3 开通向导：能读回进度，还缺首次确认行业的写入口

2026-12-13 · Dot5 · `A3-FIRST-STEP-INTAKE-DOT5` · 基线 `412b8ef8c72098eba5a491b5786ca819194effef`

新商户能在数据库里开始一份向导，也能查询可选行业。**缺的是选好行业和业务类型后，把这次选择和下一步一起保存。** 现有接口能读回已经保存的进度，但没有找到从第一步写到第二步的商户入口。本次仅登记后续，不代表已经实现或验证了这个转换。

## 三条实际路径

| 路径 | 主线行为 | 不能据此认定 |
|---|---|---|
| [打开向导](../../../apps/admin/src/app/api/onboarding/session/route.ts#L30) | 同源、无参数的 `POST /api/onboarding/session` 调用[开始或继续](../../../apps/admin/src/server/onboarding-session.ts#L25)。首次同事务新建进度并记录进入首步；已存在则读取原 ID、状态、当前步骤和已完成步骤。 | 再次打开不会提交行业或推进进度。 |
| [行业目录](../../../apps/admin/src/app/api/merchant/industry-packs/route.ts#L27) | `GET /api/merchant/industry-packs` 在成员只读事务中列出启用且至少有一个已发布版本的行业，每项只给代码和中英文名称。 | 目录不是版本选择或绑定接口。[商品页](../../../apps/admin/src/app/products/pack-preview.tsx#L43)调用的是[升级预览](../../../apps/admin/src/server/pack-upgrade-preview.ts#L45)，未绑定时只返回空候选。 |
| [本地 RPC](../../../packages/api-server/src/builtin-procedures.ts#L33) | `onboarding.advanceStep` 更新[进程内 Map](../../../packages/orchestration/src/onboarding.ts#L108)，并[记录耗时和审计](../../../packages/orchestration/src/onboarding.ts#L160)。[步骤表](../../../packages/orchestration/src/types.ts#L18)前两项是 `SELECT_INDUSTRY → IMPORT_MATERIALS`。 | 不能按索引换算成数据库的 `INDUSTRY → MARKETS`，也不是换进程后续读的证据。 |

在基线的 `apps/*/src`、`packages/*/src` 查两张向导表，直接 SQL 只见 `onboarding-session.ts` 第 25、32、40 行的首次插入、进入事件和续读。另一个同名字符串是审计目标，不是更新。检查商户[首页](../../../apps/admin/src/app/page.tsx)、[通配占位页](../../../apps/admin/src/app/%5B...section%5D/page.tsx)及页面调用，也未找到把目录选择提交到首步进度的连接。此结论基于源码，不是浏览器实测。

## 已有测试证明到哪里

本次比对以下四个文件的完整 SHA-256 与各自锁定清单，均一致；表中只列前 12 位。没有重跑旧测试。

| 证据 | 锁与摘要 | 覆盖范围 |
|---|---|---|
| [#160](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/160) [开始与续读](../../../apps/admin/tests/a3-onboarding-resume.test.ts#L106) | [锁](../../../.eng/test-locks/a3-onboarding-start-resume-tests.json) `8cfe4b0ecf5d` | PR 记录 PGlite 和隔离 PostgreSQL 均通过。首建和另一成员续读走实际处理函数；后面的 `MATERIALS`、`FOLLOW_UP` 来自[预置记录](../../../apps/admin/tests/a3-onboarding-resume.test.ts#L65)。 |
| [#315](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/315) [目录](../../../apps/admin/tests/b6-published-industry-directory.test.ts#L58) | [锁](../../../.eng/test-locks/b6-published-industry-directory-tests.json) `c8b16ea0f35c` | 同一行业有两个发布版仍只列一项，查询后新租户的两个绑定字段仍为空。 |
| [#553](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/553) [成员接力](../../../packages/api-server/tests/a3-team-resume-rpc-dot5.test.ts) | [锁](../../../.eng/test-locks/locks-a3-team-resume-rpc-dot5-tests.json) `3ced284e93be` | 同一运行时中换成员继续。 |
| [#614](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/614) [向导首发](../../../packages/local-server/tests/a3-wizard-first-release-dot5.test.ts) | [锁](../../../.eng/test-locks/locks-a3-wizard-first-release-dot5-tests.json) `35c5cae72b72` | 本地 RPC 推进至首发，不写上述向导表。 |

另查 [#636 的通知步骤](../../../apps/admin/tests/a3-wizard-quiet-resume-dot5.test.ts#L42)，其数据库进度是预置的；[#470](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/470) 只处理回退，明确排除 SQL 持久化。按两个新编号及“向导／推进”“行业／选择／持久化”“onboarding_session”等核对开放和已关闭 PR、基线 710 项任务及待归并分片，未见同范围独立任务。登记时后续业务编号无远端 Git-v2 租约；领取前仍需重新排重。

## 后续任务：A3-INDUSTRY-CHECKPOINT-PG

依照 [A3-01、02、14](../../spec/modules/A3-自助开通向导.md#L21)、[B6-15](../../spec/modules/B6-行业包-灯饰与小家电全品类.md#L33) 和 [R-094](../../spec/rulings.md#L123)，按[分工](../agents/dot-fleet-briefs.md#L84)交 **Dot2** 提供商户侧写接口及持久化，**Dot4** 另接后台界面。Dot5 不代领。以下是后续新增锁测的验收条件，非本次运行结果：

1. 隔离库加载完整迁移（本基线 79 份），建立两个[尚未绑定行业的开通中租户](../../../packages/db/migrations/0100_a_tenant_staff.sql#L105)。不预填进度。有权成员通过实际接口打开向导、读取目录，选择行业和业务类型。
2. 确认时由服务端复核权限和[可用的发布版](../../../packages/db/migrations/0310_b6_industry_pack.sql#L67)，明确多版本选择规则。一个事务内将[相同代码与版本](../../../packages/db/migrations/0950_cross_domain_fks.sql#L10)写入租户和原向导，保存业务类型选项，刷新活动时间；[已完成步骤](../../../packages/db/migrations/0120_a3_onboarding.sql#L17)仅含 `INDUSTRY`，当前为 `MARKETS`。原进入首步事件不变；本次操作人完成首步、进入第二步的[事件](../../../packages/db/migrations/0120_a3_onboarding.sql#L53)各一条。
3. 换合法会话，以原无参数入口续读同一向导 ID 和新断点。用隔离库断言选项和版本，不扩大续读响应。同选重试不改写、不多记事件；有冲突的迟到请求不覆盖已确认选择。另一租户的进度和绑定不变。
4. 首次提交前选项失效、只剩退役版或事务中途失败时，不留下部分绑定、步骤或事件。已绑定租户不自动换版。这一项不含行业升级、回退、后续各步实现、真实账号或部署。
