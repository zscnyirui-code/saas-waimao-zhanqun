// C1-VAR 独立验收测试（J2-03）：区块实例级变体 _variant 在静态编译里生效。
// 目标行为：Hero 带 _variant 时，渲染出来的 section 用这个变体（class 含 hero-<变体>），
// 不再用 theme.blockVariants.Hero / theme.layout.hero；不带 _variant 时仍用主题默认。
// 未知变体在编译前的整站校验里就被拦下（validation_failed），不会渲染成一个随意的 class。

import { isAppError } from '@platform/core'
import type { PageData, PageDocument, PageType, SitePageInput, SiteSettings, Theme } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { type CompileInput, compileStaticSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const PAGE_IDS = {
  home: uuid(0x101),
  contact: uuid(0x102),
  privacy: uuid(0x103),
  terms: uuid(0x104),
  notFound: uuid(0x105),
} as const

const renderer = createStaticSiteRenderer()

function themeById(id: string): Theme {
  const t = renderer.builtinThemes.find((x) => x.id === id)
  if (!t) throw new Error(`内置主题 ${id} 不存在`)
  return t
}

type Block = PageData['content'][number]

const hero = (id: string, headline: string, variant?: string): Block => ({
  type: 'Hero',
  props: { id, _v: 1, headline, media: { kind: 'none' }, align: 'start', ...(variant === undefined ? {} : { _variant: variant }) },
})

const richText = (id: string, text: string): Block => ({
  type: 'RichText',
  props: { id, _v: 1, content: { blocks: [{ type: 'p', children: [{ text }] }] }, width: 'normal' },
})

const inquiry = (id: string): Block => ({
  type: 'InquiryForm',
  props: {
    id,
    _v: 1,
    title: 'Request a quote',
    extraFields: ['company'],
    submitLabel: 'Send',
    successMessage: 'Thank you.',
    consentText: 'By submitting you consent to inquiry processing.',
  },
})

const page = (id: string, type: PageType, route: string, title: string, content: Block[]): SitePageInput & { document: PageDocument } => ({
  id,
  type,
  route,
  document: { schemaVersion: 1, locales: { en: { root: { props: { title } }, content } } },
})

function buildInput(theme: Theme, homeContent: Block[]): CompileInput {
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
      inquiryButton: { enabled: true, label: { en: 'Get a quote' } },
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
    tenantId: uuid(0xc1),
    releaseId: 'rel-c1-var-001',
    baseUrl: 'https://c1-var.sites.neutral-host.test',
    trustLevel: 'T2',
    today: '2026-12-01',
    site: {
      settings,
      pages: [
        page(PAGE_IDS.home, 'HOME', '/', 'Home', homeContent),
        page(PAGE_IDS.contact, 'CONTACT', '/contact', 'Contact', [richText('c-rt', 'Contact us.'), inquiry('c-inq')]),
        page(PAGE_IDS.privacy, 'PRIVACY', '/privacy', 'Privacy', [richText('p-rt', 'Privacy policy.')]),
        page(PAGE_IDS.terms, 'TERMS', '/terms', 'Terms', [richText('t-rt', 'Terms of use.')]),
        page(PAGE_IDS.notFound, 'NOT_FOUND', '/404', 'Not found', [richText('nf-rt', 'Not found.')]),
      ],
    },
    theme,
    confirmedFacts: new Map(),
    assets: new Map(),
  }
}

/** 取出 id 为 blockId 的 section 开标签上的 class 列表 */
function sectionClasses(html: string, blockId: string): string[] {
  const m = new RegExp(`<section[^>]*\\bid="${blockId}"[^>]*>`).exec(html)
  if (!m) throw new Error(`首页里找不到区块 ${blockId}`)
  const cls = /\bclass="([^"]*)"/.exec(m[0])
  return (cls?.[1] ?? '').split(/\s+/).filter(Boolean)
}

const heroVariantsOf = (classes: string[]): string[] => classes.filter((c) => /^hero-(full-bleed|split|boxed)$/.test(c))

function compileHome(theme: Theme, content: Block[]): string {
  const artifact = compileStaticSiteRelease(buildInput(theme, content), renderer.fullBlockRegistry)
  const html = artifact.files['index.html']?.content
  if (!html) throw new Error('没有编译出首页 index.html')
  return html
}

describe('C1-VAR：Hero 的实例级变体', () => {
  it('前提：所用的两个内置主题的 Hero 默认变体分别是 full-bleed 与 boxed', () => {
    const studio = themeById('lighting-studio')
    const industrial = themeById('lighting-industrial')
    expect(studio.blockVariants.Hero ?? studio.layout.hero).toBe('full-bleed')
    expect(industrial.blockVariants.Hero ?? industrial.layout.hero).toBe('boxed')
  })

  it('不带 _variant：仍按主题默认（lighting-studio → hero-full-bleed）', () => {
    const html = compileHome(themeById('lighting-studio'), [hero('hero1', 'Industrial LED'), inquiry('h-inq')])
    expect(heroVariantsOf(sectionClasses(html, 'hero1'))).toEqual(['hero-full-bleed'])
  })

  it('带 _variant: split：用实例的变体，覆盖主题默认（只出现 hero-split）', () => {
    const html = compileHome(themeById('lighting-studio'), [hero('hero1', 'Industrial LED', 'split'), inquiry('h-inq')])
    const classes = sectionClasses(html, 'hero1')
    expect(classes).toContain('block-hero')
    expect(heroVariantsOf(classes)).toEqual(['hero-split'])
  })

  it('换一个主题（lighting-industrial 默认 boxed），实例写 full-bleed 仍以实例为准', () => {
    const html = compileHome(themeById('lighting-industrial'), [hero('hero1', 'Industrial LED', 'full-bleed'), inquiry('h-inq')])
    expect(heroVariantsOf(sectionClasses(html, 'hero1'))).toEqual(['hero-full-bleed'])
  })

  it('同一页两个 Hero：一个带 _variant、一个不带，各自渲染，互不影响', () => {
    const html = compileHome(themeById('lighting-studio'), [hero('hero1', 'First', 'boxed'), hero('hero2', 'Second'), inquiry('h-inq')])
    expect(heroVariantsOf(sectionClasses(html, 'hero1'))).toEqual(['hero-boxed'])
    expect(heroVariantsOf(sectionClasses(html, 'hero2'))).toEqual(['hero-full-bleed'])
  })

  it('同一份输入编译两次，HTML 完全相同（确定性，重放只产生同一份结果）', () => {
    const content = [hero('hero1', 'Industrial LED', 'split'), inquiry('h-inq')]
    expect(compileHome(themeById('lighting-studio'), content)).toBe(compileHome(themeById('lighting-studio'), content))
  })

  it('未知变体在编译前被整站校验拦下：validation_failed，问题里有 unknown_variant', () => {
    let thrown: unknown
    try {
      compileHome(themeById('lighting-studio'), [hero('hero1', 'Industrial LED', 'zigzag'), inquiry('h-inq')])
    } catch (e) {
      thrown = e
    }
    expect(isAppError(thrown)).toBe(true)
    if (!isAppError(thrown)) return
    expect(thrown.code).toBe('validation_failed')
    const issues = ((thrown.details as { issues?: { code: string }[] } | undefined)?.issues ?? []).map((i) => i.code)
    expect(issues).toContain('unknown_variant')
  })
})
