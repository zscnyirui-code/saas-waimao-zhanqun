// C1 完整 40 区块目录与行业各 3 套差异化主题 + C7 服务端静态 HTML/CSS/搜索索引编译与 Core Web Vitals 性能预算校验契约。

import type { DataLevel, FactRecord, SiteLocale, TrustLevel } from '@platform/core'
import type { StorefrontServingState } from '@platform/site-engine'
import type { BlockRegistry, SitePageInput, SiteSettings, Theme } from '@platform/sitespec'
import type { BuyerPagesCompileInput } from './buyer-site-pages.ts'

export interface SiteSpec {
  readonly settings: SiteSettings
  readonly pages: readonly SitePageInput[]
}

export interface RenderAssetMeta {
  readonly id: string
  readonly publicPath: string
  readonly width: number
  readonly height: number
  readonly altText: string
  readonly contentSha256: string
}

export interface SearchIndexDocument {
  readonly id: string
  readonly route: string
  readonly locale: SiteLocale
  readonly title: string
  readonly excerpt: string
  readonly keywords: readonly string[]
}

export interface CompiledReleaseArtifact {
  /** 可直接传入 siteEngine.publishStaticRelease 的静态文件映射（HTML、带内容哈希的 CSS/JS、robots.txt、sitemap.xml、search-index.<locale>.json） */
  readonly files: Readonly<Record<string, { readonly content: string; readonly contentType: string }>>
  /** the font files of a site whose merchant chose its fonts; publishers write them next to `files` */
  readonly binaryFiles?: Readonly<Record<string, { readonly content: Uint8Array; readonly contentType: string }>>
  readonly hashedCssPath: string
  readonly hashedInteractiveJsPath: string | null
  readonly interactiveScriptGzipBytes: number
  /** C1-MOTION / C7-08 两级预算：首屏后延迟加载的自托管动效脚本路径与压缩体积（<= 120 KB） */
  readonly hashedMotionJsPath?: string | null
  readonly motionScriptGzipBytes?: number
  readonly searchDocumentsCount: number
}

export interface PerformanceBudgetAudit {
  readonly withinBudget: boolean
  readonly compressedScriptBytes: number
  readonly maxAllowedScriptBytes: number
  readonly deferredMotionScriptBytes?: number
  readonly maxAllowedMotionScriptBytes?: number
  readonly hasLcpHeroHighPriority: boolean
  readonly allOffscreenImagesLazy: boolean
  readonly allImagesHaveDimensions: boolean
  readonly thirdPartyScriptCount: number
  readonly violations: readonly string[]
}

export interface CompileInquiryFormFieldConfig {
  readonly key: string
  readonly labelZh: string
  readonly labelEn: string
  /** Used on zh-TW pages instead of the Simplified labelZh. */
  readonly labelZhTw?: string
  /** Used on Arabic pages; without it they show the built-in Arabic label. */
  readonly labelAr?: string
  readonly required: boolean
}

export interface CompileInquiryFormSettings {
  readonly fields: readonly CompileInquiryFormFieldConfig[]
  readonly postSubmitMessageZh: string
  readonly postSubmitMessageEn: string
  readonly postSubmitMessageAr?: string
}

export interface CompilePublicProductItem {
  readonly id: string
  readonly sku?: string
  readonly name: string | Readonly<Partial<Record<SiteLocale, string>>>
  readonly summary?: string | Readonly<Partial<Record<SiteLocale, string>>>
  readonly image?: Readonly<{
    readonly assetId: string
    readonly alt?: string | Readonly<Partial<Record<SiteLocale, string>>>
  }> | null
  readonly detailHref: string
  readonly status?: 'DRAFT' | 'ACTIVE' | 'ARCHIVED' | 'DISCONTINUED'
  readonly publicVisible?: boolean
}

export interface CompilePublicSpecAttribute {
  readonly key: string
  readonly labels?: Readonly<Partial<Record<SiteLocale, string>>>
  readonly enumLabels?: Readonly<Partial<Record<SiteLocale, Readonly<Record<string, string>>>>>
  readonly dataLevel?: DataLevel
  readonly publicVisible?: boolean
}

export interface StaticSiteRenderer {
  /** C1 完整组件注册表（基于 @platform/sitespec 首批 16 区块无损扩展至 >= 40 个标准外贸 B2B 区块，覆盖全部 9 个分组） */
  readonly fullBlockRegistry: BlockRegistry
  /** C1-04 预置行业主题库（lighting 3 套 + small_appliance 3 套，均满足 WCAG 2.2 AA 4.5:1 对比度且同行业两两 layoutDistance >= 2） */
  readonly builtinThemes: readonly Theme[]
  getThemesForIndustry(industry: string): readonly Theme[]

  /** C7-01/02/07/10 确定性编译整站静态快照、带内容哈希样式/按需交互脚本、多语言离线搜索索引与 SEO 文件 */
  compileStaticSiteRelease(input: {
    readonly tenantId: string
    readonly releaseId: string
    readonly baseUrl: string
    readonly trustLevel: TrustLevel
    readonly servingState?: StorefrontServingState
    readonly today: string
    readonly site: SiteSpec
    readonly theme: Theme
    readonly confirmedFacts: ReadonlyMap<string, FactRecord>
    readonly assets: ReadonlyMap<string, RenderAssetMeta>
    readonly omitMissingImages?: boolean
    readonly products?: readonly CompilePublicProductItem[]
    readonly publicSpecAttributes?: readonly CompilePublicSpecAttribute[]
    readonly buyerPages?: BuyerPagesCompileInput
    readonly enableStorefrontChat?: boolean
    readonly inquiryForm?: CompileInquiryFormSettings
    readonly turnstileSiteKey?: string
  }): CompiledReleaseArtifact

  /** C7-07/08 校验生成的 HTML 与脚本是否满足现代 Web 性能预算（首屏压缩脚本 <= 70 KB、首屏主图 fetchpriority="high" 且禁 lazy、屏下图片 loading="lazy"、显式宽高防 CLS、零第三方脚本） */
  auditCompiledReleasePerformance(artifact: CompiledReleaseArtifact, entryHtmlPath?: string): PerformanceBudgetAudit
}
