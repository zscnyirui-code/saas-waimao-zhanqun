# 独立交叉评审报告：FU-M-J5-B-TAIL

- **评审任务 ID**：`XR-FU-M-J5-B-TAIL`
- **被评审任务**：`FU-M-J5-B-TAIL`（多租户治理导出收尾加固 L1–L7：对象存储产物外置、并发互斥、失败清零、逐步骤租约、权限校验与敏感信息脱敏）
- **评审日期**：2026-12-14
- **评审结论**：`APPROVED`（未发现高/中级缺陷，记录 3 项非阻塞低级观察，无需登记修复分片）
- **核心核查文件**：
  - `packages/oss-governance/src/db-governance.ts`
  - `packages/oss-governance/tests/fu-m-j5-b-tail.test.ts`

## 1. 租户隔离
- L6 `checkExportAuth` 严格校验 `requestedBy` 非空且 `actorTenantId === tenantId`，同时支持外部 `authorizeExport` 策略钩子；跨租户导出请求被直接拒绝。
- 导出产物路径通过 `artifactPathOf` 按租户作用域隔离，并在租户删除流程中调用 `purgeTenantExportArtifacts` 清理全部导出产物，避免残留数据被误读。
- 双向生命周期锁 `lockTenantLifecycle` 按单租户粒度加锁，避免不同租户间互相阻塞。
- **结论**：通过。

## 2. 权限矩阵
- `checkExportAuth` 要求调用方显式提供非空白 `requestedBy` 身份并校验归属租户，且 `j5.tenant.exported` 审计事件元数据完整记录 `requestedBy`，满足操作可追溯性要求。
- 读取导出产物通过 `getTenantExportArtifact` 核验完整性 `sha256`，防止产物被篡改后回放。
- **结论**：通过。

## 3. 幂等性
- L2 针对同一请求的并发导出冲突抛出 `AppError('conflict', ..., { busy: true })`，避免重复并发写入互相覆盖。
- L4 在 `lockTenantLifecycle` 下实现 `EXPORT` 与 `PROVISION`/`RESUME` 的双向互斥，确保租户供给/恢复与数据导出不会交错产生半成品状态。
- L5 在多系统分步导出期间按步骤刷新租约 `started_at`，避免长耗时导出中途租约过期被误抢占，同时在异常退出后允许安全接管。
- **结论**：通过。

## 4. 错误处理
- L3 明确守卫：当导出结果 `completed === false` 时，将全部系统分片的 `records` 归零为 `null`，防止不完整导出产物被下游误当成完整备份消费。
- L7 `sanitizeLastError` 对 `last_error` 执行严格清洗：剥离 URL 凭据、Bearer/Basic 鉴权头、JWT、API Key、邮箱地址与控制字符，并截断至 `<= 240` 字符，既保留排障上下文又避免异常堆栈失控膨胀。
- **结论**：通过。

## 5. 敏感数据
- L1 将导出数据外置到对象存储产物（`writeExportArtifact`），确保 `provision_run.result` 数据库 JSON 列不再内联保存原始 `records`，降低数据库备份与日志泄露面。
- L7 使用 HMAC-SHA256 `saltedDigest` 生成带盐摘要，并在租户注销时清理导出产物（`purgeTenantExportArtifacts`），符合数据最小化与可删除原则。
- **结论**：通过。

## 6. 规格逐条对照
- 对照 `FU-M-J5-B-TAIL` 的 L1–L7 收尾项：
  - **L1（产物外置与校验）**：`artifactPathOf`、`writeExportArtifact`、`getTenantExportArtifact`（含 `sha256` 校验）且 `provision_run.result` 不含 `records`——已覆盖。
  - **L2（同请求并发冲突）**：抛出 `AppError('conflict', ..., { busy: true })`——已覆盖。
  - **L3（未完成清零）**：`completed: false` 时 `records` 全置 `null`——已覆盖。
  - **L4（双向生命周期互斥）**：`EXPORT` ↔ `PROVISION`/`RESUME` 在 `lockTenantLifecycle` 下互斥——已覆盖。
  - **L5（分步租约刷新）**：逐系统刷新 `started_at` 租约——已覆盖。
  - **L6（导出鉴权与审计）**：`checkExportAuth` + `j5.tenant.exported` 记录 `requestedBy`——已覆盖。
  - **L7（摘要、清理与错误脱敏）**：HMAC-SHA256 `saltedDigest`、`purgeTenantExportArtifacts`、`sanitizeLastError`（`<= 240` 字符）——已覆盖。
- **结论**：通过。

## 遗留低级观察（非阻塞）
1. `fallbackExportArtifacts` 针对已停用租户导出场景使用进程内 `Map` 兜底，多实例水平扩容下跨节点读取需确保仍走共享对象存储。
2. 未显式传入 `exportSalt` 时默认使用单实例 `randomBytes(32)`，若需跨进程比对摘要，生产部署需通过环境变量注入统一盐值。
3. 现有单测 `packages/oss-governance/tests/fu-m-j5-b-tail.test.ts` 基于 PGlite 与内置适配器运行，建议在上线前于真实 PostgreSQL 与对象存储环境中补跑一次端到端烟测。
