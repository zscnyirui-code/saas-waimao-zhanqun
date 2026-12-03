# 交叉评审报告：M-J4 · 环境与发布（四套环境、预览隔离、功能开关、三步变更、金丝雀回滚）

- 任务编号：`M-J4`
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`claude`
- 评审结论：`CHANGES_REQUESTED`（中 7 条，含 1 条流程问题；低 2 条；M-J4 重开，修复任务 `FIX-M-J4`）

**评审范围**：`packages/migration-auditor/src/env-and-release.ts`、锁定测试 `packages/migration-auditor/tests/m-j4-env-and-release.test.ts`（`locks-m-j4-tests.json`）、`docs/ENV-AND-RELEASE-GUIDE.md`，以及 `feature_flag*` 表。这些表来自 I1 的 `0920_i1_ops_console.sql`，M-J4 没有新增迁移。

**评审方式**：Claude 主会话加一个独立的只读安全审查子代理，没有改动实现或测试。

**复现探针**：[m-j4/repro.test.ts](m-j4/repro.test.ts)，共 7 条，跑在 PGlite 上。运行方式：`cd packages/migration-auditor && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-j4`。**未在真库验证。**

## 1. 租户隔离

- `feature_flag_tenant`：
  - `tenant_id` 非空，强制 RLS（`0920:384`），有 `UNIQUE(tenant_id,id)`。
  - 应用角色只有 SELECT。
  - 实测：租户 A 对该表做 UPDATE 或 INSERT（给自己开开关）都报 permission denied。
- `feature_flag` 是平台表，商户只能读（`0920:368`）。
- `feature_enabled()` 不是 SECURITY DEFINER，按调用者权限执行；实测租户 A 传别的租户号得到 false。
- 跨租户用例在锁定测试 `:260-265`。
- 本维度没有发现问题。

## 2. 权限矩阵

- 低：服务层 `upsertFeatureFlag`、`startCanaryRelease`（`env-and-release.ts:220、324`）不校验员工角色，任何 staff 都能改开关、发起生产金丝雀。是否成立取决于上层路由守卫。

## 3. 幂等性

- 同一个 PR 重复 provision 是幂等的（`:181-191`）。
- 低：同一 `releaseId` 再调 `startCanaryRelease`，会静默覆盖已回滚的记录（`:336`）。

## 4. 错误处理

- **中（实测 P1）**：金丝雀已 ROLLED_BACK 后仍能继续推进（`:357-424`）。回滚后再送正常指标，会一路走到 PROMOTED 100%，此时生效的还是旧版本，同时写入 `canary_promoted` 审计。应只允许 CANARY_RUNNING 状态评估，终态抛 `precondition_failed`。
- **中（实测 P2）**：遥测缺失、NaN 或负数时不回滚，反而放量（`:363`），因为 `NaN > 阈值` 恒为假：
  - `{NaN, undefined}` 放到 25%；
  - `{-1,-1}` 直接 PROMOTED。
  
  指标必须是非负有限数，否则按超阈值回滚或拒绝评估。
- **中（实测 P5）**：启动守卫完全靠调用方自报（`:148-175`），全仓也没有任何地方调用它。它不读环境变量和适配器配置，字段缺省时 `{envKey:'production'}` 直接放行，所以“生产误用沙盒”实际拦不住。应在各 app 启动入口调用；envKey 与沙盒状态从进程环境和适配器注册表推导；缺字段一律拒绝。

## 5. 敏感数据

- 没有发现密钥或个人数据泄露；审计 metadata 里只有版本号和指标。

## 6. 规格逐条对照

- 锁定测试未被改动：`verify-tests` 结果 ok。`@platform/migration-auditor` 24/24 通过，其中 M-J4 8 条。
- **中（实测 P4）**：三步变更校验只是关键字正则加调用方自报字段（`:300-315`）。以下写法全部判为合法：
  - `DROP legacy_sku`、`RENAME legacy TO modern`（省略 COLUMN 关键字）；
  - `DROP/**/COLUMN`；
  - TRUNCATE、改列类型、`SET NOT NULL`、`DROP SCHEMA public CASCADE`；
  - 在 MIGRATE 阶段直接 `DROP TABLE`。
  
  另外，`dualWriteFlagKey` 不核对开关是否存在，`backupVerified` 由调用方自报，`rollbackSql='SELECT 1'` 也能通过。
- **中**：预览环境和金丝雀都只是进程内 Map，没有建 schema、没有部署适配器、没接 CI（`:130、177-218、324-424`）：
  - `databaseSchema`、`previewUrl` 只是拼出来的字符串，TTL 也没有执行。
  - 规格要求“预览环境随合并请求自动建”“生产发布能回滚，并且演练过一次”，现在的演练只是一条单元测试。
  - 任务备注只承认预览受 B-006 阻塞，没说金丝雀同样只是内存模拟。
  - `docs/ENV-AND-RELEASE-GUIDE.md` §1、§3 写的“自动派生、按 TTL 自动销毁、立即触发瞬时回滚”都没有实现。
- **中**：真库表述不实。
  - 测试把 `engine:'pglite'` 写死（`tests:26`），设了 `TEST_DB=real` 也不会切到真库。
  - 变更日志却写“8 项真库用例”“真库 feature_flag”，用例名也写“真库 audit_log”（`tests:212、416`）。
  - 证据 `TR-000150` 记录的是 dirty=true。
- **中（流程，读事件日志推断）**：同一个 gemini 会话先认领任务，十分钟后生成测试锁，随后记录测试。测试与实现出自同一实现方，不符合 J2-03“验收测试由不负责实现的 Agent 写”。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 中 | `packages/migration-auditor/src/env-and-release.ts:357-424` | 已回滚的金丝雀还能推进到 PROMOTED | 实测 P1 | 待修（FIX-M-J4） |
| 中 | `env-and-release.ts:363` | 遥测缺失、NaN、负数时放量而不回滚 | 实测 P2 | 待修 |
| 中 | `env-and-release.ts:300-315` | 三步变更校验可被省略关键字、注释、TRUNCATE 等绕过；开关与备份靠自报 | 实测 P4 | 待修 |
| 中 | `env-and-release.ts:148-175` | 启动守卫靠自报、无人调用、缺字段时放行 | 实测 P5 + 全仓检索 | 待修 |
| 中 | `env-and-release.ts:130、177-218、324-424`、`docs/ENV-AND-RELEASE-GUIDE.md` | 预览与金丝雀只是内存模拟，文档写成已实现 | 读代码 | 待修（如实标注或拆阻塞子任务） |
| 中 | `tests/m-j4-env-and-release.test.ts:26、212、416`、`DEVELOPMENT.html` | PGlite 写成“真库” | 读代码 | 待修（改表述，按 TEST_DB 选引擎） |
| 中 | `.eng/test-locks/locks-m-j4-tests.json` | 验收测试由实现方自写 | 读事件日志推断 | 待修（非实现方补写或复核） |
| 低 | `env-and-release.ts:220、324` | 服务层不校验员工角色 | 读代码 | 建议 |
| 低 | `env-and-release.ts:336` | 同 releaseId 重复启动覆盖旧记录 | 实测 P3 | 建议 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j4-tests.json`（ok）
- 包测试：`pnpm --filter @platform/migration-auditor run test`（24/24）
- 复现：`cd packages/migration-auditor && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-j4`（7/7 探针复现）
- 统一验收门禁：`pnpm accept`（见本次任务收尾记录）
