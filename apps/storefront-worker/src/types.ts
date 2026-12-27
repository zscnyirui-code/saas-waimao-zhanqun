// C7 边缘路由 + D1/D5/G1/E1 买家端同域 /_api/* REST 接口 + E3 外部 Webhook 验签网关契约（Fetch 标准 Request -> Response）。

import type { EdgeRoutePointer } from '@platform/adapters'
import type { PlatformBackendRuntime } from '@platform/orchestration'
import type { Db } from '../../../packages/db/src/client.ts'
import type { FirstPartyPageviewBeaconConfig } from './buyer-pageview-beacon.ts'

export interface ResolvedPublishedSiteTarget {
  readonly tenantId: string
  readonly siteId?: string | null
  readonly releaseId: string
  readonly canonicalSiteUrl: string
}

export interface ResolvedPublishedProductContext {
  readonly productId: string
  readonly productName?: string
}

export interface StorefrontPgEdgeConfig {
  /** 边缘只写数据库连接（edge 入口，仅含 app_public 角色） */
  readonly edgeDb: Db
  /** Public Turnstile site key, the one compiled into the widgets. Without it the stored chat stays closed. */
  readonly turnstileSiteKey?: string
  /**
   * 可选：将已解析的站点主机名与边缘发布指针映射为可信的已发布站点归属（tenantId、siteId、releaseId、canonicalSiteUrl）。
   * 返回 null 或与指针不一致时拒绝写入。
   */
  readonly resolveSiteTarget?: (input: {
    readonly hostname: string
    readonly pointer: EdgeRoutePointer
  }) => Promise<ResolvedPublishedSiteTarget | null> | ResolvedPublishedSiteTarget | null
  /** G1-01: 本次请求让一条新的询盘入了库时调用（重复提交与蜜罐不入库，不调用）。 */
  readonly onInquiryStored?: (request: Request) => void
  /**
   * 可选：将已核实的 (tenantId, siteId, releaseId, landingPath) 映射为该发布版本中对应的商品。缺省时读该发布版本的页面自己标注的商品。
   * 仅信任同租户、同站、同发布版本的服务端映射，绝不采信隐藏字段或从标题/网址猜测。
   */
  readonly resolveProductContext?: (input: {
    readonly tenantId: string
    readonly siteId: string | null
    readonly releaseId: string
    readonly landingPath: string
  }) => Promise<ResolvedPublishedProductContext | null> | ResolvedPublishedProductContext | null
}

export interface StorefrontWorkerConfig {
  readonly runtime: PlatformBackendRuntime
  /** 回调网关域名（如 api.platform.test），仅在该域名接受外部 PSP/聚合商回调 */
  readonly webhookApiDomain?: string
  /** 后台管理控制面域名（如 admin.example.test），严禁在此域名响应买家站或买家接口（C7-05） */
  readonly adminControlPlaneDomain?: string
  /** 单次请求体最大字节数（默认 256 KB，防慢速/超大包攻击） */
  readonly maxJsonBodyBytes?: number
  readonly nowMs?: () => number
  /**
   * 可选：买家站表单询盘与页脚举报直连真实 PostgreSQL（edge / app_public 只写入口）。
   * 启用后 /_api/inquiry 与 /_api/report 按主机名与可信发布版本解析站点归属并直连
   * acceptPublicInquiryInDb / acceptFooterReportInDb，不再写入内存 Store。
   */
  readonly pgEdge?: StorefrontPgEdgeConfig
  /** Root of merchant platform subdomains, used to tell them apart from brand sites (C8-07) */
  readonly platformSiteRootDomain?: string
  /**
   * 可选：合规的本地第一方买家页匿名汇总通路（/_api/beacon/pageview）。
   * 严格默认关闭，不授权真实采集或上线；仅在产品明确允许的本地第一方沙盒验证时显式开启。
   */
  readonly firstPartyPageviewBeacon?: FirstPartyPageviewBeaconConfig
}

export interface StorefrontWorkerApp {
  /** 标准 Web Fetch 入口，可直接挂载于 Cloudflare Workers `export default { fetch }` 或 Node HTTP 服务 */
  fetch(request: Request): Promise<Response>
}
