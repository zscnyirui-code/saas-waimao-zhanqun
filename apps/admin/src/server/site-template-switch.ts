// /site/templates: switch the site's base template suite (materializing promised 8-page draft suite & rearranging draft blocks)
// or update its inquiry accent preset. Writes draft tables (site.settings + draft page/page_version) only; never auto-publishes live.

import { AppError, isSiteLocale, type SiteLocale, scanFactRefs } from '@platform/core'
import { parseIndustry } from '@platform/core/industries'
import type { Db, Tx } from '@platform/db'
import { blockDevices } from '@platform/renderer/block-devices'
import { BUILTIN_DEMOS, type BuiltinDemo, type DemoBlock, demoSection, getBuiltinDemo, lookProps, TRADE_HEADLINES } from '@platform/renderer/builtin-demos'
import { type BuiltinSiteTemplate, FULL_BUILTIN_SITE_TEMPLATES, type SiteTemplateId, type TemplateBlockRef } from '@platform/renderer/builtin-site-templates'
import { ALL_BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import {
  applyOverrides,
  checkContrast,
  coreRegistry,
  DEVICES,
  type Device,
  normalizeStoredDocument,
  type PageData,
  type PageType,
  SINGLETON_PAGE_TYPES,
  type ThemeOverrides,
  themeOverridesSchema,
} from '@platform/sitespec'
import { z } from 'zod'
import { fromPuckData } from '@/editor/puck-data'
import { sampleProps } from '@/editor/section-catalog'
import { walkAll } from '@/editor/tree'
import { companyNameFor, loadCompanyNames } from './company-names.ts'
import { buildDefaultCompliancePage } from './merchant-site-compile.ts'
import { starterProductList } from './onboarding-generate.ts'
import { countInquiryEntries, displayFactValue, insertVersion } from './pages.ts'
import { storedAtSetup } from './published-company-names.ts'
import type { AdminSession } from './session.ts'

// Each pair meets 4.5:1.
const ACCENTS = {
  indigo: '#3730a3',
  ocean: '#075985',
  emerald: '#065f46',
  amber: '#92400e',
} as const
const ON_ACCENT = '#ffffff'

export const templateSwitchSchema = z.strictObject({
  themeId: z.string(),
  templateSlug: z.string().optional(),
  mode: z.enum(['switch_template', 'accent_only']),
  inquiryAccentPreset: z.enum(['indigo', 'ocean', 'emerald', 'amber']),
  applyScope: z.literal('draft_only'),
  rearrangeBlocks: z.boolean(),
  // The colors and fonts to keep on top of the theme. Left out, the site keeps its own where they stay readable.
  overrides: themeOverridesSchema.optional(),
  publish: z.literal(false),
  baseUpdatedAt: z.string(),
})

type TemplateSuitePageKind = 'home' | 'products' | 'product' | 'factory' | 'certifications' | 'oem' | 'resources' | 'contact'

interface TemplateSuitePageDescriptor {
  readonly kind: TemplateSuitePageKind
  readonly route: string
  readonly pageType: PageType
  readonly titleEn: string
  readonly titleZh: string
  readonly requiresInquiryForm: boolean
}

const TEMPLATE_SUITE_PAGES: readonly TemplateSuitePageDescriptor[] = [
  { kind: 'home', route: '/', pageType: 'HOME', titleEn: 'Home', titleZh: '首页', requiresInquiryForm: true },
  { kind: 'products', route: '/products', pageType: 'CUSTOM', titleEn: 'Product Catalog', titleZh: '产品目录', requiresInquiryForm: false },
  { kind: 'product', route: '/products/flagship', pageType: 'CUSTOM', titleEn: 'Product Detail', titleZh: '产品详情', requiresInquiryForm: true },
  { kind: 'factory', route: '/factory', pageType: 'FACTORY', titleEn: 'Company Profile', titleZh: '企业介绍', requiresInquiryForm: false },
  {
    kind: 'certifications',
    route: '/certifications',
    pageType: 'CUSTOM',
    titleEn: 'Quality & Certifications',
    titleZh: '质量认证',
    requiresInquiryForm: false,
  },
  { kind: 'oem', route: '/oem', pageType: 'OEM', titleEn: 'Case Showcase & OEM', titleZh: '案例展示与定制', requiresInquiryForm: false },
  { kind: 'resources', route: '/resources', pageType: 'FAQ', titleEn: 'FAQ & Resources', titleZh: '常见问答', requiresInquiryForm: false },
  { kind: 'contact', route: '/contact', pageType: 'CONTACT', titleEn: 'Contact & Inquiry', titleZh: '联系询盘', requiresInquiryForm: true },
]

const accentPreset = (overrides: ThemeOverrides) => Object.entries(ACCENTS).find(([, hex]) => hex === overrides.color?.accent)?.[0]
export const REVISION = `to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

function nextUniqueBlockId(baseId: string, usedIds: Set<string>): string {
  if (!usedIds.has(baseId)) {
    usedIds.add(baseId)
    return baseId
  }
  let n = 2
  while (usedIds.has(`${baseId}-${n}`)) n += 1
  const candidate = `${baseId}-${n}`
  usedIds.add(candidate)
  return candidate
}

// Figma style names that are not the registry variant slug itself. Hero/ProductGrid follow
// FIGMA_LAYOUT_MAP in builtin-site-templates.ts; the rest are the same layout under the
// registry's name. A style with no entry and no slug match keeps no _variant, so the
// compiler falls back to theme.blockVariants / the first declared variant.
const FIGMA_STYLE_VARIANT_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  Announcement: { Notice: 'bar', Promo: 'bar', 'Trade Show': 'bar' },
  Hero: { Centered: 'full-bleed', Stats: 'split', Form: 'split' },
  ProductGrid: { Grid: 'image-top', 'Spec Cards': 'image-top', Featured: 'side-by-side' },
  PageHeader: { Facts: 'banded' },
  CaseStudies: { Grid: 'cards', Split: 'alternating', Regions: 'cards' },
  Pricing: { 'Service Tiers': 'cards', 'Sample Offer': 'cards', 'Price Ladder': 'table' },
  SocialFollow: { 'Follow Bar': 'bar' },
  SocialFeed: { Feed: 'grid' },
}

/** Template figmaStyle -> registry _variant, only where the block declares that variant. */
export function resolveTemplateBlockVariant(blockType: string, figmaStyle: string | undefined): string | undefined {
  if (!figmaStyle) return undefined
  const declared = FULL_BLOCK_REGISTRY.get(blockType)?.variants ?? []
  if (declared.length === 0) return undefined
  const slug = figmaStyle
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (declared.includes(slug)) return slug
  const alias = FIGMA_STYLE_VARIANT_ALIASES[blockType]?.[figmaStyle]
  return alias && declared.includes(alias) ? alias : undefined
}

type StarterParams = {
  readonly blockType: string
  readonly figmaStyle?: string
  readonly baseId: string
  readonly usedIds: Set<string>
  readonly pageMeta: TemplateSuitePageDescriptor
  readonly locale: SiteLocale
  readonly industry?: string
}

/**
 * The content a template's section starts with: the library's sample for it, on every page and in every look, which
 * publishes as it is. The samples are written in English, Simplified and Traditional Chinese; a page in any other language
 * starts from the English ones.
 */
function starterContent(params: StarterParams): Record<string, unknown> | null {
  const { blockType, figmaStyle, pageMeta, locale, industry } = params
  const def = FULL_BLOCK_REGISTRY.get(blockType)
  if (!def) return null
  const isZh = locale.startsWith('zh')
  // the template says which look; the sample's own look is for the library
  const { _variant: _look, ...content } = sampleProps(def, locale === 'zh-CN' || locale === 'zh-TW' ? locale : 'en')

  if (blockType === 'Announcement' && (figmaStyle === 'Notice' || figmaStyle === 'Promo')) content.tone = figmaStyle.toLowerCase()
  const pageName = isZh ? pageMeta.titleZh : pageMeta.titleEn
  if (blockType === 'PageHeader') content.title = pageName
  if (blockType === 'Hero') {
    const opening = pageMeta.kind === 'home' && industry ? TRADE_HEADLINES[industry] : undefined
    content.headline = opening ? opening[isZh ? 1 : 0] : pageName
  }
  if (blockType === 'CertificateWall') content.title ??= isZh ? '资质认证' : 'Certifications'
  return content
}

/** The blocks' own examples under the page's name, which is all a template wrote before it used the library's samples */
function exampleContent({ blockType, figmaStyle, pageMeta, locale }: StarterParams): Record<string, unknown> | null {
  const def = FULL_BLOCK_REGISTRY.get(blockType)
  if (!def) return null
  const content = structuredClone(def.defaults) as Record<string, unknown>
  const isZh = locale.startsWith('zh')
  const pageName = isZh ? pageMeta.titleZh : pageMeta.titleEn
  if (blockType === 'Announcement' && (figmaStyle === 'Notice' || figmaStyle === 'Promo')) content.tone = figmaStyle.toLowerCase()
  if (blockType === 'PageHeader') content.title = pageName
  if (blockType === 'Hero') content.headline = pageName
  if (blockType === 'CertificateWall') content.title = isZh ? '资质认证' : 'Certifications'
  if (blockType === 'InquiryForm') {
    content.title = isZh ? '获取报价与工程方案' : 'Request a Quote'
    content.submitLabel = isZh ? '发送询盘' : 'Send Inquiry'
    content.successMessage = isZh ? '感谢询盘，我们将尽快与您联系。' : 'Thank you. Our team will respond shortly.'
    content.consentText = isZh
      ? '提交即同意我们仅在回复本次商务询盘范围内处理您的联系方式。'
      : 'By submitting this form you agree that we process your contact details to reply.'
  }
  return content
}

function buildStarterTemplateBlock(params: StarterParams): PageData['content'][number] | null {
  const { blockType, figmaStyle, baseId, usedIds } = params
  if (blockType === 'Header' || blockType === 'Footer') return null
  const content = starterContent(params)
  if (!content) return null
  const variant = resolveTemplateBlockVariant(blockType, figmaStyle)
  return {
    type: blockType,
    props: {
      ...content,
      id: nextUniqueBlockId(baseId, usedIds),
      _v: FULL_BLOCK_REGISTRY.get(blockType)?.version ?? 1,
      ...(variant ? { _variant: variant } : {}),
    } as PageData['content'][number]['props'],
  }
}

const isBlank = (v: unknown): boolean => v === undefined || v === null || v === '' || v === false || (typeof v === 'object' && Object.values(v).every(isBlank))

/** Equal apart from fields that are missing on one side and blank on the other, which the editor adds when it saves */
function sameContent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b) || (isBlank(a) && isBlank(b))) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>]
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((key) => sameContent(x[key], y[key]))
}

const looksOf = (type: string): readonly string[] => FULL_BLOCK_REGISTRY.get(type)?.variants ?? []

type Section = PageData['content'][number]

/** A section's content without what a design chooses anew: ids, versions and looks, also of the sections inside it */
function bare(block: Section): Record<string, unknown> {
  const { id: _id, _v, _variant, look: _look, ...own } = block.props as Record<string, unknown>
  for (const slot of FULL_BLOCK_REGISTRY.get(block.type)?.slots ?? []) {
    const inside = own[slot]
    if (Array.isArray(inside)) own[slot] = (inside as Section[]).map((child) => ({ type: child.type, props: bare(child) }))
  }
  return own
}

const demoStarters = new Map<string, readonly Record<string, unknown>[]>()
/** What any demo puts on this page as a section of this type */
function demoStartersOf(type: string, kind: TemplateSuitePageKind, locale: SiteLocale): readonly Record<string, unknown>[] {
  const key = `${type}|${kind}|${locale}`
  const known = demoStarters.get(key)
  if (known) return known
  const made = BUILTIN_DEMOS.flatMap((demo) =>
    (demo.pages.find((p) => p.kind === kind)?.blocks ?? [])
      .filter((block) => block.type === type)
      .map((block) => bare(demoSection(block, { locale, industry: demo.industry, kind, demo: demo.id, photos: true }, 'tpl'))),
  )
  demoStarters.set(key, made)
  return made
}

const SEED_LOCALES = ['en', 'zh-CN', 'zh-TW'] as const satisfies readonly SiteLocale[]

/** The headings sign-up and the setup wizard may have written: the company's name in each language */
async function seedHeadlines(tx: Tx): Promise<ReadonlySet<string>> {
  const source = await loadCompanyNames(tx)
  if (!source) return new Set()
  return new Set([storedAtSetup(source.legal_name), ...SEED_LOCALES.map((locale) => companyNameFor(source, locale))])
}

/**
 * The opening or form of sign-up and of the wizard, as they left it. A demo brings its own, often inside a grid where these
 * cannot take its place. A look, a setting or a word of the merchant's makes the section theirs.
 */
function isUntouchedSeed(block: Section, seeded: ReadonlySet<string>): boolean {
  const { id, _variant, look } = block.props as Record<string, unknown>
  if (_variant !== undefined || look !== undefined) return false
  const own = bare(block)
  if (id === 'company-hero' && block.type === 'Hero')
    return seeded.has(String(own.headline)) && sameContent(own, { headline: own.headline, media: { kind: 'none' }, align: 'start' })
  return (
    block.type === 'InquiryForm' &&
    (['HOME', 'CONTACT'] as const).some((page) =>
      SEED_LOCALES.some((l) => buildDefaultCompliancePage(page, l).content.some((seed) => seed.props.id === id && sameContent(own, bare(seed)))),
    )
  )
}

/**
 * A section an earlier template or demo, or the shop's set-up, put on the page and nobody has touched since. Anything the merchant wrote, styled or hid
 * makes it theirs, and theirs is never taken away.
 */
function isUntouchedStarter(block: Section, pageMeta: TemplateSuitePageDescriptor, locale: SiteLocale): boolean {
  const { id, _variant } = block.props as Record<string, unknown>
  const own = bare(block)
  // the set-up's product list is left off the site while nothing is on sale; the template's own lists the same products
  if (id === 'home-products' && block.type === 'ProductGrid')
    return (['en', 'zh-CN', 'zh-TW'] as const).some((l) => sameContent(own, bare(starterProductList(l) as Section)))
  if (typeof id !== 'string' || !id.startsWith('tpl-')) return false
  // every template opens the home page with its own headline, so any of them may be the one that wrote it
  const industries = block.type === 'Hero' && pageMeta.kind === 'home' ? Object.keys(TRADE_HEADLINES) : [undefined]
  const styles = block.type === 'Announcement' ? [undefined, 'Notice', 'Promo'] : [undefined, looksOf(block.type).find((l) => l === _variant)]
  const fromTemplate = styles.some((figmaStyle) => {
    const params = { blockType: block.type, figmaStyle, baseId: '', usedIds: new Set<string>(), pageMeta, locale }
    return sameContent(own, exampleContent(params)) || industries.some((industry) => sameContent(own, starterContent({ ...params, industry })))
  })
  return fromTemplate || demoStartersOf(block.type, pageMeta.kind, locale).some((content) => sameContent(own, content))
}

/** The sections a demo may put where the shop already asks visitors to write */
const FORM_TYPES: ReadonlySet<string> = new Set(['InquiryForm', 'ContactForm', 'Consult', 'InquiryCart'])
const slotsOf = (type: string): readonly string[] => FULL_BLOCK_REGISTRY.get(type)?.slots ?? []
/** The kinds of device this section is still on, out of those its containers are on; none once it is hidden */
const devicesOf = (block: Section, around: readonly Device[] = DEVICES): readonly Device[] => {
  const props = block.props as Record<string, unknown>
  if (props.hidden === true) return []
  const own = blockDevices(props._devices)
  return around.filter((device) => !own[device]?.hide)
}
/** Whether a buyer sees a form here on some device: a hidden section takes everything inside it along */
const asks = (content: readonly Section[], around: readonly Device[] = DEVICES): boolean =>
  content.some((block) => {
    const on = devicesOf(block, around)
    if (on.length === 0) return false
    const props = block.props as Record<string, unknown>
    return FORM_TYPES.has(block.type) || slotsOf(block.type).some((slot) => asks((props[slot] ?? []) as Section[], on))
  })

/** Whether a buyer sees an opening here on some device, the section itself or one inside it */
const opens = (block: Section, around: readonly Device[] = DEVICES): boolean => {
  const on = devicesOf(block, around)
  if (on.length === 0) return false
  const props = block.props as Record<string, unknown>
  return block.type === 'Hero' || slotsOf(block.type).some((slot) => ((props[slot] ?? []) as Section[]).some((child) => opens(child, on)))
}
/** The opening in a demo's section, which may stand inside a grid */
const heroOf = (block: DemoBlock): DemoBlock | undefined =>
  block.type === 'Hero'
    ? block
    : Object.values(block.children ?? {})
        .flat()
        .map(heroOf)
        .find((found) => found !== undefined)

/** A new section of a demo without its forms, for a page whose owner already asks */
function withoutForms(section: Section): Section {
  const props = { ...(section.props as Record<string, unknown>) }
  for (const slot of slotsOf(section.type)) {
    const inside = (props[slot] ?? []) as Section[]
    props[slot] = inside.filter((child) => !FORM_TYPES.has(child.type)).map(withoutForms)
  }
  return { ...section, props: props as Section['props'] }
}

/** A section a design wants on a page: how a section of the merchant's takes its look, and how a new one is made */
interface WantedSection {
  readonly type: string
  readonly look: Record<string, string>
  /** set on a demo's section that opens the page: the look it gives its opening */
  readonly opening?: Record<string, string>
  readonly create: (baseId: string, usedIds: Set<string>) => Section | null
}

function demoWanted(demo: BuiltinDemo, block: DemoBlock, pageMeta: TemplateSuitePageDescriptor, locale: SiteLocale): WantedSection {
  const hero = heroOf(block)
  return {
    type: block.type,
    look: lookProps(block),
    ...(hero ? { opening: lookProps(hero) } : {}),
    create: (baseId, usedIds) => {
      const section = demoSection(
        block,
        { locale, industry: demo.industry, kind: pageMeta.kind, demo: demo.id, photos: true },
        nextUniqueBlockId(baseId, usedIds),
      )
      // the sections inside must not repeat an id the merchant's own carry
      for (const slot of FULL_BLOCK_REGISTRY.get(block.type)?.slots ?? []) {
        walkAll(((section.props as Record<string, unknown>)[slot] ?? []) as unknown[], (child) => {
          child.props.id = nextUniqueBlockId(String(child.props.id), usedIds)
        })
      }
      return section
    },
  }
}

export function buildTemplateLocalePageData(params: {
  readonly industry: string
  readonly pageMeta: TemplateSuitePageDescriptor
  readonly templateBlocks: readonly TemplateBlockRef[]
  readonly existingPage: PageData | undefined
  readonly locale: SiteLocale
  readonly rearrangeBlocks: boolean
  /** the page is built from this demo instead of from the template's blocks */
  readonly demo?: BuiltinDemo
  /** the company's names, by which a demo knows the opening that set-up wrote */
  readonly seeded?: ReadonlySet<string>
}): PageData {
  const { industry, pageMeta, templateBlocks, existingPage, locale, rearrangeBlocks, demo, seeded = new Set<string>() } = params
  const isZh = locale.startsWith('zh')
  const industrySlug = industry.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'suite'
  if (existingPage && !rearrangeBlocks) {
    return existingPage
  }

  const usedIds = new Set<string>()
  const existingByType = new Map<string, PageData['content'][number][]>()
  const existingTopLevel = (existingPage && Array.isArray(existingPage.content) ? existingPage.content : []).filter(
    (blk) => !isUntouchedStarter(blk, pageMeta, locale) && !(demo && isUntouchedSeed(blk, seeded)),
  )

  if (existingPage) {
    walkAll(existingTopLevel as unknown[], (blk) => {
      if (typeof blk.props.id === 'string') usedIds.add(blk.props.id)
    })
    for (const blk of existingTopLevel) {
      const bucket = existingByType.get(blk.type) ?? []
      bucket.push(blk)
      existingByType.set(blk.type, bucket)
    }
  }

  const wanted: readonly WantedSection[] = demo
    ? (demo.pages.find((p) => p.kind === pageMeta.kind)?.blocks ?? []).map((block) => demoWanted(demo, block, pageMeta, locale))
    : templateBlocks
        .filter(
          (b): b is TemplateBlockRef & { blockType: string } =>
            typeof b.blockType === 'string' && b.blockType !== 'Header' && b.blockType !== 'Footer' && FULL_BLOCK_REGISTRY.has(b.blockType),
        )
        .map((ref): WantedSection => {
          const variant = resolveTemplateBlockVariant(ref.blockType, ref.figmaStyle)
          return {
            type: ref.blockType,
            look: variant ? { _variant: variant } : {},
            create: (baseId, ids) =>
              buildStarterTemplateBlock({
                blockType: ref.blockType,
                figmaStyle: ref.figmaStyle,
                baseId,
                usedIds: ids,
                pageMeta,
                locale,
                industry,
              }),
          }
        })

  const consumedRefs = new Set<Section>()
  const content: Section[] = []
  const merchantAsks = asks(existingTopLevel)

  // The merchant's own opening stands where the demo's would, also where that one sits in a grid; one of theirs that
  // holds their opening comes whole. A grid of theirs without one is never taken for the demo's opening.
  // A template opens with a plain Hero and finds one of the merchant's by itself, but not one that a demo put in a grid.
  const first = existingTopLevel.find((blk) => opens(blk))
  const fromDemo = first !== undefined && first.type !== 'Hero' && String(first.props.id).startsWith('tpl-')
  const openingIdx = wanted.findIndex((ref) => (demo ? ref.opening : fromDemo && ref.type === 'Hero'))
  const mine = openingIdx < 0 ? undefined : first
  if (mine) {
    const bucket = existingByType.get(mine.type) as Section[]
    bucket.splice(bucket.indexOf(mine), 1)
  }
  /** A section of the merchant's in the design's look: what it says stays */
  const dressed = (block: Section, look: Record<string, string>): Section =>
    Object.entries(look).some(([key, value]) => (block.props as Record<string, unknown>)[key] !== value)
      ? { ...block, props: { ...block.props, ...look } as Section['props'] }
      : block

  wanted.forEach((ref, idx) => {
    const bType = ref.type
    const opening = idx === openingIdx
    if (opening && mine) {
      consumedRefs.add(mine)
      content.push(mine.type === 'Hero' ? dressed(mine, ref.opening ?? {}) : mine)
      return
    }
    const bucket = opening ? undefined : existingByType.get(bType)
    // for a demo, what the merchant hid stays hidden at the end and does not stand in for the demo's own section
    const at = bucket?.findIndex((blk) => !demo || devicesOf(blk).length > 0) ?? -1
    const reused = at < 0 ? undefined : bucket?.splice(at, 1)[0]
    if (reused) {
      consumedRefs.add(reused)
      // Merchant content stays; the design's look is what a switch changes.
      content.push(dressed(reused, ref.look))
      return
    }
    // a demo's page asks through its one form, unless the merchant's own already does
    if (demo && merchantAsks && FORM_TYPES.has(bType)) return
    // the contact page asks through one form; more of them stay only where the merchant already has them
    if (!demo && pageMeta.kind === 'contact' && (bType === 'ContactForm' || bType === 'Consult')) return
    const created = ref.create(`tpl-${industrySlug}-${pageMeta.kind}-${idx + 1}`, usedIds)
    if (created) content.push(demo && merchantAsks ? withoutForms(created) : created)
  })

  for (const blk of existingTopLevel) {
    if (!consumedRefs.has(blk)) {
      content.push(blk)
    }
  }

  // certificates have a place on the home page under every template; a demo's page is exactly its own list
  if (!demo && pageMeta.kind === 'home' && !content.some((b) => b.type === 'CertificateWall')) {
    const wall = buildStarterTemplateBlock({
      blockType: 'CertificateWall',
      baseId: `tpl-${industrySlug}-${pageMeta.kind}-certificates`,
      usedIds,
      pageMeta,
      locale,
    })
    if (wall) content.push(wall)
  }

  const hasCoreInquiryEntry = content.some((b) => {
    const props = b.props as Record<string, unknown>
    return props.hidden !== true && Boolean(coreRegistry.get(b.type)?.inquiryEntry)
  })
  const neededInquiry = pageMeta.requiresInquiryForm || (existingPage ? countInquiryEntries({ ...existingPage, content: existingTopLevel }) > 0 : false)
  const lacksInquiry = demo
    ? !asks(content)
    : !hasCoreInquiryEntry || countInquiryEntries({ root: { props: { title: pageMeta.titleEn } }, content } as PageData) === 0
  if (neededInquiry && lacksInquiry) {
    const inquiryBlk = buildStarterTemplateBlock({
      blockType: 'InquiryForm',
      baseId: `tpl-${industrySlug}-${pageMeta.kind}-inquiry`,
      usedIds,
      pageMeta,
      locale,
    })
    if (inquiryBlk) content.push(inquiryBlk)
  }

  const root = existingPage?.root?.props?.title ? existingPage.root : { props: { title: isZh ? pageMeta.titleZh : pageMeta.titleEn } }
  const candidate: PageData = {
    // an example product is a page to visit, not one for search engines to list: the merchant lists it under SEO
    root: pageMeta.kind === 'product' && existingTopLevel.length === 0 ? { ...root, props: { ...root.props, noindex: true } } : root,
    content,
  }

  const validated = fromPuckData(candidate, FULL_BLOCK_REGISTRY)
  if (!validated.ok) {
    throw new AppError('validation_failed', validated.issues.join('; '))
  }
  return validated.page
}

type PageDoc = { schemaVersion: number; locales: Record<string, PageData> }
interface SuitePageRow {
  id: string
  route: string
  page_type: string
  draft_version: number
  draft_data: PageDoc | null
}
interface PlannedPage {
  readonly meta: TemplateSuitePageDescriptor
  /** the page as it is stored, or undefined when the template adds it */
  readonly existing: SuitePageRow | undefined
  readonly before: PageDoc | null
  readonly doc: PageDoc
  readonly changed: boolean
}

const suitePageRows = async (tx: Tx, session: AdminSession, siteId: string, lock: boolean): Promise<SuitePageRow[]> =>
  (
    await tx.query<SuitePageRow>(
      `SELECT id, route, page_type, draft_version, draft_data
       FROM page
      WHERE tenant_id = $1::uuid AND site_id = $2::uuid
      ORDER BY created_at ASC, id ASC${lock ? '\n      FOR UPDATE' : ''}`,
      [session.tenantId, siteId],
    )
  ).rows

/** A template, or a demo with its own list of sections for every page */
type SiteDesign = { readonly industry: string; readonly template?: BuiltinSiteTemplate; readonly demo?: BuiltinDemo }

/** What a template or demo makes of a site's pages. Nothing is written: the picture shown before the choice and the save share it. */
function planTemplateSuite(params: {
  readonly design: SiteDesign
  readonly rows: readonly SuitePageRow[]
  readonly siteLocales: readonly SiteLocale[]
  readonly rearrangeBlocks: boolean
  readonly seeded: ReadonlySet<string>
}): PlannedPage[] {
  const { design, rows, siteLocales, rearrangeBlocks, seeded } = params
  const taken = new Set<string>()
  return TEMPLATE_SUITE_PAGES.map((meta) => {
    const templateBlocks = design.template?.pages.find((p) => p.kind === meta.kind)?.blocks ?? []
    const existing =
      rows.find((r) => r.route === meta.route) ??
      ((SINGLETON_PAGE_TYPES as readonly string[]).includes(meta.pageType) ? rows.find((r) => r.page_type === meta.pageType && !taken.has(r.id)) : undefined)
    if (existing) taken.add(existing.id)
    const before = existing ? (normalizeStoredDocument(existing.draft_data) as PageDoc | null) : null
    const locales: Record<string, PageData> = { ...before?.locales }
    let changed = !existing
    for (const locale of siteLocales) {
      const own = before?.locales[locale]
      if (own && !rearrangeBlocks) continue
      const next = buildTemplateLocalePageData({
        industry: design.industry,
        demo: design.demo,
        seeded,
        pageMeta: meta,
        templateBlocks,
        existingPage: own,
        locale,
        rearrangeBlocks: rearrangeBlocks || !existing,
      })
      if (JSON.stringify(next) !== JSON.stringify(own)) {
        locales[locale] = next
        changed = true
      }
    }
    return { meta, existing, before, doc: { schemaVersion: before?.schemaVersion ?? 1, locales }, changed }
  })
}

/** Other members who have one of these pages open for editing right now */
async function editorsAtWork(tx: Tx, session: AdminSession, pageIds: readonly string[]): Promise<{ name: string; route: string }[]> {
  if (pageIds.length === 0) return []
  const held = await tx.query<{ name: string | null; route: string }>(
    `SELECT u.display_name AS name, p.route
       FROM edit_lock l
       JOIN page p ON p.tenant_id = l.tenant_id AND p.id = l.page_id
       LEFT JOIN user_account u ON u.id = l.holder_user_id
      WHERE l.tenant_id = $1::uuid AND l.page_id = ANY($2::uuid[]) AND l.holder_user_id <> $3::uuid AND l.expires_at > now()
      ORDER BY p.route`,
    [session.tenantId, pageIds, session.userId],
  )
  return held.rows.map((r) => ({ name: r.name ?? '', route: r.route }))
}

async function materializeTemplateSuitePagesInTx(params: {
  readonly tx: Tx
  readonly session: AdminSession
  readonly siteId: string
  readonly theme: { readonly id: string; readonly industry: string }
  readonly siteLocales: readonly SiteLocale[]
  readonly rearrangeBlocks: boolean
}): Promise<void> {
  const { tx, session, siteId, theme, siteLocales, rearrangeBlocks } = params
  // the theme of a demo stands for its pages; any other theme for the template of its trade
  const demo = getBuiltinDemo(theme.id)
  const template = demo ? undefined : (FULL_BUILTIN_SITE_TEMPLATES.find((tpl) => tpl.industry === theme.industry) ?? FULL_BUILTIN_SITE_TEMPLATES[0])
  const design: SiteDesign | undefined = demo ? { industry: demo.industry, demo } : template && { industry: template.industry, template }
  if (!design) return
  const rows = await suitePageRows(tx, session, siteId, true)
  const changes = planTemplateSuite({ design, rows, siteLocales, rearrangeBlocks, seeded: await seedHeadlines(tx) }).filter((p) => p.changed)

  // their next save would be refused, and what they are typing lost with it
  const others = await editorsAtWork(
    tx,
    session,
    changes.flatMap((p) => (p.existing ? [p.existing.id] : [])),
  )
  if (others.length > 0) throw new AppError('conflict', 'someone else is editing a page of this site')

  for (const { meta, existing, doc } of changes) {
    if (existing) {
      const nextVersion = existing.draft_version + 1
      await tx.query(`UPDATE page SET draft_data = $1::jsonb, draft_version = $2 WHERE id = $3::uuid AND tenant_id = $4::uuid`, [
        JSON.stringify(doc),
        nextVersion,
        existing.id,
        session.tenantId,
      ])
      await insertVersion(tx, session, existing.id, nextVersion, doc)
      continue
    }
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_data, draft_version)
         VALUES ($1::uuid, $2::uuid, $3, $4, 'DRAFT', $5::jsonb, 1)
         RETURNING id`,
      [session.tenantId, siteId, meta.route, meta.pageType, JSON.stringify(doc)],
    )
    const newPageId = inserted.rows[0]?.id
    if (newPageId) await insertVersion(tx, session, newPageId, 1, doc)
  }
}

/** What choosing a template or a demo would do to the shop's pages */
export interface DesignOutcome {
  readonly industry: string
  readonly themeId: string
  /** the home page as this template would leave it, the merchant's own sections included */
  readonly home: PageData
  /** sections already on the site that stay */
  readonly kept: number
  /** of those, the ones that take the template's look */
  readonly restyled: number
  /** sections of an earlier template that nobody changed */
  readonly replaced: number
  readonly addedSections: number
  readonly addedPages: number
}

export interface TemplateChoice extends DesignOutcome {
  readonly templateId: SiteTemplateId
}

export interface DemoChoice extends DesignOutcome {
  readonly demoId: string
}

export interface TemplateChoices {
  /** the shop's trade, whose designs the panel lists first */
  readonly industry?: string | undefined
  readonly siteId: string
  readonly themeId: string
  readonly overrides: ThemeOverrides
  readonly updatedAt: string
  readonly canEdit: boolean
  /** no page yet: the template builds the first ones */
  readonly fresh: boolean
  readonly editing: readonly { readonly name: string; readonly route: string }[]
  readonly factValues: Readonly<Record<string, string>>
  readonly choices: readonly TemplateChoice[]
  readonly demos: readonly DemoChoice[]
}

const siteLocalesOf = (row: { locales?: unknown; default_locale?: unknown }): SiteLocale[] => {
  const enabled = (Array.isArray(row.locales) ? row.locales : []).filter((l): l is SiteLocale => isSiteLocale(l))
  return enabled.length > 0 ? [...new Set(enabled)] : [isSiteLocale(row.default_locale) ? row.default_locale : 'en']
}

const lookOf = (block: Section) => {
  const props = block.props as Record<string, unknown>
  return props._variant ?? props.look
}

/** Every template and demo drawn over the merchant's own site, and what choosing it would do. Read only. */
export async function previewSiteTemplates(
  db: Db,
  session: AdminSession,
  siteId: string,
  locale: string,
  /** the panel asks for the two lists one after the other; without this both are worked out */
  only?: 'templates' | 'demos',
): Promise<TemplateChoices> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const row = (
      await tx.query<{ settings: unknown; revision: string; pack: string; writable: boolean; default_locale?: string; locales?: string[] }>(
        `SELECT s.settings, ${REVISION.replace('updated_at', 's.updated_at')} AS revision, s.default_locale, s.locales, t.industry_pack AS pack,
           app_member_can(s.tenant_id, 'page.edit', 'write') AS writable
         FROM site s JOIN tenant t ON t.id = s.tenant_id WHERE s.id = $1::uuid AND s.tenant_id = $2`,
        [siteId, session.tenantId],
      )
    ).rows[0]
    if (!row) throw new AppError('not_found', 'site not found')
    const siteLocales = siteLocalesOf(row)
    const shown = siteLocales.find((l) => l === locale) ?? (siteLocales[0] as SiteLocale)
    const rows = await suitePageRows(tx, session, siteId, false)
    const touched = new Set<string>()
    const seeded = await seedHeadlines(tx)

    const outcome = (design: SiteDesign, themeId: string): DesignOutcome => {
      const pages = planTemplateSuite({ design, rows, siteLocales, rearrangeBlocks: true, seeded })
      const count = { kept: 0, restyled: 0, replaced: 0, addedSections: 0, addedPages: 0 }
      for (const { meta, existing, before, doc, changed } of pages) {
        if (!existing) {
          count.addedPages += 1
          continue
        }
        if (changed) touched.add(existing.id)
        const next = doc.locales[shown]?.content ?? []
        const was = before?.locales[shown]?.content ?? []
        const own = was.filter((block) => !isUntouchedStarter(block, meta, shown) && !(design.demo && isUntouchedSeed(block, seeded)))
        const looks = new Map(next.map((block) => [block.props.id, lookOf(block)]))
        count.kept += own.length
        count.restyled += own.filter((block) => looks.get(block.props.id) !== lookOf(block)).length
        count.replaced += was.length - own.length
        count.addedSections += next.length - own.length
      }
      return { industry: design.industry, themeId, home: pages[0]?.doc.locales[shown] as PageData, ...count }
    }
    const choices = (only === 'demos' ? [] : FULL_BUILTIN_SITE_TEMPLATES).map(
      (template): TemplateChoice => ({ templateId: template.id, ...outcome({ industry: template.industry, template }, template.themeId) }),
    )
    const demos = (only === 'templates' ? [] : BUILTIN_DEMOS).map(
      (demo): DemoChoice => ({ demoId: demo.id, ...outcome({ industry: demo.industry, demo }, demo.themeId) }),
    )

    const factIds = [...new Set([...choices, ...demos].flatMap((c) => scanFactRefs(c.home).refs.map((r) => r.factId)))]
    const facts = factIds.length
      ? await tx.query<{ id: string; value: unknown }>(
          `SELECT id, value FROM fact WHERE tenant_id = $1 AND status = 'CONFIRMED'
              AND (valid_until IS NULL OR valid_until > (now() AT TIME ZONE 'UTC')::date) AND id = ANY($2::uuid[])`,
          [session.tenantId, factIds],
        )
      : { rows: [] }
    const theme = storedTheme(row.settings, row.pack)
    return {
      industry: parseIndustry(row.pack),
      siteId,
      ...theme,
      updatedAt: row.revision,
      canEdit: row.writable === true,
      fresh: rows.length === 0,
      editing: await editorsAtWork(tx, session, [...touched]),
      factValues: Object.fromEntries(facts.rows.map((f) => [f.id, displayFactValue(f.value, shown)])),
      choices,
      demos,
    }
  })
}

// Publishing reads only settings.theme and falls back to the industry's first theme, so a site that has never saved
// settings is switchable too.
export function storedTheme(settings: unknown, industryPack: string) {
  const theme = (settings as { theme?: { id?: unknown; overrides?: unknown } } | null)?.theme
  const industry = parseIndustry(industryPack) ?? 'lighting'
  const base = getBuiltinThemeById(String(theme?.id)) ?? ALL_BUILTIN_THEMES.find((t) => t.industry === industry) ?? ALL_BUILTIN_THEMES[0]
  return { themeId: base?.id ?? '', overrides: themeOverridesSchema.safeParse(theme?.overrides ?? {}).data ?? {} }
}

export async function loadTemplateSnapshot(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const row = (
      await tx.query<{ id: string; settings: unknown; revision: string; pack: string; writable: boolean }>(
        `SELECT s.id, s.settings, ${REVISION.replace('updated_at', 's.updated_at')} AS revision, t.industry_pack AS pack,
           app_member_can(s.tenant_id, 'page.edit', 'write') AS writable
         FROM site s JOIN tenant t ON t.id = s.tenant_id WHERE s.tenant_id = $1 ORDER BY s.created_at LIMIT 1`,
        [session.tenantId],
      )
    ).rows[0]
    if (!row) throw new AppError('not_found', 'no site yet')
    const theme = storedTheme(row.settings, row.pack)
    return { siteId: row.id, ...theme, updatedAt: row.revision, canEdit: row.writable === true, inquiryAccentPreset: accentPreset(theme.overrides) }
  })
}

export async function saveSiteTemplate(db: Db, session: AdminSession, siteId: string, input: z.infer<typeof templateSwitchSchema>) {
  const theme = getBuiltinThemeById(input.themeId)
  if (!theme) throw new AppError('invalid_input', 'unknown theme')
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const allowed = await tx.query("SELECT 1 WHERE app_member_can($1::uuid, 'page.edit', 'write')", [session.tenantId])
    if (!allowed.rows.length) throw new AppError('forbidden', 'page edit access required')
    const row = (
      await tx.query<{ settings: unknown; default_locale?: string; locales?: string[]; revision: string }>(
        `SELECT settings, default_locale, locales, ${REVISION} AS revision FROM site WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [siteId, session.tenantId],
      )
    ).rows[0]
    if (!row) throw new AppError('not_found', 'site not found')
    if (row.revision !== input.baseUpdatedAt) throw new AppError('conflict', 'site settings changed')
    const overrides = (input.mode === 'switch_template' ? input.overrides : undefined) ?? storedTheme(row.settings, '').overrides
    if (input.overrides && checkContrast(applyOverrides(theme.tokens, overrides)).length) throw new AppError('validation_failed', 'contrast below 4.5:1')
    const next =
      input.mode === 'accent_only'
        ? { ...overrides, color: { ...overrides.color, accent: ACCENTS[input.inquiryAccentPreset], onAccent: ON_ACCENT } }
        : checkContrast(applyOverrides(theme.tokens, overrides)).length === 0
          ? overrides
          : {}
    if (checkContrast(applyOverrides(theme.tokens, next)).length) throw new AppError('validation_failed', 'contrast below 4.5:1')

    if (input.mode === 'switch_template' && input.rearrangeBlocks) {
      await materializeTemplateSuitePagesInTx({
        tx,
        session,
        siteId,
        theme,
        siteLocales: siteLocalesOf(row),
        rearrangeBlocks: input.rearrangeBlocks,
      })
    }

    const updated = await tx.query<{ revision: string }>(
      `UPDATE site SET settings = coalesce(settings, jsonb_build_object('schemaVersion', 1, 'defaultLocale', default_locale, 'locales', to_jsonb(locales)))
         || jsonb_build_object('theme', $3::jsonb)
       WHERE id = $1 AND tenant_id = $2 RETURNING ${REVISION} AS revision`,
      [siteId, session.tenantId, JSON.stringify({ id: theme.id, ...(Object.keys(next).length ? { overrides: next } : {}) })],
    )
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES ($1, 'USER', $2, 'site.template_switched', 'site_settings', $1)`,
      [session.tenantId, session.userId],
    )
    return { ok: true, themeId: theme.id, overrides: next, updatedAt: updated.rows[0]?.revision }
  })
}
