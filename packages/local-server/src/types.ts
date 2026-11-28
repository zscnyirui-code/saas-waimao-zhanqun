// 全平台零端口 Web Fetch 多主机联调集群契约（无需监听 TCP 端口即可在沙盒内执行 Admin/Ops/WWW/Storefront/Webhooks/Scheduler 全链路 HTTP Request->Response 闭环）。

import type { PlatformApiServer, SessionResolverResult } from '@platform/api-server'
import type { StaffRole } from '@platform/core'
import type { VisualEditorEngine } from '@platform/editor-engine'
import type { PlatformMarketingFunnelService } from '@platform/marketing-funnel'
import type { PlatformBackendRuntime } from '@platform/orchestration'
import type { StaticSiteRenderer } from '@platform/renderer'
import type { PlatformScheduler } from '@platform/scheduler'
import type { StorefrontWorkerApp } from '@platform/storefront-worker'
import type { WebhooksAndChannelsHub } from '@platform/webhooks-and-channels'

export interface OpsBearerPrincipal {
  readonly staffId: string
  readonly staffRole: StaffRole
}

export interface LocalClusterHostConfig {
  readonly adminHost?: string
  readonly opsHost?: string
  readonly wwwHost?: string
  readonly webhookHost?: string
}

export interface LocalPlatformClusterDeps {
  readonly runtime?: PlatformBackendRuntime
  readonly hosts?: LocalClusterHostConfig
  readonly now?: () => Date
}

export interface LocalPlatformCluster {
  readonly runtime: PlatformBackendRuntime
  readonly apiServer: PlatformApiServer
  readonly editor: VisualEditorEngine
  readonly marketingFunnel: PlatformMarketingFunnelService
  readonly renderer: StaticSiteRenderer
  readonly storefrontWorker: StorefrontWorkerApp
  readonly webhooksHub: WebhooksAndChannelsHub
  readonly scheduler: PlatformScheduler

  /** 注册本地测试/联调用的商户后台 Bearer 会话与平台运营台员工会话 */
  registerAdminBearerToken(token: string, session: SessionResolverResult): void
  registerOpsBearerToken(token: string, session: OpsBearerPrincipal): void
  trackTenantForScheduler(tenantId: string): void

  /** 统一 Web Fetch 多主机入口（按 URL Host 分发至 admin / ops / www / webhooks / 买家站点边缘 Worker） */
  fetch(request: Request): Promise<Response>
}
