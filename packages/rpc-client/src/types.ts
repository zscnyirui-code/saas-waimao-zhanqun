// 全域后台与运营台过程扩展注册表（补齐 A/B/C/D/E/F/G/H/I 全业务域 RPC 过程）+ 供 FRZ-09 前端零样板直接调用的类型安全 Admin/Ops RPC 客户端契约。

import type { PlatformApiServer } from '@platform/api-server'
import type { ErrorCode } from '@platform/core'
import type { VisualEditorEngine } from '@platform/editor-engine'
import type { PlatformMarketingFunnelService } from '@platform/marketing-funnel'
import type { PlatformBackendRuntime } from '@platform/orchestration'
import type { PlatformScheduler } from '@platform/scheduler'
import type { WebhooksAndChannelsHub } from '@platform/webhooks-and-channels'

export interface DomainProceduresMountDeps {
  readonly apiServer: PlatformApiServer
  readonly runtime: PlatformBackendRuntime
  readonly editor: VisualEditorEngine
  readonly marketingFunnel: PlatformMarketingFunnelService
  readonly scheduler: PlatformScheduler
  readonly webhooksHub: WebhooksAndChannelsHub
}

export interface RpcCallOptions {
  readonly idempotencyKey?: string
  readonly acceptLanguage?: 'zh-CN' | 'en'
}

export interface OpsRpcCallOptions {
  readonly ticketId: string
  readonly reason: string
  readonly acceptLanguage?: 'zh-CN' | 'en'
}

export class RpcClientError extends Error {
  readonly httpStatus: number
  readonly code: ErrorCode | 'network_error'

  constructor(code: ErrorCode | 'network_error', message: string, httpStatus: number) {
    super(message)
    this.name = 'RpcClientError'
    this.code = code
    this.httpStatus = httpStatus
  }
}

export interface AdminRpcClientConfig {
  readonly baseUrl: string
  readonly getBearerToken: () => string | null | Promise<string | null>
  readonly fetchImpl?: (input: Request) => Promise<Response>
  readonly defaultLocale?: 'zh-CN' | 'en'
}

export interface OpsRpcClientConfig {
  readonly baseUrl: string
  readonly getBearerToken: () => string | null | Promise<string | null>
  readonly fetchImpl?: (input: Request) => Promise<Response>
  readonly defaultLocale?: 'zh-CN' | 'en'
}

export interface TypedAdminRpcClient {
  call<TOutput = unknown>(procedureName: string, input?: Record<string, unknown>, opts?: RpcCallOptions): Promise<TOutput>
}

export interface TypedOpsRpcClient {
  call<TOutput = unknown>(procedureName: string, input: Record<string, unknown>, opts: OpsRpcCallOptions): Promise<TOutput>
}
