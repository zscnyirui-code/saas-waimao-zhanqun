// RSC-safe 纯领域模型（服务端与客户端共享、零硬编码色值）：
// 承载 /onboarding/plan-estimate 的 API 载荷校验、原始 36 位 UUID 脱敏、
// 六类外贸独立站页面按标准公布价目表的 Token/USD 区间核算，以及候选事实风险分级门禁计算。

import { z } from 'zod'
import { factNeedsEvidence } from '@/lib/fact-evidence-rule'

export const PLANNED_SITE_PAGE_KEYS = ['home', 'products', 'company', 'certificates', 'faq', 'contact'] as const
export type PlannedSitePageKey = (typeof PLANNED_SITE_PAGE_KEYS)[number]

export const THEME_KEYS = ['technical', 'architectural', 'catalog'] as const
export type OnboardingThemeKey = (typeof THEME_KEYS)[number]

export const ONBOARDING_CHECKPOINTS = [
  'INDUSTRY',
  'MARKETS',
  'MATERIALS',
  'LAYOUT_PARSE',
  'ESTIMATE_TOPUP',
  'FACTS',
  'STYLE',
  'PREVIEW',
  'NOTIFICATIONS',
  'PUBLISH',
  'FOLLOW_UP',
] as const
export type OnboardingCheckpointKey = (typeof ONBOARDING_CHECKPOINTS)[number]

export type BusinessModelKey = 'oem' | 'hybrid' | 'brand' | 'unset'
export type FactRiskTier = 'HIGH' | 'STANDARD'
export type PanelPhase = 'loading' | 'ready' | 'error'

const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const PACK_CODE_RE = /^[a-z][a-z0-9_]{1,39}$/

export function isValidFactUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_EXACT_RE.test(value)
}

/** 彻底抹除任意文本中的 36 位内部 UUID，确保 DOM textContent 与 innerHTML 零 UUID 泄漏 */
export function redactUuidText(input: string | null | undefined): string {
  if (!input) return ''
  return input.replace(UUID_GLOBAL_RE, 'REF-REDACTED').trim()
}

export function normalizeSelectedTheme(raw: string | null | undefined): OnboardingThemeKey {
  if (raw === 'architectural' || raw === 'catalog' || raw === 'technical') return raw
  return 'technical'
}

export function normalizeBusinessModel(raw: string | null | undefined): BusinessModelKey {
  if (raw === 'oem' || raw === 'hybrid' || raw === 'brand') return raw
  return 'unset'
}

export function normalizeCheckpoint(raw: string | null | undefined): OnboardingCheckpointKey {
  if (raw && (ONBOARDING_CHECKPOINTS as readonly string[]).includes(raw)) {
    return raw as OnboardingCheckpointKey
  }
  return 'ESTIMATE_TOPUP'
}

export function formatAttributeLabel(attributeKey: string): string {
  const safe = redactUuidText(attributeKey)
  if (!safe) return 'attribute'
  // x_ marks the merchant's own field; it is not part of its name
  return safe
    .replace(/^x_/, '')
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

const sessionReceiptSchema = z.object({
  session: z.object({
    id: z.string().min(1),
    status: z.enum(['IN_PROGRESS', 'COMPLETED']),
    currentStep: z.string().min(1),
    completedSteps: z.array(z.string()),
    industryCode: z.string().nullable().optional(),
    businessType: z.string().nullable().optional(),
    targetMarkets: z.array(z.string()).optional(),
    siteLocales: z.array(z.string()).optional(),
    defaultLocale: z.string().nullable().optional(),
    selectedTheme: z.string().nullable().optional(),
  }),
})

const marketsReceiptSchema = z.object({
  session: z
    .object({
      id: z.string().min(1),
      status: z.enum(['IN_PROGRESS', 'COMPLETED']),
      currentStep: z.string().min(1),
      completedSteps: z.array(z.string()),
      industryCode: z.string().nullable().optional(),
      industryPackVersion: z.string().nullable().optional(),
      businessType: z.string().nullable().optional(),
      targetMarkets: z.array(z.string()),
      siteLocales: z.array(z.string()),
      defaultLocale: z.string(),
    })
    .nullable(),
})

const industryPacksSchema = z.object({
  packs: z.array(
    z.object({
      code: z.string().regex(PACK_CODE_RE),
      names: z.object({
        en: z.string().min(1),
        'zh-CN': z.string().min(1),
      }),
    }),
  ),
  nextCursor: z.string().nullable(),
})

const rawFactItemSchema = z.object({
  id: z.string().refine(isValidFactUuid),
  subjectType: z.string().min(1),
  subjectId: z.string().nullable(),
  subjectLabel: z.string().nullable(),
  attributeKey: z.string().min(1),
  valueDisplay: z.string(),
  riskLevel: z.string().min(1),
  status: z.string().min(1),
  effectiveStatus: z.enum(['pending', 'confirmed', 'expired', 'rejected', 'superseded']),
  effectiveExpired: z.boolean(),
  validUntil: z.string().nullable(),
  updatedAtIso: z.string(),
  // whether anything attached is already enough to confirm
  evidence: z.array(z.object({ counts: z.boolean() }).passthrough()).optional(),
})

const merchantFactsSnapshotSchema = z.object({
  utcToday: z.string().min(1),
  counts: z.object({
    pending: z.number().int().nonnegative(),
    confirmed: z.number().int().nonnegative(),
    expired: z.number().int().nonnegative(),
    rejected: z.number().int().nonnegative(),
  }),
  items: z.array(rawFactItemSchema),
})

const confirmFactReceiptSchema = z.object({
  fact: rawFactItemSchema,
})

export type RawOnboardingSession = z.infer<typeof sessionReceiptSchema>['session']
export type RawOnboardingMarketsSession = NonNullable<z.infer<typeof marketsReceiptSchema>['session']>
export type IndustryPackChoice = z.infer<typeof industryPacksSchema>['packs'][number]
export type RawMerchantFactItem = z.infer<typeof rawFactItemSchema>
export type RawMerchantFactsSnapshot = z.infer<typeof merchantFactsSnapshotSchema>

export function parseOnboardingSessionResponse(raw: unknown): RawOnboardingSession | null {
  const parsed = sessionReceiptSchema.safeParse(raw)
  return parsed.success ? parsed.data.session : null
}

export function parseOnboardingMarketsResponse(raw: unknown): { readonly session: RawOnboardingMarketsSession | null } | null {
  const parsed = marketsReceiptSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export function parseIndustryPacksResponse(raw: unknown): { readonly packs: readonly IndustryPackChoice[]; readonly nextCursor: string | null } | null {
  const parsed = industryPacksSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export function parseMerchantFactsResponse(raw: unknown): RawMerchantFactsSnapshot | null {
  const parsed = merchantFactsSnapshotSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export function parseConfirmFactResponse(raw: unknown): RawMerchantFactItem | null {
  const parsed = confirmFactReceiptSchema.safeParse(raw)
  return parsed.success ? parsed.data.fact : null
}

export interface WizardSummaryViewModel {
  readonly status: 'IN_PROGRESS' | 'COMPLETED'
  readonly checkpoint: OnboardingCheckpointKey
  readonly industryCode: string | null
  readonly industryLabel: string | null
  readonly businessModel: BusinessModelKey
  readonly targetMarkets: readonly string[]
  readonly siteLocales: readonly string[]
  readonly defaultLocale: string
}

export function buildWizardSummaryViewModel(input: {
  readonly session: RawOnboardingSession
  readonly marketsSession: RawOnboardingMarketsSession | null
  readonly packs: readonly IndustryPackChoice[]
  readonly locale: 'zh-CN' | 'en'
}): WizardSummaryViewModel {
  const industryCode = redactUuidText(input.marketsSession?.industryCode ?? input.session.industryCode ?? '') || null
  const matchedPack = industryCode ? input.packs.find((p) => p.code === industryCode) : undefined
  const industryLabel = matchedPack ? redactUuidText(matchedPack.names[input.locale]) : industryCode

  const rawMarkets = input.marketsSession?.targetMarkets ?? input.session.targetMarkets ?? []
  const targetMarkets = rawMarkets.map((m) => redactUuidText(m).toUpperCase()).filter((m) => /^[A-Z]{2}$/.test(m))

  const rawLocales = input.marketsSession?.siteLocales ?? input.session.siteLocales ?? []
  const siteLocales = rawLocales.map((l) => redactUuidText(l)).filter(Boolean)

  const candidateDefault = redactUuidText(input.marketsSession?.defaultLocale ?? input.session.defaultLocale ?? '')
  const defaultLocale = candidateDefault && siteLocales.includes(candidateDefault) ? candidateDefault : (siteLocales[0] ?? 'en')

  return {
    status: input.marketsSession?.status ?? input.session.status,
    checkpoint: normalizeCheckpoint(input.marketsSession?.currentStep ?? input.session.currentStep),
    industryCode,
    industryLabel,
    businessModel: normalizeBusinessModel(input.marketsSession?.businessType ?? input.session.businessType),
    targetMarkets,
    siteLocales,
    defaultLocale,
  }
}

// 每个页面按单语种基础 Token 区间 + 事实规模增量规划用量；金额只按已发布价目表计算
const PAGE_BASE_TOKENS: Readonly<Record<PlannedSitePageKey, { readonly min: number; readonly max: number }>> = {
  home: { min: 2_400, max: 3_600 },
  products: { min: 4_200, max: 6_800 },
  company: { min: 2_000, max: 3_100 },
  certificates: { min: 1_500, max: 2_400 },
  faq: { min: 1_800, max: 2_800 },
  contact: { min: 1_100, max: 1_800 },
}

export interface PlannedPageEstimateRow {
  readonly key: PlannedSitePageKey
  readonly minTokens: number
  readonly maxTokens: number
}

export interface StandardRateEstimateSummary {
  readonly pages: readonly PlannedPageEstimateRow[]
  readonly totalMinTokens: number
  readonly totalMaxTokens: number
  readonly minUsdCents: number
  readonly maxUsdCents: number
  readonly minUsdFormatted: string
  readonly maxUsdFormatted: string
  readonly effectiveLocaleCount: number
}

function formatUsdFromCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

export function computeStandardRateEstimate(input: {
  readonly localeCount: number
  readonly confirmedFactCount: number
  readonly pendingFactCount: number
  /** merchant price from the published price list; the amounts below are only shown when this is given */
  readonly price?: { readonly inputUsdMicrosPerMtok: number; readonly outputUsdMicrosPerMtok: number } | null | undefined
}): StandardRateEstimateSummary {
  const effectiveLocaleCount = Math.max(1, Math.min(20, Math.trunc(input.localeCount || 1)))
  const factVolume = Math.max(0, Math.min(500, Math.trunc((input.confirmedFactCount || 0) + (input.pendingFactCount || 0))))
  // 首语种全量结构化生成，新增语种按 0.65 倍多语种翻译与校对系数递增
  const localeFactor = 1 + (effectiveLocaleCount - 1) * 0.65
  const factBonusPerPage = factVolume * 45

  let totalMinTokens = 0
  let totalMaxTokens = 0

  const pages: PlannedPageEstimateRow[] = PLANNED_SITE_PAGE_KEYS.map((key) => {
    const base = PAGE_BASE_TOKENS[key]
    const weight = key === 'products' ? 2 : 1
    const minTokens = Math.round((base.min + factBonusPerPage * weight) * localeFactor)
    const maxTokens = Math.round((base.max + factBonusPerPage * weight * 1.35) * localeFactor)
    totalMinTokens += minTokens
    totalMaxTokens += maxTokens
    return { key, minTokens, maxTokens }
  })

  // 页面 token 不分输入输出：下限全按较低单价、上限全按较高单价；单价是美元 micros / 百万 token，换成美分向上取整
  // 没有已发布价目表时页面不显示金额；此时的数值只是规划用的参考区间
  const rates = input.price ? [input.price.inputUsdMicrosPerMtok, input.price.outputUsdMicrosPerMtok] : [12_000_000, 16_000_000]
  const minUsdCents = Math.ceil((totalMinTokens * Math.min(...rates)) / 10_000_000_000)
  const maxUsdCents = Math.ceil((totalMaxTokens * Math.max(...rates)) / 10_000_000_000)

  return {
    pages,
    totalMinTokens,
    totalMaxTokens,
    minUsdCents,
    maxUsdCents,
    minUsdFormatted: formatUsdFromCents(minUsdCents),
    maxUsdFormatted: formatUsdFromCents(maxUsdCents),
    effectiveLocaleCount,
  }
}

export type SafeSubjectCategory = 'COMPANY' | 'PRODUCT' | 'BRAND' | 'FACTORY' | 'OTHER'

export interface SafeCandidateFactItem {
  readonly id: string
  readonly displayRef: string
  readonly subjectCategory: SafeSubjectCategory
  readonly subjectLabel: string | null
  readonly attributeLabel: string
  readonly valueDisplay: string
  readonly riskTier: FactRiskTier
  readonly validUntil: string | null
  /** the server refuses to confirm it until evidence is attached */
  readonly lacksEvidence: boolean
}

export interface GroupedCandidateFacts {
  readonly pendingHighRisk: readonly SafeCandidateFactItem[]
  readonly pendingStandardRisk: readonly SafeCandidateFactItem[]
  /** not part of the gate, but unusable until evidence is attached */
  readonly pendingEvidence: readonly SafeCandidateFactItem[]
  readonly pendingHighRiskCount: number
  readonly pendingStandardRiskCount: number
  readonly confirmedCount: number
}

function normalizeSubjectCategory(raw: string): SafeSubjectCategory {
  const upper = raw.trim().toUpperCase()
  if (upper === 'COMPANY' || upper === 'PRODUCT' || upper === 'BRAND' || upper === 'FACTORY') {
    return upper
  }
  return 'OTHER'
}

export function classifyFactRiskTier(riskLevel: string): FactRiskTier {
  return riskLevel.trim().toUpperCase() === 'HIGH' ? 'HIGH' : 'STANDARD'
}

export function isPendingCandidateFact(item: Pick<RawMerchantFactItem, 'status' | 'effectiveStatus'>): boolean {
  return item.status === 'DRAFT' || item.effectiveStatus === 'pending'
}

export function groupCandidateFactsByRisk(items: readonly RawMerchantFactItem[]): GroupedCandidateFacts {
  const pendingHighRisk: SafeCandidateFactItem[] = []
  const pendingStandardRisk: SafeCandidateFactItem[] = []
  const pendingEvidence: SafeCandidateFactItem[] = []
  let confirmedCount = 0

  for (const item of items) {
    if (item.effectiveStatus === 'confirmed' && item.status === 'CONFIRMED') {
      confirmedCount += 1
    }
    if (!isPendingCandidateFact(item)) continue

    const riskTier = classifyFactRiskTier(item.riskLevel)
    const lacksEvidence = factNeedsEvidence(item) && !item.evidence?.some((e) => e.counts)
    const [bucket, prefix] = riskTier === 'HIGH' ? [pendingHighRisk, 'HIGH'] : lacksEvidence ? [pendingEvidence, 'EVD'] : [pendingStandardRisk, 'STD']
    const displayRef = `${prefix}-${String(bucket.length + 1).padStart(2, '0')}`
    const cleanedSubject = redactUuidText(item.subjectLabel)

    const safeItem: SafeCandidateFactItem = {
      id: item.id,
      displayRef,
      subjectCategory: normalizeSubjectCategory(item.subjectType),
      subjectLabel: cleanedSubject || null,
      attributeLabel: formatAttributeLabel(item.attributeKey),
      valueDisplay: redactUuidText(item.valueDisplay) || '-',
      riskTier,
      lacksEvidence,
      validUntil: item.validUntil ? redactUuidText(item.validUntil) : null,
    }

    bucket.push(safeItem)
  }

  return {
    pendingHighRisk,
    pendingStandardRisk,
    pendingEvidence,
    pendingHighRiskCount: pendingHighRisk.length,
    pendingStandardRiskCount: pendingStandardRisk.length,
    confirmedCount,
  }
}

/**
 * 严格高风险事实门禁：
 * - 事实账本尚未加载完成或读取报错时，保持失败关闭（返回 false）；
 * - 事实账本就绪且待处理高风险候选事实 100% 归零时返回 true（即便费用预估卡或汇总卡接口失败，也绝不阻断继续向导）。
 */
export function canProceedPastFactGate(input: { readonly factsPhase: PanelPhase; readonly pendingHighRiskCount: number }): boolean {
  return input.factsPhase === 'ready' && input.pendingHighRiskCount === 0
}
