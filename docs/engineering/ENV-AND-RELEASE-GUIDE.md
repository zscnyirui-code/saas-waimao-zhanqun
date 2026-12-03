# 环境拓扑、真库功能开关与金丝雀发布指南（M-J4）

本指南对应规格 [J4 环境与发布](../spec/modules/J4-环境与发布.md)、四套环境定义清单 [environments.json](../../infra/environments/environments.json)、数据库迁移 `0920_i1_ops_console.sql`（`feature_flag` / `feature_flag_tenant` / `feature_enabled`）以及实现服务 `@platform/migration-auditor`（`createEnvAndReleaseGovernanceService`）。

## 1. 四套环境拓扑与边界

1. **`local`（本地）**：进程内 builtin + 确定性 sandbox 适配器，只用合成数据。
2. **`preview`（合并请求预览）**：随每个 PR 自动派生独立数据库 schema/库名与预览子域，关闭 PR 后按 TTL 自动销毁回收。
3. **`staging`（预发）**：与生产架构同构，严禁使用真实商户/买家个人数据（强制 `SYNTHETIC_ONLY`），严禁挂载本地沙盒假适配器。
4. **`production`（生产）**：真实租户强隔离，严禁任何 sandbox 适配器或调试后门开启。

## 2. 主干开发与真库功能开关（Feature Flags）

- 所有未拿到外部渠道审批或灰度验证中的能力（如直连支付、新社媒平台）一律挂在 PostgreSQL `feature_flag` 表下以 `enabled = false` 随 `main` 主干安全合入与每日发布。
- 支持四级精细控制：全局总开关（`enabled`）、限定行业包（`industries`）、稳定哈希分桶比例（`rollout_percent` 经 `feature_flag_bucket` 固定 0–99 桶号）以及单租户强制白名单/黑名单覆盖（`feature_flag_tenant`），应用统一通过数据库 `feature_enabled(key)` 判定。

## 3. 数据库三步变更与金丝雀自动回滚

- **三步变更**：严格执行 `EXPAND`（新增可空列/新表）→ `MIGRATE_DUAL_WRITE`（后台回填并双写）→ `CONTRACT`（流量切完后再删旧结构），每一步均配备独立回退动作，禁止单步破坏性 `DROP COLUMN` 或长锁表操作。
- **金丝雀发布与回滚演练**：生产发布按 `5% -> 25% -> 100%` 阶梯放量；任一阶段若错误率 `> 1%`（`100 bps`）或接口 P95 `> 500ms`，立即触发瞬时回滚至上一稳定版本并将演练/回滚凭证写入 `audit_log`。

## 4. 实现现状（FIX-M-J4，2026-12-03 如实标注）

上面三节是规格目标。下面是代码实际做到的程度，以此为准：

- **预览环境**：`provisionPullRequestPreview` 只在进程内 Map 里记一条记录，`databaseSchema`、`previewUrl` 是拼出来的字符串，不建 schema、不部署、不接 CI，TTL 不执行。受 `B-006`（Cloudflare 与云主机凭据）阻塞。
- **金丝雀与回滚演练**：`startCanaryRelease`、`evaluateCanaryStage` 也是进程内状态机，没有接真实流量切换；“演练”目前只是单元测试。已修：终态（`ROLLED_BACK`、`PROMOTED`）拒绝再评估，同一 `releaseId` 进行中不能覆盖，指标缺失、NaN、负数一律按超阈值回滚。
- **三步变更**：`EXPAND` 阶段改用 SQL 词法器判定破坏性语句（含省略 `COLUMN`、注释穿插、`TRUNCATE`、改类型、`SET NOT NULL`、`DROP SCHEMA` 等）；`validateThreeStepDbChangePlanWithDb` 查库核对双写开关是否存在。`backupVerified` 仍由调用方声明，`rollbackSql` 只校验非空。
- **启动守卫**：`assertBootEnvironmentFromConfig` 读 `environments.json`，档位只认 `APP_PROFILE`，`staging`、`production` 必须 `ADAPTER_MODE=live`，否则失败关闭。已接入 `@platform/local-server`，以及商户后台、官网、运营台的 Next.js 启动钩子 `src/instrumentation.ts`（FU-M-J4-BOOT）。不合格时进程仍会监听端口，但所有请求返回 500，部署须以 HTTP 健康检查判定是否起来。设了 `ADAPTER_MODE=live` 只代表过了闸门，目前还没有代码按它切换真实适配器。
- **功能开关**：`feature_flag*` 表与 `feature_enabled()` 是真实 SQL，但测试跑在 PGlite 上，**未在真实 PostgreSQL 上验证**。
