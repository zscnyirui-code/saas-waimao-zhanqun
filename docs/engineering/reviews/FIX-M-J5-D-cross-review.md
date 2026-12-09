# 交叉评审报告：FIX-M-J5-D · J5-09 保留期到期清理；J5-05 发布时间来源与锁定时间

- 任务编号：`FIX-M-J5-D`
- 实现作者（actor）：`claude.project-thread-0zpn2c`
- 评审作者（actor）：`claude.project-thread-du7ewm-k`
- 评审结论：`CHANGES_REQUESTED`（中 1 条为范围问题：J5-05 两项未交付却随任务标了通过；J5-09 清理本身合格；低 8 条登记 FU-M-J5-D-TAIL）

评审范围：实现提交 `ae6c358`（CP-000255，含 4 个新锁定测试与 2 份清单）及前置 `9709bfe`（FIX-M-J5-B 拆出 `TenantDataLifecycle`），随 PR #31（合并提交 `041f26f`）合入。在 `main`（`880dbf7`）上复核。评审方是另一个 Claude 云端会话（分支 `claude/project-thread-du7ewm-k`，非实现分支），加一个独立的只读安全审查子代理。未改动任何实现与测试。适配器均为 builtin/sandbox 内存实现，不是真实系统集成。**未在真库验证**（PGlite）。

## 必查六维清单（J2-04）

- [x] **租户隔离**：没有新表和新迁移，`provision_run` 的 PURGE 动作沿用 `0145` 的强制 RLS 与触发器。服务层查询都显式带 `tenant_id`（`packages/oss-governance/src/db-governance.ts:1617-1663`、`:1689-1724`），起步经 `assertRequestScope` 核对请求归属。四个有保留期的适配器都先按租户过滤再删（`packages/adapters/src/oss-builtin-adapters.ts:72-83`、`:474-496`、`:746-758`、`:879-890`）。锁定契约测试“清理 A 不动 B”在 18 个适配器上通过，评审复现亦确认。
- [x] **权限矩阵**：只经 `asSystem`（`app_platform`）调用，商户角色无权写 `provision_run`；目前无 API 入口与调度调用方（低 L8）。
- [ ] **幂等性**：幂等键 `pur:<tenant>:<request>:<system>`（`:1646`）；同号重放已成功系统返回首次记录、不再调适配器；失败系统按新的数据库时间重算截止；审计每请求一次。缺口：同号并发第二个调用抛原始数据库错误而非 AppError（低 L3，实测）。
- [x] **错误处理**：适配器抛错记 FAILED、`completed:false`、不写审计（`:1682-1701`）；截止非法或晚于适配器时钟拒绝（`packages/adapters/src/guards.ts:329-334`）；已发起删除或导出在租约内时拒绝清理（`:1620-1626`），收尾持锁复查删除。例外：保留期策略表未登记的系统被静默跳过（低 L6）。
- [x] **敏感数据**：台账只存条数、截止时间、凭证编号，审计只存条数；chatwoot 墓碑只存“幂等键→编号”；`last_error` 原样保存适配器报错（与 FIX-M-J5-B 同一遗留）。测试数据为合成数据。
- [ ] **规格逐条对照**：J5-09“保留期限到期逐个系统执行并留记录、任一未完成不算完成”已实现，期限与共用规范 §5.5 一致（统计明细 13 个月、模型调用记录 13 个月、聊天记录 90 天）。但本任务验收栏的 J5-05 两项未实现（中 M1）。108 份锁定清单 SHA-256 全部一致，实现提交未改此前已锁定的测试（与父提交 153 个锁定路径交集为空）。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 中 | `packages/oss-governance/src/db-governance.ts:695-699、766、791-792、820-822`；`packages/oss-governance/src/audit.ts:64`；`infra/selfhosted/selfhosted-stack.json` 的 `releaseAgeDays` | M1：任务标题与验收要求“发布时间带可核对的上游来源，锁定时间取数据库 now()”，main 上未实现：闸门仍比较调用方传入的 `pinnedAt`/`versionReleasedAt`，任一缺省即跳过（失败开放），`pinned_at` 写调用方值，种子写死日期，审计用自报 `releaseAgeDays`。备注称已拆到 FIX-M-J5-E（进行中），但本任务验收文字未收窄就标了通过 | 读代码推断 | 待修：FIX-M-J5-D 重开并阻塞于 FIX-M-J5-E；或由实现方把验收收窄为 J5-09 后重新提交评审 |
| 低 | `db-governance.ts:1483-1493` | L1：删除起步不拒绝进行中的 PURGE；清理继续对已删租户调用其余适配器，台账语义混乱（不会让数据复活） | 实测（PGlite） | 登记 FU-M-J5-D-TAIL |
| 低 | `db-governance.ts:395-405、1377、1456-1458` | L2：PURGE 超租约后导出可起步，导出收尾只复查 DELETE 不复查 PURGE，可能报告完成一个被削薄的快照 | 读代码推断 | 登记 FU-M-J5-D-TAIL |
| 低 | `db-governance.ts:553-574、1641-1649、1689-1696` | L3：同号并发清理第二个调用撞触发器，抛原始 `P0001` 而非 AppError；数据无损 | 实测（PGlite） | 登记 FU-M-J5-D-TAIL |
| 低 | `db-governance.ts:1656-1659`；`packages/db/src/connect.ts:50` | L4：`now() - make_interval(...)` 按会话 TimeZone 做日历运算，非 UTC 时跨夏令时截止偏差最多 1 小时 | 实测（PGlite） | 登记 FU-M-J5-D-TAIL |
| 低 | `packages/adapters/src/oss-builtin-adapters.ts:490、518-540、545` | L5：chatwoot 会话被清理后，同幂等键再开会话返回已不存在的编号，后续写消息 `not_found` | 实测（适配器层） | 登记 FU-M-J5-D-TAIL |
| 低 | `db-governance.ts:83、1636-1639` | L6：`J5_RETENTION_POLICY[dbKey] ?? null`，新系统漏登记会被静默跳过并算完成（合规上失败开放） | 读代码推断 | 登记 FU-M-J5-D-TAIL |
| 低 | `packages/adapters/src/types.ts:55`；`oss-builtin-adapters.ts:746-758、806` | L7：接口注释“purgedCount 为 0 当且仅当导出不变”umami 不满足；清理后同访客再访问 UV 重复计数 | 实测（适配器层） | 登记 FU-M-J5-D-TAIL |
| 低 | `db-governance.ts:1612` | L8：仓库内无调度调用 `purgeExpiredTenantSystems`，保留期清理实际不会执行；调度器须每次用新 requestId | 读代码推断（grep） | 登记 FU-M-J5-D-TAIL |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests` 逐份跑 `.eng/test-locks/*.json`：108 份全部 `ok:true`（含 `locks-fix-m-j5-d-retention-tests.json`、`locks-fix-m-j5-d-retention-review-tests.json`）。
- 本任务锁定测试：oss-governance `tests/fix-m-j5-d-retention*.test.ts` 17 条通过；adapters 对应两个文件 159 条通过。
- 相关包全量：oss-governance 138、adapters 452、perf-and-chaos 14、tenancy 40，全部通过；adapters、oss-governance、apps/renderer `tsc --noEmit` 无错。
- 评审复现脚本未入库（会话草稿区），覆盖 L1、L3、L4、L5、L7 与跨租户、截止边界。
- 统一验收门禁：`pnpm accept`、`--real`、`drill-stack` 未跑（云端无真实 PostgreSQL）。**未在真库验证**。
