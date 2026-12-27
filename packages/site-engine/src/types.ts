// C2 AI 建站 + C4 对话改站补丁守卫 + C5 多语言过期追踪 + C7 边缘路由/安全头/Cookie隔离 + C8 子域名防仿冒/自定义域名/孤儿CNAME清扫 + C9 结构化数据与站点地图。

import type { CustomDomainAdapter, EdgeKvAdapter, ObjectStorageAdapter, StoredObjectMeta } from '@platform/adapters'
import type { FactRecord, TrustLevel } from '@platform/core'
import type { BlockRegistry } from '@platform/sitespec'

export type StorefrontServingState = 'NORMAL' | 'SUBDOMAIN_ONLY_NOINDEX' | 'FROZEN_ABUSE' | 'OFFLINE'

export interface SubdomainCheckResult {
  readonly allowed: boolean
  readonly normalizedLabel: string
  readonly reasonCode?: 'invalid_length' | 'invalid_chars' | 'reserved_word' | 'brand_impersonation'
}

export interface BoundDomainRecord {
  readonly hostname: string
  readonly tenantId: string
  readonly isPrimary: boolean
  readonly txtRecordName: string
  readonly txtRecordValue: string
  readonly txtVerified: boolean
  readonly sslStatus: 'PENDING_TXT' | 'ISSUING' | 'ACTIVE' | 'ERROR'
  readonly safeBrowsingFlagged: boolean
  readonly dnsSetupGuideNote: string
}

export interface EdgeHttpRequest {
  readonly method: 'GET' | 'HEAD' | 'POST'
  readonly hostname: string
  readonly pathname: string
  readonly query?: Readonly<Record<string, string>>
  readonly headers?: Readonly<Record<string, string>>
  /** The tenant's stored state, when the caller has a database to read it from. */
  readonly storedSiteState?: 'SERVING' | 'FROZEN' | 'OFFLINE'
}

export interface EdgeHttpResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
  /** 二进制静态资源（如公开派生图片 WebP/AVIF/PNG/JPEG）的原始字节；存在时边缘 Worker 原样无损下发 */
  readonly rawBody?: Uint8Array
}

export interface StructuredProductSeoInput {
  readonly slug: string
  readonly name: string
  readonly description: string
  readonly confirmedFacts: readonly FactRecord[]
  /** C9-02：不公开价格的产品绝不输出 price；严禁输出虚构 aggregateRating */
  readonly publicPrice?: { readonly amountMajor: string; readonly currency: string } | null
}

export interface SiteEngineDeps {
  readonly edgeKv: EdgeKvAdapter
  readonly storage: ObjectStorageAdapter
  readonly customDomain: CustomDomainAdapter
  readonly blockRegistry: BlockRegistry
  readonly platformSiteRootDomain: string
  readonly adminControlPlaneDomain: string
  readonly signingSecret?: string
  readonly maxCustomDomainsPerTenant?: number
}

export interface SiteEngine {
  // C8 子域名防仿冒（含同形异义字符折叠）、T1 自定义域名 TXT 先验后切、主域 301、孤儿 CNAME 防劫持清扫
  validatePlatformSubdomain(label: string): SubdomainCheckResult
  allocatePlatformSubdomain(tenantId: string, label: string): string
  requestCustomDomain(input: { tenantId: string; trustLevel: TrustLevel; hostname: string; safeBrowsingFlagged?: boolean }): Promise<BoundDomainRecord>
  verifyDomainTxtAndActivate(input: {
    tenantId: string
    hostname: string
    observedTxtValues: readonly string[]
    makePrimary?: boolean
  }): Promise<BoundDomainRecord>
  sweepDanglingDomains(
    activeTenantIds: ReadonlySet<string>,
    externalPointedHostnames: readonly string[],
  ): Promise<{
    readonly unboundHostnames: readonly string[]
  }>

  // C4 受限补丁应用守卫 + C5 多语言源页变更后过期译文标记 + C9 反关键词×城市批量造页拦截
  applySafeConversationPatch(input: {
    site: { readonly settings: unknown; readonly pages: readonly Record<string, unknown>[] }
    pageId: string
    locale: string
    operations: readonly { readonly op: 'replace' | 'add' | 'remove'; readonly path: string; readonly value?: unknown }[]
  }): {
    readonly updatedSite: { readonly settings: unknown; readonly pages: readonly Record<string, unknown>[] }
    readonly staleLocalesForPage: readonly string[]
  }
  detectProgrammaticDoorwayAbuse(routesAndTitles: readonly { readonly route: string; readonly title: string }[]): {
    readonly abusive: boolean
    readonly matchedPattern?: string
  }

  // C9 JSON-LD 结构化数据（零未确认事实、零虚构评分）、sitemap.xml 与 T0 noindex robots.txt
  buildProductJsonLd(input: StructuredProductSeoInput): Record<string, unknown>
  buildSitemapXml(baseUrl: string, routes: readonly { readonly path: string; readonly lastModDate: string }[]): string
  buildRobotsTxt(input: { baseUrl: string; trustLevel: TrustLevel; servingState: StorefrontServingState }): string

  // C7 静态版本发布写入对象存储 + 边缘 Worker 请求处理（核心后台宕机照常访问、严禁后台域托管、剥离身份 Cookie、安全响应头、签名草稿预览 noindex、冻结站中性页）
  publishStaticRelease(input: {
    tenantId: string
    releaseId: string
    trustLevel: TrustLevel
    servingState?: StorefrontServingState
    redirectMap?: Readonly<Record<string, string>>
    files: Readonly<Record<string, { readonly content: string | Uint8Array; readonly contentType: string }>>
  }): Promise<{ storagePrefix: string }>
  readObject?(input: { tenantId: string; path: string }): Promise<{ body: Uint8Array; meta: StoredObjectMeta } | null>
  setServingState(tenantId: string, state: StorefrontServingState): void
  createSignedPreviewToken(input: { tenantId: string; releaseId: string; expiresAtMs: number }): string
  handleStorefrontRequest(req: EdgeHttpRequest, nowMs?: number): Promise<EdgeHttpResponse>
}
