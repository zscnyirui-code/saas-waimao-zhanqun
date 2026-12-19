// @vitest-environment happy-dom
// WWW-HOME-REDESIGN 独立验收测试（J2-03 先锁后写；所有者 2026-12-18 裁定：注册不再需要邀请码，推荐码可选）。
// 覆盖：
// 1. 首页主 CTA 改为免费注册并指向 /join，首页与顶栏不再出现「凭邀请码开户 / Invite-only」字样，可轻提推荐码；
// 2. 首屏展示平台渲染器生成的真实买家站截图：有 alt、width/height，首屏唯一 fetchpriority="high"，折叠以下 loading="lazy"，文件真实存在；
// 3. 示例站分区可点击进入 /templates/lighting 与 /templates/appliances，并明确标注「示例 · 非客户背书」；
// 4. 「为什么可以放心」信任分区承接资金不经手等声明，首屏不再堆免责声明；价格预告链接 /pricing；
// 5. 顶栏桌面导航精简（不含 /status、/rates），系统状态与 security.txt 移到页脚，页脚提供帮助/联系入口；
// 6. 品牌名在顶栏与抽屉不截断，语言切换在深色顶栏使用深色样式；中英文案键成对且英文无中文。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { WwwLanding } from '@/components/www-landing'
import { getWwwCopy, WWW_HEADER_NAV_ROUTES, WwwFooter, WwwHeader } from '@/components/www-shell'

const here = dirname(fileURLToPath(import.meta.url))
const publicDir = join(here, '../public')
const LOCALES = ['zh-CN', 'en'] as const
type Locale = (typeof LOCALES)[number]

function renderHome(locale: Locale): Document {
  const html = renderToStaticMarkup(
    h(WwwLanding, {
      locale,
      adminUrl: 'https://admin.example.invalid',
      skipToContentLabel: locale === 'en' ? 'Skip to content' : '跳到正文',
      languageSwitcher: h('span', null, 'LANG'),
    }),
  )
  return new DOMParser().parseFromString(`<!doctype html><html><body>${html}</body></html>`, 'text/html')
}

const INVITE_ONLY_RE = /凭邀请码|邀请码开户|内测开户|invite-only|register with invite|invitation required/i

describe('WWW-HOME-REDESIGN · 免费注册入口（所有者 2026-12-18：注册不需要邀请码）', () => {
  it.each(LOCALES)('%s · 首屏主 CTA 为免费注册并指向 /join，首页全文无邀请制字样', (locale) => {
    const doc = renderHome(locale)
    const copy = getWwwCopy(locale)
    const main = doc.querySelector('main#main')
    expect(main).not.toBeNull()
    const hero = main?.querySelector('section')
    expect(hero).not.toBeNull()
    const primary = hero?.querySelector<HTMLAnchorElement>('a[href="/join"]')
    expect(primary?.textContent?.trim()).toBe(copy.hero.primaryCta)
    expect(copy.hero.primaryCta).toBe(locale === 'en' ? 'Sign up free' : '免费注册')
    expect(primary?.className).toContain('min-h-11')
    expect(doc.body.textContent ?? '').not.toMatch(INVITE_ONLY_RE)
    // 推荐码可选：轻提一句即可
    expect(hero?.textContent ?? '').toContain(copy.hero.referralNote)
    expect(copy.hero.referralNote).toMatch(locale === 'en' ? /referral code/i : /推荐码/)
  })

  it.each(LOCALES)('%s · 顶栏与抽屉的注册按钮改为免费注册', (locale) => {
    const html = renderToStaticMarkup(
      h(WwwHeader, { locale, activePath: '/', adminUrl: 'https://admin.example.invalid', languageSwitcher: h('span', null, 'LANG') }),
    )
    const copy = getWwwCopy(locale)
    expect(copy.nav.join).toBe(copy.hero.primaryCta)
    expect(html).toContain(`>${copy.nav.join}</a>`)
    expect(html).not.toMatch(INVITE_ONLY_RE)
  })
})

describe('WWW-HOME-REDESIGN · 真实买家站截图（平台渲染器输出）', () => {
  it.each(LOCALES)('%s · 至少 3 张本地截图，全部有 alt 与尺寸，首屏唯一高优先级、其余懒加载', (locale) => {
    const doc = renderHome(locale)
    const imgs = [...doc.querySelectorAll<HTMLImageElement>('main img')]
    const shots = imgs.filter((img) => (img.getAttribute('src') ?? '').startsWith('/showcase/'))
    expect(shots.length).toBeGreaterThanOrEqual(3)
    for (const img of shots) {
      expect((img.getAttribute('alt') ?? '').trim().length, img.outerHTML).toBeGreaterThan(8)
      expect(Number(img.getAttribute('width')), img.outerHTML).toBeGreaterThan(0)
      expect(Number(img.getAttribute('height')), img.outerHTML).toBeGreaterThan(0)
      const src = img.getAttribute('src') ?? ''
      expect(existsSync(join(publicDir, src)), `缺少截图文件 public${src}`).toBe(true)
      for (const candidate of (img.getAttribute('srcset') ?? '').split(',').filter(Boolean)) {
        const url = candidate.trim().split(/\s+/)[0] ?? ''
        expect(existsSync(join(publicDir, url)), `缺少 srcset 文件 public${url}`).toBe(true)
      }
      expect(img.getAttribute('loading') === 'lazy' && img.getAttribute('fetchpriority') === 'high').toBe(false)
    }
    const high = shots.filter((img) => img.getAttribute('fetchpriority') === 'high')
    expect(high).toHaveLength(1)
    const hero = doc.querySelector('main#main section')
    expect(hero?.contains(high[0] ?? null)).toBe(true)
    const below = shots.filter((img) => !hero?.contains(img))
    expect(below.length).toBeGreaterThanOrEqual(2)
    for (const img of below) expect(img.getAttribute('loading')).toBe('lazy')
  })
})

describe('WWW-HOME-REDESIGN · 示例站分区（可点击、诚实标注）', () => {
  it.each(LOCALES)('%s · #examples 链接灯饰与小家电模板详情并标明非客户背书', (locale) => {
    const doc = renderHome(locale)
    const copy = getWwwCopy(locale)
    const section = doc.querySelector('section#examples')
    expect(section).not.toBeNull()
    expect(section?.textContent ?? '').toContain(copy.examples.disclaimer)
    expect(copy.examples.disclaimer).toMatch(locale === 'en' ? /not customer endorsements/i : /非客户背书/)
    for (const slug of ['lighting', 'appliances']) {
      const link = section?.querySelector<HTMLAnchorElement>(`a[href="/templates/${slug}"]`)
      expect(link, slug).not.toBeNull()
      expect(link?.className).toContain('min-h-11')
    }
    expect(section?.querySelectorAll('img[src^="/showcase/"]').length).toBeGreaterThanOrEqual(2)
    expect(section?.querySelector('a[href="/templates"]')).not.toBeNull()
    // 首屏次 CTA 跳到示例站分区
    expect(doc.querySelector('main#main section a[href="#examples"]')).not.toBeNull()
  })
})

describe('WWW-HOME-REDESIGN · 信任分区与价格预告（免责声明不再挤占首屏）', () => {
  it.each(LOCALES)('%s · #trust 至少 4 条信任要点（含资金不经手），首屏不含资金声明，价格预告链接 /pricing', (locale) => {
    const doc = renderHome(locale)
    const copy = getWwwCopy(locale)
    const trust = doc.querySelector('section#trust')
    expect(trust).not.toBeNull()
    expect(trust?.querySelectorAll('li').length).toBeGreaterThanOrEqual(4)
    expect(trust?.textContent ?? '').toContain(copy.trust.moneyTitle)
    expect(trust?.textContent ?? '').toContain(copy.trust.pricingTitle)
    const hero = doc.querySelector('main#main section')
    expect(hero?.textContent ?? '').not.toContain(copy.trust.moneyTitle)
    expect(hero?.textContent ?? '').not.toMatch(/不经手|never holds/i)
    const teaser = doc.querySelector('section#pricing-teaser')
    expect(teaser?.querySelector('a[href="/pricing"]')).not.toBeNull()
    expect(teaser?.textContent ?? '').toContain('30%')
  })

  it.each(LOCALES)('%s · 首页使用工厂老板看得懂的收益表述，不以内部术语做分区标题', (locale) => {
    const doc = renderHome(locale)
    const headings = [...doc.querySelectorAll('main h2')].map((el) => el.textContent ?? '')
    expect(headings.length).toBeGreaterThanOrEqual(5)
    for (const text of headings) {
      expect(text).not.toMatch(/Fact Ledger|Authorized Social Publishing|View estimates before running/)
    }
  })
})

describe('WWW-HOME-REDESIGN · 顶栏精简、页脚联系与安全分组', () => {
  it('桌面顶栏只保留核心路由：不含 /status 与 /rates', () => {
    expect([...WWW_HEADER_NAV_ROUTES]).toEqual(['/features', '/templates', '/cases', '/pricing', '/help'])
    for (const locale of LOCALES) {
      const html = renderToStaticMarkup(
        h(WwwHeader, { locale, activePath: '/', adminUrl: 'https://admin.example.invalid', languageSwitcher: h('span', null, 'LANG') }),
      )
      const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
      const copy = getWwwCopy(locale)
      const desktopNav = doc.querySelector(`header nav[aria-label="${copy.navLabel}"]`)
      expect(desktopNav).not.toBeNull()
      expect(desktopNav?.querySelector('a[href="/status"]')).toBeNull()
      expect(desktopNav?.querySelector('a[href="/rates"]')).toBeNull()
      // 品牌名不截断
      const brand = doc.querySelector('header > div > a[href="/"]')
      expect(brand?.innerHTML ?? '').not.toContain('truncate')
      expect(brand?.textContent ?? '').toContain(copy.brandName)
      const drawerBrand = doc.querySelector('dialog#www-mobile-drawer a[href="/"]')
      expect(drawerBrand?.innerHTML ?? '').not.toContain('truncate')
    }
  })

  it.each(LOCALES)('%s · 页脚含系统状态、帮助/联系入口，security.txt 归入法律与安全分组', (locale) => {
    const html = renderToStaticMarkup(h(WwwFooter, { locale }))
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
    const copy = getWwwCopy(locale)
    const footer = doc.querySelector('footer')
    expect(footer?.querySelector('a[href="/status"]')).not.toBeNull()
    const contact = [...(footer?.querySelectorAll<HTMLAnchorElement>('a[href="/help"]') ?? [])].find((a) => a.textContent?.includes(copy.footer.contact))
    expect(contact, '页脚缺少联系/帮助入口').toBeTruthy()
    expect(html).not.toMatch(/mailto:|tel:/)
    const legalHeading = [...(footer?.querySelectorAll('h2') ?? [])].find((el) => el.textContent === copy.footer.colLegal)
    const legalList = legalHeading?.parentElement?.querySelector('ul')
    expect(legalList?.querySelector('a[href="/.well-known/security.txt"]')).not.toBeNull()
    expect(legalList?.querySelector('a[href="/legal/privacy"]')).not.toBeNull()
  })

  it('语言切换在深色顶栏使用深色样式（不再是白色药丸）', () => {
    const src = readFileSync(join(here, '../src/components/language-switcher.tsx'), 'utf8')
    expect(src).not.toContain('bg-surface-muted')
    expect(src).toContain('border-white/15')
    expect(src).toContain('min-h-11')
  })
})

describe('WWW-HOME-REDESIGN · 中英文案完整', () => {
  it('新增首页文案键在中英文中成对存在且非空，英文无中文', () => {
    const groups = ['hero', 'examples', 'outcomes', 'trust', 'pricingTeaser', 'steps', 'cta'] as const
    for (const group of groups) {
      const zh = (zhCN as unknown as Record<string, Record<string, unknown>>)[group]
      const e = (en as unknown as Record<string, Record<string, unknown>>)[group]
      expect(zh, group).toBeTruthy()
      expect(Object.keys(zh ?? {}).sort(), group).toEqual(Object.keys(e ?? {}).sort())
      for (const [k, v] of Object.entries(e ?? {})) {
        if (typeof v === 'string') expect(v, `${group}.${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      }
    }
    for (const key of ['primaryCta', 'secondaryCta', 'referralNote', 'eyebrow', 'visualAltDesktop', 'visualAltMobile']) {
      expect((zhCN.hero as Record<string, string>)[key], key).toBeTruthy()
    }
    expect(zhCN.footer.contact).toBeTruthy()
    expect(en.footer.contact).toBeTruthy()
  })
})
