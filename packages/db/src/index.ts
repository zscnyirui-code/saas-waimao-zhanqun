// @platform/db 的主入口：业务代码只用带角色与租户上下文的入口。
// 裸驱动不从这里导出——迁移脚本和测试夹具从包内部直接引用 ./driver.ts。
export { type CreateDbOptions, type Db, DB_ROLES, type DbRole, type PlatformCtx, type PublicCtx, type TenantCtx, type Tx } from './client.ts'
export { type ConnectOptions, connectFromEnv, DB_ENTRIES, type DbEntry } from './connect.ts'
export {
  CommitOutcomeUnknownError,
  ConnectionStateError,
  type Queryable,
  type QueryResult,
  TransactionAbortedError,
  TransactionClosedError,
  TransactionControlError,
} from './driver.ts'
export type { MigrateResult, MigrationFile, MigrationStatus } from './migrations.ts'
