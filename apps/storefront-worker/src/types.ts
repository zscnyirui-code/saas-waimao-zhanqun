// C7 边缘路由 + D1/D5/G1/E1 买家端同域 /_api/* REST 接口 + E3 外部 Webhook 验签网关契约（Fetch 标准 Request -> Response）。

import type { PlatformBackendRuntime } from '@platform/orchestration'

export interface StorefrontWorkerConfig {
  readonly runtime: PlatformBackendRuntime
  /** 回调网关域名（如 api.platform.test），仅在该域名接受外部 PSP/聚合商回调 */
  readonly webhookApiDomain?: string
  /** 后台管理控制面域名（如 admin.example.test），严禁在此域名响应买家站或买家接口（C7-05） */
  readonly adminControlPlaneDomain?: string
  /** 单次请求体最大字节数（默认 256 KB，防慢速/超大包攻击） */
  readonly maxJsonBodyBytes?: number
  readonly nowMs?: () => number
}

export interface StorefrontWorkerApp {
  /** 标准 Web Fetch 入口，可直接挂载于 Cloudflare Workers `export default { fetch }` 或 Node HTTP 服务 */
  fetch(request: Request): Promise<Response>
}
