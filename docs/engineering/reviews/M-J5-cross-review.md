# 交叉评审报告：M-J5 · 开源组件的选用与治理（J5-01..J5-15）

- 任务编号：`M-J5`
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`claude`
- 评审结论：`CHANGES_REQUESTED`（高 2、中 6、低 2；M-J5 重开，修复任务 `FIX-M-J5`）

评审范围：`packages/oss-governance/src/db-governance.ts`，迁移 `0145_j5_oss_tenancy.sql`，种子数据，锁定测试 `packages/oss-governance/tests/m-j5-db-governance.test.ts`（`locks-m-j5-tests.json`），对照 `docs/spec/modules/J5-*.md`。评审者为 Claude 主会话和一个独立只读安全审查子代理，没有改动实现或测试。

复现探针共 5 条：[m-j5/repro.test.ts](m-j5/repro.test.ts)，跑在 PGlite 上。运行方式：`cd packages/oss-governance && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-j5`。**未在真库验证。**

## 1. 租户隔离

- 三张表都带 `tenant_id`，经 `app_secure_tenant_table` 强制 RLS（`0145:185、292`），并有组合外键 `(tenant_id,last_run_id)`（`0145:205`）。
- **高（实测）**：服务层用平台角色（策略为 `USING(true)`）查已有步骤，只按 `request_id + system` 过滤（`db-governance.ts:621-624、749-751、927`），会串到别的租户的记录。
  - 租户丙拿租户乙删除请求的 requestId 发起删除，返回 `completed:true`，用的是乙的 runId 和凭证。
  - 丙在外部系统里的数据其实还在，映射仍是 ACTIVE。
- 测试里“用甲的凭据读不到乙”只比较了 externalId 是否不同（`test:396-417`），并没有真的去读。

## 2. 权限矩阵

- 商户角色没有授权；平台角色收回了 DELETE（`0145:186、293`），`test:567-608` 有实测；成功的步骤由触发器禁止改写（`0145:157`）。
- 低：`license_class` 由应用写入，数据库不按 SPDX 复核（`db-governance.ts:304`）。

## 3. 幂等性

- 库里有唯一约束 `(request_id,system)`，插入触发器还拦截“同一请求换租户或换动作”（`0145:110、146-149`）。
- **高（实测）**：代码查到 SUCCEEDED 就跳过、不再插入（`:630-640、757-761、929-936`），这样就绕开了那道触发器。
  - 删除时复用开户的 requestId，会把开户步骤当作删除成功。
  - 返回 `completed:true` 和 9 条“删除凭证”，凭证编号其实是开户时的外部编号。
  - 3 个系统里数据仍在，映射仍是 ACTIVE，同时还写了 `j5.tenant.deleted` 审计。
- **中（实测）**：停用后用同一个 requestId 发恢复，返回 `completed:true, updated 9`，映射却全部仍是 SUSPENDED。

## 4. 错误处理

- 单个系统失败会记 FAILED，`completed` 为 false（`:681-696、984-988`）。
- **中（实测）**：删除只遍历已有映射（`:906-913、991`），有两种情况会漏删却报告完成：
  - 开户时某个系统在外部已建出对象、但调用超时没留映射，删除会漏掉它（实测 umami 数据仍在），却返回 `completed:true`。
  - 租户一条映射都没有时，删除同样返回 `completed:true`。
  
  这违反 J5-09“任一系统没做完就不算完成”。
- **中（读代码推断）**：9 次外部调用都在同一个数据库事务里（`:604、899`），没有经工作流逐步提交。事务一旦回滚，外部已执行的动作在本地没有记录，还会留下孤儿对象。

## 5. 敏感数据

- 审计元数据没有敏感字段。
- 低：`last_error` 原样保存适配器的报错文本（`:686、986`），上游回包可能夹带个人数据。

## 6. 规格逐条对照

- 锁定测试未被改动（`verify-tests` ok）；`@platform/oss-governance` 37/37 通过（其中 m-j5 13 条）。
- J5-01/02/03/12/15 有真实的拦截断言（`test:173-294`）。
- J5-04/06/07 只校验配置文件。J5-10 只检查配置里的布尔值，没有季度恢复演练。J5-11 本套件没有断言。J5-14 标为 in_progress，与实际相符。
- **中**：J5-09 只做了 DELETE，EXPORT 和保留期清理没有实现，却已标为 implemented。
- **中**：J5-05 的“发布满 14 天”闸门用的是写死的日期和星数（种子数据 `:416-417、440-441`），属于自报。
- 低：复查时间 `reviewedAt` 可由调用方传入（`:548`），传一个 2099 年的时间，该组件就不再出现在到期复查名单里。应由数据库用 `now()` 记录。
- 低：测试和检查点写着“真库”，实际跑的是 PGlite；9 个系统接的是 builtin 内存实现和 sandbox，不是真实系统集成。
- **中（流程，读事件日志推断）**：验收测试由实现方自写，测试与实现在同一个提交 `838aac2` 里；证据 `TR-000146` 记录时 `dirty:true`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 高 | `packages/oss-governance/src/db-governance.ts:927-936` | 删除复用开户的 requestId，会被当作删除成功 | 实测 | 待修（FIX-M-J5） |
| 高 | `db-governance.ts:621、749、927` | 已有步骤不按租户和动作过滤，跨租户串用删除凭证 | 实测 | 待修 |
| 中 | `db-governance.ts:749-761` | 停用后用同一 requestId 恢复，报告成功但实际没恢复 | 实测 | 待修 |
| 中 | `db-governance.ts:906-913、991` | 删除只遍历已有映射，漏删也报告完成 | 实测 | 待修 |
| 中 | `db-governance.ts:604、722、899` | 外部副作用放在单个长事务里，回滚后丢记录、留孤儿 | 读代码推断 | 待修（改为工作流逐步提交） |
| 中 | J5-09 | 导出与保留期清理未实现，却标为 implemented | 读代码 | 待修 |
| 中 | 种子 `:416-417、440-441` | 14 天闸门用写死的日期，属于自报 | 读代码 | 待修 |
| 中 | `.eng/test-locks/locks-m-j5-tests.json` | 验收测试由实现方自写 | 读事件日志推断 | 待修（非实现方补写或复核） |
| 低 | `db-governance.ts:548` | 复查时间可由调用方伪造 | 实测 | 建议 |
| 低 | 测试标题、检查点说明 | PGlite 写成“真库”，内存实现写成系统集成 | 读代码 | 建议改表述 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j5-tests.json`（ok）
- 包测试：`pnpm --filter @platform/oss-governance run test`（37/37）
- 复现：`cd packages/oss-governance && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-j5`（5/5 探针复现）
- 统一验收门禁：`pnpm accept`（见本次任务收尾记录）
