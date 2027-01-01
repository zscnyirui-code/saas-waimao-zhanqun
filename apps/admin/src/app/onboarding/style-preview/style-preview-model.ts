// RSC-safe 纯领域模型（服务端与客户端共享、零硬编码色值、无客户端指令）：
// 承载 /onboarding/style-preview 的内置行业主题映射、36 位 UUID 脱敏、水印诚实状态判定与草稿生成回执分类。
import { ALL_BUILTIN_THEMES, getThemesForIndustry } from '@platform/renderer/builtin-themes'
import type { Theme } from '@platform/sitespec'
import { z } from 'zod'

export const STYLE_SCHEME_KEYS = ['A', 'B', 'C'] as const
export type StyleSchemeKey = (typeof STYLE_SCHEME_KEYS)[number]

export type LegacyOnboardingThemeSlug = 'technical' | 'architectural' | 'catalog'

export const PREVIEW_VIEWPORT_KEYS = ['desktop', 'mobile'] as const
export type PreviewViewportKey = (typeof PREVIEW_VIEWPORT_KEYS)[number]

export const STYLE_PREVIEW_PAGE_KEYS = ['home', 'products', 'company', 'certificates', 'faq', 'contact'] as const
export type StylePreviewPageKey = (typeof STYLE_PREVIEW_PAGE_KEYS)[number]

export type ContextLoadPhase = 'loading' | 'ready' | 'error'
export type DraftGenerationPhase = 'idle' | 'generating' | 'ai_ready' | 'template_fallback' | 'error'
export type GenerateErrorKind = 'unauthorized' | 'forbidden' | 'validation_failed' | 'server_failed'

const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SAFE_SHORT_TOKEN_RE = /[^A-Za-z0-9]/g

export function isValidUuidString(value: unknown): value is string {
  return typeof value === 'string' && UUID_EXACT_RE.test(value)
}

/** 抹除任意文本中可能潜藏的 36 位内部 UUID，保证全 DOM textContent 与 innerHTML 零 UUID 泄漏 */
export function redactUuidText(input: string | null | undefined): string {
  if (!input) return ''
  return input.replace(UUID_GLOBAL_RE, 'REF-REDACTED').trim()
}

/** 将内部 ID 转换为无泄漏 6 位大写短参考码（如 DRF-707788） */
export function toShortRef(rawId: string | null | undefined, prefix: string): string {
  const safePrefix = prefix.replace(SAFE_SHORT_TOKEN_RE, '').toUpperCase().slice(0, 6) || 'REF'
  const cleaned = (rawId ?? '').replace(SAFE_SHORT_TOKEN_RE, '').toUpperCase()
  const token = (cleaned.slice(0, 6) || '000001').padEnd(6, '0')
  return `${safePrefix}-${token}`
}

export function normalizeStyleScheme(raw: string | null | undefined): StyleSchemeKey {
  if (!raw) return 'A'
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'b' || normalized === 'architectural' || normalized === 'showroom') return 'B'
  if (normalized === 'c' || normalized === 'catalog' || normalized === 'clean') return 'C'
  return 'A'
}

export function schemeToThemeSlug(scheme: StyleSchemeKey): LegacyOnboardingThemeSlug {
  if (scheme === 'B') return 'architectural'
  if (scheme === 'C') return 'catalog'
  return 'technical'
}

export function normalizePreviewViewport(raw: string | null | undefined): PreviewViewportKey {
  if (!raw) return 'desktop'
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'mobile' || normalized === '390' || normalized === '390px') return 'mobile'
  return 'desktop'
}

export interface StyleSchemeLayoutContract {
  readonly header: 'split' | 'centered' | 'classic'
  readonly hero: 'boxed' | 'split' | 'full-bleed'
  readonly productCard: 'overlay' | 'side-by-side' | 'image-top'
  readonly footer: 'centered' | 'compact' | 'columns'
}

export interface StyleSchemeProfile {
  readonly scheme: StyleSchemeKey
  readonly themeSlug: LegacyOnboardingThemeSlug
  readonly builtinThemeId: string
  readonly industry: string
  readonly containerPx: number
  readonly sectionDensity: 'compact' | 'spacious' | 'normal'
  readonly layout: StyleSchemeLayoutContract
}

function pickIndustryThemeForArchetype(
  industryThemes: readonly Theme[],
  fallbackThemes: readonly Theme[],
  targetHero: StyleSchemeLayoutContract['hero'],
  fallbackId: string,
): Theme | undefined {
  return (
    industryThemes.find((t) => t.layout.hero === targetHero) ?? industryThemes[0] ?? fallbackThemes.find((t) => t.id === fallbackId) ?? ALL_BUILTIN_THEMES[0]
  )
}

/**
 * 将 A（工业专业）/ B（现代展厅）/ C（简约目录）三套方案绑定到 @platform/renderer/builtin-themes 内置主题库，
 * 仅暴露结构化版式与间距参数，不向下游组件传递任何十六进制或 rgb 色值，严格遵循 Tokens v2。
 */
export function resolveStyleSchemeProfiles(industryCode: string | null | undefined): readonly [StyleSchemeProfile, StyleSchemeProfile, StyleSchemeProfile] {
  const safeIndustry = redactUuidText(industryCode ?? '') || 'lighting'
  const matchedThemes = getThemesForIndustry(safeIndustry)
  const lightingFallbacks = getThemesForIndustry('lighting')

  const themeA = pickIndustryThemeForArchetype(matchedThemes, lightingFallbacks, 'boxed', 'lighting-industrial')
  const themeB = pickIndustryThemeForArchetype(matchedThemes, lightingFallbacks, 'split', 'lighting-architectural')
  const themeC = pickIndustryThemeForArchetype(matchedThemes, lightingFallbacks, 'full-bleed', 'lighting-studio')

  return [
    {
      scheme: 'A',
      themeSlug: 'technical',
      builtinThemeId: themeA?.id ?? 'lighting-industrial',
      industry: themeA?.industry ?? safeIndustry,
      containerPx: themeA?.tokens.spacing.container ?? 1280,
      sectionDensity: 'compact',
      layout: {
        header: 'split',
        hero: 'boxed',
        productCard: 'overlay',
        footer: 'centered',
      },
    },
    {
      scheme: 'B',
      themeSlug: 'architectural',
      builtinThemeId: themeB?.id ?? 'lighting-architectural',
      industry: themeB?.industry ?? safeIndustry,
      containerPx: themeB?.tokens.spacing.container ?? 1320,
      sectionDensity: 'spacious',
      layout: {
        header: 'centered',
        hero: 'split',
        productCard: 'side-by-side',
        footer: 'compact',
      },
    },
    {
      scheme: 'C',
      themeSlug: 'catalog',
      builtinThemeId: themeC?.id ?? 'lighting-studio',
      industry: themeC?.industry ?? safeIndustry,
      containerPx: themeC?.tokens.spacing.container ?? 1200,
      sectionDensity: 'normal',
      layout: {
        header: 'classic',
        hero: 'full-bleed',
        productCard: 'image-top',
        footer: 'columns',
      },
    },
  ]
}

/** The schemes to offer: a trade with one theme of its own has one, not the same theme three times */
export function offeredStyleProfiles(industryCode: string | null | undefined): readonly StyleSchemeProfile[] {
  const profiles = resolveStyleSchemeProfiles(industryCode)
  return profiles.filter((p, at) => profiles.findIndex((q) => q.builtinThemeId === p.builtinThemeId) === at)
}

const onboardingMarketsSchema = z.object({
  session: z
    .object({
      id: z.string().min(1),
      status: z.enum(['IN_PROGRESS', 'COMPLETED']),
      currentStep: z.string().min(1),
      completedSteps: z.array(z.string()),
      industryCode: z.string().nullable().optional(),
      businessType: z.string().nullable().optional(),
      targetMarkets: z.array(z.string()).optional(),
      siteLocales: z.array(z.string()).optional(),
      defaultLocale: z.string().nullable().optional(),
    })
    .nullable(),
})

const merchantFactItemSchema = z.object({
  id: z.string().min(1),
  subjectType: z.string().min(1),
  subjectId: z.string().nullable().optional(),
  subjectLabel: z.string().nullable().optional(),
  attributeKey: z.string().min(1),
  valueDisplay: z.string(),
  effectiveStatus: z.enum(['pending', 'confirmed', 'expired', 'rejected', 'superseded']),
  effectiveExpired: z.boolean(),
})

const merchantFactsSnapshotSchema = z.object({
  counts: z.object({
    pending: z.number().int().nonnegative(),
    confirmed: z.number().int().nonnegative(),
    expired: z.number().int().nonnegative(),
    rejected: z.number().int().nonnegative(),
  }),
  items: z.array(merchantFactItemSchema),
})

const releasesSnapshotSchema = z.object({
  site: z
    .object({
      id: z.string().min(1),
      defaultLocale: z.string(),
      locales: z.array(z.string()),
      currentReleaseId: z.string().nullable(),
      draftPageCount: z.number().int().nonnegative(),
    })
    .nullable(),
  releases: z.array(
    z.object({
      id: z.string().min(1),
      version: z.number().int().nonnegative(),
      status: z.string().min(1),
    }),
  ),
})

export interface ConfirmedFactPreviewItem {
  readonly shortRef: string
  readonly subjectLabel: string
  readonly attributeLabel: string
  readonly valueDisplay: string
}

export interface StylePreviewMarketsContext {
  readonly sessionShortRef: string | null
  readonly industryCode: string | null
  readonly targetMarkets: readonly string[]
  readonly siteLocales: readonly string[]
}

export interface StylePreviewFactsContext {
  readonly confirmedCount: number
  readonly pendingCount: number
  readonly confirmedItems: readonly ConfirmedFactPreviewItem[]
}

export interface StylePreviewReleasesContext {
  readonly hasLiveRelease: boolean
  readonly draftPageCount: number
}

function humanizeAttributeKey(rawKey: string): string {
  const safe = redactUuidText(rawKey)
  if (!safe) return 'Attribute'
  return safe
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function cleanRedactedLabel(raw: string | null | undefined, fallback: string): string {
  const cleaned = redactUuidText(raw)
    .replace(/\(\s*REF-REDACTED\s*\)/g, '')
    .replace(/\bREF-REDACTED\b/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return cleaned || fallback
}

export function parseOnboardingMarketsContext(raw: unknown): StylePreviewMarketsContext | null {
  const parsed = onboardingMarketsSchema.safeParse(raw)
  if (!parsed.success) return null
  const session = parsed.data.session
  if (!session) {
    return {
      sessionShortRef: null,
      industryCode: null,
      targetMarkets: [],
      siteLocales: [],
    }
  }
  const industryCode = cleanRedactedLabel(session.industryCode ?? null, '') || null
  const targetMarkets = (session.targetMarkets ?? []).map((m) => redactUuidText(m).toUpperCase()).filter((m) => /^[A-Z]{2}$/.test(m))
  const siteLocales = (session.siteLocales ?? []).map((loc) => redactUuidText(loc)).filter((loc) => /^[a-zA-Z]{2}(?:-[a-zA-Z]{2,4})?$/.test(loc))

  return {
    sessionShortRef: toShortRef(session.id, 'SES'),
    industryCode,
    targetMarkets,
    siteLocales,
  }
}

export function parseMerchantFactsContext(raw: unknown): StylePreviewFactsContext | null {
  const parsed = merchantFactsSnapshotSchema.safeParse(raw)
  if (!parsed.success) return null
  const confirmedItems: ConfirmedFactPreviewItem[] = parsed.data.items
    .filter((item) => item.effectiveStatus === 'confirmed' && !item.effectiveExpired)
    .slice(0, 4)
    .map((item, idx) => ({
      shortRef: `FCT-0${idx + 1}`,
      subjectLabel: cleanRedactedLabel(item.subjectLabel ?? null, item.subjectType),
      attributeLabel: humanizeAttributeKey(item.attributeKey),
      valueDisplay: cleanRedactedLabel(item.valueDisplay, '—'),
    }))

  return {
    confirmedCount: parsed.data.counts.confirmed,
    pendingCount: parsed.data.counts.pending,
    confirmedItems,
  }
}

export function parseReleasesContext(raw: unknown): StylePreviewReleasesContext | null {
  const parsed = releasesSnapshotSchema.safeParse(raw)
  if (!parsed.success) return null
  const hasLiveBySite = Boolean(parsed.data.site?.currentReleaseId)
  const hasLiveByRow = parsed.data.releases.some((rel) => rel.status.toUpperCase() === 'LIVE')
  return {
    hasLiveRelease: hasLiveBySite || hasLiveByRow,
    draftPageCount: parsed.data.site?.draftPageCount ?? 0,
  }
}

export interface WatermarkEvaluationResult {
  readonly isCommercialUnlocked: boolean
  readonly mandatoryPrepublishNotice: boolean
  readonly showCanvasWatermarkOverlay: boolean
  readonly usesSamplePlaceholders: boolean
}

export function evaluateWatermarkState(input: {
  readonly hasLiveRelease: boolean
  readonly firstFundCompleted: boolean
  readonly watermarkOverlayToggle: boolean
  readonly confirmedFactsCount: number | null
}): WatermarkEvaluationResult {
  const isCommercialUnlocked = input.hasLiveRelease && input.firstFundCompleted
  return {
    isCommercialUnlocked,
    mandatoryPrepublishNotice: !isCommercialUnlocked,
    showCanvasWatermarkOverlay: input.watermarkOverlayToggle,
    usesSamplePlaceholders: (input.confirmedFactsCount ?? 0) === 0 || input.watermarkOverlayToggle,
  }
}

const generateDraftSuccessSchema = z.object({
  mode: z.enum(['ai_generated', 'template_fallback']).optional(),
  aiRewritten: z.boolean().optional(),
  draftId: z.string().min(1).optional(),
  pages: z.array(z.string().min(1)).optional(),
})

export type GenerateDraftClassification =
  | {
      readonly outcome: 'ai_ready'
      readonly draftRef: string
      readonly aiRewritten: true
      readonly pages: readonly StylePreviewPageKey[]
    }
  | {
      readonly outcome: 'template_fallback'
      readonly draftRef: string
      readonly aiRewritten: false
      readonly pages: readonly StylePreviewPageKey[]
    }
  | {
      readonly outcome: 'error'
      readonly errorKind: GenerateErrorKind
    }

function normalizePageKeys(pages: readonly string[] | undefined): readonly StylePreviewPageKey[] {
  if (!pages || pages.length === 0) return STYLE_PREVIEW_PAGE_KEYS
  const valid = pages.filter((p): p is StylePreviewPageKey => (STYLE_PREVIEW_PAGE_KEYS as readonly string[]).includes(p))
  return valid.length > 0 ? valid : STYLE_PREVIEW_PAGE_KEYS
}

/**
 * 诚实分类 POST /api/onboarding/generate 回执：
 * - 404 / 501 / 503 或 2xx aiRewritten=false / mode='template_fallback'：诚实降级为内置行业模板骨架直出预览（未经 AI 改写）；
 * - 401 / 403 / 400 / 422 / 500：如实返回对应错误分类，绝不伪造已生成；
 * - 2xx 且明确标记 aiRewritten=true / mode='ai_generated'：进入权威 AI 草稿就绪态并脱敏草稿参考码。
 */
export function classifyGenerateDraftResponse(status: number, rawBody: unknown): GenerateDraftClassification {
  if (status === 401) return { outcome: 'error', errorKind: 'unauthorized' }
  if (status === 403) return { outcome: 'error', errorKind: 'forbidden' }
  if (status === 400 || status === 422) return { outcome: 'error', errorKind: 'validation_failed' }

  if (status === 404 || status === 501 || status === 503) {
    return {
      outcome: 'template_fallback',
      draftRef: 'TPL-BUILTIN',
      aiRewritten: false,
      pages: STYLE_PREVIEW_PAGE_KEYS,
    }
  }

  if (status < 200 || status >= 300) {
    return { outcome: 'error', errorKind: 'server_failed' }
  }

  const parsed = generateDraftSuccessSchema.safeParse(rawBody)
  if (!parsed.success) {
    return { outcome: 'error', errorKind: 'server_failed' }
  }

  const { mode, aiRewritten, draftId, pages } = parsed.data
  const normalizedPages = normalizePageKeys(pages)

  if (mode === 'template_fallback' || aiRewritten === false) {
    return {
      outcome: 'template_fallback',
      draftRef: draftId ? toShortRef(draftId, 'TPL') : 'TPL-BUILTIN',
      aiRewritten: false,
      pages: normalizedPages,
    }
  }

  if (mode === 'ai_generated' || aiRewritten === true) {
    return {
      outcome: 'ai_ready',
      draftRef: toShortRef(draftId ?? 'DRAFT01', 'DRF'),
      aiRewritten: true,
      pages: normalizedPages,
    }
  }

  return { outcome: 'error', errorKind: 'server_failed' }
}
