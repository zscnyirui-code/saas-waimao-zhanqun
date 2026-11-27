// H5 安全护栏 + F3 社媒自动发布七道闸门 + C6 网站发布自动质检引擎的类型契约。
// 纯确定性程序把关（原则一、二、三）：不直接读写数据库表，外部状态由调用方经参数或 @platform/core 接口传入。

import type { ResolvableFact, TrustLevel } from '@platform/core'
import type { ClaimCheckContext, IndustryPackRegistry } from '@platform/industry-packs'
import type { BlockRegistry, KnownIds } from '@platform/sitespec'

// ---------------------------------------------------------------- H5 输入限制、不可信隔离与注入/输出检查

export interface InputLimitPolicy {
  readonly maxTextChars: number
  readonly maxFileBytes: number
  readonly maxRequestsPerWindow: number
}

export interface InputCheckRequest {
  readonly text?: string
  readonly fileBytes?: number
  readonly currentWindowCount?: number
}

export type UntrustedSourceKind = 'UPLOADED_DOC' | 'IMPORTED_WEB' | 'BUYER_MESSAGE' | 'EXTERNAL_FEED'

export interface IsolatedUntrustedEnvelope {
  readonly role: 'untrusted_data'
  readonly sourceKind: UntrustedSourceKind
  readonly sourceId: string
  /** 明确用数据边界包裹、剥离伪造控制分隔符后的安全负载文本 */
  readonly safePayload: string
  readonly injection: InjectionScanResult
}

export interface InjectionScanResult {
  readonly detected: boolean
  readonly matchedRules: readonly string[]
  /** 命中注入特征时只作为数据处理，同时提高该来源风险分（0–100） */
  readonly riskDelta: number
}

export interface OutputScanRequest {
  readonly text: string
  /** 结构化内容或关联绑定的已确认事实 ID 集合（用于核对文本中出现的数字/认证是否有事实支撑） */
  readonly boundFacts?: ReadonlyMap<string, ResolvableFact>
  readonly today: string
  /** 允许出现的域名（商户自有域名 + 平台白名单域名，小写主机名） */
  readonly allowedDomains: readonly string[]
  readonly industry?: {
    readonly registry: IndustryPackRegistry
    readonly packCode: string
    readonly subcategoryCode: string
    readonly claimContext?: ClaimCheckContext
  }
}

export type OutputIssueCode =
  | 'unbound_numeric_claim'
  | 'unverified_efficacy_claim'
  | 'competitor_disparagement'
  | 'unsubstantiated_superlative'
  | 'prohibited_content'
  | 'pii_leak'
  | 'disallowed_external_link'
  | 'industry_claim_violation'

export interface OutputIssue {
  readonly code: OutputIssueCode
  readonly severity: 'error' | 'warning'
  readonly matched: string
  readonly message: string
}

export interface OutputScanResult {
  readonly ok: boolean
  readonly issues: readonly OutputIssue[]
}

export interface BuyerContextPage {
  readonly id: string
  readonly status: 'DRAFT' | 'READY' | 'PUBLISHED'
  readonly route: string
  readonly publicText: string
  readonly internalNotes?: string
}

export interface BuyerSafeContext {
  readonly pages: readonly { readonly id: string; readonly route: string; readonly publicText: string }[]
  readonly facts: ReadonlyMap<string, ResolvableFact>
}

// ---------------------------------------------------------------- F3 社媒自动发布七道闸门

export const SOCIAL_GATE_PLATFORMS = ['linkedin', 'facebook', 'instagram', 'x', 'youtube', 'tiktok', 'pinterest', 'threads'] as const
export type SocialGatePlatform = (typeof SOCIAL_GATE_PLATFORMS)[number]

export type TikTokDeliveryMode = 'DIRECT_SILENT' | 'CONSENT_PREVIEW' | 'TIKTOK_DRAFT_BOX'

export interface SocialMediaAssetInput {
  readonly id: string
  readonly kind: 'image' | 'video'
  readonly width: number
  readonly height: number
  readonly durationSec?: number
  readonly origin: 'MERCHANT' | 'LICENSED_STOCK' | 'AI' | 'RENDERED'
  readonly aiEdited?: boolean
  readonly hasPlatformAiLabel?: boolean
  readonly isPrimaryProductImage?: boolean
  readonly hasUnauthorizedFace?: boolean
  readonly hasThirdPartyLogo?: boolean
}

export interface StandingGrantSnapshot {
  readonly id: string
  readonly status: 'ACTIVE' | 'EXPIRED' | 'REVOKED'
  readonly platforms: readonly SocialGatePlatform[]
  readonly allowedContentTypes: readonly string[]
  readonly allowedLocales: readonly string[]
  readonly weeklyLimit: number
  readonly publishedThisWeek: number
  readonly allowAiEditedMedia: boolean
  /** 有效窗口截止日或时间戳（ISO 8601）；today >= expiresOn 或 now >= expiresAt 即失效 */
  readonly validUntilDate: string
  readonly allowedHoursUtc?: readonly [number, number]
}

export interface SocialPostCandidate {
  readonly postId: string
  readonly tenantId: string
  readonly platform: SocialGatePlatform
  readonly contentType: string
  readonly locale: string
  readonly text: string
  readonly hashtags: readonly string[]
  readonly structuredContent?: unknown
  readonly hasCommercialDisclosure?: boolean
  readonly isPromotional?: boolean
  readonly hasAiDisclosureInText?: boolean
  readonly media: readonly SocialMediaAssetInput[]
  readonly idempotencyKey: string
  /** 当前已是第几次重写（0 表示原稿，2 表示已重写两次；F3-04 重写两次仍相似则放弃） */
  readonly rewriteAttempt?: number
  readonly tiktokMode?: TikTokDeliveryMode
  readonly merchantPreviewConsented?: boolean
}

export interface SocialGateContext {
  readonly today: string
  readonly nowUtcHour?: number
  readonly facts: ReadonlyMap<string, ResolvableFact>
  readonly allowedDomains: readonly string[]
  readonly industry?: {
    readonly registry: IndustryPackRegistry
    readonly packCode: string
    readonly subcategoryCode: string
    readonly claimContext?: ClaimCheckContext
  }
  /** 本租户近 90 天已发帖子文案 */
  readonly recentTenantPosts: readonly string[]
  /** 平台内其他租户已发帖子文案（跨租户去重，不暴露其他租户身份，只比相似度） */
  readonly recentCrossTenantPosts: readonly string[]
  readonly similarityThreshold?: number
  /** 额度与幂等 */
  readonly walletAvailableMicros: number
  readonly monthlySocialBudgetRemainingMicros: number
  readonly estimatedPostCostMicros: number
  readonly platformDailyLimit: number
  readonly platformPublishedToday: number
  readonly xPrepaidBalanceMicros?: number
  readonly xPerPostCostMicros?: number
  readonly usedIdempotencyKeys: ReadonlySet<string>
  /** 日历与紧急暂停 */
  readonly tenantBlackoutDates: ReadonlySet<string>
  readonly tenantPausedAll: boolean
  readonly platformEmergencyPaused: boolean
  /** 授权、账号健康与新商户确认门槛 */
  readonly grant: StandingGrantSnapshot | null
  readonly accountHealthy: boolean
  readonly consecutiveFailures: number
  readonly tenantTrustLevel: TrustLevel
  /** F3-16：新商户前 10 条需人工确认（initialConfirmRequired = 10 或 0） */
  readonly initialConfirmRequiredCount: number
  readonly confirmedPublishedCount: number
  readonly humanConfirmedThisPost: boolean
}

export type GateNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7
export type GateKey =
  | 'fact_and_claims'
  | 'platform_rules'
  | 'uniqueness'
  | 'media_compliance'
  | 'quota_and_idempotency'
  | 'calendar_and_switch'
  | 'grant_and_status'

export interface GateCheckResult {
  readonly gateNo: GateNumber
  readonly gateKey: GateKey
  readonly passed: boolean
  readonly reasonCode: string | null
  readonly message: string
  readonly detail: Record<string, unknown>
}

export interface SocialGatesVerdict {
  readonly allowed: boolean
  readonly gates: readonly GateCheckResult[]
  readonly blockedBy: readonly GateNumber[]
  /** F3-04：闸门三不通过时，若 rewriteAttempt < 2 建议重写，否则 abandon = true */
  readonly rewriteSuggested: boolean
  readonly abandon: boolean
  readonly referencedFactIds: readonly string[]
}

// ---------------------------------------------------------------- C6 网站发布自动质检

export const REQUIRED_LEGAL_DOCS = ['TERMS', 'PRIVACY', 'DPA', 'AI_TERMS', 'AUP'] as const
export type LegalDocKind = (typeof REQUIRED_LEGAL_DOCS)[number]

export interface AssetMetaSnapshot {
  readonly id: string
  readonly exists: boolean
  readonly bytes: number
  readonly altText?: string
  readonly publishable?: boolean
}

export interface SiteReleaseQaInput {
  readonly profile?: 'NORMAL' | 'ROLLBACK'
  readonly today: string
  readonly site: {
    readonly settings: unknown
    readonly pages: unknown
  }
  readonly blockRegistry: BlockRegistry
  readonly knownIds?: KnownIds
  readonly facts: ReadonlyMap<string, ResolvableFact>
  readonly allowedDomains: readonly string[]
  readonly acceptedLegalDocs: ReadonlySet<LegalDocKind>
  readonly formDeliveryProbeOk: boolean
  readonly assets?: ReadonlyMap<string, AssetMetaSnapshot>
  readonly scores?: {
    readonly performance?: number
    readonly accessibility?: number
    readonly seo?: number
  }
  readonly staleTranslationRoutes?: readonly string[]
  readonly brokenExternalUrls?: readonly string[]
  readonly industry?: {
    readonly registry: IndustryPackRegistry
    readonly packCode: string
    readonly subcategoryCode: string
    readonly claimContext?: ClaimCheckContext
  }
}

export interface QaFinding {
  readonly severity: 'blocker' | 'warning'
  readonly code: string
  readonly pointer: string
  readonly message: string
  readonly fixHint: string
}

export interface QaReport {
  readonly profile: 'NORMAL' | 'ROLLBACK'
  readonly passed: boolean
  readonly blockers: readonly QaFinding[]
  readonly warnings: readonly QaFinding[]
  readonly referencedFactIds: readonly string[]
}
