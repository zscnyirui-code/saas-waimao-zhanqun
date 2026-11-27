// 验收测试：整站校验（站点设置、每一页、它们之间的关系）。
// 规格出处：C1-01（站点设置加页面列表）、C1-06（页头、页脚、法律链接、至少一个询盘入口不可删除）、C1-07（不允许自定义代码）、
//           C2-02（程序检查必需页面是否齐全）、C2-04（默认页面集）、C2-05（产品页用模板）、
//           C5-01 / C5-04 / C5-09（多语言：英文、简体、繁体；语言走子目录）、
//           C6-02（阻断项：缺隐私政策或联系方式、必需区块缺失、站内断链、图片缺失）、C6-03（警告项不阻断）、C6-04（每一项给出位置）、
//           C7-03 / C7-06（robots.txt、站点地图、同域 /_api/ 由平台占用）。
// 裁定：docs/spec/rulings.md R-026（模板路由要有静态前缀）、R-027（页面清单条目由整站校验自己校验）、R-031（settingsFactRefs）。

import { describe, expect, it } from 'vitest'
import { coreRegistry, isValidRoute, type Issue, type KnownIds, PAGE_TYPES, type PageType, type SitePageInput, type SiteValidation, validateSite } from '../src/index.ts'
import { deepFreeze, makeBlock, makeDocument, makeSettings, makeSite, makeSitePage, PAGE_IDS, resolvePointer, richText, type TestSettings, type TestSitePage, uuid } from './helpers.ts'

interface TestSite {
  settings: unknown
  pages: TestSitePage[]
}

const run = (site: TestSite, known?: KnownIds): SiteValidation => validateSite({ settings: site.settings, pages: site.pages as unknown as SitePageInput[] }, coreRegistry, known)
const errorsOf = (r: SiteValidation, code?: string): Issue[] => r.issues.filter((i) => i.level === 'error' && (code === undefined || i.code === code))
const warningsOf = (r: SiteValidation, code?: string): Issue[] => r.issues.filter((i) => i.level === 'warning' && (code === undefined || i.code === code))

/** 每一项问题都要给出位置和原因（C6-04）；站点级的位置以 /settings 或 /pages 开头 */
function expectWellFormedIssues(r: SiteValidation): void {
  for (const issue of r.issues) {
    expect(['error', 'warning']).toContain(issue.level)
    expect(issue.code).toMatch(/^[a-z][a-z0-9_]*$/)
    expect(issue.message.trim()).not.toBe('')
    expect(issue.pointer).toMatch(/^\/(settings|pages)(\/|$)/)
  }
}

function expectBlocked(r: SiteValidation): void {
  expect(r.ok).toBe(false)
  expect(errorsOf(r).length).toBeGreaterThan(0)
  expectWellFormedIssues(r)
}

const LOCALES = ['en', 'zh-CN'] as const
const pagePointer = (pageId: string, locale: string): string => `/pages/${pageId}/document/locales/${locale}`

/** 把某一页换成带内容的版本 */
function withPageContent(site: { pages: TestSitePage[] }, pageId: string, content: (locale: string) => unknown[], locales: readonly string[] = LOCALES): void {
  const index = site.pages.findIndex((p) => p.id === pageId)
  const old = site.pages[index]
  if (!old) throw new Error(`no page ${pageId}`)
  site.pages[index] = makeSitePage(old.id, old.type, old.route, locales, content)
}

describe('合法的站点', () => {
  it('只有必需页面的最小站点通过校验，没有任何问题', () => {
    const r = run(makeSite())
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.settings).not.toBeNull()
    expect(r.inquiryEntries).toBeGreaterThanOrEqual(1)
  })

  it('默认页面集（C2-04）的十二种页面各有对应的页面类型', () => {
    const DEFAULT_PAGE_SET: Record<string, string> = {
      首页: 'HOME',
      分类页: 'CATEGORY',
      产品详情页: 'PRODUCT',
      关于我们: 'ABOUT',
      工厂与质量: 'FACTORY',
      贴牌定制: 'OEM',
      下载中心: 'DOWNLOADS',
      联系我们: 'CONTACT',
      常见问题: 'FAQ',
      隐私政策: 'PRIVACY',
      使用条款: 'TERMS',
      '404': 'NOT_FOUND',
    }
    expect(Object.keys(DEFAULT_PAGE_SET)).toHaveLength(12)
    const missing = Object.entries(DEFAULT_PAGE_SET).filter(([, type]) => !(PAGE_TYPES as readonly string[]).includes(type))
    expect(missing).toEqual([])
    expect(new Set(PAGE_TYPES).size).toBe(PAGE_TYPES.length)
  })

  it('默认页面集（C2-04）十二种页面齐全的站点通过校验', () => {
    const site = makeSite()
    site.pages.push(
      makeSitePage(PAGE_IDS.category, 'CATEGORY', '/categories/:slug', LOCALES),
      makeSitePage(PAGE_IDS.product, 'PRODUCT', '/products/:slug', LOCALES),
      makeSitePage(PAGE_IDS.about, 'ABOUT', '/about', LOCALES),
      makeSitePage(PAGE_IDS.factory, 'FACTORY', '/factory', LOCALES),
      makeSitePage(PAGE_IDS.oem, 'OEM', '/oem', LOCALES),
      makeSitePage(PAGE_IDS.downloads, 'DOWNLOADS', '/downloads', LOCALES),
      makeSitePage(PAGE_IDS.faq, 'FAQ', '/faq', LOCALES),
    )
    expect(site.pages).toHaveLength(12)
    const r = run(site)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
  })

  it('R1 的三个语言版本（英文、简体、繁体）可以同时开，各有各的数据（C5-01、C5-09）', () => {
    const three = ['en', 'zh-CN', 'zh-TW']
    const site = makeSite()
    const s = site.settings
    s.locales = three
    const tw: Record<string, string> = { Home: '首頁', Contact: '聯絡我們', 'Get a quote': '取得報價', Company: '公司' }
    for (const item of s.header.nav) item.label['zh-TW'] = tw[item.label.en ?? ''] ?? '首頁'
    s.header.inquiryButton.label['zh-TW'] = '取得報價'
    for (const col of s.footer.columns) {
      col.title['zh-TW'] = '公司'
      for (const link of col.links) link.label['zh-TW'] = '聯絡我們'
    }
    s.footer.copyright['zh-TW'] = '範例照明有限公司'
    s.seo.titleTemplate['zh-TW'] = '%s | 範例照明'
    s.seo.defaultDescription['zh-TW'] = 'LED 照明製造商。'
    site.pages = site.pages.map((p) => makeSitePage(p.id, p.type, p.route, three))
    const r = run(site)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
  })

  it('返回每一页每种语言引用到的事实', () => {
    const site = makeSite()
    withPageContent(site, PAGE_IDS.home, (locale) => [
      makeBlock('规格表', 'st1', { source: { kind: 'rows', rows: [{ label: locale === 'en' ? 'Rated power' : '额定功率', value: { $fact: uuid(1) } }] } }),
    ])
    const r = run(site)
    expect(r.issues).toEqual([])
    for (const locale of LOCALES) {
      const entry = r.factRefs.find((f) => f.pageId === PAGE_IDS.home && f.locale === locale)
      expect(entry?.refs.map((x) => x.factId)).toEqual([uuid(1)])
      expect(entry?.refs[0]?.pointer.endsWith('/content/0/props/source/rows/0/value')).toBe(true)
    }
    const others = r.factRefs.filter((f) => f.pageId !== PAGE_IDS.home).flatMap((f) => f.refs)
    expect(others).toEqual([])
  })

  it('不改传入的数据', () => {
    const site = makeSite()
    withPageContent(site, PAGE_IDS.contact, () => [makeBlock('询价表单', 'form1')])
    const snapshot = structuredClone(site)
    deepFreeze(site)
    const r = run(site)
    expect(r.ok).toBe(true)
    expect(site).toEqual(snapshot)
  })
})

describe('必需页面（C2-02、C6-02）', () => {
  const REQUIRED: readonly (readonly [string, string])[] = [
    ['首页', 'HOME'],
    ['联系我们', 'CONTACT'],
    ['隐私政策', 'PRIVACY'],
    ['使用条款', 'TERMS'],
    ['404', 'NOT_FOUND'],
  ]

  it.each(REQUIRED)('缺“%s”页面被拦下', (_name, type) => {
    const site = makeSite()
    site.pages = site.pages.filter((p) => p.type !== type)
    expect(site.pages).toHaveLength(4)
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r, 'missing_required_page')).toHaveLength(1)
  })

  it('同时缺两种必需页面，报两条', () => {
    const site = makeSite()
    site.pages = site.pages.filter((p) => p.type !== 'CONTACT' && p.type !== 'NOT_FOUND')
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r, 'missing_required_page')).toHaveLength(2)
  })

  it('一个页面都没有，五种必需页面都报', () => {
    const site = makeSite()
    site.pages = []
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r, 'missing_required_page')).toHaveLength(5)
  })

  it('拿别的类型的页面顶替不算数：自定义页占着 /privacy 仍然算缺隐私政策', () => {
    const site = makeSite()
    site.pages = site.pages.map((p) => (p.type === 'PRIVACY' ? { ...p, type: 'CUSTOM' } : p))
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r, 'missing_required_page')).toHaveLength(1)
  })

  it('关于我们、常见问题、下载中心这类页面不是必需的', () => {
    const r = run(makeSite())
    expect(errorsOf(r, 'missing_required_page')).toEqual([])
  })

  it('页面编号重复被拦下', () => {
    const site = makeSite()
    site.pages.push(makeSitePage(PAGE_IDS.contact, 'ABOUT', '/about', LOCALES))
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r, 'duplicate_page_id')).toHaveLength(1)
  })
})

describe('页头、页脚与法律链接不可删除（C1-06、C6-02 必需区块缺失）', () => {
  const tamper = (fn: (s: Record<string, unknown>) => void): SiteValidation => {
    const site = makeSite()
    fn(site.settings as unknown as Record<string, unknown>)
    return run(site)
  }

  it('站点设置里没有页头被拦下', () => {
    const r = tamper((s) => delete s.header)
    expectBlocked(r)
    expect(errorsOf(r).some((i) => i.pointer.startsWith('/settings/header'))).toBe(true)
    expect(r.settings).toBeNull()
  })

  it('站点设置里没有页脚被拦下', () => {
    const r = tamper((s) => delete s.footer)
    expectBlocked(r)
    expect(errorsOf(r).some((i) => i.pointer.startsWith('/settings/footer'))).toBe(true)
  })

  it('页脚里没有法律链接被拦下', () => {
    const r = tamper((s) => delete (s.footer as Record<string, unknown>).legal)
    expectBlocked(r)
    expect(errorsOf(r).some((i) => i.pointer.startsWith('/settings/footer/legal'))).toBe(true)
  })

  it.each([['privacyPageId'], ['termsPageId']])('法律链接缺 %s 被拦下', (key) => {
    const r = tamper((s) => delete ((s.footer as Record<string, unknown>).legal as Record<string, unknown>)[key])
    expectBlocked(r)
    expect(errorsOf(r).some((i) => i.pointer.startsWith(`/settings/footer/legal/${key}`))).toBe(true)
  })

  it('页头里没有询盘按钮这一项被拦下', () => {
    const r = tamper((s) => delete (s.header as Record<string, unknown>).inquiryButton)
    expectBlocked(r)
  })

  it('站点设置是空值或不是对象被拦下', () => {
    for (const settings of [null, undefined, 'settings', 42, []]) {
      const r = run({ settings, pages: makeSite().pages })
      expect(r.ok).toBe(false)
      expect(r.settings).toBeNull()
      expect(errorsOf(r).length).toBeGreaterThan(0)
    }
  })

  it('隐私政策链接指向不存在的页面', () => {
    const site = makeSite()
    site.settings.footer.legal.privacyPageId = uuid(0x999)
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => i.pointer)).toEqual(['/settings/footer/legal/privacyPageId'])
  })

  it('使用条款链接指向不存在的页面', () => {
    const site = makeSite()
    site.settings.footer.legal.termsPageId = uuid(0x999)
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => i.pointer)).toEqual(['/settings/footer/legal/termsPageId'])
  })

  it.each([
    ['使用条款页', PAGE_IDS.terms],
    ['首页', PAGE_IDS.home],
    ['联系页', PAGE_IDS.contact],
    ['404 页', PAGE_IDS.notFound],
  ])('隐私政策链接指向%s（类型不对）被拦下', (_name, pageId) => {
    const site = makeSite()
    site.settings.footer.legal.privacyPageId = pageId
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => i.pointer)).toEqual(['/settings/footer/legal/privacyPageId'])
  })

  it('使用条款链接指向隐私政策页（类型不对）被拦下', () => {
    const site = makeSite()
    site.settings.footer.legal.termsPageId = PAGE_IDS.privacy
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => i.pointer)).toEqual(['/settings/footer/legal/termsPageId'])
  })

  it('两个法律链接对调，两条都报', () => {
    const site = makeSite()
    site.settings.footer.legal = { privacyPageId: PAGE_IDS.terms, termsPageId: PAGE_IDS.privacy }
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => i.pointer).sort()).toEqual(['/settings/footer/legal/privacyPageId', '/settings/footer/legal/termsPageId'])
  })

  it('“查不到页面”和“页面类型不对”是两类问题', () => {
    const missing = makeSite()
    missing.settings.footer.legal.privacyPageId = uuid(0x999)
    const wrong = makeSite()
    wrong.settings.footer.legal.privacyPageId = PAGE_IDS.terms
    const a = errorsOf(run(missing)).map((i) => i.code)
    const b = errorsOf(run(wrong)).map((i) => i.code)
    expect(a).toHaveLength(1)
    expect(b).toHaveLength(1)
    expect(a[0]).not.toBe(b[0])
  })

  it('其他法律页面的链接指向不存在的页面被拦下，指向存在的页面可以', () => {
    const ok = makeSite()
    ok.pages.push(makeSitePage(uuid(0x150), 'LEGAL', '/cookie-policy', LOCALES))
    ok.settings.footer.legal.morePageIds = [uuid(0x150)]
    expect(run(ok).issues).toEqual([])

    const broken = makeSite()
    broken.settings.footer.legal.morePageIds = [uuid(0x999)]
    const r = run(broken)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => i.pointer)).toEqual(['/settings/footer/legal/morePageIds/0'])
  })
})

describe('站点设置的组成部分（C1-01：主题、导航、页脚、语言……）', () => {
  it.each([
    ['主题', 'theme'],
    ['语言清单', 'locales'],
    ['默认语言', 'defaultLocale'],
  ])('没有%s的站点设置被拦下，位置指到这一项', (_name, key) => {
    const site = makeSite()
    delete (site.settings as unknown as Record<string, unknown>)[key]
    const r = run(site)
    expectBlocked(r)
    expect(r.settings).toBeNull()
    expect(errorsOf(r).some((i) => i.pointer.startsWith(`/settings/${key}`))).toBe(true)
  })

  it('主题只写编号：编号不是代号的被拦下', () => {
    for (const id of ['../../etc/passwd', '<script>alert(1)</script>', '', 42]) {
      const site = makeSite()
      ;(site.settings.theme as Record<string, unknown>).id = id
      const r = run(site)
      expectBlocked(r)
      expect(errorsOf(r).some((i) => i.pointer.startsWith('/settings/theme'))).toBe(true)
    }
  })

  it('站点设置里夹带 __proto__ 键（JSON 里它只是普通的键）被拦下，不污染任何对象', () => {
    const site = makeSite()
    const text = JSON.stringify(site.settings).replace('"languageSwitcher":true', '"languageSwitcher":true,"__proto__":{"html":"<script>alert(1)</script>"}')
    const settings: unknown = JSON.parse(text)
    expect(Object.hasOwn((settings as { header: object }).header, '__proto__')).toBe(true)
    const r = run({ settings, pages: site.pages })
    expectBlocked(r)
    expect(r.settings).toBeNull()
    expect(({} as Record<string, unknown>).html).toBeUndefined()
  })
})

describe('至少一个询盘入口（C1-06）', () => {
  const siteWithoutHeaderButton = () => {
    const site = makeSite()
    site.settings.header.inquiryButton = { enabled: false, label: {} }
    return site
  }

  it('页头的询盘按钮开着就够了', () => {
    const r = run(makeSite())
    expect(r.ok).toBe(true)
    expect(r.inquiryEntries).toBe(1)
  })

  it('页头按钮关了、页面上也没有询盘区块：被拦下', () => {
    const site = siteWithoutHeaderButton()
    withPageContent(site, PAGE_IDS.home, () => [makeBlock('主视觉', 'hero1'), makeBlock('富文本', 'rt1')])
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => i.code)).toEqual(['no_inquiry_entry'])
    expect(r.inquiryEntries).toBe(0)
  })

  it.each([['询价表单'], ['底部询盘条']])('页头按钮关了，但某一页上有“%s”：通过', (zh) => {
    const site = siteWithoutHeaderButton()
    withPageContent(site, PAGE_IDS.contact, () => [makeBlock(zh, 'entry1')])
    const r = run(site)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.inquiryEntries).toBeGreaterThanOrEqual(1)
  })

  it('询盘区块放在插槽里也算', () => {
    const site = siteWithoutHeaderButton()
    withPageContent(site, PAGE_IDS.home, () => [makeBlock('区段', 'sec1', { children: [makeBlock('询价表单', 'form1')] })])
    const r = run(site)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
  })

  it('只有非默认语言的版本里有询盘区块：默认语言的站点没有入口，被拦下', () => {
    const site = siteWithoutHeaderButton()
    withPageContent(site, PAGE_IDS.contact, (locale) => (locale === 'zh-CN' ? [makeBlock('询价表单', 'form1')] : []))
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r, 'no_inquiry_entry')).toHaveLength(1)
  })

  it('页头按钮和页面区块都有，入口数累加', () => {
    const site = makeSite()
    withPageContent(site, PAGE_IDS.contact, () => [makeBlock('询价表单', 'form1')])
    withPageContent(site, PAGE_IDS.home, () => [makeBlock('底部询盘条', 'bar1')])
    const r = run(site)
    expect(r.ok).toBe(true)
    expect(r.inquiryEntries).toBe(3)
  })

  it('页头按钮开着，按钮文案的默认语言必须有', () => {
    const site = makeSite()
    site.settings.header.inquiryButton.label = { 'zh-CN': '获取报价' }
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => i.pointer)).toEqual(['/settings/header/inquiryButton/label'])
  })

  it('页头按钮关了，按钮文案可以不填', () => {
    const site = siteWithoutHeaderButton()
    withPageContent(site, PAGE_IDS.contact, () => [makeBlock('询价表单', 'form1')])
    const r = run(site)
    expect(r.issues).toEqual([])
  })
})

describe('路由规则', () => {
  const valid = (route: string, type: string): boolean => isValidRoute(route, type as PageType)

  it('首页的路由是 /，别的页面不能占 /', () => {
    expect(valid('/', 'HOME')).toBe(true)
    expect(valid('/home', 'HOME')).toBe(false)
    expect(valid('/index', 'HOME')).toBe(false)
    expect(valid('/', 'ABOUT')).toBe(false)
    expect(valid('/', 'CONTACT')).toBe(false)
    expect(valid('/', 'CUSTOM')).toBe(false)
  })

  it.each([
    ['/about', 'ABOUT'],
    ['/contact', 'CONTACT'],
    ['/privacy', 'PRIVACY'],
    ['/terms', 'TERMS'],
    ['/404', 'NOT_FOUND'],
    ['/factory', 'FACTORY'],
    ['/oem', 'OEM'],
    ['/downloads', 'DOWNLOADS'],
    ['/faq', 'FAQ'],
    ['/about/our-team', 'CUSTOM'],
    ['/led-panel-lights', 'CUSTOM'],
  ])('普通页面：%s 对 %s 合法', (route, type) => {
    expect(valid(route, type)).toBe(true)
  })

  it('模板页（分类页、产品详情页）的路由带 :slug（C2-05）', () => {
    expect(valid('/products/:slug', 'PRODUCT')).toBe(true)
    expect(valid('/p/:slug', 'PRODUCT')).toBe(true)
    expect(valid('/categories/:slug', 'CATEGORY')).toBe(true)
    expect(valid('/products', 'PRODUCT')).toBe(false)
    expect(valid('/categories', 'CATEGORY')).toBe(false)
    expect(valid('/products/led-panel', 'PRODUCT')).toBe(false)
  })

  it('不是模板页的页面，路由里不能带 :slug', () => {
    expect(valid('/about/:slug', 'ABOUT')).toBe(false)
    expect(valid('/contact/:slug', 'CONTACT')).toBe(false)
    expect(valid('/:slug', 'CUSTOM')).toBe(false)
    expect(valid('/faq/:slug', 'FAQ')).toBe(false)
  })

  it.each([['PRODUCT'], ['CATEGORY'], ['ARTICLE']])('模板页 %s 不能挂在 /:slug 上（R-026：直接挂在根上会和普通页面、语言目录相撞）', (type) => {
    expect(valid('/:slug', type)).toBe(false)
  })

  it('模板路由是“静态前缀 + :slug”（R-026）：产品、分类、文章都一样', () => {
    expect(valid('/products/:slug', 'PRODUCT')).toBe(true)
    expect(valid('/p/:slug', 'PRODUCT')).toBe(true)
    expect(valid('/products/led/:slug', 'PRODUCT')).toBe(true)
    expect(valid('/categories/:slug', 'CATEGORY')).toBe(true)
    expect(valid('/c/:slug', 'CATEGORY')).toBe(true)
    expect(valid('/blog/:slug', 'ARTICLE')).toBe(true)
    expect(valid('/news/:slug', 'ARTICLE')).toBe(true)
  })

  it(':slug 只能是最后一段，也只能有一个（R-026）', () => {
    expect(valid('/products/:slug/specs', 'PRODUCT')).toBe(false)
    expect(valid('/:slug/products', 'PRODUCT')).toBe(false)
    expect(valid('/:slug/:slug', 'PRODUCT')).toBe(false)
    expect(valid('/products/:slug/:slug', 'PRODUCT')).toBe(false)
    expect(valid('/categories/:slug/page', 'CATEGORY')).toBe(false)
    expect(valid('/blog/:slug/comments', 'ARTICLE')).toBe(false)
  })

  it.each([['PRODUCT', PAGE_IDS.product], ['CATEGORY', PAGE_IDS.category], ['ARTICLE', uuid(0x10d)]])('整站校验：%s 页挂在 /:slug 上被拦下，位置指到那一页的路由', (type, id) => {
    const site = makeSite()
    site.pages.push(makeSitePage(id, type, '/:slug', LOCALES))
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['invalid_route', `/pages/${id}/route`]])
  })

  it.each([
    ['买家端接口 /_api（C7-06）', '/_api'],
    ['买家端接口下面的路径', '/_api/inquiry'],
    ['robots.txt（C7-03）', '/robots.txt'],
    ['站点地图（C7-03）', '/sitemap.xml'],
    ['边缘网络自己占用的 /cdn-cgi', '/cdn-cgi/trace'],
  ])('平台占用的地址不能当页面路由：%s', (_name, route) => {
    expect(valid(route, 'CUSTOM')).toBe(false)
  })

  it.each([
    ['/en'],
    ['/en/about'],
    ['/zh-cn'],
    ['/zh-cn/about'],
    ['/zh-tw'],
    ['/zh-tw/contact'],
    ['/zh-CN'],
    ['/zh-TW/contact'],
    ['/es'],
    ['/es/contacto'],
    ['/de'],
    ['/fr/a-propos'],
    ['/pt'],
    ['/ar'],
    ['/ru'],
    ['/ja'],
    ['/vi'],
    ['/id'],
  ])('第一段和语言目录相撞的路由 %s 不合法（C5-04：语言走子目录）', (route) => {
    expect(valid(route, 'CUSTOM')).toBe(false)
  })

  it.each([['/english'], ['/energy-saving'], ['/video'], ['/ideas'], ['/about/en'], ['/design']])('只是长得像语言代码的路由 %s 不误伤', (route) => {
    expect(valid(route, 'CUSTOM')).toBe(true)
  })

  it.each([
    ['没有开头的斜杠', 'about'],
    ['空字符串', ''],
    ['带空格', '/about us'],
    ['带查询串', '/about?ref=1'],
    ['带锚点', '/about#team'],
    ['连续两个斜杠', '/a//b'],
    ['向上跳目录', '/../admin'],
    ['点号目录', '/./about'],
    ['整条网址', 'https://evil.example/about'],
    ['省略协议的网址', '//evil.example/about'],
    ['带标签', '/<script>'],
    ['带反斜杠', '/about\\team'],
    ['带换行', '/about\n'],
  ])('明显不是路由的东西：%s', (_name, route) => {
    expect(valid(route, 'CUSTOM')).toBe(false)
  })

  it('整站校验：路由不合规的页面被拦下，位置指到那一页的路由', () => {
    const site = makeSite()
    site.pages.push(makeSitePage(PAGE_IDS.about, 'ABOUT', '/zh-cn/about', LOCALES))
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['invalid_route', `/pages/${PAGE_IDS.about}/route`]])
  })

  it('整站校验：首页不在 / 上被拦下', () => {
    const site = makeSite()
    site.pages = site.pages.map((p) => (p.type === 'HOME' ? { ...p, route: '/home' } : p))
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r, 'invalid_route').map((i) => i.pointer)).toEqual([`/pages/${PAGE_IDS.home}/route`])
  })

  it('整站校验：产品详情页的路由不带 :slug 被拦下', () => {
    const site = makeSite()
    site.pages.push(makeSitePage(PAGE_IDS.product, 'PRODUCT', '/products', LOCALES))
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r, 'invalid_route').map((i) => i.pointer)).toEqual([`/pages/${PAGE_IDS.product}/route`])
  })

  it('整站校验：两个页面用同一个路由被拦下', () => {
    const site = makeSite()
    site.pages.push(makeSitePage(PAGE_IDS.about, 'ABOUT', '/company', LOCALES), makeSitePage(PAGE_IDS.factory, 'FACTORY', '/company', LOCALES))
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['duplicate_route', `/pages/${PAGE_IDS.factory}/route`]])
  })

  it('整站校验：路由各不相同就没有路由问题', () => {
    const site = makeSite()
    site.pages.push(makeSitePage(PAGE_IDS.about, 'ABOUT', '/about', LOCALES), makeSitePage(PAGE_IDS.factory, 'FACTORY', '/factory', LOCALES))
    expect(run(site).issues).toEqual([])
  })
})

describe('站内链接（C6-02 站内断链）', () => {
  const dead = { kind: 'page', pageId: uuid(0x999) }

  it('导航里的链接指向不存在的页面', () => {
    const site = makeSite()
    site.settings.header.nav.push({ label: { en: 'About', 'zh-CN': '关于我们' }, link: dead })
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['broken_link', '/settings/header/nav/2/link']])
  })

  it('导航下拉项里的链接指向不存在的页面', () => {
    const site = makeSite()
    site.settings.header.nav.push({ label: { en: 'Company', 'zh-CN': '公司' }, children: [{ label: { en: 'About', 'zh-CN': '关于我们' }, link: dead }] })
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['broken_link', '/settings/header/nav/2/children/0/link']])
  })

  it('页脚栏目里的链接指向不存在的页面', () => {
    const site = makeSite()
    site.settings.footer.columns[0]?.links.push({ label: { en: 'About', 'zh-CN': '关于我们' }, link: dead })
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['broken_link', '/settings/footer/columns/0/links/1/link']])
  })

  it('页面区块里的按钮指向不存在的页面，每种语言各报一条', () => {
    const site = makeSite()
    withPageContent(site, PAGE_IDS.home, () => [makeBlock('行动号召条', 'cta1', { action: { label: 'About us', link: dead } })])
    const r = run(site)
    expectBlocked(r)
    expect(
      errorsOf(r)
        .map((i) => [i.code, i.pointer])
        .sort(),
    ).toEqual(
      [
        ['broken_link', `${pagePointer(PAGE_IDS.home, 'en')}/content/0/props/action/link`],
        ['broken_link', `${pagePointer(PAGE_IDS.home, 'zh-CN')}/content/0/props/action/link`],
      ].sort(),
    )
  })

  it('只有某一种语言的版本里有断链，就只报那一种语言', () => {
    const site = makeSite()
    withPageContent(site, PAGE_IDS.home, (locale) => [makeBlock('行动号召条', 'cta1', { action: { label: 'Go', link: locale === 'zh-CN' ? dead : { kind: 'page', pageId: PAGE_IDS.contact } } })])
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => i.pointer)).toEqual([`${pagePointer(PAGE_IDS.home, 'zh-CN')}/content/0/props/action/link`])
  })

  it('富文本行内的链接指向不存在的页面', () => {
    const site = makeSite()
    withPageContent(site, PAGE_IDS.home, () => [makeBlock('富文本', 'rt1', { content: richText({ text: 'See ' }, { text: 'our story', link: dead }) })], ['en'])
    site.settings.locales = ['en']
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['broken_link', `${pagePointer(PAGE_IDS.home, 'en')}/content/0/props/content/blocks/0/children/1/link`]])
  })

  it('插槽深处的链接指向不存在的页面', () => {
    const site = makeSite()
    site.settings.locales = ['en']
    withPageContent(site, PAGE_IDS.home, () => [makeBlock('区段', 'sec1', { children: [makeBlock('分栏', 'col1', { second: [makeBlock('图片', 'img1', { link: dead })] })] })], ['en'])
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['broken_link', `${pagePointer(PAGE_IDS.home, 'en')}/content/0/props/children/0/props/second/0/props/link`]])
  })

  it('指向存在的页面、外链、询盘表单的链接都没问题', () => {
    const site = makeSite()
    withPageContent(site, PAGE_IDS.home, () => [
      makeBlock('行动号召条', 'cta1', { action: { label: 'Contact', link: { kind: 'page', pageId: PAGE_IDS.contact } } }),
      makeBlock('行动号召条', 'cta2', { action: { label: 'Catalog', link: { kind: 'url', href: 'https://example.com/catalog.pdf' } } }),
      makeBlock('行动号召条', 'cta3', { action: { label: 'Quote', link: { kind: 'inquiry' } } }),
    ])
    expect(run(site).issues).toEqual([])
  })

  it('页面删掉以后，原先指向它的链接就成了断链', () => {
    const site = makeSite()
    site.pages.push(makeSitePage(PAGE_IDS.about, 'ABOUT', '/about', LOCALES))
    site.settings.header.nav.push({ label: { en: 'About', 'zh-CN': '关于我们' }, link: { kind: 'page', pageId: PAGE_IDS.about } })
    expect(run(site).issues).toEqual([])
    site.pages = site.pages.filter((p) => p.id !== PAGE_IDS.about)
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r, 'broken_link')).toHaveLength(1)
  })
})

describe('传入已知编号时核对引用（C6-02 站内断链、图片缺失）', () => {
  const PRODUCT = uuid(0x301)
  const CATEGORY = uuid(0x302)
  const ASSET = uuid(0x303)
  const GHOST = uuid(0x999)
  const image = (assetId: string) => ({ assetId, alt: 'Photo' })
  const known: KnownIds = { productIds: new Set([PRODUCT]), categoryIds: new Set([CATEGORY]), assetIds: new Set([ASSET]), themeIds: new Set(['lighting-studio']) }
  const enOnly = () => {
    const site = makeSite()
    site.settings.locales = ['en']
    site.pages = site.pages.map((p) => makeSitePage(p.id, p.type, p.route, ['en']))
    return site
  }
  const homeWith = (content: unknown[]) => {
    const site = enOnly()
    withPageContent(site, PAGE_IDS.home, () => content, ['en'])
    return site
  }
  const HOME_EN = pagePointer(PAGE_IDS.home, 'en')

  it('引用的产品、分类、素材、主题都存在时没有问题', () => {
    const site = homeWith([
      makeBlock('行动号召条', 'cta1', { action: { label: 'See product', link: { kind: 'product', productId: PRODUCT } } }),
      makeBlock('产品网格', 'pg1', { source: { kind: 'category', categoryId: CATEGORY } }),
      makeBlock('产品网格', 'pg2', { source: { kind: 'manual', productIds: [PRODUCT] } }),
      makeBlock('规格表', 'st1', { source: { kind: 'product', productId: PRODUCT } }),
      makeBlock('图片', 'img1', { image: image(ASSET) }),
    ])
    site.settings.header.logo = image(ASSET)
    site.settings.header.nav.push({ label: { en: 'Panels' }, link: { kind: 'category', categoryId: CATEGORY } })
    expect(run(site, known).issues).toEqual([])
  })

  it('不传已知编号时不查产品、分类、素材、主题（留给发布质检查库）', () => {
    const site = homeWith([
      makeBlock('行动号召条', 'cta1', { action: { label: 'See product', link: { kind: 'product', productId: GHOST } } }),
      makeBlock('产品网格', 'pg1', { source: { kind: 'category', categoryId: GHOST } }),
      makeBlock('图片', 'img1', { image: image(GHOST) }),
    ])
    site.settings.theme.id = 'some-other-theme'
    expect(run(site).issues).toEqual([])
  })

  it('只传了产品编号，就只核对产品', () => {
    const site = homeWith([makeBlock('产品网格', 'pg1', { source: { kind: 'category', categoryId: GHOST } }), makeBlock('图片', 'img1', { image: image(GHOST) })])
    expect(run(site, { productIds: new Set([PRODUCT]) }).issues).toEqual([])
  })

  it('链接指向不存在的产品', () => {
    const site = homeWith([makeBlock('行动号召条', 'cta1', { action: { label: 'See product', link: { kind: 'product', productId: GHOST } } })])
    const r = run(site, known)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['broken_link', `${HOME_EN}/content/0/props/action/link`]])
  })

  it('规格表绑定的产品不存在', () => {
    const site = homeWith([makeBlock('规格表', 'st1', { source: { kind: 'product', productId: GHOST } })])
    const r = run(site, known)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => i.pointer)).toEqual([`${HOME_EN}/content/0/props/source`])
  })

  it('产品网格里手工挑的产品不存在', () => {
    const site = homeWith([makeBlock('产品网格', 'pg1', { source: { kind: 'manual', productIds: [PRODUCT, GHOST] } })])
    const r = run(site, known)
    expectBlocked(r)
    expect(errorsOf(r).every((i) => i.pointer.startsWith(`${HOME_EN}/content/0/props/source`))).toBe(true)
  })

  it('导航链接指向不存在的分类', () => {
    const site = enOnly()
    site.settings.header.nav.push({ label: { en: 'Panels' }, link: { kind: 'category', categoryId: GHOST } })
    const r = run(site, known)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['broken_link', '/settings/header/nav/2/link']])
  })

  it('产品网格选的分类不存在', () => {
    const site = homeWith([makeBlock('产品网格', 'pg1', { source: { kind: 'category', categoryId: GHOST } })])
    const r = run(site, known)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => i.pointer)).toEqual([`${HOME_EN}/content/0/props/source`])
  })

  it.each([
    ['页头的标志', (s: ReturnType<typeof enOnly>) => void (s.settings.header.logo = image(GHOST)), '/settings/header/logo'],
    ['默认的分享图', (s: ReturnType<typeof enOnly>) => void (s.settings.seo.ogImage = image(GHOST)), '/settings/seo/ogImage'],
  ])('图片缺失：%s', (_name, tamper, pointer) => {
    const site = enOnly()
    tamper(site)
    const r = run(site, known)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['missing_asset', pointer]])
  })

  it('图片缺失：图片区块', () => {
    const r = run(homeWith([makeBlock('图片', 'img1', { image: image(GHOST) })]), known)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['missing_asset', `${HOME_EN}/content/0/props/image`]])
  })

  it('图片缺失：主视觉轮播里的某一张', () => {
    const r = run(homeWith([makeBlock('主视觉', 'hero1', { media: { kind: 'carousel', images: [image(ASSET), image(GHOST)] } })]), known)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['missing_asset', `${HOME_EN}/content/0/props/media/images/1`]])
  })

  it('图片缺失：视频的封面图', () => {
    const r = run(homeWith([makeBlock('视频', 'v1', { video: { provider: 'youtube', videoId: 'dQw4w9WgXcQ' }, poster: image(GHOST) })]), known)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['missing_asset', `${HOME_EN}/content/0/props/poster`]])
  })

  it('图片缺失：页面的分享图', () => {
    const site = enOnly()
    const home = site.pages.find((p) => p.id === PAGE_IDS.home)
    const doc = home?.document as { locales: { en: { root: { props: Record<string, unknown> } } } }
    doc.locales.en.root.props.ogImage = image(GHOST)
    const r = run(site, known)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['missing_asset', `${HOME_EN}/root/props/ogImage`]])
  })

  it('图片缺失：插槽里的图片区块', () => {
    const r = run(homeWith([makeBlock('区段', 'sec1', { children: [makeBlock('图片', 'img1', { image: image(GHOST) })] })]), known)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['missing_asset', `${HOME_EN}/content/0/props/children/0/props/image`]])
  })

  it('站点选的主题不存在', () => {
    const site = enOnly()
    site.settings.theme.id = 'some-other-theme'
    const r = run(site, known)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer])).toEqual([['unknown_theme', '/settings/theme/id']])
  })

  it('已知清单是空的，任何引用都算不存在', () => {
    const site = homeWith([makeBlock('图片', 'img1', { image: image(ASSET) })])
    const r = run(site, { assetIds: new Set(), themeIds: new Set() })
    expectBlocked(r)
    expect(
      errorsOf(r)
        .map((i) => i.code)
        .sort(),
    ).toEqual(['missing_asset', 'unknown_theme'])
  })
})

describe('语言（C5-01、C5-09）', () => {
  it('默认语言必须在站点的语言清单里', () => {
    const site = makeSite()
    site.settings.defaultLocale = 'zh-TW'
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).some((i) => i.pointer === '/settings/defaultLocale')).toBe(true)
  })

  it('语言清单里不能有重复', () => {
    const site = makeSite()
    site.settings.locales = ['en', 'zh-CN', 'en']
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).some((i) => i.pointer.startsWith('/settings/locales'))).toBe(true)
  })

  it('语言清单不能是空的，也不能有不认识的语言', () => {
    const empty = makeSite()
    empty.settings.locales = []
    expectBlocked(run(empty))
    const unknown = makeSite()
    unknown.settings.locales = ['en', 'klingon']
    expectBlocked(run(unknown))
  })

  it.each([
    ['导航文案', (s: TestSettings) => void (s.header.nav[0] = { ...s.header.nav[0], label: { 'zh-CN': '首页' } }), '/settings/header/nav/0/label'],
    ['页脚栏目标题', (s: TestSettings) => void ((s.footer.columns[0] as { title: Record<string, string> }).title = { 'zh-CN': '公司' }), '/settings/footer/columns/0/title'],
    ['页脚链接文案', (s: TestSettings) => void ((s.footer.columns[0] as { links: { label: Record<string, string> }[] }).links[0] = { ...(s.footer.columns[0]?.links[0] as { link: unknown }), label: { 'zh-CN': '联系我们' } } as never), '/settings/footer/columns/0/links/0/label'],
    ['版权说明', (s: TestSettings) => void (s.footer.copyright = { 'zh-CN': '示例照明有限公司' }), '/settings/footer/copyright'],
    ['标题格式', (s: TestSettings) => void (s.seo.titleTemplate = { 'zh-CN': '%s | 示例照明' }), '/settings/seo/titleTemplate'],
    ['默认搜索描述', (s: TestSettings) => void (s.seo.defaultDescription = { 'zh-CN': 'LED 照明制造商。' }), '/settings/seo/defaultDescription'],
  ])('站点级文案缺默认语言被拦下：%s', (_name, tamper, pointer) => {
    const site = makeSite()
    tamper(site.settings)
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => i.pointer)).toEqual([pointer])
  })

  it.each([
    ['导航文案', (s: TestSettings) => void (s.header.nav[0] = { ...s.header.nav[0], label: { en: 'Home' } }), '/settings/header/nav/0/label'],
    ['版权说明', (s: TestSettings) => void (s.footer.copyright = { en: 'Example Lighting Co., Ltd.' }), '/settings/footer/copyright'],
    ['默认搜索描述', (s: TestSettings) => void (s.seo.defaultDescription = { en: 'LED lighting manufacturer.' }), '/settings/seo/defaultDescription'],
    ['询盘按钮文案', (s: TestSettings) => void (s.header.inquiryButton.label = { en: 'Get a quote' }), '/settings/header/inquiryButton/label'],
  ])('站点级文案缺其他语言只是警告，不拦发布：%s', (_name, tamper, pointer) => {
    const site = makeSite()
    tamper(site.settings)
    const r = run(site)
    expect(r.ok).toBe(true)
    expect(errorsOf(r)).toEqual([])
    expect(warningsOf(r).map((i) => i.pointer)).toEqual([pointer])
    expectWellFormedIssues(r)
  })

  it('页面缺默认语言的版本被拦下', () => {
    const site = makeSite()
    site.pages = site.pages.map((p) => (p.id === PAGE_IDS.contact ? makeSitePage(p.id, p.type, p.route, ['zh-CN']) : p))
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r)).toHaveLength(1)
    expect(errorsOf(r)[0]?.pointer.startsWith(`/pages/${PAGE_IDS.contact}/`)).toBe(true)
  })

  it('页面一种语言的版本都没有，被拦下', () => {
    const site = makeSite()
    site.pages = site.pages.map((p) => (p.id === PAGE_IDS.contact ? makeSitePage(p.id, p.type, p.route, []) : p))
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).every((i) => i.pointer.startsWith(`/pages/${PAGE_IDS.contact}/`))).toBe(true)
  })

  it('页面缺其他语言的版本只是警告，不拦发布', () => {
    const site = makeSite()
    site.pages = site.pages.map((p) => (p.id === PAGE_IDS.contact ? makeSitePage(p.id, p.type, p.route, ['en']) : p))
    const r = run(site)
    expect(r.ok).toBe(true)
    expect(errorsOf(r)).toEqual([])
    expect(warningsOf(r)).toHaveLength(1)
    expect(warningsOf(r)[0]?.pointer.startsWith(`/pages/${PAGE_IDS.contact}/`)).toBe(true)
  })

  it('页面带着站点没开的语言版本只是警告', () => {
    const site = makeSite()
    site.pages = site.pages.map((p) => (p.id === PAGE_IDS.contact ? makeSitePage(p.id, p.type, p.route, ['en', 'zh-CN', 'de']) : p))
    const r = run(site)
    expect(r.ok).toBe(true)
    expect(errorsOf(r)).toEqual([])
    expect(warningsOf(r).map((i) => i.pointer)).toEqual([`${pagePointer(PAGE_IDS.contact, 'de')}`])
  })

  it('简体和繁体是两个独立的版本：繁体版出错只报在繁体版上', () => {
    const three = ['en', 'zh-CN', 'zh-TW']
    const site = makeSite()
    site.settings.locales = three
    site.pages = site.pages.map((p) => makeSitePage(p.id, p.type, p.route, three, (locale) => (p.id === PAGE_IDS.home && locale === 'zh-TW' ? [{ type: 'Mystery', props: { id: 'm1' } }] : [])))
    const r = run(site)
    expect(r.ok).toBe(false)
    expect(errorsOf(r).map((i) => i.code)).toEqual(['unknown_block'])
    expect(errorsOf(r)[0]?.pointer.startsWith(`${pagePointer(PAGE_IDS.home, 'zh-TW')}/content/0`)).toBe(true)
  })

  it('警告和错误同时存在时，警告照样列出来', () => {
    const site = makeSite()
    site.settings.footer.copyright = { en: 'Example Lighting Co., Ltd.' }
    site.settings.footer.legal.privacyPageId = uuid(0x999)
    const r = run(site)
    expect(r.ok).toBe(false)
    expect(errorsOf(r)).toHaveLength(1)
    expect(warningsOf(r)).toHaveLength(1)
  })
})

describe('页面文档', () => {
  const tamperHome = (fn: (doc: Record<string, unknown>) => void): SiteValidation => {
    const site = makeSite()
    const home = site.pages.find((p) => p.id === PAGE_IDS.home)
    fn(home?.document as Record<string, unknown>)
    return run(site)
  }
  const HOME = `/pages/${PAGE_IDS.home}`

  it('某一页某种语言的数据不合法，位置带着页面编号和语言', () => {
    const site = makeSite()
    withPageContent(site, PAGE_IDS.home, (locale) => (locale === 'zh-CN' ? [makeBlock('主视觉', 'hero1', { headline: '<b>最好的灯</b>' })] : [makeBlock('主视觉', 'hero1')]))
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).map((i) => [i.code, i.pointer, i.blockId])).toEqual([['invalid_props', `${pagePointer(PAGE_IDS.home, 'zh-CN')}/content/0/props/headline`, 'hero1']])
  })

  it('结构版本号不对被拦下', () => {
    const r = tamperHome((doc) => {
      doc.schemaVersion = 2
    })
    expectBlocked(r)
    expect(errorsOf(r).every((i) => i.pointer.startsWith(`${HOME}/document`))).toBe(true)
  })

  it.each([
    ['空值', null],
    ['字符串', '<html></html>'],
    ['数组', []],
    ['空对象', {}],
    ['直接放单种语言的页面数据（没有按语言分）', { root: { props: { title: 'Home' } }, content: [] }],
  ])('文档是%s被拦下', (_name, document) => {
    const site = makeSite()
    site.pages = site.pages.map((p) => (p.id === PAGE_IDS.home ? { ...p, document } : p))
    const r = run(site)
    expectBlocked(r)
    expect(errorsOf(r).every((i) => i.pointer.startsWith(`${HOME}/document`))).toBe(true)
  })

  it('文档这一层多了结构之外的键被拦下（C1-07）', () => {
    const r = tamperHome((doc) => {
      doc.html = '<script>alert(1)</script>'
    })
    expectBlocked(r)
    expect(errorsOf(r).every((i) => i.pointer.startsWith(`${HOME}/document`))).toBe(true)
  })

  it('某种语言的数据是空值被拦下', () => {
    const r = tamperHome((doc) => {
      ;(doc.locales as Record<string, unknown>)['zh-CN'] = null
    })
    expectBlocked(r)
    expect(errorsOf(r).every((i) => i.pointer.startsWith(`${HOME}/document/locales`))).toBe(true)
  })
})

describe('站点设置里没有放自定义代码的地方（C1-07）', () => {
  const tamper = (fn: (s: TestSettings & Record<string, unknown>) => void): SiteValidation => {
    const site = makeSite()
    fn(site.settings as TestSettings & Record<string, unknown>)
    return run(site)
  }

  it('统计代码只接受编号', () => {
    expect(tamper((s) => void (s.analytics = { ga4MeasurementId: 'G-2ABC3DEF4G', metaPixelId: '1234567890123456' })).issues).toEqual([])
    expectBlocked(tamper((s) => void (s.analytics = { ga4MeasurementId: '<script>alert(1)</script>' })))
    expectBlocked(tamper((s) => void (s.analytics = { ga4MeasurementId: 'GTM-ABC1234' })))
    expectBlocked(tamper((s) => void (s.analytics = { metaPixelId: "1234567890123456');alert(1);//" })))
    expectBlocked(tamper((s) => void (s.analytics = { customScript: 'alert(1)' })))
  })

  it.each([
    ['设置这一层', (s: TestSettings & Record<string, unknown>) => void (s.customHead = '<script src="https://evil.example/x.js"></script>')],
    ['页头里', (s: TestSettings & Record<string, unknown>) => void ((s.header as Record<string, unknown>).html = '<div>x</div>')],
    ['页脚里', (s: TestSettings & Record<string, unknown>) => void ((s.footer as Record<string, unknown>).html = '<div>x</div>')],
    ['搜索信息里', (s: TestSettings & Record<string, unknown>) => void ((s.seo as Record<string, unknown>).headTags = '<meta http-equiv="refresh" content="0;url=https://evil.example">')],
    ['主题里', (s: TestSettings & Record<string, unknown>) => void ((s.theme as Record<string, unknown>).customCss = 'body{display:none}')],
  ])('%s多了键被拦下', (_name, fn) => {
    expectBlocked(tamper(fn))
  })

  it('站点级文案同样是纯文本', () => {
    expectBlocked(tamper((s) => void (s.footer.copyright = { en: '<a href="https://evil.example">Example</a>', 'zh-CN': '示例' })))
    expectBlocked(tamper((s) => void (s.header.nav[0] = { ...s.header.nav[0], label: { en: '<img src=x onerror=alert(1)>', 'zh-CN': '首页' } })))
  })

  it('社媒链接只认安全的网址', () => {
    expect(tamper((s) => void (s.footer.social = [{ platform: 'linkedin', url: 'https://www.linkedin.com/company/example' }])).issues).toEqual([])
    expectBlocked(tamper((s) => void (s.footer.social = [{ platform: 'linkedin', url: 'javascript:alert(1)' }])))
    expectBlocked(tamper((s) => void (s.footer.social = [{ platform: 'linkedin', url: 'http://www.linkedin.com/company/example' }])))
  })

  it('导航里的外链只认安全的网址', () => {
    expectBlocked(tamper((s) => void s.header.nav.push({ label: { en: 'Blog', 'zh-CN': '博客' }, link: { kind: 'url', href: 'javascript:alert(1)' } })))
    expect(tamper((s) => void s.header.nav.push({ label: { en: 'Blog', 'zh-CN': '博客' }, link: { kind: 'url', href: 'https://blog.example.com' } })).issues).toEqual([])
  })

  it('联系方式可以手写，也可以绑定事实；不接受 HTML', () => {
    expect(tamper((s) => void (s.contact = { email: { $fact: uuid(1) }, phone: '+86 755 0000 0000', address: { $fact: uuid(2) } })).issues).toEqual([])
    expectBlocked(tamper((s) => void (s.contact = { address: '<b>Shenzhen</b>' })))
    expectBlocked(tamper((s) => void (s.contact = { email: { $fact: 'company-email' } })))
  })
})

describe('页面清单的条目由整站校验自己校验（裁定 R-027：清单来自模型，是不可信输入）', () => {
  const runRaw = (settings: unknown, pages: unknown): SiteValidation => validateSite({ settings, pages }, coreRegistry)
  /** 合格的条目：在它的基础上只改一处，造“只坏一处”的条目 */
  const entry = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({ id: uuid(0x160), type: 'ABOUT', route: '/about', document: makeDocument(LOCALES), ...overrides })
  const without = (key: string): Record<string, unknown> => {
    const e = entry()
    delete e[key]
    return e
  }
  /** 在最小站点的五个合法页面后面追加条目；第一个追加的条目位置是 /pages/5 */
  const withEntries = (...extra: unknown[]): SiteValidation => {
    const site = makeSite()
    return runRaw(site.settings, [...site.pages, ...extra])
  }

  it('对照：合格的条目照常通过', () => {
    const r = withEntries(entry())
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
  })

  const BAD: readonly (readonly [string, unknown])[] = [
    ['空值', null],
    ['数字', 42],
    ['空数组', []],
    ['装着页面的数组', [entry()]],
    ['字符串', 'ABOUT'],
    ['布尔', true],
    ['编号是空串', entry({ id: '' })],
    ['编号是 home（不是 uuid）', entry({ id: 'home' })],
    ['编号是数字', entry({ id: 0x160 })],
    ['编号是空值', entry({ id: null })],
    ['缺编号', without('id')],
    ['缺路由', without('route')],
    ['路由是数字', entry({ route: 42 })],
    ['路由是空值', entry({ route: null })],
    ['路由是数组', entry({ route: ['/about'] })],
    ['类型是小写', entry({ type: 'about' })],
    ['类型是不认识的值', entry({ type: 'BLOG' })],
    ['类型前后带空格', entry({ type: ' ABOUT ' })],
    ['缺类型', without('type')],
    ['类型是数字', entry({ type: 4 })],
  ]

  it.each(BAD)('条目是%s：报 invalid_page_entry，位置是 /pages/5，不抛异常', (_name, bad) => {
    let r: SiteValidation | undefined
    expect(() => {
      r = withEntries(bad)
    }).not.toThrow()
    const result = r as SiteValidation
    expect(result.ok).toBe(false)
    // 坏条目被排除，其余五个合法页面照常校验：除了这一条，没有别的问题
    expect(result.issues.map((i) => [i.level, i.code, i.pointer])).toEqual([['error', 'invalid_page_entry', '/pages/5']])
    expectWellFormedIssues(result)
  })

  it('位置是条目在原始清单里的序号：坏条目夹在中间也一样，后面的合法页面照常校验', () => {
    const site = makeSite()
    const [home, ...rest] = site.pages
    const r = runRaw(site.settings, [home, null, ...rest])
    expect(r.ok).toBe(false)
    expect(r.issues.map((i) => [i.code, i.pointer])).toEqual([['invalid_page_entry', '/pages/1']])
  })

  it('几个坏条目各报各的位置', () => {
    const r = withEntries(null, entry({ type: 'blog' }), 7, entry({ id: uuid(0x161), route: '/factory', type: 'FACTORY' }))
    expect(r.ok).toBe(false)
    expect(
      errorsOf(r, 'invalid_page_entry')
        .map((i) => i.pointer)
        .sort(),
    ).toEqual(['/pages/5', '/pages/6', '/pages/7'])
    expect(errorsOf(r).filter((i) => i.code !== 'invalid_page_entry')).toEqual([])
  })

  it('被排除的坏条目不算数：它想顶替的必需页面照样算缺', () => {
    const site = makeSite()
    const pages = site.pages.map((p) => (p.type === 'CONTACT' ? { ...p, type: 'contact' } : p))
    const r = runRaw(site.settings, pages)
    expect(r.ok).toBe(false)
    expect(errorsOf(r, 'invalid_page_entry').map((i) => i.pointer)).toEqual(['/pages/1'])
    expect(errorsOf(r, 'missing_required_page')).toHaveLength(1)
  })

  it.each([
    ['空值', null],
    ['未定义', undefined],
    ['对象', {}],
    ['像数组的对象', { 0: entry(), length: 1 }],
    ['字符串', 'pages'],
    ['数字', 42],
  ] as const)('页面清单本身是%s（不是数组）：报 invalid_shape，位置是 /pages，不抛异常', (_name, pages) => {
    let r: SiteValidation | undefined
    expect(() => {
      r = runRaw(makeSettings(), pages)
    }).not.toThrow()
    const result = r as SiteValidation
    expect(result.ok).toBe(false)
    expect(errorsOf(result, 'invalid_shape').map((i) => i.pointer)).toEqual(['/pages'])
    expectWellFormedIssues(result)
  })
})

describe('站点设置里引用的事实也要列出来（裁定 R-031：settingsFactRefs，位置从 /settings 起算）', () => {
  /** 带十六进制字母的事实编号：大写写法和小写写法确实不是同一个字符串 */
  const UPPER = ['ABCDEF01-2345-4678-89AB-CDEF01234567', 'ABCDEF02-2345-4678-89AB-CDEF01234567', 'ABCDEF03-2345-4678-89AB-CDEF01234567'] as const
  const lower = (id: string): string => id.toLowerCase()
  const byPointer = <T extends { pointer: string }>(xs: readonly T[]): T[] => [...xs].sort((a, b) => (a.pointer < b.pointer ? -1 : a.pointer > b.pointer ? 1 : 0))
  const siteWithContact = (contact: Record<string, unknown>) => {
    const site = makeSite()
    site.settings.contact = contact
    return site
  }

  it('联系方式的邮箱、电话、地址绑定了事实：settingsFactRefs 逐个列出，位置从 /settings 起算，编号是小写', () => {
    const [e1, e2, e3] = UPPER
    const site = siteWithContact({ email: { $fact: e1 }, phone: { $fact: e2 }, address: { $fact: e3 } })
    const r = run(site)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
    expect(byPointer(r.settingsFactRefs)).toEqual([
      { pointer: '/settings/contact/address', factId: lower(e3) },
      { pointer: '/settings/contact/email', factId: lower(e1) },
      { pointer: '/settings/contact/phone', factId: lower(e2) },
    ])
    // 报出的位置按 RFC 6901 从 { settings } 取值，取到的正是那个引用
    for (const ref of r.settingsFactRefs) {
      const found = resolvePointer({ settings: site.settings }, ref.pointer)
      expect(found.found, ref.pointer).toBe(true)
      expect(lower((found.value as { $fact: string }).$fact)).toBe(ref.factId)
    }
  })

  it('手写的联系方式不算事实引用：只列绑定了事实的那一项', () => {
    const r = run(siteWithContact({ email: 'sales@example.com', phone: { $fact: UPPER[1] }, whatsapp: '+8613800000000', address: 'Shenzhen, China' }))
    expect(r.ok).toBe(true)
    expect(r.settingsFactRefs).toEqual([{ pointer: '/settings/contact/phone', factId: lower(UPPER[1]) }])
  })

  it('站点设置里没有事实引用：settingsFactRefs 是空的', () => {
    const r = run(makeSite())
    expect(r.ok).toBe(true)
    expect(r.settingsFactRefs).toEqual([])
  })

  it('站点设置的引用和页面里的引用分开列：页面的进 factRefs，设置的进 settingsFactRefs', () => {
    const site = siteWithContact({ email: { $fact: UPPER[0] } })
    withPageContent(site, PAGE_IDS.home, () => [makeBlock('规格表', 'st1', { source: { kind: 'rows', rows: [{ label: 'Rated power', value: { $fact: uuid(9) } }] } })])
    const r = run(site)
    expect(r.ok).toBe(true)
    expect(r.settingsFactRefs).toEqual([{ pointer: '/settings/contact/email', factId: lower(UPPER[0]) }])
    const pageRefs = r.factRefs.flatMap((f) => f.refs)
    expect(pageRefs.map((x) => x.factId)).toEqual([uuid(9), uuid(9)])
    expect(pageRefs.every((x) => !x.pointer.startsWith('/settings'))).toBe(true)
  })

  it.each([
    ['主题编号不合法', (s: TestSettings) => void (s.theme.id = '../x')],
    ['WhatsApp 绑定了事实（这一项只能手写号码）', (s: TestSettings) => void (s.contact.whatsapp = { $fact: UPPER[1] })],
    ['畸形的事实引用', (s: TestSettings) => void (s.contact.phone = { $fact: 'company-phone' })],
    ['事实引用里夹带字面量', (s: TestSettings) => void (s.contact.phone = { $fact: UPPER[1], text: '+86 755 0000 0000' })],
    ['多了结构之外的键', (s: TestSettings) => void ((s as TestSettings & Record<string, unknown>).customHead = '<script></script>')],
  ])('站点设置不合法（%s）：settingsFactRefs 为空，ok 为假', (_name, tamper) => {
    const site = siteWithContact({ email: { $fact: UPPER[0] } })
    tamper(site.settings)
    const r = run(site)
    expect(r.ok).toBe(false)
    expect(r.settings).toBeNull()
    expect(r.settingsFactRefs).toEqual([])
  })

  it('站点设置是空值：settingsFactRefs 为空，ok 为假', () => {
    const r = run({ settings: null, pages: makeSite().pages })
    expect(r.ok).toBe(false)
    expect(r.settingsFactRefs).toEqual([])
  })
})
