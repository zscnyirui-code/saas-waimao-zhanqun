// RSC-safe 纯领域模型与只读端点登记台账（对齐 packages/ai-gateway/src/routing.ts 与 @platform/core 数据分级守卫）。
// 在实时模型网关密钥尚未接入期间，提供确定性的七类任务路由决策预览、4 位小数带币种价格格式化与版本化价目表快照。

import { type DataLevel, forbidsThirdPartyModel, isDataLevel, type Modality, requiresCnConsent, requiresRedaction } from '@platform/core'

export const MODEL_TASK_KEYS = ['site', 'assistant', 'reply', 'chat', 'image', 'video', 'check'] as const
export type ModelTaskKey = (typeof MODEL_TASK_KEYS)[number]

export const PRICE_SCHEDULE_VERSIONS = ['2026-Q4.v2', '2026-Q3.v1'] as const
export type PriceScheduleVersion = (typeof PRICE_SCHEDULE_VERSIONS)[number]

export const SUPPLIER_QUALIFICATION_TIERS = ['A', 'B', 'C', 'D'] as const
export type QualificationTier = (typeof SUPPLIER_QUALIFICATION_TIERS)[number]

export type PresetKey = 'standard' | 'high'
export type EndpointRestrictionCategory = 'CN_DIRECT' | 'OPEN_OFFSHORE' | 'RESTRICTED'
export type DataResidencyKind = 'DOMESTIC' | 'CROSS_BORDER'
export type BillingUnitKey = 'per1kTokens' | 'perImage' | 'perSecond'
export type TierLabelKey =
  | 'flagshipWriting'
  | 'balancedWriting'
  | 'reasoningTool'
  | 'salesDrafting'
  | 'lowLatencyChat'
  | 'commercialImage'
  | 'shortVideo'
  | 'highPrecisionGuard'

export type ConsentGateState = 'UNSIGNED' | 'OUTDATED_VERSION' | 'REVOKED' | 'SIGNED_CURRENT'

export const REQUIRED_CONSENT_VERSION = 'v1.3'

export interface DomesticConsentViewInput {
  readonly state: ConsentGateState
  readonly requiredVersion?: string
  readonly signedVersion?: string | null
  readonly signerDisplay?: string | null
  readonly signedAtDisplay?: string | null
  readonly revokedByDisplay?: string | null
  readonly revokedAtDisplay?: string | null
  readonly coveredProviders?: readonly string[]
  readonly isOwner?: boolean
  readonly legalTemplateReady?: boolean
}

export interface NormalizedDomesticConsent {
  readonly state: ConsentGateState
  readonly requiredVersion: string
  readonly signedVersion: string | null
  readonly signerDisplay: string | null
  readonly signedAtDisplay: string | null
  readonly revokedByDisplay: string | null
  readonly revokedAtDisplay: string | null
  readonly coveredProviders: readonly string[]
  readonly isOwner: boolean
  readonly legalTemplateReady: boolean
  readonly isActiveCurrent: boolean
}

export interface EndpointSchedulePricing {
  /** 主计费单价（文本：每 1K 输入 token；图片：每张；视频：每秒），单位：USD micros（1 USD = 1_000_000 micros） */
  readonly primaryUnitMicrosUsd: number
  /** 文本每 1K 输出 token 单价（USD micros）；非文本端点为 null */
  readonly outputUnitMicrosUsd: number | null
  /** 文本每 1K 缓存命中输入 token 单价（USD micros）；非文本端点为 null */
  readonly cachedUnitMicrosUsd: number | null
}

export interface RegisteredEndpointCatalogItem {
  readonly key: string
  readonly provider: string
  readonly modelLabel: string
  readonly category: EndpointRestrictionCategory
  readonly residency: DataResidencyKind
  readonly dataRegion: 'CN' | 'SG' | 'EU' | 'US'
  readonly qualificationTier: QualificationTier
  readonly modality: Modality
  readonly billingUnitKey: BillingUnitKey
  readonly evalScores?: Readonly<Partial<Record<ModelTaskKey, number>>>
  readonly prices: Readonly<Record<PriceScheduleVersion, EndpointSchedulePricing>>
}

export interface TaskRoutingSpec {
  readonly taskKey: ModelTaskKey
  readonly modality: Modality
  readonly dataLevel: DataLevel
  readonly standardTierKey: TierLabelKey
  readonly highTierKey: TierLabelKey
  readonly minEvalScore?: number
  readonly standardPrimaryKey: string
  readonly standardFallbackKey: string | null
  readonly highPrimaryKey: string
  readonly highFallbackKey: string | null
  readonly domesticCandidateKey: string
}

export interface TaskRouteOverviewRow {
  readonly taskKey: ModelTaskKey
  readonly modality: Modality
  readonly dataLevel: DataLevel
  readonly requiresPiiRedaction: boolean
  readonly minEvalScore: number | null
  readonly primaryEndpointKey: string
  readonly primaryModelLabel: string
  readonly tierKey: TierLabelKey
  readonly residency: DataResidencyKind
  readonly dataRegion: string
  readonly formattedUnitPrice: string
  readonly billingUnitKey: BillingUnitKey
  readonly fallbackStatus: 'ELIGIBLE_FALLBACK' | 'NOFALL'
  readonly fallbackModelLabel: string | null
  readonly pausesForManualReview: boolean
  readonly domesticCandidateKey: string
  readonly domesticCandidateLabel: string
  readonly domesticCandidateBlocked: boolean
  readonly usingDomesticPreview: boolean
}

export interface PriceScheduleRow {
  readonly key: string
  readonly provider: string
  readonly modelLabel: string
  readonly residency: DataResidencyKind
  readonly dataRegion: 'CN' | 'SG' | 'EU' | 'US'
  readonly qualificationTier: QualificationTier
  readonly billingUnitKey: BillingUnitKey
  readonly formattedPrimaryPrice: string
  readonly formattedOutputPrice: string | null
  readonly formattedCachedPrice: string | null
  readonly admissionStatus: 'AVAILABLE' | 'CONSENT_LOCKED' | 'ELIGIBILITY_LOCKED' | 'SANDBOX_ONLY' | 'HARD_BLOCKED'
}

export interface ModelRoutingOverviewSnapshot {
  readonly scheduleVersion: PriceScheduleVersion
  readonly scheduleEffectiveDate: string
  readonly preset: PresetKey
  readonly presetBlockedReasons: readonly ('ELIGIBILITY_REQUIRED' | 'CONSENT_REQUIRED')[]
  readonly domesticRoutingAllowed: boolean
  readonly consent: NormalizedDomesticConsent
  readonly tasks: readonly TaskRouteOverviewRow[]
  readonly priceRows: readonly PriceScheduleRow[]
}

const SCHEDULE_EFFECTIVE_DATES: Readonly<Record<PriceScheduleVersion, string>> = {
  '2026-Q4.v2': '2026-12-01',
  '2026-Q3.v1': '2026-09-01',
}

const REGISTERED_ENDPOINTS: readonly RegisteredEndpointCatalogItem[] = [
  {
    key: 'qwen-plus-intl-sg',
    provider: 'dashscope_intl',
    modelLabel: 'Qwen-Plus-Intl (SG)',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    dataRegion: 'SG',
    qualificationTier: 'B',
    modality: 'TEXT',
    billingUnitKey: 'per1kTokens',
    evalScores: { site: 89, assistant: 88, reply: 90, chat: 91, check: 92 },
    prices: {
      '2026-Q4.v2': { primaryUnitMicrosUsd: 2_500, outputUnitMicrosUsd: 7_500, cachedUnitMicrosUsd: 600 },
      '2026-Q3.v1': { primaryUnitMicrosUsd: 3_000, outputUnitMicrosUsd: 9_000, cachedUnitMicrosUsd: 800 },
    },
  },
  {
    key: 'qwen-turbo-intl-sg',
    provider: 'dashscope_intl',
    modelLabel: 'Qwen-Turbo-Intl (SG)',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    dataRegion: 'SG',
    qualificationTier: 'B',
    modality: 'TEXT',
    billingUnitKey: 'per1kTokens',
    evalScores: { chat: 88, reply: 86, check: 84 },
    prices: {
      '2026-Q4.v2': { primaryUnitMicrosUsd: 800, outputUnitMicrosUsd: 2_400, cachedUnitMicrosUsd: 200 },
      '2026-Q3.v1': { primaryUnitMicrosUsd: 1_000, outputUnitMicrosUsd: 3_000, cachedUnitMicrosUsd: 300 },
    },
  },
  {
    key: 'mistral-large-eu',
    provider: 'mistral_eu',
    modelLabel: 'Mistral-Large-Enterprise (EU)',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    dataRegion: 'EU',
    qualificationTier: 'B',
    modality: 'TEXT',
    billingUnitKey: 'per1kTokens',
    evalScores: { site: 88, assistant: 87, reply: 88, chat: 87, check: 86 },
    prices: {
      '2026-Q4.v2': { primaryUnitMicrosUsd: 2_000, outputUnitMicrosUsd: 6_000, cachedUnitMicrosUsd: 500 },
      '2026-Q3.v1': { primaryUnitMicrosUsd: 2_400, outputUnitMicrosUsd: 7_200, cachedUnitMicrosUsd: 600 },
    },
  },
  {
    key: 'claude-sonnet-enterprise-us',
    provider: 'anthropic',
    modelLabel: 'Claude-Sonnet-Enterprise (US)',
    category: 'RESTRICTED',
    residency: 'CROSS_BORDER',
    dataRegion: 'US',
    qualificationTier: 'A',
    modality: 'TEXT',
    billingUnitKey: 'per1kTokens',
    evalScores: { site: 96, assistant: 95, reply: 95, chat: 93, check: 96 },
    prices: {
      '2026-Q4.v2': { primaryUnitMicrosUsd: 3_000, outputUnitMicrosUsd: 15_000, cachedUnitMicrosUsd: 300 },
      '2026-Q3.v1': { primaryUnitMicrosUsd: 3_500, outputUnitMicrosUsd: 16_500, cachedUnitMicrosUsd: 400 },
    },
  },
  {
    key: 'flux-studio-intl-eu',
    provider: 'bfl_eu',
    modelLabel: 'Flux-Product-Studio (EU)',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    dataRegion: 'EU',
    qualificationTier: 'B',
    modality: 'IMAGE',
    billingUnitKey: 'perImage',
    evalScores: { image: 91 },
    prices: {
      '2026-Q4.v2': { primaryUnitMicrosUsd: 40_000, outputUnitMicrosUsd: null, cachedUnitMicrosUsd: null },
      '2026-Q3.v1': { primaryUnitMicrosUsd: 45_000, outputUnitMicrosUsd: null, cachedUnitMicrosUsd: null },
    },
  },
  {
    key: 'wanx-video-intl-sg',
    provider: 'dashscope_intl',
    modelLabel: 'Wanx-Showcase-Video (SG)',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    dataRegion: 'SG',
    qualificationTier: 'B',
    modality: 'VIDEO',
    billingUnitKey: 'perSecond',
    evalScores: { video: 89 },
    prices: {
      '2026-Q4.v2': { primaryUnitMicrosUsd: 125_000, outputUnitMicrosUsd: null, cachedUnitMicrosUsd: null },
      '2026-Q3.v1': { primaryUnitMicrosUsd: 140_000, outputUnitMicrosUsd: null, cachedUnitMicrosUsd: null },
    },
  },
  {
    key: 'deepseek-v3-cn',
    provider: 'deepseek',
    modelLabel: 'DeepSeek-V3-Enterprise (CN)',
    category: 'CN_DIRECT',
    residency: 'DOMESTIC',
    dataRegion: 'CN',
    qualificationTier: 'A',
    modality: 'TEXT',
    billingUnitKey: 'per1kTokens',
    evalScores: { site: 93, assistant: 93, reply: 92, chat: 91, check: 93 },
    prices: {
      '2026-Q4.v2': { primaryUnitMicrosUsd: 1_400, outputUnitMicrosUsd: 2_800, cachedUnitMicrosUsd: 200 },
      '2026-Q3.v1': { primaryUnitMicrosUsd: 1_800, outputUnitMicrosUsd: 3_600, cachedUnitMicrosUsd: 300 },
    },
  },
  {
    key: 'wanx-visual-cn',
    provider: 'dashscope',
    modelLabel: 'Wanx-Commercial-Visual (CN)',
    category: 'CN_DIRECT',
    residency: 'DOMESTIC',
    dataRegion: 'CN',
    qualificationTier: 'A',
    modality: 'IMAGE',
    billingUnitKey: 'perImage',
    evalScores: { image: 90 },
    prices: {
      '2026-Q4.v2': { primaryUnitMicrosUsd: 28_000, outputUnitMicrosUsd: null, cachedUnitMicrosUsd: null },
      '2026-Q3.v1': { primaryUnitMicrosUsd: 32_000, outputUnitMicrosUsd: null, cachedUnitMicrosUsd: null },
    },
  },
  {
    key: 'wanx-motion-cn',
    provider: 'dashscope',
    modelLabel: 'Wanx-Motion-Clip (CN)',
    category: 'CN_DIRECT',
    residency: 'DOMESTIC',
    dataRegion: 'CN',
    qualificationTier: 'A',
    modality: 'VIDEO',
    billingUnitKey: 'perSecond',
    evalScores: { video: 88 },
    prices: {
      '2026-Q4.v2': { primaryUnitMicrosUsd: 95_000, outputUnitMicrosUsd: null, cachedUnitMicrosUsd: null },
      '2026-Q3.v1': { primaryUnitMicrosUsd: 110_000, outputUnitMicrosUsd: null, cachedUnitMicrosUsd: null },
    },
  },
  {
    key: 'eval-bench-sandbox-sg',
    provider: 'eval_sandbox',
    modelLabel: 'OpenWeight-Bench-Eval (SG Sandbox)',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    dataRegion: 'SG',
    qualificationTier: 'C',
    modality: 'TEXT',
    billingUnitKey: 'per1kTokens',
    prices: {
      '2026-Q4.v2': { primaryUnitMicrosUsd: 500, outputUnitMicrosUsd: 1_500, cachedUnitMicrosUsd: null },
      '2026-Q3.v1': { primaryUnitMicrosUsd: 600, outputUnitMicrosUsd: 1_800, cachedUnitMicrosUsd: null },
    },
  },
  {
    key: 'unverified-relay-ext',
    provider: 'unverified_relay',
    modelLabel: 'ThirdParty-Unverified-Relay',
    category: 'RESTRICTED',
    residency: 'CROSS_BORDER',
    dataRegion: 'US',
    qualificationTier: 'D',
    modality: 'TEXT',
    billingUnitKey: 'per1kTokens',
    prices: {
      '2026-Q4.v2': { primaryUnitMicrosUsd: 1_200, outputUnitMicrosUsd: 3_600, cachedUnitMicrosUsd: null },
      '2026-Q3.v1': { primaryUnitMicrosUsd: 1_500, outputUnitMicrosUsd: 4_200, cachedUnitMicrosUsd: null },
    },
  },
]

const ENDPOINT_MAP: ReadonlyMap<string, RegisteredEndpointCatalogItem> = new Map(REGISTERED_ENDPOINTS.map((ep) => [ep.key, ep]))

const TASK_SPECS: readonly TaskRoutingSpec[] = [
  {
    taskKey: 'site',
    modality: 'TEXT',
    dataLevel: 'INTERNAL',
    standardTierKey: 'balancedWriting',
    highTierKey: 'flagshipWriting',
    standardPrimaryKey: 'qwen-plus-intl-sg',
    standardFallbackKey: 'mistral-large-eu',
    highPrimaryKey: 'claude-sonnet-enterprise-us',
    highFallbackKey: 'qwen-plus-intl-sg',
    domesticCandidateKey: 'deepseek-v3-cn',
  },
  {
    taskKey: 'assistant',
    modality: 'TEXT',
    dataLevel: 'INTERNAL',
    standardTierKey: 'reasoningTool',
    highTierKey: 'reasoningTool',
    standardPrimaryKey: 'qwen-plus-intl-sg',
    standardFallbackKey: 'mistral-large-eu',
    highPrimaryKey: 'claude-sonnet-enterprise-us',
    highFallbackKey: 'qwen-plus-intl-sg',
    domesticCandidateKey: 'deepseek-v3-cn',
  },
  {
    taskKey: 'reply',
    modality: 'TEXT',
    dataLevel: 'PERSONAL',
    standardTierKey: 'salesDrafting',
    highTierKey: 'salesDrafting',
    standardPrimaryKey: 'qwen-plus-intl-sg',
    standardFallbackKey: 'mistral-large-eu',
    highPrimaryKey: 'claude-sonnet-enterprise-us',
    highFallbackKey: 'qwen-plus-intl-sg',
    domesticCandidateKey: 'deepseek-v3-cn',
  },
  {
    taskKey: 'chat',
    modality: 'TEXT',
    dataLevel: 'PERSONAL',
    standardTierKey: 'lowLatencyChat',
    highTierKey: 'lowLatencyChat',
    standardPrimaryKey: 'qwen-turbo-intl-sg',
    standardFallbackKey: 'mistral-large-eu',
    highPrimaryKey: 'qwen-plus-intl-sg',
    highFallbackKey: 'mistral-large-eu',
    domesticCandidateKey: 'deepseek-v3-cn',
  },
  {
    taskKey: 'image',
    modality: 'IMAGE',
    dataLevel: 'INTERNAL',
    standardTierKey: 'commercialImage',
    highTierKey: 'commercialImage',
    standardPrimaryKey: 'flux-studio-intl-eu',
    standardFallbackKey: null,
    highPrimaryKey: 'flux-studio-intl-eu',
    highFallbackKey: null,
    domesticCandidateKey: 'wanx-visual-cn',
  },
  {
    taskKey: 'video',
    modality: 'VIDEO',
    dataLevel: 'INTERNAL',
    standardTierKey: 'shortVideo',
    highTierKey: 'shortVideo',
    standardPrimaryKey: 'wanx-video-intl-sg',
    standardFallbackKey: null,
    highPrimaryKey: 'wanx-video-intl-sg',
    highFallbackKey: null,
    domesticCandidateKey: 'wanx-motion-cn',
  },
  {
    taskKey: 'check',
    modality: 'TEXT',
    dataLevel: 'INTERNAL',
    standardTierKey: 'highPrecisionGuard',
    highTierKey: 'highPrecisionGuard',
    minEvalScore: 90,
    standardPrimaryKey: 'qwen-plus-intl-sg',
    // mistral-large-eu 在 check 任务评测分为 86 < 90（H1-13 最低门槛拦截），因此标准预设下无合资格备用端点，走 NOFALL 停在人工复核
    standardFallbackKey: 'mistral-large-eu',
    highPrimaryKey: 'claude-sonnet-enterprise-us',
    highFallbackKey: 'qwen-plus-intl-sg',
    domesticCandidateKey: 'deepseek-v3-cn',
  },
]

/**
 * 将微美元（1 USD = 1_000_000 micros）严格格式化为四位小数加 ISO 币种前缀（如 `USD 0.0025`）。
 * 采用整数四舍五入到万分之一美元（100 micros），避免 IEEE-754 浮点精度漂移。
 */
export function formatModelPrice4(microsUsd: number, currency: 'USD' = 'USD'): string {
  const clampedMicros = Number.isFinite(microsUsd) && microsUsd > 0 ? microsUsd : 0
  const tenThousandths = Math.round(clampedMicros / 100)
  const whole = Math.floor(tenThousandths / 10_000)
  const fraction = String(tenThousandths % 10_000).padStart(4, '0')
  return `${currency} ${whole}.${fraction}`
}

export function normalizeDomesticConsent(input?: DomesticConsentViewInput): NormalizedDomesticConsent {
  const requiredVersion = input?.requiredVersion ?? REQUIRED_CONSENT_VERSION
  const state = input?.state ?? 'UNSIGNED'
  const signedVersion = input?.signedVersion ?? (state === 'SIGNED_CURRENT' ? requiredVersion : null)
  const isActiveCurrent = state === 'SIGNED_CURRENT' && signedVersion === requiredVersion

  return {
    state,
    requiredVersion,
    signedVersion,
    signerDisplay: input?.signerDisplay ?? null,
    signedAtDisplay: input?.signedAtDisplay ?? null,
    revokedByDisplay: input?.revokedByDisplay ?? null,
    revokedAtDisplay: input?.revokedAtDisplay ?? null,
    coveredProviders: input?.coveredProviders ?? ['deepseek', 'dashscope'],
    isOwner: input?.isOwner ?? true,
    legalTemplateReady: input?.legalTemplateReady ?? false,
    isActiveCurrent,
  }
}

function isEndpointAdmissibleForTask(
  endpoint: RegisteredEndpointCatalogItem | undefined,
  spec: TaskRoutingSpec,
  consent: NormalizedDomesticConsent,
  restrictedVendorEligible: boolean,
): endpoint is RegisteredEndpointCatalogItem {
  if (!endpoint) return false
  if (!isDataLevel(spec.dataLevel) || forbidsThirdPartyModel(spec.dataLevel)) return false
  if (endpoint.qualificationTier === 'C' || endpoint.qualificationTier === 'D') return false
  if (endpoint.modality !== spec.modality) return false

  if (endpoint.category === 'CN_DIRECT' && requiresCnConsent(spec.dataLevel)) {
    const providerCovered = consent.coveredProviders.some((p) => p.trim().toLowerCase() === endpoint.provider.toLowerCase())
    if (!consent.isActiveCurrent || !providerCovered) return false
  }

  if (endpoint.category === 'RESTRICTED' && !restrictedVendorEligible) {
    return false
  }

  if (spec.minEvalScore !== undefined) {
    const score = endpoint.evalScores?.[spec.taskKey]
    if (typeof score !== 'number' || score < spec.minEvalScore) return false
  }

  return true
}

export function buildModelRoutingOverview(input?: {
  readonly scheduleVersion?: PriceScheduleVersion
  readonly preset?: PresetKey
  readonly consent?: DomesticConsentViewInput
  readonly restrictedVendorEligible?: boolean
  readonly domesticPreviewTasks?: ReadonlySet<ModelTaskKey>
}): ModelRoutingOverviewSnapshot {
  const scheduleVersion = input?.scheduleVersion ?? '2026-Q4.v2'
  const preset = input?.preset ?? 'standard'
  const restrictedVendorEligible = input?.restrictedVendorEligible ?? false
  const consent = normalizeDomesticConsent(input?.consent)
  const domesticRoutingAllowed = consent.isActiveCurrent
  const domesticPreviewTasks = input?.domesticPreviewTasks

  const presetBlockedReasons: ('ELIGIBILITY_REQUIRED' | 'CONSENT_REQUIRED')[] = []
  if (preset === 'high' && !restrictedVendorEligible) {
    presetBlockedReasons.push('ELIGIBILITY_REQUIRED')
  }
  if (!domesticRoutingAllowed && domesticPreviewTasks && domesticPreviewTasks.size > 0) {
    presetBlockedReasons.push('CONSENT_REQUIRED')
  }

  const tasks: TaskRouteOverviewRow[] = TASK_SPECS.map((spec) => {
    const domesticCandidate = ENDPOINT_MAP.get(spec.domesticCandidateKey)
    const domesticAdmissible = isEndpointAdmissibleForTask(domesticCandidate, spec, consent, restrictedVendorEligible)
    const wantsDomesticPreview = Boolean(domesticPreviewTasks?.has(spec.taskKey)) && domesticAdmissible

    const desiredPrimaryKey = wantsDomesticPreview
      ? spec.domesticCandidateKey
      : preset === 'high' && isEndpointAdmissibleForTask(ENDPOINT_MAP.get(spec.highPrimaryKey), spec, consent, restrictedVendorEligible)
        ? spec.highPrimaryKey
        : spec.standardPrimaryKey

    const primaryEndpoint = ENDPOINT_MAP.get(desiredPrimaryKey) ?? ENDPOINT_MAP.get(spec.standardPrimaryKey)
    if (!primaryEndpoint) {
      throw new Error(`Missing primary catalog endpoint for task ${spec.taskKey}`)
    }

    const candidateFallbackKey = wantsDomesticPreview
      ? spec.standardPrimaryKey
      : preset === 'high' && primaryEndpoint.key === spec.highPrimaryKey
        ? spec.highFallbackKey
        : spec.standardFallbackKey

    const candidateFallback = candidateFallbackKey ? ENDPOINT_MAP.get(candidateFallbackKey) : undefined
    const validFallback =
      candidateFallback &&
      candidateFallback.key !== primaryEndpoint.key &&
      isEndpointAdmissibleForTask(candidateFallback, spec, consent, restrictedVendorEligible)
        ? candidateFallback
        : null

    const pricing = primaryEndpoint.prices[scheduleVersion]

    return {
      taskKey: spec.taskKey,
      modality: spec.modality,
      dataLevel: spec.dataLevel,
      requiresPiiRedaction: requiresRedaction(spec.dataLevel),
      minEvalScore: spec.minEvalScore ?? null,
      primaryEndpointKey: primaryEndpoint.key,
      primaryModelLabel: primaryEndpoint.modelLabel,
      tierKey: preset === 'high' ? spec.highTierKey : spec.standardTierKey,
      residency: primaryEndpoint.residency,
      dataRegion: primaryEndpoint.dataRegion,
      formattedUnitPrice: formatModelPrice4(pricing.primaryUnitMicrosUsd),
      billingUnitKey: primaryEndpoint.billingUnitKey,
      fallbackStatus: validFallback ? 'ELIGIBLE_FALLBACK' : 'NOFALL',
      fallbackModelLabel: validFallback ? validFallback.modelLabel : null,
      pausesForManualReview: validFallback === null,
      domesticCandidateKey: spec.domesticCandidateKey,
      domesticCandidateLabel: domesticCandidate?.modelLabel ?? spec.domesticCandidateKey,
      domesticCandidateBlocked: !domesticAdmissible,
      usingDomesticPreview: wantsDomesticPreview,
    }
  })

  const priceRows: PriceScheduleRow[] = REGISTERED_ENDPOINTS.map((ep) => {
    const p = ep.prices[scheduleVersion]
    let admissionStatus: PriceScheduleRow['admissionStatus'] = 'AVAILABLE'
    if (ep.qualificationTier === 'D') {
      admissionStatus = 'HARD_BLOCKED'
    } else if (ep.qualificationTier === 'C') {
      admissionStatus = 'SANDBOX_ONLY'
    } else if (ep.category === 'CN_DIRECT' && !domesticRoutingAllowed) {
      admissionStatus = 'CONSENT_LOCKED'
    } else if (ep.category === 'RESTRICTED' && !restrictedVendorEligible) {
      admissionStatus = 'ELIGIBILITY_LOCKED'
    }

    return {
      key: ep.key,
      provider: ep.provider,
      modelLabel: ep.modelLabel,
      residency: ep.residency,
      dataRegion: ep.dataRegion,
      qualificationTier: ep.qualificationTier,
      billingUnitKey: ep.billingUnitKey,
      formattedPrimaryPrice: formatModelPrice4(p.primaryUnitMicrosUsd),
      formattedOutputPrice: p.outputUnitMicrosUsd !== null ? formatModelPrice4(p.outputUnitMicrosUsd) : null,
      formattedCachedPrice: p.cachedUnitMicrosUsd !== null ? formatModelPrice4(p.cachedUnitMicrosUsd) : null,
      admissionStatus,
    }
  })

  return {
    scheduleVersion,
    scheduleEffectiveDate: SCHEDULE_EFFECTIVE_DATES[scheduleVersion],
    preset,
    presetBlockedReasons,
    domesticRoutingAllowed,
    consent,
    tasks,
    priceRows,
  }
}
