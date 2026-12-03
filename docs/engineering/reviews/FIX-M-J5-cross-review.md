# 交叉评审报告：FIX-M-J5 · M-J5 租户编排修复（按租户与动作核对、删除复核、逐步提交、墓碑与租约）

- 任务编号：`FIX-M-J5`
- 实现作者（actor）：`claude.fix-m-j5-residential-agent`
- 评审作者（actor）：`claude.project-thread-du7ewm-xr`
- 评审结论：`CHANGES_REQUESTED`（新发现中 2 条、低 3 条；原 2 条高危已修，原中级已修或已明确移交 FIX-M-J5-B/C）

评审范围：PR #30 合入的修复（`git diff 5a77552^1...5a77552^2 -- packages apps`）：只改了 `packages/oss-governance/src/db-governance.ts` 与 6 个测试文件，没有新迁移、没有新表。对照原报告 `docs/engineering/reviews/M-J5-cross-review.md`，在当前 `main`（`556715f`）上复核。评审方是另一个 Claude 云端会话（分支 `claude/project-thread-du7ewm-xr`，非实现分支），加一个独立的只读安全审查子代理。未改动任何实现与测试。PR #31（FIX-M-J5-B/D）、#38（FIX-M-J5-C）正在并行改同一文件，本报告以当前 `main` 为准。**未在真库验证**（PGlite）。

## 必查六维清单（J2-04）

- [x] **租户隔离**：没有新表；RLS 沿用 `0145`（强制 RLS、平台角色收回 DELETE、商户角色无权限、成功步骤由触发器禁止改写）。服务层走 `asSystem`（`app_platform`，策略 `USING(true)`），隔离靠 SQL 显式 `tenant_id`；新代码的查询逐条核对都带了。原高危两条已修（见下）。
- [x] **权限矩阵**：服务层只经平台角色；商户角色无权限，未变。
- [ ] **幂等性**：`assertRequestScope` 拒绝跨租户、跨动作复用 requestId；但同号重放已完成的删除直接返回完成、不再复核（低 N3）。
- [ ] **错误处理**：每个系统先提交 RUNNING、调外部、再新事务记结果，带 15 分钟租约与续租；**但停用这项控制能被开户绕过**（中 N1、N2）。
- [x] **敏感数据**：不涉及新的个人数据；`last_error` 原样保存适配器报错（原低级，未改，建议）。
- [x] **规格逐条对照**：J5-09 导出与保留期、J5-05 14 天闸门已移交 FIX-M-J5-B（不在本次范围）；五轮锁定测试文件头写明由非实现方编写，指纹一致。

## 原发现逐条复核

| 原发现 | 复核结果 | 依据 |
|---|---|---|
| 高：删除复用开户的 requestId | 已修 | `assertRequestScope`（`db-governance.ts:300-309`），原探针 F1 抛 `idempotency_conflict` |
| 高：已有步骤不按租户和动作过滤 | 已修 | `beginStep` 按租户、动作、请求、系统四项查（`:378-383`），入口再过 `assertRequestScope`；原探针 F3 抛 `idempotency_conflict`；大小写、首尾空格变体经 `normalizeIds`（`:312`）与 uuid 类型都被拒 |
| 中：停用后同号恢复 | 已修 | 原探针 F2 被拒 |
| 中：删除只遍历已有映射 | 已修 | 遍历全部 9 个受管系统（`:1038`），清理后用适配器 `hasAnyTenantData` 复核（`:1069`），收尾持锁复查（`:1101-1130`） |
| 中：单个长事务 | 部分修复，余项已移交 | 改为逐步提交加租约；防并发与僵尸调用在 FIX-M-J5-C |
| 中：J5-09、J5-05 | 已移交 | FIX-M-J5-B（及 #31 的 D/E） |
| 中：验收测试实现方自写 | 已修 | 五轮非实现方锁定测试 |
| 低：复查时间可伪造 | 已修 | `LEAST(..., now())`（`:678-680`） |
| 低：PGlite 写成真库 | 本次未见新表述问题 | — |

墓碑有效：删除完成后用新号开户（含大写变体）与恢复都返回 `invalid_state`，判断依据是 `provision_run` 的 DELETE 步骤，不依赖审计（`:341-355`）。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 中 | `packages/oss-governance/src/db-governance.ts:732-740、785-788` | N1：停用后用新 requestId 开户，外部被悄悄解除停用。`provisionTenantSystems` 不检查租户是否已停用；适配器 `provisionTenant` 清掉停用标记；`ON CONFLICT DO NOTHING` 让映射仍显示 SUSPENDED。实测：开户 → 停用（`auth.createSession` 返回 `forbidden`）→ 新号开户 `completed:true` → `createSession` 变为允许，映射全部仍为 SUSPENDED。风控或欠费停用可被一次开户重试绕过，账面与实际不一致 | 实测（PGlite，评审脚本未入库，步骤见下） | 待修（FIX-M-J5-F） |
| 中 | `db-governance.ts:832-834、874-885` | N2：停用不取租户锁、不检查进行中的 PROVISION/RESUME。在某系统（umami）的 `provisionTenant` 返回前执行停用，停用报告 `completed:true`，其余 8 个系统 SUSPENDED，umami 映射 ACTIVE、外部仍在用 | 实测（PGlite，注入延迟） | 待修（FIX-M-J5-F） |
| 低 | `db-governance.ts:1058-1060` | N3：同号重放已完成的删除直接返回完成，不再复核；删除后外部又冒出数据（模拟僵尸调用落地）时，重放仍报完成。换新号删除能清掉 | 实测 | 建议（FIX-M-J5-F，与 FIX-M-J5-C 租约项相关） |
| 低 | 恢复流程 | N4：部分开户失败的租户停用后恢复只处理已有映射的系统，失败的那个外部仍停用 | 实测 | 已在 FIX-M-J5-C（R6） |
| 低 | 停用流程 | N5：已删除的租户仍可执行 SUSPEND 并返回完成，只产生无意义的步骤与审计 | 实测 | 建议 |

另：`last_error` 原样保存适配器报错（`:775、794、900、1073`）、`license_class` 不经数据库复核，原低级，仍未改，建议。

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests` 对 `locks-m-j5-tests.json`、`locks-fix-m-j5-tests.json`、`locks-fix-m-j5-round2..5-tests.json` 共 6 份（均 ok，0 处不一致）
- 包测试：`pnpm --filter @platform/oss-governance exec vitest run`（9 个文件 87/87；首次冷启动有 3 个文件在 `createTestDb` 处超时，复跑两次均 87/87，未改源码与超时）
- N1 复现步骤：PGlite 上 `provisionTenantSystems(A, req1)` → `transitionTenantSystems(A, SUSPEND)` → `auth.createSession` 得 `forbidden` → `provisionTenantSystems(A, req2)` 得 `completed:true` → `auth.createSession` 成功，`tenant_system_map` 状态仍全为 SUSPENDED
- 统一验收门禁：未重跑 `pnpm accept`（只读评审）

## 结论与后续

- FIX-M-J5 重开，N1、N2、N3 由 `FIX-M-J5-F` 修（先由非实现方补锁定测试）：开户遇已停用租户拒绝（须显式 RESUME），停用取同一把租户锁并拒绝进行中的开户/恢复，重放已完成删除时也复核外部状态。
- N1 与 FIX-FRZ-06 评审的低级 L5（适配器层开户清停用）同源，修复时一并处理。
- 两条原高危已修且有实测证据；M-J5 在 FIX-M-J5-B/C/F 都通过后再回到 passed。
