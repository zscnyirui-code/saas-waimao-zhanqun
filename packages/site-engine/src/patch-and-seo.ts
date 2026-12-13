// C4 对话改站受限补丁守卫 + C5 多语言过期译文标记 + C9 反关键词×城市批量造页、JSON-LD、站点地图与 robots.txt。

import { AppError, type FactRecord, isFactUsable, type TrustLevel, trustAllows } from '@platform/core'
import { applyGuardedPatch, type BlockRegistry, type PageData, patchSchema, validatePageData, validateSite } from '@platform/sitespec'
import { canonicalJson } from './shared.ts'
import type { SiteEngine, SiteEngineDeps, StorefrontServingState, StructuredProductSeoInput } from './types.ts'

const PREPOSITION_WORDS = new Set(['in', 'near', 'at', 'around', 'across'])

/** 常见外贸目的地城市与地区词典，辅助识别"关键词 × 城市"批量门页 */
const KNOWN_LOCATION_SLUGS = new Set([
  'berlin',
  'munich',
  'hamburg',
  'frankfurt',
  'cologne',
  'stuttgart',
  'dusseldorf',
  'leipzig',
  'dresden',
  'bremen',
  'hanover',
  'nuremberg',
  'london',
  'manchester',
  'birmingham',
  'paris',
  'lyon',
  'marseille',
  'madrid',
  'barcelona',
  'rome',
  'milan',
  'amsterdam',
  'rotterdam',
  'brussels',
  'vienna',
  'zurich',
  'warsaw',
  'prague',
  'dubai',
  'riyadh',
  'tokyo',
  'osaka',
  'seoul',
  'singapore',
  'bangkok',
  'jakarta',
  'manila',
  'hanoi',
  'ho-chi-minh',
  'sydney',
  'melbourne',
  'toronto',
  'vancouver',
  'new-york',
  'los-angeles',
  'chicago',
  'houston',
  'miami',
  'dallas',
  'atlanta',
  'seattle',
  'boston',
  'phoenix',
  'mexico-city',
  'sao-paulo',
  'johannesburg',
  'cairo',
  'istanbul',
  'moscow',
  'germany',
  'france',
  'uk',
  'usa',
  'canada',
  'australia',
  'spain',
  'italy',
  'netherlands',
  'poland',
  'uae',
  'saudi',
  'vietnam',
  'malaysia',
  'indonesia',
  'thailand',
])

const SPEC_TOKEN_RE = /^\d+(?:\.\d+)?(?:w|kw|mw|v|kv|vac|vdc|k|lm|lux|lx|mm|cm|m|kg|g|l|ml|a|ma|ah|mah|hz|ip\d+)?$/i
const DANGEROUS_MARKUP_RE = /<\s*(?:script|iframe|object|embed)\b|javascript:/i

function containsDangerousMarkup(value: unknown): boolean {
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const cur = stack.pop()
    if (typeof cur === 'string') {
      if (DANGEROUS_MARKUP_RE.test(cur)) return true
      continue
    }
    if (cur === null || typeof cur !== 'object') continue
    if (Array.isArray(cur)) {
      for (const item of cur) stack.push(item)
      continue
    }
    for (const val of Object.values(cur)) {
      stack.push(val)
    }
  }
  return false
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

function serializeFactForPropertyValue(fact: FactRecord): { value: unknown; unitText?: string } {
  const v = fact.value
  switch (v.t) {
    case 'text':
      return { value: v.text }
    case 'number':
      return v.unit ? { value: v.n, unitText: v.unit } : { value: v.n }
    case 'range': {
      const text = v.min !== undefined && v.max !== undefined ? `${v.min}-${v.max}` : v.min !== undefined ? `>= ${v.min}` : `<= ${v.max}`
      return v.unit ? { value: text, unitText: v.unit } : { value: text }
    }
    case 'enum':
      return { value: v.code }
    case 'date':
      return { value: v.date }
    case 'boolean':
      return { value: v.b }
    case 'list':
      return { value: v.items.join(', ') }
  }
}

interface MutablePageRecord {
  id: string
  type: unknown
  route: string
  document: {
    schemaVersion: unknown
    locales: Record<string, unknown>
  }
  [key: string]: unknown
}

function isPageRecordShape(page: unknown): page is MutablePageRecord {
  if (!page || typeof page !== 'object') return false
  const candidate = page as Partial<MutablePageRecord>
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.route === 'string' &&
    !!candidate.document &&
    typeof candidate.document === 'object' &&
    !!candidate.document.locales &&
    typeof candidate.document.locales === 'object' &&
    !Array.isArray(candidate.document.locales)
  )
}

function countInquiryEntriesForLocale(
  settings: { header?: { inquiryButton?: { enabled?: boolean } } } | null,
  pages: readonly Record<string, unknown>[],
  locale: string,
  registry: BlockRegistry,
): number {
  let count = settings?.header?.inquiryButton?.enabled === true ? 1 : 0
  for (const page of pages) {
    if (!isPageRecordShape(page)) continue
    const localeData = page.document.locales[locale]
    if (!localeData) continue
    const validation = validatePageData(localeData, registry)
    count += validation.inquiryEntries
  }
  return count
}

function extractPrepositionPattern(tokens: readonly string[]): { pattern: string; slotValue: string } | null {
  for (let i = 1; i < tokens.length - 1; i += 1) {
    const token = tokens[i]
    if (token && PREPOSITION_WORDS.has(token)) {
      const before = tokens.slice(0, i + 1)
      const after = tokens.slice(i + 1)
      const slotValue = after.join(' ')
      if (!SPEC_TOKEN_RE.test(slotValue)) {
        return {
          pattern: `${before.join(' ')} {*}`,
          slotValue,
        }
      }
    }
  }
  return null
}

function tokenizeRouteForTemplate(route: string): { prefixPath: string; slugTokens: readonly string[] } {
  const cleaned = route
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '')
  if (!cleaned) return { prefixPath: '/', slugTokens: [] }
  const segments = cleaned.split('/')
  const lastSeg = segments[segments.length - 1] ?? ''
  const prefixPath = segments.length > 1 ? `/${segments.slice(0, -1).join('/')}/` : '/'
  const slugTokens = lastSeg.split('-').filter(Boolean)
  return { prefixPath, slugTokens }
}

function tokenizeTitleWords(title: string): readonly string[] {
  return title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

export function createPatchAndSeoHandlers(
  deps: SiteEngineDeps,
): Pick<SiteEngine, 'applySafeConversationPatch' | 'detectProgrammaticDoorwayAbuse' | 'buildProductJsonLd' | 'buildSitemapXml' | 'buildRobotsTxt'> {
  const applySafeConversationPatch: SiteEngine['applySafeConversationPatch'] = (input) => {
    // C4-03/08：读取每项内容前先核对操作列表格式；后续内容校验仍检查原始输入。
    const parsed = patchSchema.safeParse(input.operations)
    if (!parsed.success) throw new AppError('validation_failed', 'invalid patch', { issues: parsed.error.issues })

    for (const op of input.operations) {
      if (op.value !== undefined && containsDangerousMarkup(op.value)) {
        throw new AppError('validation_failed', 'patch contains disallowed script or embedded markup')
      }
    }

    // 构造深拷贝，绝不修改调用方传入的原对象
    const updatedSite = structuredClone({
      settings: input.site.settings,
      pages: input.site.pages,
    }) as {
      settings: unknown
      pages: Record<string, unknown>[]
    }

    // 修改前先校验整站必需页面、法律链接与基本结构完整
    const preValidation = validateSite(updatedSite, deps.blockRegistry)
    if (!preValidation.ok || !preValidation.settings) {
      throw new AppError('validation_failed', 'site is missing required structure or pages', {
        issues: preValidation.issues.filter((issue) => issue.level === 'error'),
      })
    }

    const targetPage = updatedSite.pages.find((page) => isPageRecordShape(page) && page.id === input.pageId)
    if (!isPageRecordShape(targetPage)) {
      throw new AppError('validation_failed', `page ${input.pageId} not found or invalid`)
    }

    const currentLocaleData = targetPage.document.locales[input.locale]
    if (!currentLocaleData) {
      throw new AppError('validation_failed', `locale ${input.locale} not found on page ${input.pageId}`)
    }

    const beforeCanonical = canonicalJson(currentLocaleData)

    // C4-03 / C4-05：复用 @platform/sitespec 受限补丁守卫（限制仅动 /content 与 /root/props，校验全部区块白名单与纯文本约束）
    const patched = applyGuardedPatch(currentLocaleData as PageData, input.operations, deps.blockRegistry)
    targetPage.document.locales[input.locale] = patched.data

    // 修改后整站复验（守卫唯一询盘入口、法律链接、站内断链、必需页面）
    const postValidation = validateSite(updatedSite, deps.blockRegistry)
    if (!postValidation.ok || !postValidation.settings) {
      throw new AppError('validation_failed', 'patched site violates site-level constraints', {
        issues: postValidation.issues.filter((issue) => issue.level === 'error'),
      })
    }

    // 针对目标语言也核对至少存在一个询盘入口（防止非默认语言把唯一 InquiryForm 删掉）
    if (countInquiryEntriesForLocale(postValidation.settings, updatedSite.pages, input.locale, deps.blockRegistry) === 0) {
      throw new AppError('validation_failed', 'cannot remove the last inquiry entry of the site')
    }

    // C5-05：仅当修改源语言（defaultLocale）且页面内容确实变更时，将该页其余已存在译文语言标为过期
    const afterCanonical = canonicalJson(patched.data)
    const changed = input.operations.length > 0 && beforeCanonical !== afterCanonical
    const defaultLocale = postValidation.settings.defaultLocale

    const staleLocalesForPage =
      changed && input.locale === defaultLocale
        ? Object.keys(targetPage.document.locales).filter((loc) => loc !== defaultLocale && targetPage.document.locales[loc] !== undefined)
        : []

    return {
      updatedSite,
      staleLocalesForPage,
    }
  }

  const detectProgrammaticDoorwayAbuse: SiteEngine['detectProgrammaticDoorwayAbuse'] = (routesAndTitles) => {
    if (routesAndTitles.length < 5) {
      return { abusive: false }
    }

    // 1. 检查路由中的介词+地点模板（如 /led-light-in-{city}）
    const routePrepGroups = new Map<string, Set<string>>()
    const titlePrepGroups = new Map<string, Set<string>>()

    for (const item of routesAndTitles) {
      const { prefixPath, slugTokens } = tokenizeRouteForTemplate(item.route)
      const prepHit = extractPrepositionPattern(slugTokens)
      if (prepHit) {
        const key = `${prefixPath}${prepHit.pattern.replace(/\s+/g, '-').replace(/-\{\*\}/, '-{*}')}`
        const slots = routePrepGroups.get(key) ?? new Set<string>()
        slots.add(prepHit.slotValue)
        routePrepGroups.set(key, slots)
      }

      const titleWords = tokenizeTitleWords(item.title)
      const titleHit = extractPrepositionPattern(titleWords)
      if (titleHit) {
        const slots = titlePrepGroups.get(titleHit.pattern) ?? new Set<string>()
        slots.add(titleHit.slotValue)
        titlePrepGroups.set(titleHit.pattern, slots)
      }
    }

    for (const [pattern, slots] of routePrepGroups.entries()) {
      if (slots.size >= 5) {
        return { abusive: true, matchedPattern: pattern }
      }
    }
    for (const [pattern, slots] of titlePrepGroups.entries()) {
      if (slots.size >= 5) {
        return { abusive: true, matchedPattern: pattern }
      }
    }

    // 2. 检查“路由单槽位 + 标题单槽位”同步程序化批量复制模式（如无介词的城市组合页）
    const jointGroups = new Map<string, { slots: Set<string>; locationHits: number; routePattern: string }>()

    for (const item of routesAndTitles) {
      const { prefixPath, slugTokens } = tokenizeRouteForTemplate(item.route)
      const titleWords = tokenizeTitleWords(item.title)
      if (slugTokens.length < 2 || titleWords.length < 2) continue

      for (let i = 0; i < slugTokens.length; i += 1) {
        const routeSlot = slugTokens[i]
        if (!routeSlot || SPEC_TOKEN_RE.test(routeSlot)) continue
        const rTokens = [...slugTokens]
        rTokens[i] = '{*}'
        const routePattern = `${prefixPath}${rTokens.join('-')}`

        for (let j = 0; j < titleWords.length; j += 1) {
          const titleSlot = titleWords[j]
          if (!titleSlot || SPEC_TOKEN_RE.test(titleSlot)) continue
          if (titleSlot !== routeSlot && !routeSlot.includes(titleSlot)) continue

          const tWords = [...titleWords]
          tWords[j] = '{*}'
          const titlePattern = tWords.join(' ')
          const jointKey = `${routePattern} || ${titlePattern}`

          const entry = jointGroups.get(jointKey) ?? { slots: new Set<string>(), locationHits: 0, routePattern }
          if (!entry.slots.has(routeSlot)) {
            entry.slots.add(routeSlot)
            if (KNOWN_LOCATION_SLUGS.has(routeSlot)) {
              entry.locationHits += 1
            }
          }
          jointGroups.set(jointKey, entry)
        }
      }
    }

    for (const group of jointGroups.values()) {
      if ((group.locationHits >= 3 && group.slots.size >= 5) || group.slots.size >= 6) {
        return { abusive: true, matchedPattern: group.routePattern }
      }
    }

    return { abusive: false }
  }

  const buildProductJsonLd: SiteEngine['buildProductJsonLd'] = (input: StructuredProductSeoInput) => {
    const today = new Date().toISOString().slice(0, 10)

    // C9-02：严格只将已确认且未到期的事实写入结构化数据
    const confirmedProperties: Record<string, unknown>[] = []
    for (const fact of input.confirmedFacts) {
      const usable = isFactUsable({ status: fact.status, valid_until: fact.validUntil }, today)
      if (!usable) continue
      const formatted = serializeFactForPropertyValue(fact)
      confirmedProperties.push({
        '@type': 'PropertyValue',
        name: fact.attributeKey,
        value: formatted.value,
        ...(formatted.unitText ? { unitText: formatted.unitText } : {}),
      })
    }

    const jsonLd: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      sku: input.slug,
      name: input.name,
      description: input.description,
      ...(confirmedProperties.length > 0 ? { additionalProperty: confirmedProperties } : {}),
    }

    // C9-02：仅当公开价格存在时输出 Offer，且绝不输出虚构 aggregateRating / review
    if (input.publicPrice) {
      jsonLd.offers = {
        '@type': 'Offer',
        price: input.publicPrice.amountMajor,
        priceCurrency: input.publicPrice.currency,
        availability: 'https://schema.org/InStock',
      }
    }

    return jsonLd
  }

  const buildSitemapXml: SiteEngine['buildSitemapXml'] = (baseUrl, routes) => {
    const origin = baseUrl.trim().replace(/\/+$/, '')
    const items = routes
      .map((entry) => {
        const cleanPath = entry.path.startsWith('/') ? entry.path : `/${entry.path}`
        const loc = `${origin}${cleanPath}`
        return `  <url>\n    <loc>${escapeXml(loc)}</loc>\n    <lastmod>${escapeXml(entry.lastModDate)}</lastmod>\n  </url>`
      })
      .join('\n')

    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items}\n</urlset>`
  }

  const buildRobotsTxt: SiteEngine['buildRobotsTxt'] = (input: { baseUrl: string; trustLevel: TrustLevel; servingState: StorefrontServingState }) => {
    const origin = input.baseUrl.trim().replace(/\/+$/, '')
    const canIndex = trustAllows(input.trustLevel, 'site.indexable') && input.servingState === 'NORMAL'
    if (!canIndex) {
      return 'User-agent: *\nDisallow: /'
    }
    return `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml`
  }

  return {
    applySafeConversationPatch,
    detectProgrammaticDoorwayAbuse,
    buildProductJsonLd,
    buildSitemapXml,
    buildRobotsTxt,
  }
}
