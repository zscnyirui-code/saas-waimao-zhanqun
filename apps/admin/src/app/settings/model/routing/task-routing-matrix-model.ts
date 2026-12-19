// 七类任务模型路由编辑矩阵纯领域模型（对齐 packages/ai-gateway/src/routing.ts 与 @platform/core 数据分级守卫）。
// 提供 7 任务 × 5 状态（site 不支持 BLOCK，共 1×4 + 6×5 = 34 精确组合）、整数微美元/美分估价差额、预算门禁、合规拦截及权威回执校验。

import { type DataLevel, type Modality, requiresCnConsent, requiresRedaction } from '@platform/core'

export const ROUTING_TASK_KEYS = ['site', 'assistant', 'reply', 'chat', 'image', 'video', 'check'] as const
export type RoutingTaskKey = (typeof ROUTING_TASK_KEYS)[number]

export const ROUTING_CARD_STATES = ['R', 'EDIT', 'OK', 'BUDGET', 'BLOCK'] as const
export type RoutingCardState = (typeof ROUTING_CARD_STATES)[number]

export type RouteBlockReasonCode = 'CONSENT_REQUIRED' | 'ELIGIBILITY_REQUIRED' | 'EVAL_THRESHOLD_UNMET'
export type EndpointCategory = 'OPEN_OFFSHORE' | 'CN_DIRECT' | 'RESTRICTED'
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

export const ACTIVE_PRICE_SCHEDULE_VERSION = '2026-Q4.v2'

const UUID_PATTERN_GLOBAL = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

export interface RoutingEndpointOption {
  readonly key: string
  readonly provider: string
  readonly modelLabel: string
  readonly tierKey: TierLabelKey
  readonly category: EndpointCategory
  readonly residency: DataResidencyKind
  readonly modality: Modality
  readonly billingUnitKey: BillingUnitKey
  readonly unitMicrosUsd: number
  readonly evalScores?: Readonly<Partial<Record<RoutingTaskKey, number>>>
}

export interface TaskRoutingMatrixSpec {
  readonly task: RoutingTaskKey
  readonly modality: Modality
  readonly dataLevel: DataLevel
  readonly minEvalScore: number | null
  readonly estimatedMonthlyUnits: number
  readonly defaultMonthlyBudgetCapCents: number
  readonly defaultCurrentKey: string
  readonly defaultFallbackKey: string | null
  readonly defaultEditCandidateKey: string
  readonly defaultOverBudgetCandidateKey: string
  readonly defaultBlockedCandidateKey: string | null
  readonly selectableEndpointKeys: readonly string[]
}

export interface SavedRouteReceipt {
  readonly previousEndpointKey: string
  readonly previousModelLabel: string
  readonly confirmedEndpointKey: string
  readonly confirmedModelLabel: string
  readonly receiptRef: string
  readonly confirmedAt: string
}

export interface CandidateSelectItem {
  readonly key: string
  readonly modelLabel: string
  readonly residency: DataResidencyKind
  readonly formattedUnitPrice: string
}

export interface TaskRouteCardViewModel {
  readonly task: RoutingTaskKey
  readonly state: RoutingCardState
  readonly modality: Modality
  readonly dataLevel: DataLevel
  readonly requiresPiiRedaction: boolean
  readonly minEvalScore: number | null
  readonly billingUnitKey: BillingUnitKey
  readonly currentEndpointKey: string
  readonly currentModelLabel: string
  readonly currentTierKey: TierLabelKey
  readonly currentResidency: DataResidencyKind
  readonly fallbackModelLabel: string | null
  readonly candidateEndpointKey: string
  readonly candidateModelLabel: string
  readonly candidateResidency: DataResidencyKind
  readonly candidateOptions: readonly CandidateSelectItem[]
  readonly currentUnitMicrosUsd: number
  readonly candidateUnitMicrosUsd: number
  readonly unitPriceDeltaMicrosUsd: number
  readonly currentMonthlyCents: number
  readonly candidateMonthlyCents: number
  readonly monthlyCostDeltaCents: number
  readonly budgetCapCents: number
  readonly budgetShortfallCents: number
  readonly formattedCurrentUnitPrice: string
  readonly formattedCandidateUnitPrice: string
  readonly formattedUnitPriceDelta: string
  readonly formattedCurrentMonthlyCost: string
  readonly formattedEstimatedMonthlyCost: string
  readonly formattedMonthlyCostDelta: string
  readonly formattedBudgetCap: string
  readonly formattedBudgetShortfall: string
  readonly blockReason: RouteBlockReasonCode | null
  readonly savedReceipt: SavedRouteReceipt | null
}

const ENDPOINT_CATALOG: readonly RoutingEndpointOption[] = [
  {
    key: 'qwen-plus-intl-sg',
    provider: 'dashscope_intl',
    modelLabel: 'Qwen-Plus-Intl (SG)',
    tierKey: 'balancedWriting',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    modality: 'TEXT',
    billingUnitKey: 'per1kTokens',
    unitMicrosUsd: 2_500,
    evalScores: { site: 89, assistant: 88, reply: 90, chat: 91, check: 92 },
  },
  {
    key: 'qwen-turbo-intl-sg',
    provider: 'dashscope_intl',
    modelLabel: 'Qwen-Turbo-Intl (SG)',
    tierKey: 'lowLatencyChat',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    modality: 'TEXT',
    billingUnitKey: 'per1kTokens',
    unitMicrosUsd: 800,
    evalScores: { site: 86, assistant: 85, reply: 86, chat: 88, check: 84 },
  },
  {
    key: 'mistral-large-eu',
    provider: 'mistral_eu',
    modelLabel: 'Mistral-Large-Enterprise (EU)',
    tierKey: 'salesDrafting',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    modality: 'TEXT',
    billingUnitKey: 'per1kTokens',
    unitMicrosUsd: 2_000,
    evalScores: { site: 88, assistant: 87, reply: 88, chat: 87, check: 86 },
  },
  {
    key: 'qwen-max-guard-sg',
    provider: 'dashscope_intl',
    modelLabel: 'Qwen-Max-Guard-Intl (SG)',
    tierKey: 'highPrecisionGuard',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    modality: 'TEXT',
    billingUnitKey: 'per1kTokens',
    unitMicrosUsd: 4_500,
    evalScores: { site: 93, assistant: 93, reply: 92, chat: 92, check: 95 },
  },
  {
    key: 'mistral-premier-eu',
    provider: 'mistral_eu',
    modelLabel: 'Mistral-Premier-24x7 (EU)',
    tierKey: 'flagshipWriting',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    modality: 'TEXT',
    billingUnitKey: 'per1kTokens',
    unitMicrosUsd: 6_500,
    evalScores: { site: 94, assistant: 94, reply: 93, chat: 92, check: 94 },
  },
  {
    key: 'claude-sonnet-enterprise-us',
    provider: 'anthropic',
    modelLabel: 'Claude-Sonnet-Enterprise (US)',
    tierKey: 'reasoningTool',
    category: 'RESTRICTED',
    residency: 'CROSS_BORDER',
    modality: 'TEXT',
    billingUnitKey: 'per1kTokens',
    unitMicrosUsd: 3_000,
    evalScores: { site: 96, assistant: 95, reply: 95, chat: 93, check: 96 },
  },
  {
    key: 'deepseek-v3-cn',
    provider: 'deepseek',
    modelLabel: 'DeepSeek-V3-Enterprise (CN)',
    tierKey: 'reasoningTool',
    category: 'CN_DIRECT',
    residency: 'DOMESTIC',
    modality: 'TEXT',
    billingUnitKey: 'per1kTokens',
    unitMicrosUsd: 1_400,
    evalScores: { site: 93, assistant: 93, reply: 92, chat: 91, check: 93 },
  },
  {
    key: 'flux-studio-intl-eu',
    provider: 'bfl_eu',
    modelLabel: 'Flux-Product-Studio (EU)',
    tierKey: 'commercialImage',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    modality: 'IMAGE',
    billingUnitKey: 'perImage',
    unitMicrosUsd: 40_000,
    evalScores: { image: 91 },
  },
  {
    key: 'flux-pro-ultra-eu',
    provider: 'bfl_eu',
    modelLabel: 'Flux-Pro-Ultra-HD (EU)',
    tierKey: 'commercialImage',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    modality: 'IMAGE',
    billingUnitKey: 'perImage',
    unitMicrosUsd: 75_000,
    evalScores: { image: 94 },
  },
  {
    key: 'flux-master-8k-eu',
    provider: 'bfl_eu',
    modelLabel: 'Flux-Master-8K-Studio (EU)',
    tierKey: 'commercialImage',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    modality: 'IMAGE',
    billingUnitKey: 'perImage',
    unitMicrosUsd: 110_000,
    evalScores: { image: 96 },
  },
  {
    key: 'wanx-visual-cn',
    provider: 'dashscope',
    modelLabel: 'Wanx-Commercial-Visual (CN)',
    tierKey: 'commercialImage',
    category: 'CN_DIRECT',
    residency: 'DOMESTIC',
    modality: 'IMAGE',
    billingUnitKey: 'perImage',
    unitMicrosUsd: 28_000,
    evalScores: { image: 90 },
  },
  {
    key: 'wanx-video-intl-sg',
    provider: 'dashscope_intl',
    modelLabel: 'Wanx-Showcase-Video (SG)',
    tierKey: 'shortVideo',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    modality: 'VIDEO',
    billingUnitKey: 'perSecond',
    unitMicrosUsd: 125_000,
    evalScores: { video: 89 },
  },
  {
    key: 'wanx-cinema-pro-sg',
    provider: 'dashscope_intl',
    modelLabel: 'Wanx-Cinema-Pro (SG)',
    tierKey: 'shortVideo',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    modality: 'VIDEO',
    billingUnitKey: 'perSecond',
    unitMicrosUsd: 220_000,
    evalScores: { video: 92 },
  },
  {
    key: 'wanx-ultra-4k-sg',
    provider: 'dashscope_intl',
    modelLabel: 'Wanx-Ultra-4K-Render (SG)',
    tierKey: 'shortVideo',
    category: 'OPEN_OFFSHORE',
    residency: 'CROSS_BORDER',
    modality: 'VIDEO',
    billingUnitKey: 'perSecond',
    unitMicrosUsd: 320_000,
    evalScores: { video: 95 },
  },
  {
    key: 'wanx-motion-cn',
    provider: 'dashscope',
    modelLabel: 'Wanx-Motion-Clip (CN)',
    tierKey: 'shortVideo',
    category: 'CN_DIRECT',
    residency: 'DOMESTIC',
    modality: 'VIDEO',
    billingUnitKey: 'perSecond',
    unitMicrosUsd: 95_000,
    evalScores: { video: 88 },
  },
]

const ENDPOINT_MAP: ReadonlyMap<string, RoutingEndpointOption> = new Map(ENDPOINT_CATALOG.map((item) => [item.key, item]))

const TASK_MATRIX_SPECS: Readonly<Record<RoutingTaskKey, TaskRoutingMatrixSpec>> = {
  site: {
    task: 'site',
    modality: 'TEXT',
    dataLevel: 'PUBLIC',
    minEvalScore: null,
    estimatedMonthlyUnits: 4_000,
    defaultMonthlyBudgetCapCents: 1_500,
    defaultCurrentKey: 'qwen-plus-intl-sg',
    defaultFallbackKey: 'mistral-large-eu',
    defaultEditCandidateKey: 'mistral-large-eu',
    defaultOverBudgetCandidateKey: 'mistral-premier-eu',
    defaultBlockedCandidateKey: null,
    selectableEndpointKeys: ['qwen-plus-intl-sg', 'qwen-turbo-intl-sg', 'mistral-large-eu', 'mistral-premier-eu'],
  },
  assistant: {
    task: 'assistant',
    modality: 'TEXT',
    dataLevel: 'INTERNAL',
    minEvalScore: null,
    estimatedMonthlyUnits: 3_000,
    defaultMonthlyBudgetCapCents: 1_200,
    defaultCurrentKey: 'qwen-plus-intl-sg',
    defaultFallbackKey: 'mistral-large-eu',
    defaultEditCandidateKey: 'mistral-large-eu',
    defaultOverBudgetCandidateKey: 'mistral-premier-eu',
    defaultBlockedCandidateKey: 'deepseek-v3-cn',
    selectableEndpointKeys: ['qwen-plus-intl-sg', 'mistral-large-eu', 'mistral-premier-eu', 'deepseek-v3-cn', 'claude-sonnet-enterprise-us'],
  },
  reply: {
    task: 'reply',
    modality: 'TEXT',
    dataLevel: 'PERSONAL',
    minEvalScore: null,
    estimatedMonthlyUnits: 5_000,
    defaultMonthlyBudgetCapCents: 1_800,
    defaultCurrentKey: 'qwen-plus-intl-sg',
    defaultFallbackKey: 'mistral-large-eu',
    defaultEditCandidateKey: 'mistral-large-eu',
    defaultOverBudgetCandidateKey: 'mistral-premier-eu',
    defaultBlockedCandidateKey: 'deepseek-v3-cn',
    selectableEndpointKeys: ['qwen-plus-intl-sg', 'mistral-large-eu', 'mistral-premier-eu', 'deepseek-v3-cn', 'claude-sonnet-enterprise-us'],
  },
  chat: {
    task: 'chat',
    modality: 'TEXT',
    dataLevel: 'PERSONAL',
    minEvalScore: null,
    estimatedMonthlyUnits: 10_000,
    defaultMonthlyBudgetCapCents: 2_800,
    defaultCurrentKey: 'qwen-turbo-intl-sg',
    defaultFallbackKey: 'mistral-large-eu',
    defaultEditCandidateKey: 'qwen-plus-intl-sg',
    defaultOverBudgetCandidateKey: 'mistral-premier-eu',
    defaultBlockedCandidateKey: 'deepseek-v3-cn',
    selectableEndpointKeys: [
      'qwen-turbo-intl-sg',
      'qwen-plus-intl-sg',
      'mistral-large-eu',
      'mistral-premier-eu',
      'deepseek-v3-cn',
      'claude-sonnet-enterprise-us',
    ],
  },
  image: {
    task: 'image',
    modality: 'IMAGE',
    dataLevel: 'INTERNAL',
    minEvalScore: null,
    estimatedMonthlyUnits: 300,
    defaultMonthlyBudgetCapCents: 2_500,
    defaultCurrentKey: 'flux-studio-intl-eu',
    defaultFallbackKey: null,
    defaultEditCandidateKey: 'flux-pro-ultra-eu',
    defaultOverBudgetCandidateKey: 'flux-master-8k-eu',
    defaultBlockedCandidateKey: 'wanx-visual-cn',
    selectableEndpointKeys: ['flux-studio-intl-eu', 'flux-pro-ultra-eu', 'flux-master-8k-eu', 'wanx-visual-cn'],
  },
  video: {
    task: 'video',
    modality: 'VIDEO',
    dataLevel: 'INTERNAL',
    minEvalScore: null,
    estimatedMonthlyUnits: 120,
    defaultMonthlyBudgetCapCents: 3_000,
    defaultCurrentKey: 'wanx-video-intl-sg',
    defaultFallbackKey: null,
    defaultEditCandidateKey: 'wanx-cinema-pro-sg',
    defaultOverBudgetCandidateKey: 'wanx-ultra-4k-sg',
    defaultBlockedCandidateKey: 'wanx-motion-cn',
    selectableEndpointKeys: ['wanx-video-intl-sg', 'wanx-cinema-pro-sg', 'wanx-ultra-4k-sg', 'wanx-motion-cn'],
  },
  check: {
    task: 'check',
    modality: 'TEXT',
    dataLevel: 'INTERNAL',
    minEvalScore: 90,
    estimatedMonthlyUnits: 4_000,
    defaultMonthlyBudgetCapCents: 2_000,
    defaultCurrentKey: 'qwen-plus-intl-sg',
    defaultFallbackKey: null,
    defaultEditCandidateKey: 'qwen-max-guard-sg',
    defaultOverBudgetCandidateKey: 'mistral-premier-eu',
    defaultBlockedCandidateKey: 'mistral-large-eu',
    selectableEndpointKeys: [
      'qwen-plus-intl-sg',
      'qwen-max-guard-sg',
      'mistral-premier-eu',
      'mistral-large-eu',
      'deepseek-v3-cn',
      'claude-sonnet-enterprise-us',
    ],
  },
}

export function isTaskStateSupported(task: RoutingTaskKey, state: RoutingCardState): boolean {
  if (task === 'site' && state === 'BLOCK') return false
  return ROUTING_TASK_KEYS.includes(task) && ROUTING_CARD_STATES.includes(state)
}

export function getSupportedStatesForTask(task: RoutingTaskKey): readonly RoutingCardState[] {
  return task === 'site' ? ['R', 'EDIT', 'OK', 'BUDGET'] : ['R', 'EDIT', 'OK', 'BUDGET', 'BLOCK']
}

export function assertSupportedTaskState(task: RoutingTaskKey, state: RoutingCardState): void {
  if (!isTaskStateSupported(task, state)) {
    throw new RangeError(`Task "${task}" does not support routing card state "${state}"`)
  }
}

export const VALID_TASK_STATE_COMBINATIONS: readonly { readonly task: RoutingTaskKey; readonly state: RoutingCardState }[] = ROUTING_TASK_KEYS.flatMap((task) =>
  getSupportedStatesForTask(task).map((state) => ({ task, state })),
)

export function formatUnitPriceMicros4(microsUsd: number, currency: 'USD' = 'USD'): string {
  const safeMicros = Number.isFinite(microsUsd) && microsUsd > 0 ? Math.round(microsUsd) : 0
  const tenThousandths = Math.round(safeMicros / 100)
  const whole = Math.floor(tenThousandths / 10_000)
  const fraction = String(tenThousandths % 10_000).padStart(4, '0')
  return `${currency} ${whole}.${fraction}`
}

export function formatSignedUnitDeltaMicros4(deltaMicrosUsd: number, currency: 'USD' = 'USD'): string {
  const safeDelta = Number.isFinite(deltaMicrosUsd) ? Math.round(deltaMicrosUsd) : 0
  const tenThousandths = Math.round(Math.abs(safeDelta) / 100)
  if (tenThousandths === 0) return `${currency} 0.0000`
  const sign = safeDelta > 0 ? '+' : '-'
  const whole = Math.floor(tenThousandths / 10_000)
  const fraction = String(tenThousandths % 10_000).padStart(4, '0')
  return `${sign}${currency} ${whole}.${fraction}`
}

export function formatUsdCents2(cents: number, currency: 'USD' = 'USD'): string {
  const safeCents = Number.isFinite(cents) && cents > 0 ? Math.round(cents) : 0
  const whole = Math.floor(safeCents / 100)
  const fraction = String(safeCents % 100).padStart(2, '0')
  return `${currency} ${whole}.${fraction}`
}

export function formatSignedUsdCentsDelta2(deltaCents: number, currency: 'USD' = 'USD'): string {
  const safeDelta = Number.isFinite(deltaCents) ? Math.round(deltaCents) : 0
  if (safeDelta === 0) return `${currency} 0.00`
  const sign = safeDelta > 0 ? '+' : '-'
  const absCents = Math.abs(safeDelta)
  const whole = Math.floor(absCents / 100)
  const fraction = String(absCents % 100).padStart(2, '0')
  return `${sign}${currency} ${whole}.${fraction}`
}

export function estimateMonthlyCostCents(monthlyUnits: number, unitMicrosUsd: number): number {
  const safeUnits = Number.isFinite(monthlyUnits) && monthlyUnits > 0 ? Math.round(monthlyUnits) : 0
  const safeMicros = Number.isFinite(unitMicrosUsd) && unitMicrosUsd > 0 ? Math.round(unitMicrosUsd) : 0
  return Math.round((safeUnits * safeMicros) / 10_000)
}

export function sanitizeReceiptDisplayValue(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return 'RCPT-UNSPECIFIED'
  return trimmed.replace(UUID_PATTERN_GLOBAL, 'REDACTED-REF')
}

export function getTaskMatrixSpec(task: RoutingTaskKey): TaskRoutingMatrixSpec {
  return TASK_MATRIX_SPECS[task]
}

export function detectBlockReasonForEndpoint(input: {
  readonly spec: TaskRoutingMatrixSpec
  readonly endpoint: RoutingEndpointOption
  readonly domesticConsentActive: boolean
  readonly restrictedVendorEligible: boolean
}): RouteBlockReasonCode | null {
  const { spec, endpoint, domesticConsentActive, restrictedVendorEligible } = input
  if (spec.task === 'site') return null

  if (spec.minEvalScore !== null) {
    const score = endpoint.evalScores?.[spec.task]
    if (typeof score !== 'number' || score < spec.minEvalScore) {
      return 'EVAL_THRESHOLD_UNMET'
    }
  }

  if (endpoint.category === 'CN_DIRECT' && requiresCnConsent(spec.dataLevel) && !domesticConsentActive) {
    return 'CONSENT_REQUIRED'
  }

  if (endpoint.category === 'RESTRICTED' && !restrictedVendorEligible) {
    return 'ELIGIBILITY_REQUIRED'
  }

  return null
}

export function evaluateCandidateState(input: {
  readonly task: RoutingTaskKey
  readonly candidateEndpointKey: string
  readonly taskMonthlyBudgetCapCents?: number
  readonly domesticConsentActive?: boolean
  readonly restrictedVendorEligible?: boolean
}): { readonly state: 'EDIT' | 'BUDGET' | 'BLOCK'; readonly blockReason: RouteBlockReasonCode | null } {
  const spec = TASK_MATRIX_SPECS[input.task]
  const endpoint = ENDPOINT_MAP.get(input.candidateEndpointKey) ?? ENDPOINT_MAP.get(spec.defaultEditCandidateKey)
  if (!endpoint) {
    throw new Error(`Missing catalog endpoint for task ${input.task}`)
  }

  const blockReason = detectBlockReasonForEndpoint({
    spec,
    endpoint,
    domesticConsentActive: input.domesticConsentActive ?? false,
    restrictedVendorEligible: input.restrictedVendorEligible ?? false,
  })
  if (blockReason !== null) {
    return { state: 'BLOCK', blockReason }
  }

  const budgetCapCents = input.taskMonthlyBudgetCapCents ?? spec.defaultMonthlyBudgetCapCents
  const estimatedMonthlyCents = estimateMonthlyCostCents(spec.estimatedMonthlyUnits, endpoint.unitMicrosUsd)
  if (estimatedMonthlyCents > budgetCapCents) {
    return { state: 'BUDGET', blockReason: null }
  }

  return { state: 'EDIT', blockReason: null }
}

export function buildTaskRouteCardViewModel(input: {
  readonly task: RoutingTaskKey
  readonly state: RoutingCardState
  readonly currentEndpointKey?: string
  readonly candidateEndpointKey?: string
  readonly taskMonthlyBudgetCapCents?: number
  readonly domesticConsentActive?: boolean
  readonly restrictedVendorEligible?: boolean
  readonly savedReceipt?: SavedRouteReceipt | null
}): TaskRouteCardViewModel {
  assertSupportedTaskState(input.task, input.state)

  const spec = TASK_MATRIX_SPECS[input.task]
  const domesticConsentActive = input.domesticConsentActive ?? false
  const restrictedVendorEligible = input.restrictedVendorEligible ?? false
  const budgetCapCents = input.taskMonthlyBudgetCapCents ?? spec.defaultMonthlyBudgetCapCents

  const baseCurrentEndpoint = ENDPOINT_MAP.get(input.currentEndpointKey ?? spec.defaultCurrentKey) ?? ENDPOINT_MAP.get(spec.defaultCurrentKey)
  if (!baseCurrentEndpoint) {
    throw new Error(`Missing default current endpoint for task ${input.task}`)
  }

  let defaultCandidateKeyForState = spec.defaultCurrentKey
  if (input.state === 'EDIT' || input.state === 'OK') {
    defaultCandidateKeyForState = spec.defaultEditCandidateKey
  } else if (input.state === 'BUDGET') {
    defaultCandidateKeyForState = spec.defaultOverBudgetCandidateKey
  } else if (input.state === 'BLOCK') {
    defaultCandidateKeyForState = spec.defaultBlockedCandidateKey ?? spec.defaultEditCandidateKey
  }

  const resolvedCandidateKey = input.candidateEndpointKey ?? defaultCandidateKeyForState
  const candidateEndpoint = ENDPOINT_MAP.get(resolvedCandidateKey) ?? baseCurrentEndpoint

  const savedReceipt: SavedRouteReceipt | null =
    input.state === 'OK'
      ? input.savedReceipt
        ? {
            previousEndpointKey: input.savedReceipt.previousEndpointKey,
            previousModelLabel: sanitizeReceiptDisplayValue(input.savedReceipt.previousModelLabel),
            confirmedEndpointKey: input.savedReceipt.confirmedEndpointKey,
            confirmedModelLabel: sanitizeReceiptDisplayValue(input.savedReceipt.confirmedModelLabel),
            receiptRef: sanitizeReceiptDisplayValue(input.savedReceipt.receiptRef),
            confirmedAt: sanitizeReceiptDisplayValue(input.savedReceipt.confirmedAt),
          }
        : {
            previousEndpointKey: baseCurrentEndpoint.key,
            previousModelLabel: baseCurrentEndpoint.modelLabel,
            confirmedEndpointKey: candidateEndpoint.key,
            confirmedModelLabel: candidateEndpoint.modelLabel,
            receiptRef: `RCPT-20261216-${spec.task.toUpperCase()}`,
            confirmedAt: '2026-12-16 17:00 UTC+8',
          }
      : null

  const activeDisplayedEndpoint =
    input.state === 'OK' && savedReceipt ? (ENDPOINT_MAP.get(savedReceipt.confirmedEndpointKey) ?? candidateEndpoint) : baseCurrentEndpoint

  const currentMonthlyCents = estimateMonthlyCostCents(spec.estimatedMonthlyUnits, activeDisplayedEndpoint.unitMicrosUsd)
  const candidateMonthlyCents = estimateMonthlyCostCents(spec.estimatedMonthlyUnits, candidateEndpoint.unitMicrosUsd)
  const unitPriceDeltaMicrosUsd = candidateEndpoint.unitMicrosUsd - baseCurrentEndpoint.unitMicrosUsd
  const monthlyCostDeltaCents = candidateMonthlyCents - estimateMonthlyCostCents(spec.estimatedMonthlyUnits, baseCurrentEndpoint.unitMicrosUsd)
  const budgetShortfallCents = Math.max(0, candidateMonthlyCents - budgetCapCents)

  const detectedBlockReason =
    input.state === 'BLOCK'
      ? (detectBlockReasonForEndpoint({
          spec,
          endpoint: candidateEndpoint,
          domesticConsentActive,
          restrictedVendorEligible,
        }) ?? 'CONSENT_REQUIRED')
      : null

  const fallbackEndpoint = spec.defaultFallbackKey ? ENDPOINT_MAP.get(spec.defaultFallbackKey) : undefined
  const candidateOptions: CandidateSelectItem[] = spec.selectableEndpointKeys
    .map((key) => ENDPOINT_MAP.get(key))
    .filter((ep): ep is RoutingEndpointOption => Boolean(ep))
    .map((ep) => ({
      key: ep.key,
      modelLabel: ep.modelLabel,
      residency: ep.residency,
      formattedUnitPrice: formatUnitPriceMicros4(ep.unitMicrosUsd),
    }))

  return {
    task: spec.task,
    state: input.state,
    modality: spec.modality,
    dataLevel: spec.dataLevel,
    requiresPiiRedaction: requiresRedaction(spec.dataLevel),
    minEvalScore: spec.minEvalScore,
    billingUnitKey: activeDisplayedEndpoint.billingUnitKey,
    currentEndpointKey: activeDisplayedEndpoint.key,
    currentModelLabel: activeDisplayedEndpoint.modelLabel,
    currentTierKey: activeDisplayedEndpoint.tierKey,
    currentResidency: activeDisplayedEndpoint.residency,
    fallbackModelLabel: fallbackEndpoint && fallbackEndpoint.key !== activeDisplayedEndpoint.key ? fallbackEndpoint.modelLabel : null,
    candidateEndpointKey: candidateEndpoint.key,
    candidateModelLabel: candidateEndpoint.modelLabel,
    candidateResidency: candidateEndpoint.residency,
    candidateOptions,
    currentUnitMicrosUsd: activeDisplayedEndpoint.unitMicrosUsd,
    candidateUnitMicrosUsd: candidateEndpoint.unitMicrosUsd,
    unitPriceDeltaMicrosUsd,
    currentMonthlyCents,
    candidateMonthlyCents,
    monthlyCostDeltaCents,
    budgetCapCents,
    budgetShortfallCents,
    formattedCurrentUnitPrice: formatUnitPriceMicros4(activeDisplayedEndpoint.unitMicrosUsd),
    formattedCandidateUnitPrice: formatUnitPriceMicros4(candidateEndpoint.unitMicrosUsd),
    formattedUnitPriceDelta: formatSignedUnitDeltaMicros4(unitPriceDeltaMicrosUsd),
    formattedCurrentMonthlyCost: formatUsdCents2(currentMonthlyCents),
    formattedEstimatedMonthlyCost: formatUsdCents2(candidateMonthlyCents),
    formattedMonthlyCostDelta: formatSignedUsdCentsDelta2(monthlyCostDeltaCents),
    formattedBudgetCap: formatUsdCents2(budgetCapCents),
    formattedBudgetShortfall: formatUsdCents2(budgetShortfallCents),
    blockReason: detectedBlockReason,
    savedReceipt,
  }
}

export function validateTaskRoutePutResponse(
  task: RoutingTaskKey,
  payload: unknown,
):
  | {
      readonly ok: true
      readonly confirmedEndpointKey: string
      readonly confirmedModelLabel: string
      readonly receiptRef: string
      readonly confirmedAt: string
    }
  | { readonly ok: false } {
  if (!payload || typeof payload !== 'object') return { ok: false }
  const record = payload as Record<string, unknown>
  if (record.task !== task) return { ok: false }

  const rawEndpointKey =
    typeof record.confirmedEndpointKey === 'string'
      ? record.confirmedEndpointKey
      : typeof record.primaryEndpointKey === 'string'
        ? record.primaryEndpointKey
        : typeof record.modelId === 'string'
          ? record.modelId
          : ''

  const spec = TASK_MATRIX_SPECS[task]
  const endpoint = ENDPOINT_MAP.get(rawEndpointKey.trim())
  if (!endpoint || endpoint.modality !== spec.modality) return { ok: false }

  const rawReceipt = typeof record.receiptRef === 'string' ? record.receiptRef.trim() : typeof record.receiptId === 'string' ? record.receiptId.trim() : ''
  const rawConfirmedAt = typeof record.confirmedAt === 'string' ? record.confirmedAt.trim() : ''
  if (!rawReceipt || !rawConfirmedAt) return { ok: false }

  return {
    ok: true,
    confirmedEndpointKey: endpoint.key,
    confirmedModelLabel: endpoint.modelLabel,
    receiptRef: sanitizeReceiptDisplayValue(rawReceipt),
    confirmedAt: sanitizeReceiptDisplayValue(rawConfirmedAt),
  }
}
