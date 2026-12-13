# 从行业目录到目标市场：还缺一次商户提交

2026-12-13 · Dot5 · `A3-INDUSTRY-CONFIRM-HTTP-INTAKE-DOT5` · 主线 `7eb4b5be`

**数据库已能保存第一步；商户后台尚未提供提交这一步的 HTTP 入口。** 商户能打开向导、看到可选行业，但不能通过现有后台请求把行业和业务类型交给保存函数。按[工作线归属](../agents/dot-fleet-briefs.md#L79)，登记 `A3-INDUSTRY-CONFIRM-HTTP` 给 **Dot4**（`apps/admin`），复用 **Dot2** 的仓储。此处不做页面接线，也不重做仓储。

## 证据和边界

[规格 A3-01、02、14](../../spec/modules/A3-自助开通向导.md#L21)要求先选行业和业务类型，下一步为市场与语言，进度可续，步骤进入和完成可计数。[上一次核查](A3-FIRST-STEP-INTAKE-DOT5.md)后，仓储已经合入；因此不再把“没有保存逻辑”当成问题。

| 入口 | 本次核实 |
|---|---|
| [#160](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/160) 打开或继续 | [POST /api/onboarding/session](../../../apps/admin/src/app/api/onboarding/session/route.ts#L30) 要求同源且无参数，不收选项。[服务端](../../../apps/admin/src/server/onboarding-session.ts#L25)首次插入会话和进入事件；续读只回 ID、状态、当前步骤与已完成步骤。 |
| [#315](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/315) 选择目录 | [GET /api/merchant/industry-packs](../../../apps/admin/src/app/api/merchant/industry-packs/route.ts#L34) 在只读成员事务中列出有已发布版本的启用行业。只提供代码及名称和分页，不绑定版本。 |
| [#733](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/733) 保存选项 | [confirmOnboardingIndustry](../../../packages/db-repositories/src/onboarding-industry.ts#L15) 接受已建立的 MEMBER 事务和三项输入。首次[绑定版本、保存选项、推进和记事件](../../../packages/db-repositories/src/onboarding-industry.ts#L85)；同选重放返回 false。该 PR 与任务备注均明确不含 HTTP 或页面。 |
| 现有商户 RPC | [startOrResume、advanceStep](../../../packages/api-server/src/builtin-procedures.ts#L35) 调用[进程内 Map](../../../packages/orchestration/src/onboarding.ts#L108)。[前两步](../../../packages/orchestration/src/types.ts#L19)是 SELECT_INDUSTRY、IMPORT_MATERIALS，不是[数据库](../../../packages/db/migrations/0120_a3_onboarding.sql#L16)的 INDUSTRY、MARKETS，不能替代持久化提交。 |

核对 `apps/*/src` 和 `packages/*/src` 的仓储函数及子路径、向导会话和事件表、业务类型与步骤写入，未见其他 HTTP、RPC 或 Server Action 调用该仓储或另写同一进度。仓储由[包的子路径](../../../packages/db-repositories/package.json#L7)提供，导出不等于已接入。

## 现有锁与排重

下列测试的完整 SHA-256 各自与原锁一致。这里只列摘要前 12 位；**未重跑旧测试**。

| 既有证据 | 范围 |
|---|---|
| [开始与续读](../../../apps/admin/tests/a3-onboarding-resume.test.ts) [锁](../../../.eng/test-locks/a3-onboarding-start-resume-tests.json) `8cfe4b0ecf5d`；[首次失败重试](../../../apps/admin/tests/a3-wizard-boot-retry-dot5.test.ts) [锁](../../../.eng/test-locks/locks-a3-wizard-boot-retry-dot5-tests.json) `2f498682de31` | 无参数入口，不提交行业。 |
| [行业目录](../../../apps/admin/tests/b6-published-industry-directory.test.ts) [锁](../../../.eng/test-locks/b6-published-industry-directory-tests.json) `c8b16ea0f35c`；[确认选项](../../../packages/db-repositories/tests/a3-industry-checkpoint-pg.test.ts#L87) [锁](../../../.eng/test-locks/a3-industry-checkpoint-pg-tests.json) `8b2430f99e0f` | 前者只读，后者直接调用仓储。 |
| [成员接力](../../../packages/api-server/tests/a3-team-resume-rpc-dot5.test.ts) [锁](../../../.eng/test-locks/locks-a3-team-resume-rpc-dot5-tests.json) `3ced284e93be`；[首次发布](../../../packages/local-server/tests/a3-wizard-first-release-dot5.test.ts) [锁](../../../.eng/test-locks/locks-a3-wizard-first-release-dot5-tests.json) `35c5cae72b72` | 进程内工作流，不是持久化确认入口。 |
| [联系方式](../../../packages/api-server/tests/a3-rpc-contact-expiry.test.ts) [锁](../../../.eng/test-locks/locks-a3-rpc-contact-expiry-accept-dot5-tests.json) `3ba167b9260f`；[设置后续读](../../../apps/admin/tests/a3-wizard-quiet-resume-dot5.test.ts) [锁](../../../.eng/test-locks/locks-a3-wizard-quiet-resume-dot5-tests.json) `a33d31163748` | 分别为就绪判定、从已有进度恢复。 |

核对基线 800 项任务及待归并分片，按两个新编号、行业确认、行业选择、向导 HTTP、仓储函数名和 onboarding 查开放与已关闭 PR。[#470](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/470)是内存步骤回退；[#753](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/753)在目录和续读之间直接调用仓储，再读升级预览。历史 `M-A3` 为 18 项综合规格，仍是 pending，不能以其编排验收替代这条链。未见同范围单项；登记前业务编号无 Git-v2 租约。领取时须再核验。依赖 FRZ-04、FRZ-09、PKG-18 已完成；#733 已在基线，不改变其任务状态。

## 交给 Dot4 的新增验收（不是本次运行结果）

1. 在隔离库用合成开通中商户，不预填进度。通过真实无参入口和目录取得原会话 ID、可选行业。新增独立同源 POST，仅收 `sessionId`、`industryCode`、`businessType`。租户与成员取自服务端会话；在原生 MEMBER 事务中调用 #733，不复制选版和写库逻辑，不扩大原续读响应。
2. 确认后用原会话续读，再换合法会话；同一 ID 均到 MARKETS，只完成 INDUSTRY。核对租户与向导同版、业务类型已存、本人完成与进入事件各一条。模拟成功回执丢失后同选重试，不重复记事件或升版。
3. 选择冲突、目录选项失效、事务中断均应明确返回失败，不部分写入，不改变对照商户。新增独立锁测，不修改现有锁。页面接入、后续步骤、真实认证、发布或部署不在本项内。
