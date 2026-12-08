# 环境拓扑、真库功能开关与金丝雀发布指南（M-J4）

本指南对应规格 [J4 环境与发布](../spec/modules/J4-环境与发布.md)、四套环境定义清单 [environments.json](../../infra/environments/environments.json)、数据库迁移 `0920_i1_ops_console.sql`（`feature_flag` / `feature_flag_tenant` / `feature_enabled`）以及实现服务 `@platform/migration-auditor`（`createEnvAndReleaseGovernanceService`）。

## 1. 四套环境拓扑与边界

1. **`local`（本地）**：进程内 builtin + 确定性 sandbox 适配器，只用合成数据。
2. **`preview`（合并请求预览）**：设计目标是随每个 PR 自动派生独立数据库 schema/库名与预览子域，关闭 PR 后按 TTL 自动销毁回收；**当前仅为内存模拟、未在真实环境验证**，真实预览环境依赖 Cloudflare、云主机与域名，受 B-006 阻塞。
3. **`staging`（预发）**：与生产架构同构，严禁使用真实商户/买家个人数据（强制 `SYNTHETIC_ONLY`），严禁挂载本地沙盒假适配器。
4. **`production`（生产）**：真实租户强隔离，严禁任何 sandbox 适配器或调试后门开启。

## 2. 主干开发与真库功能开关（Feature Flags）

- 所有未拿到外部渠道审批或灰度验证中的能力（如直连支付、新社媒平台）一律挂在 PostgreSQL `feature_flag` 表下以 `enabled = false` 随 `main` 主干安全合入与每日发布。
- 支持四级精细控制：全局总开关（`enabled`）、限定行业包（`industries`）、稳定哈希分桶比例（`rollout_percent` 经 `feature_flag_bucket` 固定 0–99 桶号）以及单租户强制白名单/黑名单覆盖（`feature_flag_tenant`），应用统一通过数据库 `feature_enabled(key)` 判定。

## 3. 数据库三步变更与金丝雀自动回滚

- **三步变更**：严格执行 `EXPAND`（新增可空列/新表）→ `MIGRATE_DUAL_WRITE`（后台回填并双写）→ `CONTRACT`（流量切完后再删旧结构），每一步均配备独立回退动作，禁止单步破坏性 `DROP COLUMN` 或长锁表操作。
- **金丝雀发布与回滚演练**：生产发布按 `5% -> 25% -> 100%` 阶梯放量；任一阶段若错误率 `> 1%`（`100 bps`）或接口 P95 `> 500ms`，设计目标是立即触发瞬时回滚至上一稳定版本并将演练/回滚凭证写入 `audit_log`；**当前为内存模拟、未在真实环境验证**，真实金丝雀放量需先有云主机与域名（B-006）。

## 4. 启动守卫失败与健康检查（FIX-M-J4-BOOT-B）

- 三个应用（admin、www、ops）的 `instrumentation.ts` 只调用各自 `boot-guard.ts` 的 `runBootGuard`：先查生产构建是否漏设 `APP_PROFILE`（任何运行时都查），再在 Node 运行时按环境矩阵校验 `ADAPTER_MODE`（先 trim 再判；矩阵配置被篡改时报 `precondition_failed`）。
- 守卫失败时，进程先把原因写到标准错误（不含环境变量值），再以**退出码 1** 结束，并仍抛出错误；编排方应把非零退出视为启动失败，不得重试放行。
- 部署健康检查必须以 `/api/health` 的 HTTP 结果判定，不能只看进程是否存在或静态资源能否访问：Next 在启动钩子失败时进程与静态文件的表现并不可靠，只有健康接口返回 200 才说明守卫通过、服务可用。
