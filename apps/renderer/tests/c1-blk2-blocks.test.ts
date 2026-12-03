// C1-BLK2 第一批独立验收测试（J2-03，测试作者不负责实现）。
// 依据 docs/engineering/C1-BLK2-SPEC.md §1–§4：
//   §1 九个新区块的定义（注册表、分组、变体、默认值、属性约束）
//   §2 新区块的静态渲染（结构、变体取值顺序、aria、外链 rel、分享地址、订阅表单、事实解析、转义、无第三方脚本）
//   §3 ProductGrid / CategoryGrid / RelatedProducts 的 product-grid-<variant> 类
//   §4 buildThemeCss 生成的样式与动效
// 只断言规格写明的行为，不绑定规格没规定的标记细节。

import { type FactRecord, factRef, isAppError } from '@platform/core'
import type { BlockDefinition, PageData, PageDocument, PageType, SitePageInput, SiteSettings, Theme } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { EXTENDED_BLOCKS } from '../src/extended-blocks.ts'
import { type CompileInput, compileStaticSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const renderer = createStaticSiteRenderer()
const registry = renderer.fullBlockRegistry

const BASE_URL = 'https://blk2.sites.neutral-host.test'

const PAGE_IDS = {
  home: uuid(0x201),
  contact: uuid(0x202),
  privacy: uuid(0x203),
  terms: uuid(0x204),
  notFound: uuid(0x205),
} as const

const FACT = {
  price: uuid(0xf01),
  price2: uuid(0xf02),
  caseResult: uuid(0xf03),
  missing: uuid(0xf0f),
} as const
const PRICE_TEXT = 'USD 12.50 per piece'
const PRICE2_TEXT = 'USD 9.80 per piece'
const CASE_RESULT_TEXT = 'Energy use cut by 38 percent'

const ASSET = { cover: uuid(0xa01), header: uuid(0xa02), caseImg: uuid(0xa03) } as const

/** 含 &、双引号、单引号和“<3”的文字：plainText 允许（不像标签），输出时必须转义 */
const XSS = `Fast & "safe" <3 'ok'`

const NEW_TYPES = ['Announcement', 'PageHeader', 'SocialFollow', 'SocialFeed', 'ShareBar', 'Subscribe', 'Pricing', 'CaseStudies', 'UtilityMessage'] as const
type NewType = (typeof NEW_TYPES)[number]

const EXPECTED: Record<NewType, { group: string; variants: readonly string[]; kebab: string; rootClass: string }> = {
  Announcement: { group: 'navigation', variants: ['bar', 'centered', 'split'], kebab: 'announcement', rootClass: 'block-announcement' },
  PageHeader: { group: 'hero', variants: ['simple', 'banded', 'image'], kebab: 'page-header', rootClass: 'block-page-header' },
  SocialFollow: { group: 'conversion', variants: ['bar', 'icons', 'cards'], kebab: 'social-follow', rootClass: 'block-social-follow' },
  SocialFeed: { group: 'content', variants: ['grid', 'carousel'], kebab: 'social-feed', rootClass: 'block-social-feed' },
  ShareBar: { group: 'content', variants: [], kebab: 'share-bar', rootClass: 'block-share-bar' },
  Subscribe: { group: 'conversion', variants: ['band', 'card', 'inline'], kebab: 'subscribe', rootClass: 'block-subscribe' },
  Pricing: { group: 'product', variants: ['cards', 'table'], kebab: 'pricing', rootClass: 'block-pricing' },
  CaseStudies: { group: 'trust', variants: ['cards', 'alternating', 'featured'], kebab: 'case-studies', rootClass: 'block-case-studies' },
  // 规格 §2 对 UtilityMessage 明写根元素类为 block-utility（而不是通用规则推出的 block-utility-message）
  UtilityMessage: { group: 'content', variants: [], kebab: 'utility', rootClass: 'block-utility' },
}

function def(type: string): BlockDefinition {
  const d = registry.get(type)
  if (!d) throw new Error(`注册表里没有区块 ${type}`)
  return d
}

const accepts = (type: string, props: unknown): boolean => def(type).props.safeParse(props).success

// ---------------------------------------------------------------- 有效的最小属性（不含 id、_v）

const btn = (label: string, href = 'https://example.com/go') => ({ label, link: { kind: 'url', href } })

const VALID: Record<NewType, Record<string, unknown>> = {
  Announcement: { text: 'Free samples this month', tone: 'promo' },
  PageHeader: { title: 'Our Products', showBreadcrumb: false },
  SocialFollow: { profiles: [{ network: 'linkedin', url: 'https://www.linkedin.com/company/example' }] },
  SocialFeed: { posts: [{ network: 'instagram', url: 'https://www.instagram.com/p/abc123', caption: 'New high bay line' }] },
  ShareBar: { networks: ['linkedin'] },
  Subscribe: {
    title: 'Get product news',
    buttonLabel: 'Subscribe',
    consentText: 'I agree to receive marketing emails. Unsubscribe any time.',
    successMessage: 'Thanks for subscribing.',
  },
  Pricing: { plan: { kind: 'ladder', rows: [{ quantityLabel: '100-499 pcs', price: factRef(FACT.price) }] } },
  CaseStudies: { items: [{ title: 'Warehouse retrofit', summary: 'Replaced 400 fixtures.', results: [] }] },
  UtilityMessage: { kind: 'not-found', title: 'Page not found', actions: [] },
}

const repeat = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i))

// ---------------------------------------------------------------- 编译用的站点

type Block = PageData['content'][number]
const block = (type: string, id: string, props: Record<string, unknown>, variant?: string): Block =>
  ({ type, props: { id, _v: 1, ...props, ...(variant === undefined ? {} : { _variant: variant }) } }) as Block

const richText = (id: string, text: string): Block => block('RichText', id, { content: { blocks: [{ type: 'p', children: [{ text }] }] }, width: 'normal' })

const inquiry = (id: string): Block =>
  block('InquiryForm', id, {
    title: 'Request a quote',
    extraFields: ['company'],
    submitLabel: 'Send',
    successMessage: 'Thank you.',
    consentText: 'By submitting you consent to inquiry processing.',
  })

const page = (id: string, type: PageType, route: string, title: string, content: Block[]): SitePageInput & { document: PageDocument } => ({
  id,
  type,
  route,
  document: { schemaVersion: 1, locales: { en: { root: { props: { title } }, content } } },
})

function themeById(id: string): Theme {
  const t = renderer.builtinThemes.find((x) => x.id === id)
  if (!t) throw new Error(`内置主题 ${id} 不存在`)
  return t
}

const textFact = (id: string, text: string): FactRecord => ({
  id,
  subjectType: 'PRODUCT',
  subjectId: null,
  attributeKey: `attr_${id.slice(-4)}`,
  value: { t: 'text', text },
  status: 'CONFIRMED',
  riskLevel: 'LOW',
  validUntil: null,
})

function makeFacts(): Map<string, FactRecord> {
  return new Map<string, FactRecord>([
    [FACT.price, textFact(FACT.price, PRICE_TEXT)],
    [FACT.price2, textFact(FACT.price2, PRICE2_TEXT)],
    [FACT.caseResult, textFact(FACT.caseResult, CASE_RESULT_TEXT)],
  ])
}

interface BuildOpts {
  theme?: Theme
  contactContent?: Block[]
  headerInquiry?: boolean
}

function buildInput(homeContent: Block[], opts: BuildOpts = {}): CompileInput {
  const theme = opts.theme ?? themeById('lighting-studio')
  const settings: SiteSettings = {
    schemaVersion: 1,
    theme: { id: theme.id },
    defaultLocale: 'en',
    locales: ['en'],
    header: {
      logo: null,
      nav: [
        { label: { en: 'Home' }, link: { kind: 'page', pageId: PAGE_IDS.home } },
        { label: { en: 'Contact' }, link: { kind: 'page', pageId: PAGE_IDS.contact } },
      ],
      languageSwitcher: false,
      inquiryButton: { enabled: opts.headerInquiry !== false, label: { en: 'Get a quote' } },
    },
    footer: {
      columns: [{ title: { en: 'Company' }, links: [{ label: { en: 'Contact' }, link: { kind: 'page', pageId: PAGE_IDS.contact } }] }],
      legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
      copyright: { en: 'Example Lighting Co., Ltd.' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'sales@example.test' },
    seo: { titleTemplate: { en: '%s | Example' }, defaultDescription: { en: 'LED lighting manufacturer.' } },
    analytics: {},
  } as SiteSettings
  return {
    tenantId: uuid(0xc2),
    releaseId: 'rel-c1-blk2-001',
    baseUrl: BASE_URL,
    trustLevel: 'T2',
    today: '2026-12-03',
    site: {
      settings,
      pages: [
        page(PAGE_IDS.home, 'HOME', '/', 'Home', homeContent),
        page(PAGE_IDS.contact, 'CONTACT', '/contact', 'Contact', opts.contactContent ?? [richText('c-rt', 'Contact us.'), inquiry('c-inq')]),
        page(PAGE_IDS.privacy, 'PRIVACY', '/privacy', 'Privacy', [richText('p-rt', 'Privacy policy.')]),
        page(PAGE_IDS.terms, 'TERMS', '/terms', 'Terms', [richText('t-rt', 'Terms of use.')]),
        page(PAGE_IDS.notFound, 'NOT_FOUND', '/404', 'Not found', [richText('nf-rt', 'Not found.')]),
      ],
    },
    theme,
    confirmedFacts: makeFacts(),
    assets: new Map(),
  }
}

function compile(homeContent: Block[], opts: BuildOpts = {}) {
  const artifact = compileStaticSiteRelease(buildInput(homeContent, opts), registry)
  const home = artifact.files['index.html']?.content
  if (!home) throw new Error('没有编译出首页 index.html')
  const contact = artifact.files['contact/index.html']?.content ?? ''
  const css = artifact.files[artifact.hashedCssPath]?.content ?? ''
  return { artifact, home, contact, css }
}

function compileError(homeContent: Block[], opts: BuildOpts = {}): unknown {
  try {
    compile(homeContent, opts)
  } catch (e) {
    return e
  }
  return undefined
}

// ---------------------------------------------------------------- HTML 小工具

/** 取 id 为 blockId 的元素（含其全部子孙）的完整 HTML 片段 */
function fragment(html: string, blockId: string): string {
  const open = new RegExp(`<([a-zA-Z][a-zA-Z0-9]*)\\b[^>]*\\bid="${blockId}"[^>]*>`).exec(html)
  if (!open) throw new Error(`页面里找不到区块 ${blockId}`)
  const tag = (open[1] as string).toLowerCase()
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi')
  re.lastIndex = open.index
  let depth = 0
  let m: RegExpExecArray | null = re.exec(html)
  while (m) {
    depth += m[1] === '/' ? -1 : 1
    if (depth === 0) return html.slice(open.index, m.index + m[0].length)
    m = re.exec(html)
  }
  throw new Error(`区块 ${blockId} 的 <${tag}> 没有闭合`)
}

function openTag(fragmentHtml: string): string {
  return /^<[^>]*>/.exec(fragmentHtml)?.[0] ?? ''
}

function attrs(tagHtml: string): Map<string, string> {
  const out = new Map<string, string>()
  const body = tagHtml.replace(/^<[a-zA-Z0-9]+/, '').replace(/\/?>$/, '')
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*"([^"]*)")?/g
  let m: RegExpExecArray | null = re.exec(body)
  while (m) {
    out.set((m[1] as string).toLowerCase(), (m[2] ?? '').replace(/&amp;/g, '&').replace(/&quot;/g, '"'))
    m = re.exec(body)
  }
  return out
}

function tags(html: string, name: string): string[] {
  return [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map((m) => m[0])
}

function rootClasses(html: string, blockId: string): string[] {
  return (attrs(openTag(fragment(html, blockId))).get('class') ?? '').split(/\s+/).filter(Boolean)
}

function rootTagName(html: string, blockId: string): string {
  return (/^<([a-zA-Z0-9]+)/.exec(fragment(html, blockId))?.[1] ?? '').toLowerCase()
}

const count = (html: string, re: RegExp): number => (html.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)) ?? []).length

/** 标签是否带某个属性（布尔属性也算） */
const hasAttr = (tagHtml: string, name: string): boolean => attrs(tagHtml).has(name)

/** 输入框是否有关联的 label：label for=id，或被 label 包住 */
function hasAssociatedLabel(frag: string, inputTag: string): boolean {
  const id = attrs(inputTag).get('id')
  if (id && tags(frag, 'label').some((l) => attrs(l).get('for') === id)) return true
  const at = frag.indexOf(inputTag)
  const before = frag.slice(0, at)
  const lastOpen = before.lastIndexOf('<label')
  const lastClose = before.lastIndexOf('</label>')
  return lastOpen > lastClose
}

// ================================================================ §1 区块定义

describe('C1-BLK2 §1：新区块的定义', () => {
  for (const type of NEW_TYPES) {
    it(`${type}：在 FULL_BLOCK_REGISTRY 与 EXTENDED_BLOCKS 里，version 1，group=${EXPECTED[type].group}，变体正确，defaults 过校验`, () => {
      const d = registry.get(type)
      expect(d, `${type} 未注册`).toBeDefined()
      if (!d) return
      expect(EXTENDED_BLOCKS.some((b) => b.type === type)).toBe(true)
      expect(d.version).toBe(1)
      expect(d.group).toBe(EXPECTED[type].group)
      expect([...(d.variants ?? [])]).toEqual([...EXPECTED[type].variants])
      expect(d.props.safeParse(d.defaults).success).toBe(true)
      expect(d.label['zh-CN'].length).toBeGreaterThan(0)
      expect(d.label.en.length).toBeGreaterThan(0)
      // 我们构造的最小有效属性也应通过
      expect(d.props.safeParse(VALID[type]).success).toBe(true)
    })
  }

  it('整个注册表的中文标签、英文标签各自全局唯一', () => {
    for (const t of NEW_TYPES) expect(registry.has(t), `${t} 未注册`).toBe(true)
    const zh = registry.list().map((d) => d.label['zh-CN'])
    const en = registry.list().map((d) => d.label.en)
    expect(zh.filter((x, i) => zh.indexOf(x) !== i)).toEqual([])
    expect(en.filter((x, i) => en.indexOf(x) !== i)).toEqual([])
  })

  it('Announcement：text 必填 1–140、tone 只收 info/promo/notice、link 只收安全链接、linkLabel ≤30、文字里不许有标签', () => {
    expect(accepts('Announcement', { ...VALID.Announcement, link: { kind: 'url', href: 'https://example.com/promo' }, linkLabel: 'See offer' })).toBe(true)
    for (const tone of ['info', 'promo', 'notice']) expect(accepts('Announcement', { ...VALID.Announcement, tone })).toBe(true)
    expect(accepts('Announcement', { ...VALID.Announcement, tone: 'danger' })).toBe(false)
    expect(accepts('Announcement', { ...VALID.Announcement, text: '' })).toBe(false)
    expect(accepts('Announcement', { ...VALID.Announcement, text: 'a'.repeat(140) })).toBe(true)
    expect(accepts('Announcement', { ...VALID.Announcement, text: 'a'.repeat(141) })).toBe(false)
    expect(accepts('Announcement', { ...VALID.Announcement, text: 'Hi <b>there</b>' })).toBe(false)
    expect(accepts('Announcement', { ...VALID.Announcement, linkLabel: 'a'.repeat(31) })).toBe(false)
    expect(accepts('Announcement', { ...VALID.Announcement, link: { kind: 'url', href: 'http://example.com' } })).toBe(false)
    expect(accepts('Announcement', { ...VALID.Announcement, link: { kind: 'url', href: 'javascript:alert(1)' } })).toBe(false)
  })

  it('PageHeader：title 必填 1–90、showBreadcrumb 必须是布尔、intro ≤240、image 只收素材库引用', () => {
    expect(accepts('PageHeader', { ...VALID.PageHeader, intro: 'x'.repeat(240), image: { assetId: ASSET.header, alt: 'Plant' } })).toBe(true)
    expect(accepts('PageHeader', { ...VALID.PageHeader, title: '' })).toBe(false)
    expect(accepts('PageHeader', { ...VALID.PageHeader, title: 't'.repeat(91) })).toBe(false)
    expect(accepts('PageHeader', { ...VALID.PageHeader, intro: 'x'.repeat(241) })).toBe(false)
    expect(accepts('PageHeader', { title: 'Our Products' })).toBe(false)
    expect(accepts('PageHeader', { ...VALID.PageHeader, showBreadcrumb: 'yes' })).toBe(false)
    expect(accepts('PageHeader', { ...VALID.PageHeader, image: { src: 'https://cdn.example.com/a.jpg', alt: '' } })).toBe(false)
  })

  it('SocialFollow：profiles 1–10 个，network 只收七种，url 只收 https（拒 http、mailto、tel、javascript）', () => {
    const p = (network: string, url: string) => ({ profiles: [{ network, url }] })
    for (const n of ['linkedin', 'facebook', 'instagram', 'x', 'youtube', 'tiktok', 'pinterest'])
      expect(accepts('SocialFollow', p(n, 'https://example.com/a'))).toBe(true)
    expect(accepts('SocialFollow', p('myspace', 'https://example.com/a'))).toBe(false)
    expect(accepts('SocialFollow', p('whatsapp', 'https://example.com/a'))).toBe(false)
    expect(accepts('SocialFollow', p('linkedin', 'http://www.linkedin.com/company/x'))).toBe(false)
    expect(accepts('SocialFollow', p('linkedin', 'mailto:sales@example.com'))).toBe(false)
    expect(accepts('SocialFollow', p('linkedin', 'tel:+8613800000000'))).toBe(false)
    expect(accepts('SocialFollow', p('linkedin', 'javascript:alert(1)'))).toBe(false)
    expect(accepts('SocialFollow', p('linkedin', 'https://user:pw@example.com/'))).toBe(false)
    expect(accepts('SocialFollow', { profiles: [] })).toBe(false)
    const prof = (i: number) => ({ network: 'linkedin', url: `https://example.com/p${i}` })
    expect(accepts('SocialFollow', { profiles: repeat(10, prof) })).toBe(true)
    expect(accepts('SocialFollow', { profiles: repeat(11, prof) })).toBe(false)
    expect(accepts('SocialFollow', { ...VALID.SocialFollow, title: 't'.repeat(81) })).toBe(false)
  })

  it('SocialFeed：posts 1–12 个，caption 必填 1–200，url 只收 https，cover 可选', () => {
    const post = (i: number, extra: Record<string, unknown> = {}) => ({
      network: 'instagram',
      url: `https://www.instagram.com/p/${i}`,
      caption: `Post ${i}`,
      ...extra,
    })
    expect(accepts('SocialFeed', { posts: [post(1, { cover: { assetId: ASSET.cover, alt: 'Cover' } })] })).toBe(true)
    expect(accepts('SocialFeed', { posts: repeat(12, (i) => post(i)) })).toBe(true)
    expect(accepts('SocialFeed', { posts: repeat(13, (i) => post(i)) })).toBe(false)
    expect(accepts('SocialFeed', { posts: [] })).toBe(false)
    expect(accepts('SocialFeed', { posts: [post(1, { caption: '' })] })).toBe(false)
    expect(accepts('SocialFeed', { posts: [post(1, { caption: 'c'.repeat(201) })] })).toBe(false)
    expect(accepts('SocialFeed', { posts: [post(1, { url: 'http://www.instagram.com/p/1' })] })).toBe(false)
    expect(accepts('SocialFeed', { posts: [post(1, { url: 'mailto:a@b.co' })] })).toBe(false)
    expect(accepts('SocialFeed', { posts: [post(1, { network: 'wechat' })] })).toBe(false)
  })

  it('ShareBar：networks 1–5 个，只收 linkedin/facebook/x/whatsapp/email，不得重复；没有变体', () => {
    expect(accepts('ShareBar', { networks: ['linkedin', 'facebook', 'x', 'whatsapp', 'email'] })).toBe(true)
    expect(accepts('ShareBar', { networks: ['x', 'x'] })).toBe(false)
    expect(accepts('ShareBar', { networks: ['linkedin', 'email', 'linkedin'] })).toBe(false)
    expect(accepts('ShareBar', { networks: [] })).toBe(false)
    expect(accepts('ShareBar', { networks: ['pinterest'] })).toBe(false)
    expect(accepts('ShareBar', { networks: ['linkedin', 'facebook', 'x', 'whatsapp', 'email', 'linkedin'] })).toBe(false)
    expect(accepts('ShareBar', { ...VALID.ShareBar, label: 'l'.repeat(41) })).toBe(false)
    expect(def('ShareBar').variants ?? []).toEqual([])
  })

  it('Subscribe：title、buttonLabel、consentText、successMessage 都必填；consentText 是单独的营销同意说明 ≤400；不是询盘入口', () => {
    const d = def('Subscribe')
    expect(d.inquiryEntry ?? false).toBe(false)
    for (const k of ['title', 'buttonLabel', 'consentText', 'successMessage']) {
      const { [k]: _omit, ...rest } = VALID.Subscribe
      expect(accepts('Subscribe', rest), `缺 ${k} 应被拒`).toBe(false)
      expect(accepts('Subscribe', { ...VALID.Subscribe, [k]: '' }), `${k} 为空应被拒`).toBe(false)
    }
    expect(accepts('Subscribe', { ...VALID.Subscribe, consentText: 'c'.repeat(400) })).toBe(true)
    expect(accepts('Subscribe', { ...VALID.Subscribe, consentText: 'c'.repeat(401) })).toBe(false)
    expect(accepts('Subscribe', { ...VALID.Subscribe, intro: 'i'.repeat(241) })).toBe(false)
  })

  it('Subscribe 不算询盘入口：整站只有 Subscribe、关掉页头询盘按钮时，编译被 no_inquiry_entry 拦下', () => {
    const subscribeOnly: Block[] = [richText('c-rt', 'Contact us.'), block('Subscribe', 'c-sub', VALID.Subscribe)]
    const e = compileError([block('Subscribe', 'h-sub', VALID.Subscribe)], { headerInquiry: false, contactContent: subscribeOnly })
    expect(isAppError(e)).toBe(true)
    if (!isAppError(e)) return
    expect(e.code).toBe('validation_failed')
    const codes = ((e.details as { issues?: { code: string }[] } | undefined)?.issues ?? []).map((i) => i.code)
    expect(codes).toContain('no_inquiry_entry')
    expect(codes).not.toContain('unknown_block')
  })

  it('Pricing：价格只收事实引用，手写的数字字符串或数字一律拒绝（B2）', () => {
    const ladder = (price: unknown) => ({ plan: { kind: 'ladder', rows: [{ quantityLabel: '100+', price }] } })
    expect(accepts('Pricing', ladder(factRef(FACT.price)))).toBe(true)
    expect(accepts('Pricing', ladder('12.50'))).toBe(false)
    expect(accepts('Pricing', ladder('USD 12.50'))).toBe(false)
    expect(accepts('Pricing', ladder(12.5))).toBe(false)
    expect(accepts('Pricing', ladder({ $fact: 'not-a-uuid' }))).toBe(false)
    expect(accepts('Pricing', ladder({ $fact: FACT.price, value: '12.50' }))).toBe(false)
  })

  it('Pricing：ladder 行数 1–8；tiers 1–4 档、每档 features 0–8、价格可选；sample 需要 description、price、action；kind 只收三种', () => {
    const row = (i: number) => ({ quantityLabel: `${i * 100}+ pcs`, price: factRef(FACT.price) })
    expect(accepts('Pricing', { plan: { kind: 'ladder', rows: repeat(8, row) } })).toBe(true)
    expect(accepts('Pricing', { plan: { kind: 'ladder', rows: repeat(9, row) } })).toBe(false)
    expect(accepts('Pricing', { plan: { kind: 'ladder', rows: [] } })).toBe(false)
    expect(accepts('Pricing', { plan: { kind: 'ladder', rows: [{ quantityLabel: '', price: factRef(FACT.price) }] } })).toBe(false)

    const tier = (i: number, extra: Record<string, unknown> = {}) => ({ name: `Tier ${i}`, features: ['OEM logo'], ...extra })
    expect(accepts('Pricing', { plan: { kind: 'tiers', tiers: [tier(1, { price: factRef(FACT.price), action: btn('Ask') }), tier(2)] } })).toBe(true)
    expect(accepts('Pricing', { plan: { kind: 'tiers', tiers: [tier(1, { features: [] })] } })).toBe(true)
    expect(accepts('Pricing', { plan: { kind: 'tiers', tiers: repeat(4, (i) => tier(i)) } })).toBe(true)
    expect(accepts('Pricing', { plan: { kind: 'tiers', tiers: repeat(5, (i) => tier(i)) } })).toBe(false)
    expect(accepts('Pricing', { plan: { kind: 'tiers', tiers: [] } })).toBe(false)
    expect(accepts('Pricing', { plan: { kind: 'tiers', tiers: [tier(1, { features: repeat(8, (i) => `f${i}`) })] } })).toBe(true)
    expect(accepts('Pricing', { plan: { kind: 'tiers', tiers: [tier(1, { features: repeat(9, (i) => `f${i}`) })] } })).toBe(false)
    expect(accepts('Pricing', { plan: { kind: 'tiers', tiers: [tier(1, { price: '99' })] } })).toBe(false)

    const sample: Record<string, unknown> = { kind: 'sample', description: 'Sample kit with 3 models', price: factRef(FACT.price), action: btn('Order sample') }
    expect(accepts('Pricing', { plan: sample })).toBe(true)
    for (const k of ['description', 'price', 'action']) {
      const { [k]: _omit, ...rest } = sample
      expect(accepts('Pricing', { plan: rest }), `sample 缺 ${k} 应被拒`).toBe(false)
    }
    expect(accepts('Pricing', { plan: { ...sample, price: '15' } })).toBe(false)
    expect(accepts('Pricing', { plan: { kind: 'custom', rows: [] } })).toBe(false)
    expect(accepts('Pricing', { ...VALID.Pricing, note: 'n'.repeat(201) })).toBe(false)
  })

  it('CaseStudies：requires 含 testimonial_evidence；items 1–12；results 0–4 且 value 只收事实引用', () => {
    expect(def('CaseStudies').requires ?? []).toContain('testimonial_evidence')
    const item = (i: number, extra: Record<string, unknown> = {}) => ({ title: `Case ${i}`, summary: 'Summary', results: [], ...extra })
    expect(accepts('CaseStudies', { items: repeat(12, (i) => item(i)) })).toBe(true)
    expect(accepts('CaseStudies', { items: repeat(13, (i) => item(i)) })).toBe(false)
    expect(accepts('CaseStudies', { items: [] })).toBe(false)
    const res = (i: number) => ({ label: `R${i}`, value: factRef(FACT.caseResult) })
    expect(accepts('CaseStudies', { items: [item(1, { results: repeat(4, res) })] })).toBe(true)
    expect(accepts('CaseStudies', { items: [item(1, { results: repeat(5, res) })] })).toBe(false)
    expect(accepts('CaseStudies', { items: [item(1, { results: [{ label: 'Saving', value: '38%' }] })] })).toBe(false)
    expect(accepts('CaseStudies', { items: [item(1, { results: [{ label: 'Saving', value: 38 }] })] })).toBe(false)
    expect(accepts('CaseStudies', { items: [item(1, { summary: '' })] })).toBe(false)
    expect(accepts('CaseStudies', { items: [item(1, { summary: 's'.repeat(301) })] })).toBe(false)
    expect(accepts('CaseStudies', { items: [item(1, { link: { kind: 'url', href: 'http://example.com' } })] })).toBe(false)
  })

  it('UtilityMessage：kind 只收 not-found/search-results/thank-you；actions 0–3 个；没有变体', () => {
    for (const kind of ['not-found', 'search-results', 'thank-you']) expect(accepts('UtilityMessage', { ...VALID.UtilityMessage, kind })).toBe(true)
    expect(accepts('UtilityMessage', { ...VALID.UtilityMessage, kind: 'error' })).toBe(false)
    expect(accepts('UtilityMessage', { ...VALID.UtilityMessage, actions: repeat(3, (i) => btn(`A${i}`)) })).toBe(true)
    expect(accepts('UtilityMessage', { ...VALID.UtilityMessage, actions: repeat(4, (i) => btn(`A${i}`)) })).toBe(false)
    expect(accepts('UtilityMessage', { ...VALID.UtilityMessage, title: '' })).toBe(false)
    expect(accepts('UtilityMessage', { ...VALID.UtilityMessage, text: 't'.repeat(301) })).toBe(false)
    expect(def('UtilityMessage').variants ?? []).toEqual([])
  })
})

// ================================================================ §2 渲染

/** 一页里放齐九个新区块（除各自的专项用例外） */
function fullHome(): Block[] {
  return [
    block('Announcement', 'b-ann', { text: XSS, tone: 'promo', link: { kind: 'url', href: 'https://example.com/promo' } }),
    block('PageHeader', 'b-ph', { title: 'Our Products', intro: 'Intro text', showBreadcrumb: true }),
    block('SocialFollow', 'b-sfo', {
      title: 'Follow us',
      profiles: [
        { network: 'linkedin', url: 'https://www.linkedin.com/company/example' },
        { network: 'youtube', url: 'https://www.youtube.com/@example' },
      ],
    }),
    block('SocialFeed', 'b-sfe', {
      posts: [
        { network: 'instagram', url: 'https://www.instagram.com/p/aaa', caption: XSS, cover: { assetId: ASSET.cover, alt: 'Cover' } },
        { network: 'facebook', url: 'https://www.facebook.com/example/posts/1', caption: 'Second post' },
        { network: 'tiktok', url: 'https://www.tiktok.com/@example/video/1', caption: 'Third post' },
      ],
    }),
    block('ShareBar', 'b-share', { label: 'Share', networks: ['linkedin', 'facebook', 'x', 'whatsapp', 'email'] }),
    block('Subscribe', 'b-sub', { ...VALID.Subscribe, consentText: XSS }),
    block('Pricing', 'b-pr-ladder', {
      title: 'Price ladder',
      note: XSS,
      plan: {
        kind: 'ladder',
        rows: [
          { quantityLabel: '100-499 pcs', price: factRef(FACT.price) },
          { quantityLabel: '500+ pcs', price: factRef(FACT.price2) },
        ],
      },
    }),
    block('Pricing', 'b-pr-tiers', {
      plan: {
        kind: 'tiers',
        tiers: [
          { name: 'Standard', features: ['Stock models'], price: factRef(FACT.price) },
          { name: 'OEM', features: ['Custom logo', 'Custom box'], action: btn('Ask for OEM', 'https://example.com/oem') },
          { name: 'ODM', features: [] },
        ],
      },
    }),
    block('Pricing', 'b-pr-sample', {
      plan: { kind: 'sample', description: 'Sample kit with 3 models', price: factRef(FACT.price2), action: btn('Order sample', 'https://example.com/sample') },
    }),
    block('CaseStudies', 'b-cs', {
      items: [
        {
          title: 'Warehouse retrofit',
          customer: 'Acme Logistics',
          summary: XSS,
          results: [{ label: 'Saving', value: factRef(FACT.caseResult) }],
          image: { assetId: ASSET.caseImg, alt: 'Warehouse' },
        },
        { title: 'Stadium', summary: 'Floodlights', results: [] },
      ],
    }),
    block('UtilityMessage', 'b-um-search', { kind: 'search-results', title: 'Search results', text: XSS, actions: [] }),
    block('UtilityMessage', 'b-um-nf', { kind: 'not-found', title: 'Nothing here', actions: [btn('Back home', 'https://example.com/')] }),
    inquiry('h-inq'),
  ]
}

const ALL_NEW_IDS = [
  'b-ann',
  'b-ph',
  'b-sfo',
  'b-sfe',
  'b-share',
  'b-sub',
  'b-pr-ladder',
  'b-pr-tiers',
  'b-pr-sample',
  'b-cs',
  'b-um-search',
  'b-um-nf',
] as const

describe('C1-BLK2 §2：新区块的渲染', () => {
  it('含全部新区块的站点能编译；每个区块根元素带自己的 id 和 block-<kebab> 类', () => {
    const { home } = compile(fullHome())
    const typeOf: Record<string, NewType> = {
      'b-ann': 'Announcement',
      'b-ph': 'PageHeader',
      'b-sfo': 'SocialFollow',
      'b-sfe': 'SocialFeed',
      'b-share': 'ShareBar',
      'b-sub': 'Subscribe',
      'b-pr-ladder': 'Pricing',
      'b-pr-tiers': 'Pricing',
      'b-pr-sample': 'Pricing',
      'b-cs': 'CaseStudies',
      'b-um-search': 'UtilityMessage',
      'b-um-nf': 'UtilityMessage',
    }
    for (const id of ALL_NEW_IDS) {
      const t = typeOf[id] as NewType
      expect(rootClasses(home, id), `${id}`).toContain(EXPECTED[t].rootClass)
    }
  })

  it('所有新区块的输出不含 <script、<iframe、<embed、<object、<link，图片只走站内素材路径', () => {
    const { home, contact } = compile(fullHome(), {
      contactContent: [richText('c-rt', 'Contact us.'), inquiry('c-inq'), block('ShareBar', 'c-share', { networks: ['x'] })],
    })
    const frags = [...ALL_NEW_IDS.map((id) => fragment(home, id)), fragment(contact, 'c-share')]
    for (const f of frags) {
      expect(f).not.toMatch(/<script/i)
      expect(f).not.toMatch(/<iframe/i)
      expect(f).not.toMatch(/<embed/i)
      expect(f).not.toMatch(/<object/i)
      expect(f).not.toMatch(/<link\b/i)
      expect(f).not.toMatch(/@import/i)
      for (const img of tags(f, 'img')) {
        const src = attrs(img).get('src') ?? ''
        expect(src.startsWith('/') && !src.startsWith('//'), `图片地址 ${src} 不是站内路径`).toBe(true)
      }
      for (const s of tags(f, 'source')) expect(attrs(s).get('srcset') ?? '').not.toMatch(/^(https?:)?\/\//)
    }
    // 有图的区块确实输出了素材库图片
    expect(fragment(home, 'b-sfe')).toMatch(/<img\b/)
    expect(fragment(home, 'b-cs')).toMatch(/<img\b/)
  })

  it('文字一律转义：& " < 被转义，不出现原样的 <3', () => {
    const { home } = compile(fullHome())
    for (const id of ['b-ann', 'b-sfe', 'b-sub', 'b-pr-ladder', 'b-cs', 'b-um-search']) {
      const f = fragment(home, id)
      expect(f, id).toContain('Fast &amp; ')
      expect(f, id).toContain('&quot;safe&quot;')
      expect(f, id).toContain('&lt;3')
      expect(f, id).not.toContain('<3')
      expect(f, id).not.toContain('"safe"')
    }
  })

  describe('变体取值顺序：实例 _variant → theme.blockVariants[type] → 定义里的第一个变体', () => {
    const VARIANT_TYPES = NEW_TYPES.filter((t) => EXPECTED[t].variants.length > 0)
    const variantClassesOf = (classes: string[], t: NewType): string[] => {
      const k = EXPECTED[t].kebab
      return classes.filter((c) => EXPECTED[t].variants.some((v) => c === `${k}-${v}`))
    }
    const content = (pick: (t: NewType) => string | undefined): Block[] => [
      ...VARIANT_TYPES.map((t) => block(t, `v-${EXPECTED[t].kebab}`, VALID[t], pick(t))),
      inquiry('h-inq'),
    ]

    it('不带 _variant、主题没设：用第一个变体', () => {
      const { home } = compile(content(() => undefined))
      for (const t of VARIANT_TYPES) {
        expect(variantClassesOf(rootClasses(home, `v-${EXPECTED[t].kebab}`), t), t).toEqual([`${EXPECTED[t].kebab}-${EXPECTED[t].variants[0]}`])
      }
    })

    it('不带 _variant、主题 blockVariants 设了第二个变体：用主题的', () => {
      const base = themeById('lighting-studio')
      const theme: Theme = {
        ...base,
        blockVariants: { ...base.blockVariants, ...Object.fromEntries(VARIANT_TYPES.map((t) => [t, EXPECTED[t].variants[1] as string])) },
      }
      const { home } = compile(
        content(() => undefined),
        { theme },
      )
      for (const t of VARIANT_TYPES) {
        expect(variantClassesOf(rootClasses(home, `v-${EXPECTED[t].kebab}`), t), t).toEqual([`${EXPECTED[t].kebab}-${EXPECTED[t].variants[1]}`])
      }
    })

    it('带 _variant（最后一个变体）且主题设了第二个：以实例为准，只出现一个变体类', () => {
      const base = themeById('lighting-studio')
      const theme: Theme = {
        ...base,
        blockVariants: { ...base.blockVariants, ...Object.fromEntries(VARIANT_TYPES.map((t) => [t, EXPECTED[t].variants[1] as string])) },
      }
      const last = (t: NewType) => EXPECTED[t].variants[EXPECTED[t].variants.length - 1] as string
      const { home } = compile(content(last), { theme })
      for (const t of VARIANT_TYPES) {
        expect(variantClassesOf(rootClasses(home, `v-${EXPECTED[t].kebab}`), t), t).toEqual([`${EXPECTED[t].kebab}-${last(t)}`])
      }
    })

    it('未知的 _variant 在编译前被拦下：validation_failed / unknown_variant', () => {
      const e = compileError([block('Announcement', 'v-bad', VALID.Announcement, 'zigzag'), inquiry('h-inq')])
      expect(isAppError(e)).toBe(true)
      if (!isAppError(e)) return
      expect(e.code).toBe('validation_failed')
      const codes = ((e.details as { issues?: { code: string }[] } | undefined)?.issues ?? []).map((i) => i.code)
      expect(codes).toContain('unknown_variant')
    })
  })

  it('同一份输入编译两次，HTML 与 CSS 完全相同（确定性）', () => {
    const a = compile(fullHome())
    const b = compile(fullHome())
    expect(a.home).toBe(b.home)
    expect(a.css).toBe(b.css)
  })

  it('Announcement：<aside>，类含 announcement-<variant> 与 tone-<tone>，aria-label="Announcement"；有 link 时输出链接，缺省文字 Learn more', () => {
    const { home } = compile([
      block('Announcement', 'a1', { text: 'Promo', tone: 'promo', link: { kind: 'url', href: 'https://example.com/promo' } }),
      block(
        'Announcement',
        'a2',
        { text: 'Notice', tone: 'notice', link: { kind: 'url', href: 'https://example.com/n' }, linkLabel: 'See details' },
        'centered',
      ),
      block('Announcement', 'a3', { text: 'Info only', tone: 'info' }),
      inquiry('h-inq'),
    ])
    expect(rootTagName(home, 'a1')).toBe('aside')
    expect(attrs(openTag(fragment(home, 'a1'))).get('aria-label')).toBe('Announcement')
    expect(rootClasses(home, 'a1')).toEqual(expect.arrayContaining(['block-announcement', 'announcement-bar', 'tone-promo']))
    expect(rootClasses(home, 'a2')).toEqual(expect.arrayContaining(['block-announcement', 'announcement-centered', 'tone-notice']))
    expect(rootClasses(home, 'a3')).toContain('tone-info')

    const a1Links = tags(fragment(home, 'a1'), 'a').filter((t) => attrs(t).get('href') === 'https://example.com/promo')
    expect(a1Links).toHaveLength(1)
    expect(fragment(home, 'a1')).toMatch(/<a\b[^>]*>\s*Learn more\s*<\/a>/)
    expect(fragment(home, 'a2')).toMatch(/<a\b[^>]*>\s*See details\s*<\/a>/)
    expect(fragment(home, 'a2')).not.toContain('Learn more')
    expect(tags(fragment(home, 'a3'), 'a')).toHaveLength(0)
  })

  it('PageHeader：<header>，类含 page-header-<variant>，恰有一个 <h1>；showBreadcrumb 时输出面包屑（首页链接 + aria-current 的当前页标题）', () => {
    const { home } = compile([
      block('PageHeader', 'ph1', { title: 'LED High Bay', intro: 'Intro', showBreadcrumb: true }),
      block('PageHeader', 'ph2', { title: 'No crumbs', showBreadcrumb: false }, 'banded'),
      inquiry('h-inq'),
    ])
    const f1 = fragment(home, 'ph1')
    expect(rootTagName(home, 'ph1')).toBe('header')
    expect(rootClasses(home, 'ph1')).toEqual(expect.arrayContaining(['block-page-header', 'page-header-simple']))
    expect(count(f1, /<h1\b/)).toBe(1)
    expect(f1).toMatch(/<h1\b[^>]*>[^<]*LED High Bay/)
    const navs = tags(f1, 'nav').filter((n) => attrs(n).get('aria-label') === 'Breadcrumb')
    expect(navs).toHaveLength(1)
    expect(tags(f1, 'a').some((a) => attrs(a).get('href') === '/')).toBe(true)
    const cur = /<[a-zA-Z]+\b[^>]*aria-current="page"[^>]*>([\s\S]*?)<\//.exec(f1)
    expect(cur?.[1]).toContain('LED High Bay')

    const f2 = fragment(home, 'ph2')
    expect(rootClasses(home, 'ph2')).toContain('page-header-banded')
    expect(count(f2, /<h1\b/)).toBe(1)
    expect(tags(f2, 'nav').filter((n) => attrs(n).get('aria-label') === 'Breadcrumb')).toHaveLength(0)
    expect(f2).not.toContain('aria-current')
  })

  it('PageHeader：image 变体且有图时输出素材库图片', () => {
    const { home } = compile([
      block('PageHeader', 'ph-img', { title: 'Factory', showBreadcrumb: false, image: { assetId: ASSET.header, alt: 'Factory floor' } }, 'image'),
      inquiry('h-inq'),
    ])
    expect(rootClasses(home, 'ph-img')).toContain('page-header-image')
    const imgs = tags(fragment(home, 'ph-img'), 'img')
    expect(imgs.length).toBeGreaterThanOrEqual(1)
    expect(imgs.some((i) => (attrs(i).get('src') ?? '').includes(ASSET.header))).toBe(true)
    expect(imgs.some((i) => attrs(i).get('alt') === 'Factory floor')).toBe(true)
  })

  it('SocialFollow：每个主页是普通外链 target=_blank rel="noopener noreferrer"，可读名称含 network 名', () => {
    const { home } = compile(fullHome())
    const f = fragment(home, 'b-sfo')
    for (const [network, url] of [
      ['linkedin', 'https://www.linkedin.com/company/example'],
      ['youtube', 'https://www.youtube.com/@example'],
    ] as const) {
      const m = new RegExp(`(<a\\b[^>]*href="${url.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"[^>]*>)([\\s\\S]*?)</a>`).exec(f)
      expect(m, `找不到 ${network} 链接`).not.toBeNull()
      if (!m) continue
      const a = attrs(m[1] as string)
      expect(a.get('target')).toBe('_blank')
      const rel = (a.get('rel') ?? '').split(/\s+/)
      expect(rel).toEqual(expect.arrayContaining(['noopener', 'noreferrer']))
      const accessible = `${a.get('aria-label') ?? ''} ${a.get('title') ?? ''} ${(m[2] as string).replace(/<[^>]*>/g, ' ')}`.toLowerCase()
      expect(accessible, `${network} 链接没有含平台名的可读名称`).toContain(network)
    }
  })

  it('SocialFeed：每个帖子一个 <article>，链接为普通外链 target=_blank rel="noopener noreferrer"，名称含 network 名', () => {
    const { home } = compile(fullHome())
    const f = fragment(home, 'b-sfe')
    expect(count(f, /<article\b/)).toBe(3)
    for (const [network, url] of [
      ['instagram', 'https://www.instagram.com/p/aaa'],
      ['facebook', 'https://www.facebook.com/example/posts/1'],
      ['tiktok', 'https://www.tiktok.com/@example/video/1'],
    ] as const) {
      const links = [...f.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/g)].filter((m) => attrs(m[1] as string).get('href') === url)
      expect(links.length, `找不到 ${network} 帖子链接`).toBeGreaterThanOrEqual(1)
      for (const m of links) {
        const a = attrs(m[1] as string)
        expect(a.get('target')).toBe('_blank')
        expect((a.get('rel') ?? '').split(/\s+/)).toEqual(expect.arrayContaining(['noopener', 'noreferrer']))
      }
      const named = links.some((m) => {
        const a = attrs(m[1] as string)
        return `${a.get('aria-label') ?? ''} ${a.get('title') ?? ''} ${(m[2] as string).replace(/<[^>]*>/g, ' ')}`.toLowerCase().includes(network)
      })
      expect(named, `${network} 帖子链接没有含平台名的可读名称`).toBe(true)
    }
  })

  it('ShareBar：五个平台的分享链接各带当前页规范地址（URL 编码），不同页面各用自己的地址', () => {
    const { home, contact } = compile(fullHome(), {
      contactContent: [richText('c-rt', 'Contact us.'), inquiry('c-inq'), block('ShareBar', 'c-share', { networks: ['linkedin', 'whatsapp'] })],
    })
    const PREFIX: Record<string, string> = {
      linkedin: 'https://www.linkedin.com/sharing/share-offsite/?url=',
      facebook: 'https://www.facebook.com/sharer/sharer.php?u=',
      x: 'https://x.com/intent/post?url=',
      whatsapp: 'https://wa.me/?text=',
      email: 'mailto:?body=',
    }
    const check = (frag: string, networks: string[], canonical: string) => {
      const hrefs = tags(frag, 'a').map((a) => attrs(a).get('href') ?? '')
      const enc = encodeURIComponent(canonical)
      for (const n of networks) {
        const p = PREFIX[n] as string
        const hit = hrefs.filter((h) => h.startsWith(p))
        expect(hit.length, `${n} 分享链接缺失`).toBe(1)
        expect(hit[0], `${n} 分享链接未带 URL 编码的规范地址`).toContain(`${p}${enc}`)
      }
      for (const [n, p] of Object.entries(PREFIX))
        if (!networks.includes(n))
          expect(
            hrefs.some((h) => h.startsWith(p)),
            `未配置的 ${n} 不应出现`,
          ).toBe(false)
    }
    expect(home).toContain(`<link rel="canonical" href="${BASE_URL}/">`)
    check(fragment(home, 'b-share'), ['linkedin', 'facebook', 'x', 'whatsapp', 'email'], `${BASE_URL}/`)
    check(fragment(contact, 'c-share'), ['linkedin', 'whatsapp'], `${BASE_URL}/contact`)
    expect(fragment(home, 'b-share')).not.toMatch(/<script|platform\.linkedin\.com|connect\.facebook\.net|platform\.twitter\.com/i)
  })

  it('Subscribe：post 到 /_api/subscribe 的独立表单；邮箱必填带 label；营销同意是默认不勾选的必填复选框；不复用询盘接口', () => {
    const { home } = compile(fullHome())
    const f = fragment(home, 'b-sub')
    const forms = tags(f, 'form')
    expect(forms).toHaveLength(1)
    const fa = attrs(forms[0] as string)
    expect((fa.get('method') ?? '').toLowerCase()).toBe('post')
    expect(fa.get('action')).toBe('/_api/subscribe')
    expect(fa.get('data-subscribe-form')).toBe('true')
    expect(f).not.toContain('data-inquiry-form')
    expect(f).not.toContain('/_api/inquiry')

    const inputs = tags(f, 'input')
    const email = inputs.filter((i) => attrs(i).get('name') === 'email')
    expect(email).toHaveLength(1)
    const ea = attrs(email[0] as string)
    expect(ea.get('type')).toBe('email')
    expect(ea.has('required')).toBe(true)
    expect(ea.get('autocomplete')).toBe('email')
    expect(hasAssociatedLabel(f, email[0] as string), '邮箱输入框没有关联的 label').toBe(true)

    const consent = inputs.filter((i) => attrs(i).get('name') === 'marketing_consent')
    expect(consent).toHaveLength(1)
    const ca = consent[0] as string
    expect(attrs(ca).get('type')).toBe('checkbox')
    expect(hasAttr(ca, 'required')).toBe(true)
    expect(hasAttr(ca, 'checked')).toBe(false)
    // 同意文字在表单里（已转义）
    expect(f).toContain('Fast &amp; &quot;safe&quot; &lt;3')
    // 只有一个复选框：营销同意不与其他同意合并
    expect(inputs.filter((i) => attrs(i).get('type') === 'checkbox')).toHaveLength(1)
  })

  it('Pricing ladder：表格带 <th scope="col"> 表头，价格是事实解析后的值，note 转义输出', () => {
    const { home } = compile(fullHome())
    const f = fragment(home, 'b-pr-ladder')
    expect(f).toMatch(/<table\b/)
    expect(tags(f, 'th').filter((t) => attrs(t).get('scope') === 'col').length).toBeGreaterThanOrEqual(1)
    expect(f).toContain('100-499 pcs')
    expect(f).toContain('500+ pcs')
    expect(f).toContain(PRICE_TEXT)
    expect(f).toContain(PRICE2_TEXT)
    expect(f).not.toContain('$fact')
    expect(f).not.toContain(FACT.price)
  })

  it('Pricing tiers：每档一个 <article>，有价格的档输出事实值，按钮照常输出', () => {
    const { home } = compile(fullHome())
    const f = fragment(home, 'b-pr-tiers')
    expect(count(f, /<article\b/)).toBe(3)
    for (const s of ['Standard', 'OEM', 'ODM', 'Stock models', 'Custom logo', 'Custom box', PRICE_TEXT, 'Ask for OEM']) expect(f).toContain(s)
    expect(tags(f, 'a').some((a) => attrs(a).get('href') === 'https://example.com/oem')).toBe(true)
    expect(f).not.toContain('$fact')
  })

  it('Pricing sample：输出描述、事实价格与按钮', () => {
    const { home } = compile(fullHome())
    const f = fragment(home, 'b-pr-sample')
    expect(f).toContain('Sample kit with 3 models')
    expect(f).toContain(PRICE2_TEXT)
    expect(f).toMatch(/<a\b[^>]*href="https:\/\/example\.com\/sample"[^>]*>\s*Order sample\s*<\/a>/)
  })

  it('Pricing 引用未确认（不存在）的事实：编译以 fact_unconfirmed 失败，不输出手写价', () => {
    const e = compileError([
      block('Pricing', 'p-bad', { plan: { kind: 'ladder', rows: [{ quantityLabel: '100+', price: factRef(FACT.missing) }] } }),
      inquiry('h-inq'),
    ])
    expect(isAppError(e)).toBe(true)
    if (!isAppError(e)) return
    expect(e.code).toBe('fact_unconfirmed')
  })

  it('CaseStudies：每个案例一个 <article>，results 输出为 <dl> 且值为事实解析后的值', () => {
    const { home } = compile(fullHome())
    const f = fragment(home, 'b-cs')
    expect(count(f, /<article\b/)).toBe(2)
    const dl = /<dl\b[\s\S]*?<\/dl>/.exec(f)?.[0] ?? ''
    expect(dl).toContain('Saving')
    expect(dl).toContain(CASE_RESULT_TEXT)
    expect(f).toContain('Warehouse retrofit')
    expect(f).toContain('Acme Logistics')
    expect(f).not.toContain('$fact')
  })

  it('UtilityMessage search-results：<section class="block-utility utility-search-results">，<h1> 为标题，含 role=search 的 GET /search 表单与带 label 的 q 输入框', () => {
    const { home } = compile(fullHome())
    expect(rootTagName(home, 'b-um-search')).toBe('section')
    expect(rootClasses(home, 'b-um-search')).toEqual(expect.arrayContaining(['block-utility', 'utility-search-results']))
    const f = fragment(home, 'b-um-search')
    expect(f).toMatch(/<h1\b[^>]*>[^<]*Search results/)
    const forms = tags(f, 'form').filter((t) => attrs(t).get('role') === 'search')
    expect(forms).toHaveLength(1)
    const fa = attrs(forms[0] as string)
    expect((fa.get('method') ?? '').toLowerCase()).toBe('get')
    expect(fa.get('action')).toBe('/search')
    const q = tags(f, 'input').filter((i) => attrs(i).get('name') === 'q')
    expect(q).toHaveLength(1)
    expect(attrs(q[0] as string).get('type')).toBe('search')
    expect(hasAssociatedLabel(f, q[0] as string), '搜索框没有关联的 label').toBe(true)
  })

  it('UtilityMessage not-found：类含 utility-not-found，<h1> 为标题，没有搜索表单，按钮照常输出', () => {
    const { home } = compile(fullHome())
    expect(rootClasses(home, 'b-um-nf')).toEqual(expect.arrayContaining(['block-utility', 'utility-not-found']))
    const f = fragment(home, 'b-um-nf')
    expect(f).toMatch(/<h1\b[^>]*>[^<]*Nothing here/)
    expect(tags(f, 'form')).toHaveLength(0)
    expect(f).toMatch(/<a\b[^>]*>\s*Back home\s*<\/a>/)
  })
})

// ================================================================ §3 ProductGrid 读变体

describe('C1-BLK2 §3：ProductGrid / CategoryGrid / RelatedProducts 的 product-grid-<variant> 类', () => {
  const pg = (id: string, variant?: string) => block('ProductGrid', id, { source: { kind: 'all' }, limit: 12, columns: 3, showInquiryButton: true }, variant)
  const pgClasses = (classes: string[]) => classes.filter((c) => c.startsWith('product-grid-'))

  it('不带 _variant：用主题 blockVariants.ProductGrid（lighting-studio → image-top，lighting-industrial → overlay）', () => {
    expect(themeById('lighting-studio').blockVariants.ProductGrid).toBe('image-top')
    expect(themeById('lighting-industrial').blockVariants.ProductGrid).toBe('overlay')
    const a = compile([pg('pg1'), inquiry('h-inq')]).home
    expect(pgClasses(rootClasses(a, 'pg1'))).toEqual(['product-grid-image-top'])
    const b = compile([pg('pg1'), inquiry('h-inq')], { theme: themeById('lighting-industrial') }).home
    expect(pgClasses(rootClasses(b, 'pg1'))).toEqual(['product-grid-overlay'])
  })

  it('带 _variant：以实例为准，覆盖主题', () => {
    const { home } = compile([pg('pg1', 'side-by-side'), pg('pg2'), inquiry('h-inq')], { theme: themeById('lighting-industrial') })
    expect(pgClasses(rootClasses(home, 'pg1'))).toEqual(['product-grid-side-by-side'])
    expect(pgClasses(rootClasses(home, 'pg2'))).toEqual(['product-grid-overlay'])
  })

  it('主题没给 ProductGrid 设变体：用定义里的第一个变体 image-top', () => {
    const base = themeById('lighting-industrial')
    const { ProductGrid: _drop, ...rest } = base.blockVariants
    const { home } = compile([pg('pg1'), inquiry('h-inq')], { theme: { ...base, blockVariants: rest } })
    expect(pgClasses(rootClasses(home, 'pg1'))).toEqual(['product-grid-image-top'])
  })

  it('CategoryGrid、RelatedProducts 没声明变体时不加 product-grid-* 类（声明了则按同一顺序取第一个）', () => {
    const { home } = compile(
      [
        block('CategoryGrid', 'cg1', { columns: 3, items: [] }),
        block('RelatedProducts', 'rp1', { title: 'Related', limit: 4, productIds: [] }),
        inquiry('h-inq'),
      ],
      { theme: themeById('lighting-industrial') },
    )
    for (const [type, id] of [
      ['CategoryGrid', 'cg1'],
      ['RelatedProducts', 'rp1'],
    ] as const) {
      const vs = def(type).variants ?? []
      const expected = vs.length === 0 ? [] : [`product-grid-${vs[0]}`]
      expect(pgClasses(rootClasses(home, id)), type).toEqual(expected)
    }
  })
})

// ================================================================ §4 样式与动效

/** 去掉 /* 注释 *\/，压缩空白 */
const normCss = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')

/** 取出所有 @media (...) { … } 块（括号配平），返回 [条件, 内容] */
function mediaBlocks(css: string): { cond: string; body: string; start: number; end: number }[] {
  const out: { cond: string; body: string; start: number; end: number }[] = []
  const re = /@media\s*([^{]+)\{/g
  let m: RegExpExecArray | null = re.exec(css)
  while (m) {
    let depth = 1
    let i = m.index + m[0].length
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth++
      else if (css[i] === '}') depth--
      i++
    }
    out.push({ cond: (m[1] as string).trim(), body: css.slice(m.index + m[0].length, i - 1), start: m.index, end: i })
    re.lastIndex = i
    m = re.exec(css)
  }
  return out
}

const isNoPref = (cond: string): boolean => /prefers-reduced-motion\s*:\s*no-preference/.test(cond)

describe('C1-BLK2 §4：生成的 CSS', () => {
  const getCss = () => normCss(compile([block('Hero', 'hero1', { headline: 'X', media: { kind: 'none' }, align: 'start' }), inquiry('h-inq')]).css)

  it('Hero 三个变体都有 CSS 规则；hero-split 在某个 @media 里有窄屏/宽屏的版式差异', () => {
    const css = getCss()
    for (const v of ['split', 'full-bleed', 'boxed']) expect(css, `.hero-${v}`).toMatch(new RegExp(`\\.hero-${v}(?![-\\w])[^{]*\\{`))
    expect(
      mediaBlocks(css).some((b) => /\.hero-split(?![-\w])/.test(b.body)),
      '.hero-split 没有响应式（窄屏堆叠）规则',
    ).toBe(true)
  })

  it('九个新区块的根类与全部变体类都有 CSS 规则', () => {
    const css = getCss()
    const selectors: string[] = []
    for (const t of NEW_TYPES) {
      selectors.push(EXPECTED[t].rootClass)
      for (const v of EXPECTED[t].variants) selectors.push(`${EXPECTED[t].kebab}-${v}`)
    }
    selectors.push('utility-search-results')
    const missing = selectors.filter((s) => !new RegExp(`\\.${s.replace(/-/g, '\\-')}(?![-\\w])[^{};]*\\{`).test(css))
    expect(missing).toEqual([])
  })

  it(':root 里写了 Site Motion 变量和规定的值', () => {
    const css = getCss()
    const roots = [...css.matchAll(/:root\s*\{([^}]*)\}/g)].map((m) => m[1] as string).join(';')
    const expected: Record<string, string> = {
      '--motion-press': '80ms',
      '--motion-hover': '120ms',
      '--motion-state': '200ms',
      '--motion-overlay': '320ms',
      '--motion-slide': '480ms',
      '--motion-reveal-distance': '16px',
      '--motion-ease': 'cubic-bezier(0.2, 0, 0, 1)',
    }
    for (const [k, v] of Object.entries(expected)) {
      const m = new RegExp(`${k}\\s*:\\s*([^;]+);?`).exec(roots)
      expect(m, `:root 缺 ${k}`).not.toBeNull()
      expect((m?.[1] ?? '').trim().replace(/\s*,\s*/g, ', '), k).toBe(v)
    }
  })

  it('位移/缩放类动效只写在 @media (prefers-reduced-motion: no-preference) 里', () => {
    const css = getCss()
    const blocks = mediaBlocks(css)
    const noPref = blocks.filter((b) => isNoPref(b.cond))
    expect(noPref.length, '没有 prefers-reduced-motion: no-preference 区块').toBeGreaterThanOrEqual(1)
    expect(
      noPref.some((b) => /transform|translate|scale/.test(b.body)),
      'no-preference 区块里没有位移/缩放动效',
    ).toBe(true)

    // 去掉 no-preference 区块后，其余 CSS 不得有带位移/缩放的过渡，也不得有动画
    let outside = ''
    let pos = 0
    for (const b of noPref) {
      outside += css.slice(pos, b.start)
      pos = b.end
    }
    outside += css.slice(pos)
    const transitions = [...outside.matchAll(/transition(?:-property)?\s*:\s*([^;}]+)/g)].map((m) => m[1] as string)
    for (const t of transitions) expect(t, `no-preference 之外的过渡含位移/缩放：${t}`).not.toMatch(/transform|translate|scale/)
    // 含位移/缩放的 @keyframes 只能在 no-preference 里被 animation 引用
    const movingKeyframes = [...css.matchAll(/@keyframes\s+([-\w]+)\s*\{((?:[^{}]*\{[^}]*\})*)[^{}]*\}/g)]
      .filter((m) => /transform|translate|scale/.test(m[2] as string))
      .map((m) => m[1] as string)
    const animations = [...outside.matchAll(/animation(?:-name)?\s*:\s*([^;}]+)/g)].map((m) => m[1] as string)
    for (const a of animations)
      for (const k of movingKeyframes) expect(a, `no-preference 之外引用了位移动画 ${k}`).not.toMatch(new RegExp(`(^|[\\s,])${k}([\\s,]|$)`))
    // 悬停/进场时改 transform 的规则也只能在 no-preference 里
    const motionRules = [...outside.matchAll(/([^{}]*:(?:hover|focus-visible|active)[^{}]*)\{([^}]*)\}/g)].filter((m) =>
      /transform\s*:|translate\s*:|scale\s*:/.test(m[2] as string),
    )
    expect(motionRules.map((m) => (m[1] as string).trim())).toEqual([])
  })

  it('没有全局把动画时长压成 0.01ms 一类的做法', () => {
    const css = getCss()
    expect(css).not.toMatch(/animation-duration\s*:\s*0?\.0*1m?s/)
    expect(css).not.toMatch(/transition-duration\s*:\s*0?\.0*1m?s/)
    expect(css).not.toContain('0.01ms')
  })
})
