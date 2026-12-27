// C1: buyer pages show only what the merchant confirmed, system labels follow the page language, header links are
// readable on every theme, and the basket is emptied only after the inquiry is confirmed received.
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import type { PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { BUILTIN_THEMES } from '../src/builtin-themes.ts'
import {
  renderFactoryCapabilitiesPage,
  renderInquiryBasketPage,
  renderProductCatalogSearchPage,
  renderTechnicalDownloadsFaqPage,
} from '../src/buyer-pages-templates.ts'
import { compileStaticSiteRelease } from '../src/compiler.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'

const shell = { locale: 'en', themePreset: 'industrial-catalog', brandName: 'Acme', legalEntityName: 'Acme Ltd' } as const

const FACT = '00000000-0000-4000-8000-00000000f001'
const systemHome: PageData = {
  root: { props: { title: 'Home' } },
  content: [
    {
      type: 'SpecTable',
      props: {
        id: 'company-facts',
        _v: 1,
        title: 'Company information',
        striped: true,
        source: { kind: 'rows', rows: [{ label: 'team', value: { $fact: FACT } }] },
      },
    },
    {
      type: 'InquiryForm',
      props: {
        id: 'auto-home-inquiry',
        _v: 1,
        title: 'Request a Quote',
        extraFields: ['company', 'country'],
        submitLabel: 'Send Inquiry',
        successMessage: 'Inquiry submitted.',
        consentText: 'Used solely to reply to your inquiry.',
      },
    },
  ],
} as PageData

function compileHome(page: PageData) {
  const demo = buildDemoCompileInput()
  const home = demo.site.pages.find((p) => p.type === 'HOME')
  if (!home) throw new Error('demo has no home page')
  return compileStaticSiteRelease(
    {
      ...demo,
      confirmedFacts: new Map([
        [
          FACT,
          {
            id: FACT,
            subjectType: 'COMPANY',
            subjectId: null,
            attributeKey: 'team',
            value: { t: 'number', n: 12 },
            status: 'CONFIRMED',
            riskLevel: 'LOW',
            validUntil: null,
          },
        ],
      ]),
      site: {
        settings: { ...demo.site.settings, defaultLocale: 'en', locales: ['en', 'zh-CN', 'zh-TW', 'ar'] },
        // only an English draft, as for a language added after the site was generated
        pages: demo.site.pages.map((p) => (p === home ? { ...p, document: { schemaVersion: 1, locales: { en: page } } } : p)),
      },
    },
    FULL_BLOCK_REGISTRY,
  )
}

describe('system-provided labels follow the page language', () => {
  const files = compileHome(systemHome).files
  it.each([
    ['zh-CN', ['公司信息', '获取报价', '发送询盘', '仅用于回复您的询盘。']],
    ['zh-TW', ['公司資訊', '索取報價', '送出詢價', '僅用於回覆您的詢價。']],
    ['ar', ['معلومات الشركة', 'اطلب عرض سعر', 'إرسال الاستفسار', 'تُستخدم فقط للرد على استفسارك.']],
  ])('%s', (locale, wanted) => {
    const html = files[`${locale}/index.html`]?.content ?? ''
    for (const text of wanted) expect(html).toContain(text)
    for (const text of ['Company information', 'Request a Quote', 'Send Inquiry', 'Used solely to reply']) expect(html).not.toContain(text)
  })
  it('leaves merchant-written wording untouched', () => {
    const own = structuredClone(systemHome)
    const form = own.content[1]?.props as Record<string, unknown>
    form.title = 'Ask Mei for a price'
    const html = compileHome(own).files['zh-CN/index.html']?.content ?? ''
    expect(html).toContain('Ask Mei for a price')
    expect(html).toContain('发送询盘')
  })
})

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0)
}

describe('header links on the published site', () => {
  it('take the theme text colour, with hover and keyboard focus states', () => {
    const artifact = compileStaticSiteRelease(buildDemoCompileInput(), FULL_BLOCK_REGISTRY)
    const css = Object.entries(artifact.files).find(([p]) => p.endsWith('.css') && p.includes('site'))?.[1].content ?? ''
    expect(css).toContain('.brand-link, .lang-switcher a { color: var(--color-text);')
    expect(css).toMatch(/\.brand-link:hover, \.lang-switcher a:hover \{[^}]*text-decoration: underline/)
    expect(css).toMatch(/\.brand-link:focus-visible, \.lang-switcher a:focus-visible \{[^}]*outline-color: var\(--color-text\)/)
  })
  it('that colour is readable (WCAG AA) on the header of every built-in theme', () => {
    for (const theme of BUILTIN_THEMES) {
      const { text, surface } = theme.tokens.color
      const [hi, lo] = [luminance(text), luminance(surface)].sort((a, b) => b - a)
      expect(((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05), theme.id).toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe('sections with nothing to show are left out', () => {
  it('factory page without process stages or certificates', () => {
    const html = renderFactoryCapabilitiesPage({
      ...shell,
      confirmedMetrics: [{ label: 'Team', value: '12', detail: 'Verified' }],
      qcStages: [],
      certifications: [],
    }).html
    expect(html).toContain('12')
    expect(html).not.toContain('Production &amp; Quality Control Workflow')
    expect(html).not.toContain('Valid Certifications Matrix')
  })
  it('downloads page with questions only offers no downloads', () => {
    const html = renderTechnicalDownloadsFaqPage({ ...shell, downloads: [], faqs: [{ question: 'MOQ?', answer: '50' }] }).html
    expect(html).toContain('MOQ?')
    expect(html).not.toContain('Photometric IES')
  })
})

const visible = (html: string) => html.replace(/<(style|script)[\s\S]*?<\/\1>/g, '')
const CLAIMS = /verif|certif|audit|guarantee|认证|認證|核验|核驗|موثق|شهاد/i

describe('built-in wording claims nothing the data does not show', () => {
  const metric = [{ label: 'Team', value: '12', detail: '' }]
  it.each(['en', 'zh-CN', 'zh-TW', 'ar'] as const)('%s', (locale) => {
    const factory = renderFactoryCapabilitiesPage({ ...shell, locale, confirmedMetrics: metric, qcStages: [], certifications: [] }).html
    expect(visible(factory)).not.toMatch(CLAIMS)
    expect(visible(factory)).not.toMatch(/quality|品控|品管|الجودة/i)
    const basket = renderInquiryBasketPage({ ...shell, locale, items: [] }).html
    expect(visible(basket)).not.toMatch(/MX/)
    const catalog = renderProductCatalogSearchPage({ ...shell, locale, categories: [], products: [] }).html
    expect(visible(catalog)).not.toMatch(/verif|已确认|已確認|موثق/i)
  })
  it('names certificates when a confirmed certificate is on the factory page', () => {
    const certifications = [{ name: 'CE', certificateNo: 'C-1', issuer: 'TUV', validUntil: '2030-01-01', scopeNote: 'Lamps' }]
    const html = renderFactoryCapabilitiesPage({ ...shell, confirmedMetrics: metric, qcStages: [], certifications }).html
    expect(html).toContain('<h1>Factory, company information and certificates</h1>')
  })
})

describe('one menu on every published page', () => {
  const buyerPages = {
    siteNavigation: true,
    factory: { confirmedMetrics: [{ label: 'Team', value: '12', detail: '' }], qcStages: [], certifications: [] },
    downloadsFaq: { downloads: [], faqs: [{ question: 'MOQ?', answer: '50' }] },
  }
  const menus = (files: Record<string, { readonly content: string }>, path: string) =>
    [...(/<ul class="(?:bt-)?nav-list">([\s\S]*?)<\/ul>/.exec(files[path]?.content ?? '')?.[1] ?? '').matchAll(/href="([^"]*)"/g)].map((m) => m[1])
  const compile = (change: (demo: ReturnType<typeof buildDemoCompileInput>) => object = () => ({})) => {
    const demo = buildDemoCompileInput()
    const input = {
      ...demo,
      trustLevel: 'T1' as const,
      buyerPages,
      site: { ...demo.site, settings: { ...demo.site.settings, locales: ['en', 'zh-CN'] as ('en' | 'zh-CN')[] } },
    }
    return compileStaticSiteRelease({ ...input, ...change(input) } as typeof demo, FULL_BLOCK_REGISTRY).files
  }

  it('lists the generated pages on site pages and buyer pages in every language, and in the sitemap', () => {
    const files = compile()
    for (const prefix of ['', 'zh-CN/']) {
      const at = prefix ? '/zh-CN' : ''
      const home = menus(files, `${prefix}index.html`)
      expect(home.filter((href) => href === `${at}/factory`)).toHaveLength(1)
      expect(home.filter((href) => href === `${at}/downloads`)).toHaveLength(1)
      expect(home).not.toContain(`${at}/oem-odm`)
      expect(menus(files, `${prefix}inquiry-basket/index.html`)).toEqual(home)
      expect(menus(files, `${prefix}factory/index.html`)).toEqual(home)
      expect(files['sitemap.xml']?.content).toContain(`${at}/factory</loc>`)
    }
  })
  it('adds nothing twice when the saved menu already has the address, and leaves that menu as saved', () => {
    let saved: unknown
    let used: unknown
    const files = compile((input) => {
      const nav = [...input.site.settings.header.nav, { label: { en: 'Our works' }, link: { kind: 'url', href: `${input.baseUrl}/factory` } }]
      saved = structuredClone(nav)
      used = nav
      return { site: { ...input.site, settings: { ...input.site.settings, header: { ...input.site.settings.header, nav } } } }
    })
    for (const path of ['index.html', 'inquiry-basket/index.html']) expect(menus(files, path).filter((href) => href?.endsWith('/factory'))).toHaveLength(1)
    expect(used).toEqual(saved)
  })
})

interface Win {
  document: {
    documentElement: { innerHTML: string }
    body: { innerHTML: string }
    querySelector(
      s: string,
    ): { value: string; checked: boolean; textContent: string | null; dispatchEvent(e: unknown): void; getAttribute(n: string): string | null } | null
    querySelectorAll(s: string): ArrayLike<unknown>
  }
  location: unknown
  history: unknown
  localStorage: { getItem(k: string): string | null; setItem(k: string, v: string): void }
  Event: new (type: string, init?: object) => unknown
  CustomEvent: new (type: string, init?: object) => unknown
}
const { Window } = createRequire(import.meta.resolve('vitest'))('happy-dom') as { Window: new (o?: object) => Win }

async function sendBasket(answer: { status: number; body: unknown }) {
  const page = renderInquiryBasketPage({ ...shell, items: [] }).html
  const win = new Window({ url: 'https://acme.sites.neutral-host.test/inquiry-basket' })
  const key = 'bt:inquiry-basket:v1:https://acme.sites.neutral-host.test:Acme'
  win.localStorage.setItem(key, JSON.stringify([{ sku: 'HB-15', name: 'High Bay', moq: 50, quantity: 60 }]))
  win.document.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(page)?.[1]?.replace(/<script[\s\S]*?<\/script>/g, '') ?? ''
  const context = {
    window: win,
    document: win.document,
    location: win.location,
    history: win.history,
    localStorage: win.localStorage,
    Event: win.Event,
    CustomEvent: win.CustomEvent,
    URLSearchParams,
    crypto,
    fetch: async () => ({ ok: answer.status < 300, status: answer.status, json: async () => answer.body }),
  }
  for (const m of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) runInNewContext(m[1] ?? '', context)
  const field = (name: string) => {
    const el = win.document.querySelector(`form[data-basket-form] [name="${name}"]`)
    if (!el) throw new Error(`no field ${name}`)
    return el
  }
  field('name').value = 'Buyer'
  field('email').value = 'buyer@example.test'
  field('message').value = 'Need a quote'
  field('consent').checked = true
  win.document.querySelector('form[data-basket-form]')?.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }))
  await new Promise((r) => setTimeout(r, 20))
  return {
    stored: JSON.parse(win.localStorage.getItem(key) ?? 'null') as unknown[],
    rows: win.document.querySelectorAll('[data-basket-item]').length,
    status: win.document.querySelector('[data-form-status]')?.getAttribute('data-state'),
  }
}

describe('inquiry basket after sending', () => {
  it('is emptied once the inquiry is confirmed received', async () => {
    const after = await sendBasket({ status: 200, body: { receiptRef: 'INQ-0123456789ABCDEF' } })
    expect(after).toEqual({ stored: [], rows: 0, status: 'accepted' })
  })
  it.each([
    ['rejected', { status: 400, body: {} }, 'error'],
    ['unconfirmed', { status: 200, body: {} }, 'unconfirmed'],
  ])('is kept when the send is %s', async (_name, answer, state) => {
    const after = await sendBasket(answer)
    expect(after.stored).toHaveLength(1)
    expect(after.rows).toBe(1)
    expect(after.status).toBe(state)
  })
})
