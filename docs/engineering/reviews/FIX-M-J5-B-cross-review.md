# 交叉评审报告：FIX-M-J5-B · J5-09 租户数据逐系统导出与导出/删除互斥

- 任务编号：`FIX-M-J5-B`
- 实现作者（actor）：`claude.project-thread-0zpn2c`
- 评审作者（actor）：`claude.project-thread-du7ewm-k`
- 评审结论：`APPROVED`（无高、中级发现；低级 8 条，L1–L7 登记 FU-M-J5-B-TAIL，接 API 前处理）

评审范围：实现提交 `63e2c6a`、`9709bfe`（还原被误改的锁定测试 `adapters.test.ts`，导出接口拆成 `TenantDataLifecycle`），随 PR #31（合并提交 `041f26f`）合入；合并净 diff 中锁定测试与 `perf-and-chaos/src/drills.ts` 无变化。在 `main`（`880dbf7`）上复核。评审方是另一个 Claude 云端会话（分支 `claude/project-thread-du7ewm-k`，非实现分支），加一个独立的只读安全审查子代理。未改动任何实现与测试。适配器均为 builtin/sandbox 实现，不是真实系统集成。**未在真库验证**（PGlite）。

## 必查六维清单（J2-04）

- [x] **租户隔离**：没有新表和迁移。服务层查询都显式带 `tenant_id`（`packages/oss-governance/src/db-governance.ts:382-392`、`:1365-1379`、`:1457`），`beginStep` 按租户、动作、请求、系统查（`:546-550`）。适配器按 tenantId 精确匹配或 `${tid}\0` 前缀匹配，`assertValidTenantId` 禁止 `\0`（`packages/adapters/src/guards.ts:193-198`）。锁定用例与评审探针 P1（A、B 两租户 9 个系统都有数据）实测 A 的导出不含 B 的数据，B 数据完好。
- [x] **权限矩阵**：只经 `asSystem`（`app_platform`），商户角色无入口，`authz.ts` 未改。服务层不校验发起人（低 L6），目前无调用方，接 API 时须在入口补授权。
- [x] **幂等性**：幂等键 `exp:<tenant>:<request>:<system>`（`:1388`），库约束 `UNIQUE(request_id, system)`、`UNIQUE(system, idempotency_key)`，触发器挡跨租户与跨动作复用；同号重放不再调用已成功系统，成功审计只写一次。瑕疵：同号并发抛原始库错误（低 L2）；重放取不回导出内容（低 L1）。
- [x] **错误处理**：适配器抛错（含替身缺方法的 TypeError）记 FAILED 并写 `last_error`（`:1422-1426`、`:1446-1449`）；全部成功且收尾在租户锁内复查无 DELETE 才报完成（`:1452-1469`）；删除起步在锁内拒绝租约内的 EXPORT（`:1491-1493`），保留期清理与导出互斥。
- [x] **敏感数据**：台账只存 `exportedCount/exportId/sha256`（`:1435`）；Logto 只导出 sessionId 不导出 tokenHash（`packages/adapters/src/auth-storage-edge.ts:91-94`）；LiteLLM 虚拟密钥只导出掩码（`oss-builtin-adapters.ts:118-122`）；支付先过 `assertNoCardholderData`，导出无卡号。探针 P1 确认导出无 tokenHash、signingSecret。余项见低 L7。
- [x] **规格逐条对照**：J5-09 导出部分（`docs/spec/modules/J5-开源组件的选用与治理.md:29`）满足：遍历全部 9 个受管系统，无映射的系统也执行，每系统一条记录，任一失败不算完成。108 份锁定清单 `verify-tests` 全部 ok。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `packages/oss-governance/src/db-governance.ts:1406-1417、1429-1436`；`packages/db/migrations/0145_j5_oss_tenancy.sql:100-101` | L1：导出内容只在首次返回值里，不落导出文件；同号重放 `records` 为 null；`external_ref` 不指向任何文件，与 0145 注释不符。调用方拿到结果前崩溃则数据取不回而审计记为已导出 | 实测（探针 P2） | 登记 FU-M-J5-B-TAIL（接调用方前必须补导出文件或对象存储） |
| 低 | `db-governance.ts:553-574、1430-1437` | L2：同号并发导出第二个调用沿用租约内 RUNNING 步骤并报完成，第一个写结果时撞触发器抛原始库错误 | 实测（探针 P3） | 登记 FU-M-J5-B-TAIL |
| 低 | `db-governance.ts:1452-1470` | L3：导出未完成（期间删除已完成）时仍返回 8 个系统的真实 `records` | 实测（探针 P4） | 登记 FU-M-J5-B-TAIL |
| 低 | `db-governance.ts:1362-1379` | L4：导出不与进行中的开户/恢复互斥，可得到混合快照 | 实测（探针 P5） | 登记 FU-M-J5-B-TAIL |
| 低 | `db-governance.ts:1382-1399、382-392` | L5：起步一次置 9 个步骤 RUNNING，租约不续；真实系统总耗时超 15 分钟时删除不再被挡，导出到收尾才报失败（失败关闭，但大租户可能永远完不成） | 读代码推断 | 登记 FU-M-J5-B-TAIL |
| 低 | `db-governance.ts:1356-1359、1459-1466` | L6：服务层无发起人授权，`requestedBy` 不核对是否属本租户，审计不记 requestedBy | 读代码推断 | 登记 FU-M-J5-B-TAIL（接 API 时补） |
| 低 | `db-governance.ts:1435、1447`；`0145_j5_oss_tenancy.sql:186` | L7：导出 sha256 在租户删除后永久保留，低熵内容可被暴力还原；`last_error` 原样保存适配器报错 | 读代码推断 | 登记 FU-M-J5-B-TAIL |
| 低 | `.eng/evidence/TR-000204.log`（0 字节）；`.eng/events.jsonl` seq 3647 | L8：`passed` 依据的 TR-000204 是 `test record` 登记、日志为空，引用的编号在 main 上属于别的任务；锁定测试与实现同一提交入库，“非实现方编写”无法从 git 核实。本评审已独立重跑全部通过（见下） | 实测（核对证据与事件日志） | 本评审 test run 补有日志的证据 |

## 核验命令记录

- 测试文件指纹核验：对 `.eng/test-locks/` 全部 108 份清单逐个 `node tools/eng/collab.mjs verify-tests`，全部 `ok:true`（含 `locks-fix-m-j5-b-export-tests.json`、`locks-fix-m-j5-b-export-race-tests.json`、`locks-adapters-tests.json`）。
- `pnpm --filter @platform/adapters --filter @platform/oss-governance --filter @platform/perf-and-chaos run test`：452/452、138/138、14/14；本任务用例 159 条全过；tenancy 40、orchestration 51、launch-readiness 60 全过；`tsc --noEmit` 干净。
- 评审探针未入库（会话草稿区），P1–P6 复现见上表。
- 统一验收门禁：`pnpm accept`、`--real`、`drill-stack` 未跑（云端无 PostgreSQL 与 Docker）。**未在真库验证**。
