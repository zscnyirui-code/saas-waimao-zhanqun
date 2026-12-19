import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

/**
 * UI-WW-04 买家站模板详情（/templates/[slug]）与公开帮助文档详情（/help/[slug]）纯 RSC 领域模型：
 * - 无客户端边界依赖，零硬编码色值；
 * - 严格单段小写 slug 白名单校验（拒绝空值、首尾空白、大小写漂移、路径穿越与脚本片段）；
 * - 统一构造安全的 `/join?template=<slug>` 入驻向导链接。
 */

const SINGLE_SEGMENT_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export const STATIC_TEMPLATE_SLUGS = ['lighting', 'appliances'] as const
export type TemplateSlug = (typeof STATIC_TEMPLATE_SLUGS)[number]

export const STATIC_HELP_ARTICLE_SLUGS = ['domain-email', 'payments', 'social-push'] as const
export type HelpArticleSlug = (typeof STATIC_HELP_ARTICLE_SLUGS)[number]

export type DetailPagesMessages = typeof zhCN

export interface TemplateLayoutSection {
  readonly id: string
  readonly badge: string
  readonly title: string
  readonly detail: string
}

export interface TemplatePreviewFeature {
  readonly id: string
  readonly title: string
  readonly detail: string
}

export interface TemplateDetailRecord {
  readonly slug: TemplateSlug
  readonly sampleCode: string
  readonly industryCategory: string
  readonly disclaimerBadge: string
  readonly title: string
  readonly summary: string
  readonly joinHref: string
  readonly layoutSections: readonly TemplateLayoutSection[]
  readonly multilingualRtl: {
    readonly heading: string
    readonly localesSummary: string
    readonly rtlReadiness: string
    readonly currencyAndUnits: string
  }
  readonly seoReadiness: {
    readonly heading: string
    readonly staticArchitecture: string
    readonly structuredMetadata: string
    readonly mobileVitals: string
  }
  readonly livePreviewFeatures: readonly TemplatePreviewFeature[]
  readonly peerTemplate: {
    readonly slug: TemplateSlug
    readonly title: string
    readonly industryCategory: string
    readonly href: string
  }
}

export type HelpBadgeTone = 'danger' | 'ok' | 'info'

export interface HelpArticleSection {
  readonly anchorId: string
  readonly stepNumber: string
  readonly heading: string
  readonly body: string
  readonly checklist: readonly string[]
}

export interface HelpArticleRelatedLink {
  readonly slug: HelpArticleSlug
  readonly categoryBadge: string
  readonly readingTimeLabel: string
  readonly title: string
  readonly summary: string
  readonly href: string
}

export interface HelpArticleDetailRecord {
  readonly slug: HelpArticleSlug
  readonly categoryBadge: string
  readonly badgeTone: HelpBadgeTone
  readonly readingTimeLabel: string
  readonly title: string
  readonly summary: string
  readonly guardrailNotice: string
  readonly tocItems: ReadonlyArray<{ readonly anchorId: string; readonly label: string }>
  readonly sections: readonly HelpArticleSection[]
  readonly relatedArticles: readonly HelpArticleRelatedLink[]
}

export function getDetailPagesCopy(locale: string): DetailPagesMessages {
  return locale === 'en' ? en : zhCN
}

export function isKnownTemplateSlug(candidate: string): candidate is TemplateSlug {
  if (typeof candidate !== 'string' || !SINGLE_SEGMENT_SLUG_RE.test(candidate)) {
    return false
  }
  return (STATIC_TEMPLATE_SLUGS as readonly string[]).includes(candidate)
}

export function isKnownHelpArticleSlug(candidate: string): candidate is HelpArticleSlug {
  if (typeof candidate !== 'string' || !SINGLE_SEGMENT_SLUG_RE.test(candidate)) {
    return false
  }
  return (STATIC_HELP_ARTICLE_SLUGS as readonly string[]).includes(candidate)
}

export function buildTemplateJoinHref(slug: string): string {
  if (!isKnownTemplateSlug(slug)) {
    return '/join'
  }
  const params = new URLSearchParams({ template: slug })
  return `/join?${params.toString()}`
}

function normalizeHelpBadgeTone(raw: string): HelpBadgeTone {
  if (raw === 'danger' || raw === 'ok' || raw === 'info') {
    return raw
  }
  return 'info'
}

function buildTemplateRecord(slug: TemplateSlug, copy: DetailPagesMessages): TemplateDetailRecord {
  const entry = copy.templates[slug]
  const peerSlug: TemplateSlug = slug === 'lighting' ? 'appliances' : 'lighting'
  const peerEntry = copy.templates[peerSlug]

  return {
    slug,
    sampleCode: entry.sampleCode,
    industryCategory: entry.industryCategory,
    disclaimerBadge: entry.disclaimerBadge,
    title: entry.title,
    summary: entry.summary,
    joinHref: buildTemplateJoinHref(slug),
    layoutSections: entry.layoutSections,
    multilingualRtl: entry.multilingualRtl,
    seoReadiness: entry.seoReadiness,
    livePreviewFeatures: entry.livePreviewFeatures,
    peerTemplate: {
      slug: peerSlug,
      title: peerEntry.title,
      industryCategory: peerEntry.industryCategory,
      href: `/templates/${peerSlug}`,
    },
  }
}

export function listTemplateDetails(locale: string): readonly TemplateDetailRecord[] {
  const copy = getDetailPagesCopy(locale)
  return STATIC_TEMPLATE_SLUGS.map((slug) => buildTemplateRecord(slug, copy))
}

export function getTemplateDetailBySlug(slug: string, locale: string): TemplateDetailRecord | null {
  if (!isKnownTemplateSlug(slug)) {
    return null
  }
  return buildTemplateRecord(slug, getDetailPagesCopy(locale))
}

function buildHelpArticleRecord(slug: HelpArticleSlug, copy: DetailPagesMessages): HelpArticleDetailRecord {
  const entry = copy.helpArticles[slug]
  const relatedSlugs = STATIC_HELP_ARTICLE_SLUGS.filter((candidate): candidate is HelpArticleSlug => candidate !== slug)

  return {
    slug,
    categoryBadge: entry.categoryBadge,
    badgeTone: normalizeHelpBadgeTone(entry.badgeTone),
    readingTimeLabel: entry.readingTimeLabel,
    title: entry.title,
    summary: entry.summary,
    guardrailNotice: entry.guardrailNotice,
    tocItems: entry.sections.map((section) => ({
      anchorId: section.anchorId,
      label: `${section.stepNumber} · ${section.heading}`,
    })),
    sections: entry.sections,
    relatedArticles: relatedSlugs.map((relSlug) => {
      const relEntry = copy.helpArticles[relSlug]
      return {
        slug: relSlug,
        categoryBadge: relEntry.categoryBadge,
        readingTimeLabel: relEntry.readingTimeLabel,
        title: relEntry.title,
        summary: relEntry.summary,
        href: `/help/${relSlug}`,
      }
    }),
  }
}

export function listHelpArticleDetails(locale: string): readonly HelpArticleDetailRecord[] {
  const copy = getDetailPagesCopy(locale)
  return STATIC_HELP_ARTICLE_SLUGS.map((slug) => buildHelpArticleRecord(slug, copy))
}

export function getHelpArticleBySlug(slug: string, locale: string): HelpArticleDetailRecord | null {
  if (!isKnownHelpArticleSlug(slug)) {
    return null
  }
  return buildHelpArticleRecord(slug, getDetailPagesCopy(locale))
}
