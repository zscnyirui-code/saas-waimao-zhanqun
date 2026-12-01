# 开源组件选用与治理操作手册（M-J5 · J5-01 至 J5-15）

本手册对应模块规格 [J5 开源组件的选用与治理](../spec/modules/J5-开源组件的选用与治理.md)、数据库迁移 `packages/db/migrations/0145_j5_oss_tenancy.sql` 以及实现包 `@platform/oss-governance`、`@platform/adapters`。

## 1. 组件台账与高星优先选型三关（J5-01 / J5-15）
- 任何新增开源能力均通过 `PgOssGovernanceService.registerComponentDecision` 登记入 `oss_component` 平台表，记录 GitHub 星数、核查日期、最近提交时间、租户映射模型与采用/淘汰原因。
- **三道准入关卡**：
  1. **许可闸门（J5-02 / J5-03）**：`MIT / Apache-2.0 / BSD / ISC / MPL-2.0` 归为 `PERMISSIVE`；`AGPL / GPL` 归为 `CONDITIONAL`，由数据库 `oss_component_copyleft_only_as_system` 约束强制只能作为 `SYSTEM` 独立进程经网络调用，严禁作为 `LIBRARY` 嵌入；含“禁止多租户托管 / BUSL / SSPL / Commons Clause”条款归为 `FORBIDDEN`，数据库拒绝设为 `ADOPTED`。
  2. **专有目录剥离（J5-04）**：`LiteLLM` 与 `Chatwoot` 构建与部署时强制排除 `enterprise/` 目录。
  3. **真实镜像摘要锁定与 14 天冷静期（J5-05）**：`infra/selfhosted/selfhosted-stack.json` 与 `docker-compose.selfhosted.yml` 中全部 9 个 R1 自托管系统均锁定至 GHCR / Docker Hub 官方 OCI `@sha256` 真实摘要，且 `oss_component_version_aged_14_days` 强制版本发布满 14 天方可锁定。

## 2. 跨九系统租户映射、编排与级联清退（J5-08 / J5-09 / J5-11）
- 业务层仅依赖 `@platform/adapters` 的接口契约，每个适配器提供 `replaceGuide` 标明切换真实远端服务需改动的配置边界。
- 租户开户、停用、恢复、对账与删除统一由 `PgOssGovernanceService` 在 `asSystem` 身份下驱动，先写 `provision_run`（`PENDING → RUNNING → SUCCEEDED/FAILED`），成功后再推进 `ext_tenant_map` 状态并落库 `audit_log`。
- **删除完成判定（J5-09）**：删除请求逐个遍历该租户全部未删除映射（含 `RETIRED` 已退出的旧系统），调用适配器 `purgeTenantData` 并核验零残留后写入不可删改的 `DELETE` 成功凭证；任一系统失败则整体 `completed: false`，支持沿用同一请求幂等重跑补齐。

## 3. 备份纳入与季度安全复查（J5-10 / J5-13）
- 九个有状态系统均标记 `includedInUnifiedBackup: true` 纳入季度恢复演练；
- 运营台每 90 天调用 `listComponentsDueForReview` 与 `recordQuarterlyReview` 复核上游维护活跃度、许可证变更与安全通告。
