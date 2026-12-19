// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableCSSFileLoading":false,"enableImageFileLoading":false,"disableJavaScriptFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}

// C5-BUYER-LOCALE-RETURN（C5-09）：买家模板页（B07 工厂页、B08 工程方案页等）语言切换器往返默认语种验收测试。
// 覆盖：英简繁（及阿语/其他语种）真实导航往返默认语、与同版 hreflang 完全一致、默认语改为繁中正常往返、保留普通站内链接本地化与现有 Figma 组件样式。

import type { SiteLocale } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

type SitePageEntry = CompileInput['site']['pages'][number]

interface ParsedNode {
  querySelector(selector: string): ParsedNode | null
  querySelectorAll(selector: string): Iterable<ParsedNode> & ArrayLike<ParsedNode>
  getAttribute(name: string): string | null
  readonly textContent: string | null
}
declare const DOMParser: { new (): { parseFromString(html: string, type: 'text/html'): ParsedNode } }

function parseDoc(html: string): ParsedNode {
  return new DOMParser().parseFromString(html, 'text/html')
}

function cloneSitePagesWithLocales(pages: readonly SitePageEntry[], locales: readonly SiteLocale[]): SitePageEntry[] {
  return pages.map((page) => {
    const doc = page.document as { schemaVersion: number; locales: Record<string, unknown> }
    const seed = doc.locales.en ?? doc.locales['zh-CN']
    if (!seed) throw new Error(`Missing seed locale document for page ${page.id}`)
    const nextLocales: Partial<Record<SiteLocale, unknown>> = {}
    for (const loc of locales) {
      nextLocales[loc] = doc.locales[loc] ?? seed
    }
    return {
      ...page,
      document: {
        schemaVersion: doc.schemaVersion,
        locales: nextLocales,
      },
    }
  })
}

const BUYER_FACTORY_AND_OEM: NonNullable<CompileInput['buyerPages']> = {
  brandName: 'Harbor Luminaire',
  legalEntityName: 'Harbor Luminaire Manufacturing Co., Ltd.',
  factory: {
    confirmedMetrics: [{ label: 'SMT Lines', value: '8', detail: 'Automated high-speed lines' }],
    qcStages: [{ title: 'Aging Test', description: '100% 4-hour burn-in inspection' }],
    certifications: [
      {
        name: 'ISO 9001',
        certificateNo: 'CERT-9001-HZ',
        issuer: 'TUV',
        validUntil: '2028-06-30',
        scopeNote: 'Commercial LED luminaires',
      },
    ],
  },
  oemOdm: {
    industry: 'lighting',
    processSteps: [
      { stepNumber: 1, title: 'Optical & Thermal Brief', details: 'Confirm beam angle and housing thermal budget.' },
      { stepNumber: 2, title: 'Pilot Tooling Sample', details: 'Deliver photometric IES and pre-compliance sample.' },
    ],
  },
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('C5-BUYER-LOCALE-RETURN 买家模板语言切换器往返默认语种', () => {
  async function publishFixture(options: { readonly releaseId: string; readonly defaultLocale: SiteLocale; readonly locales: readonly SiteLocale[] }) {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('Unexpected external network call')
      }),
    )

    const runtime = createPlatformBackendRuntime()
    const { siteEngine } = runtime
    const tenantId = 'c5000000-0000-4000-8000-000000000509'
    const host = siteEngine.allocatePlatformSubdomain(tenantId, 'harbor-luminaire')
    const baseUrl = `https://${host}`
    const demo = buildDemoCompileInput()
    const renderer = createStaticSiteRenderer()

    const localizedMap = (enText: string, zhCnText: string, zhTwText: string): Partial<Record<SiteLocale, string>> => {
      const out: Partial<Record<SiteLocale, string>> = {}
      for (const loc of options.locales) {
        out[loc] = loc === 'zh-CN' ? zhCnText : loc === 'zh-TW' ? zhTwText : enText
      }
      return out
    }

    const pages = cloneSitePagesWithLocales(demo.site.pages, options.locales)
    const homeId = pages.find((p) => p.type === 'HOME')?.id ?? ''
    const contactId = pages.find((p) => p.type === 'CONTACT')?.id ?? ''

    const artifact = renderer.compileStaticSiteRelease({
      ...demo,
      tenantId,
      releaseId: options.releaseId,
      baseUrl,
      trustLevel: 'T1',
      buyerPages: BUYER_FACTORY_AND_OEM,
      site: {
        pages,
        settings: {
          ...demo.site.settings,
          defaultLocale: options.defaultLocale,
          locales: [...options.locales],
          header: {
            ...demo.site.settings.header,
            nav: [
              { label: localizedMap('Home', '首页', '首頁'), link: { kind: 'page', pageId: homeId } },
              { label: localizedMap('Contact', '联系我们', '聯絡我們'), link: { kind: 'page', pageId: contactId } },
            ],
            inquiryButton: {
              enabled: true,
              label: localizedMap('Inquire now', '立即询盘', '立即詢價'),
            },
          },
          footer: {
            ...demo.site.settings.footer,
            copyright: localizedMap('Harbor Luminaire. All rights reserved.', '海港照明 保留所有权利。', '海港照明 保留所有權利。'),
          },
          seo: {
            ...demo.site.settings.seo,
            titleTemplate: localizedMap('%s · Harbor Luminaire', '%s · 海港照明', '%s · 海港照明'),
            defaultDescription: localizedMap('Commercial LED manufacturer.', '商用 LED 照明制造商。', '商用 LED 照明製造商。'),
          },
        },
      },
    })

    await siteEngine.publishStaticRelease({
      tenantId,
      releaseId: options.releaseId,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      files: artifact.files,
    })

    const worker = createStorefrontWorker({ runtime })

    async function visit(pathnameOrUrl: string): Promise<{ url: string; html: string; doc: ParsedNode }> {
      const targetUrl = new URL(pathnameOrUrl, baseUrl).href
      const res = await worker.fetch(new Request(targetUrl))
      expect(res.status, targetUrl).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/html')
      const html = await res.text()
      return { url: targetUrl, html, doc: parseDoc(html) }
    }

    function readLangPills(doc: ParsedNode): Array<{ label: string; href: string; current: string | null }> {
      return [...doc.querySelectorAll('.bt-lang-switch a.bt-lang-pill')].map((pill) => ({
        label: (pill.textContent ?? '').trim(),
        href: pill.getAttribute('href') ?? '',
        current: pill.getAttribute('aria-current'),
      }))
    }

    function readHreflangs(doc: ParsedNode): Record<string, string> {
      const out: Record<string, string> = {}
      for (const link of doc.querySelectorAll('link[rel="alternate"][hreflang]')) {
        const code = link.getAttribute('hreflang')
        const href = link.getAttribute('href')
        if (code && href) out[code] = href
      }
      return out
    }

    return { baseUrl, visit, readLangPills, readHreflangs }
  }

  it('默认语为英文时，英简繁（含阿语）工厂页与工程方案页可互相切换并从简繁准确切回英文页，且与 hreflang 一致、普通链接保持本地化', async () => {
    const fx = await publishFixture({
      releaseId: 'rel-c5-default-en',
      defaultLocale: 'en',
      locales: ['en', 'zh-CN', 'zh-TW', 'ar'],
    })

    for (const [baseRoute, pageId] of [
      ['/factory', 'B07_FACTORY_CAPABILITIES'],
      ['/oem-odm', 'B08_OEM_ODM'],
    ] as const) {
      // 1. 从默认英文页出发
      const enPage = await fx.visit(baseRoute)
      expect(enPage.doc.querySelector('html')?.getAttribute('lang')).toBe('en')
      expect(enPage.doc.querySelector('html')?.getAttribute('data-buyer-page')).toBe(pageId)

      const hreflangs = fx.readHreflangs(enPage.doc)
      expect(hreflangs).toEqual({
        en: `${fx.baseUrl}${baseRoute}`,
        'zh-CN': `${fx.baseUrl}/zh-CN${baseRoute}`,
        'zh-TW': `${fx.baseUrl}/zh-TW${baseRoute}`,
        ar: `${fx.baseUrl}/ar${baseRoute}`,
        'x-default': `${fx.baseUrl}${baseRoute}`,
      })

      const enPills = fx.readLangPills(enPage.doc)
      expect(enPills).toEqual([
        { label: 'EN', href: baseRoute, current: 'true' },
        { label: '简体', href: `/zh-CN${baseRoute}`, current: null },
        { label: '繁體', href: `/zh-TW${baseRoute}`, current: null },
        { label: 'العربية', href: `/ar${baseRoute}`, current: null },
      ])

      // 2. 切到简体页：普通站内链接必须保持 /zh-CN 本地化前缀，而语言切换器 EN 必须指向无前缀默认英文页
      const zhCnHref = enPills.find((p) => p.label === '简体')?.href ?? ''
      const zhCnPage = await fx.visit(zhCnHref)
      expect(zhCnPage.doc.querySelector('html')?.getAttribute('lang')).toBe('zh-CN')
      expect(zhCnPage.doc.querySelector('html')?.getAttribute('data-buyer-page')).toBe(pageId)
      expect(zhCnPage.doc.querySelector('a.bt-brand')?.getAttribute('href')).toBe('/zh-CN')
      const siblingRoute = baseRoute === '/factory' ? '/oem-odm' : '/factory'
      const navHrefs = [...zhCnPage.doc.querySelectorAll('.bt-nav-list a')].map((a) => a.getAttribute('href'))
      expect(navHrefs).toContain(`/zh-CN${siblingRoute}`)
      expect(zhCnPage.doc.querySelector('.bt-header-actions a.bt-btn')?.getAttribute('href')).toBe('/zh-CN/inquiry-basket')
      expect(zhCnPage.doc.querySelector('.bt-footer-links a')?.getAttribute('href')).toBe('/zh-CN/privacy')

      const zhCnPills = fx.readLangPills(zhCnPage.doc)
      expect(zhCnPills).toEqual([
        { label: 'EN', href: baseRoute, current: null },
        { label: '简体', href: `/zh-CN${baseRoute}`, current: 'true' },
        { label: '繁體', href: `/zh-TW${baseRoute}`, current: null },
        { label: 'العربية', href: `/ar${baseRoute}`, current: null },
      ])
      expect(new URL(zhCnPills[0]?.href ?? '', zhCnPage.url).href).toBe(hreflangs.en)

      // 从简体切回 EN，真实落到英文页
      const backFromZhCn = await fx.visit(zhCnPills[0]?.href ?? '')
      expect(backFromZhCn.url).toBe(`${fx.baseUrl}${baseRoute}`)
      expect(backFromZhCn.doc.querySelector('html')?.getAttribute('lang')).toBe('en')

      // 3. 从简体切到繁体页，再从繁体切回 EN，同样真实落到对应英文页
      const zhTwHref = zhCnPills.find((p) => p.label === '繁體')?.href ?? ''
      const zhTwPage = await fx.visit(zhTwHref)
      expect(zhTwPage.doc.querySelector('html')?.getAttribute('lang')).toBe('zh-TW')
      expect(zhTwPage.doc.querySelector('a.bt-brand')?.getAttribute('href')).toBe('/zh-TW')
      const zhTwPills = fx.readLangPills(zhTwPage.doc)
      expect(zhTwPills.find((p) => p.label === '繁體')?.current).toBe('true')
      const enFromZhTwHref = zhTwPills.find((p) => p.label === 'EN')?.href ?? ''
      expect(enFromZhTwHref).toBe(baseRoute)
      expect(new URL(enFromZhTwHref, zhTwPage.url).href).toBe(hreflangs.en)

      const backFromZhTw = await fx.visit(enFromZhTwHref)
      expect(backFromZhTw.url).toBe(`${fx.baseUrl}${baseRoute}`)
      expect(backFromZhTw.doc.querySelector('html')?.getAttribute('lang')).toBe('en')
    }
  })

  it('默认语改为繁中（zh-TW）时，从英文页与简体页均可正常切回无前缀繁中默认页并往返', async () => {
    const fx = await publishFixture({
      releaseId: 'rel-c5-default-zhtw',
      defaultLocale: 'zh-TW',
      locales: ['zh-TW', 'en', 'zh-CN'],
    })

    for (const baseRoute of ['/factory', '/oem-odm'] as const) {
      const defaultTwPage = await fx.visit(baseRoute)
      expect(defaultTwPage.doc.querySelector('html')?.getAttribute('lang')).toBe('zh-TW')

      const hreflangs = fx.readHreflangs(defaultTwPage.doc)
      expect(hreflangs).toEqual({
        'zh-TW': `${fx.baseUrl}${baseRoute}`,
        en: `${fx.baseUrl}/en${baseRoute}`,
        'zh-CN': `${fx.baseUrl}/zh-CN${baseRoute}`,
        'x-default': `${fx.baseUrl}${baseRoute}`,
      })

      const twPills = fx.readLangPills(defaultTwPage.doc)
      const toEnHref = twPills.find((p) => p.label === 'EN')?.href ?? ''
      expect(toEnHref).toBe(`/en${baseRoute}`)

      const enPage = await fx.visit(toEnHref)
      expect(enPage.doc.querySelector('html')?.getAttribute('lang')).toBe('en')
      expect(enPage.doc.querySelector('a.bt-brand')?.getAttribute('href')).toBe('/en')

      const enPills = fx.readLangPills(enPage.doc)
      const backToTwFromEn = enPills.find((p) => p.label === '繁體')?.href ?? ''
      expect(backToTwFromEn).toBe(baseRoute)
      expect(new URL(backToTwFromEn, enPage.url).href).toBe(hreflangs['zh-TW'])

      const returnedTw = await fx.visit(backToTwFromEn)
      expect(returnedTw.doc.querySelector('html')?.getAttribute('lang')).toBe('zh-TW')

      const toCnHref = enPills.find((p) => p.label === '简体')?.href ?? ''
      expect(toCnHref).toBe(`/zh-CN${baseRoute}`)
      const cnPage = await fx.visit(toCnHref)
      expect(cnPage.doc.querySelector('html')?.getAttribute('lang')).toBe('zh-CN')
      const cnPills = fx.readLangPills(cnPage.doc)
      expect(cnPills.find((p) => p.label === '繁體')?.href).toBe(baseRoute)
    }
  })

  it('未开通英文时不残留指向首页的伪造 EN 胶囊，开通其他站点语言（如 de）时保留对应语言切换入口并可往返', async () => {
    const zhOnly = await publishFixture({
      releaseId: 'rel-c5-zh-only',
      defaultLocale: 'zh-TW',
      locales: ['zh-TW', 'zh-CN'],
    })
    const twFactory = await zhOnly.visit('/factory')
    expect(zhOnly.readLangPills(twFactory.doc)).toEqual([
      { label: '繁體', href: '/factory', current: 'true' },
      { label: '简体', href: '/zh-CN/factory', current: null },
    ])

    const withGerman = await publishFixture({
      releaseId: 'rel-c5-with-de',
      defaultLocale: 'en',
      locales: ['en', 'zh-CN', 'de'],
    })
    const deOem = await withGerman.visit('/de/oem-odm')
    expect(deOem.doc.querySelector('html')?.getAttribute('lang')).toBe('de')
    const dePills = withGerman.readLangPills(deOem.doc)
    expect(dePills).toEqual([
      { label: 'EN', href: '/oem-odm', current: null },
      { label: '简体', href: '/zh-CN/oem-odm', current: null },
      { label: 'DE', href: '/de/oem-odm', current: 'true' },
    ])
    const backEn = await withGerman.visit(dePills[0]?.href ?? '')
    expect(backEn.doc.querySelector('html')?.getAttribute('lang')).toBe('en')
  })
})
