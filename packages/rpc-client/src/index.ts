// @platform/rpc-client 统一导出入口（实现待 TDD 锁定测试后补齐）。

import type {
  AdminRpcClientConfig,
  DomainProceduresMountDeps,
  OpsRpcClientConfig,
  TypedAdminRpcClient,
  TypedOpsRpcClient,
} from './types.ts'

export * from './types.ts'

export function mountExtendedDomainProcedures(_deps: DomainProceduresMountDeps): {
  readonly mountedAdminProcedures: readonly string[]
  readonly mountedOpsProcedures: readonly string[]
} {
  throw new Error('not_implemented: mountExtendedDomainProcedures')
}

export function createAdminRpcClient(_config: AdminRpcClientConfig): TypedAdminRpcClient {
  throw new Error('not_implemented: createAdminRpcClient')
}

export function createOpsRpcClient(_config: OpsRpcClientConfig): TypedOpsRpcClient {
  throw new Error('not_implemented: createOpsRpcClient')
}
