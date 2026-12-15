// @vitest-environment happy-dom
// WWW-MARKETING-SIGNUP-PLANS-UI（UI-WW-01 / UI-WW-02 / UI-WW-04 · P1）独立验收测试（J2-03 测试先行）：
// 覆盖：
// 1. /pricing 套餐对比矩阵（starter / growth / scale）、语义 <table>/<caption/<th scope="col|row">、
//    计费周期（monthly / annual）与档位键盘（ArrowLeft/ArrowRight）及点击切换、各档 CTA 携带准确 plan/billing/lang/from 跳入 /join；
// 2. /rates 透明费率披露：严守“平台不碰钱”架构原则，清晰区分平台零月费/用量钱包（原价 × 1.30）与第三方 PSP 直连费率边界，零隐藏收费、零虚假手续费率承诺；
// 3. /cases 行业样板/架构验证展示：严守诚实红线（零虚构客户公司名、零假老板证言、零假 GMV/转化率涨幅百分比），仅呈现可核实架构能力并支持一键带 industry 参数跳入 /join；
// 4. /join 入驻向导正确接收、白名单过滤并预填来自 /pricing、/rates、/cases 的套餐/计费视图/行业/语种参数，展示清晰摘要并在预检通过后安全透传至 /login（不含邮箱/公司明文）；
// 5. 中英双语切换完整（同屏不混排双语）、严守 W01 Display/Hero & Display/Section 与 Tokens v2（零硬编码 hex），全部触控目标 min-h-11（>=44px）。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JoinFunnel } from '@/components/join-funnel'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { WwwCasesPage } from '@/components/www-cases-page'
import { WwwPricingPage } from '@/components/www-pricing-page'
import { WwwRatesPage } from '@/components/www-rates-page'

const localeState = vi.hoisted(() => ({ current: 'zh-CN' as 'zh-CN' | 'en' }))

vi.mock('next-intl/server', () => ({
  getLocale: async () => localeState.current,
  getTranslations: async () => (key: string) => {
    if (key === 'common.skipToContent') {
      return localeState.current === 'en' ? 'Skip to content' : '跳到正文'
    }
    if (key === 'common.language') {
      return localeState.current === 'en' ? 'Language' : '语言'
    }
    if (key === 'locale.zh-CN') return '简体中文'
    if (key === 'locale.en') return 'English'
    return key
  },
}))

vi.mock('@/app/actions', () => ({
  setLocale: vi.fn(),
}))

vi.mock('@/components/language-switcher', () => ({
  LanguageSwitcher: () =>
    h(
      'div',
      { 'data-test-lang-switcher': 'true' },
      h('button', { type: 'button', className: 'ui-interactive min-h-11 min-w-11' }, localeState.current === 'en' ? 'EN' : '中'),
    ),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const WWW_SRC = resolve(HERE, '../src')

interface MarketingJoinHandoffContext {
  readonly plan?: 'starter' | 'growth' | 'scale'
  readonly billing?: 'monthly' | 'annual'
  readonly industry?: 'lighting' | 'appliances'
  readonly lang?: 'zh-CN' | 'en'
  readonly from?: 'pricing' | 'rates' | 'cases'
}

interface JoinHandoffModule {
  parseMarketingJoinHandoff: (input: unknown) => MarketingJoinHandoffContext
  buildJoinWizardHref: (options: MarketingJoinHandoffContext & { searchParams?: unknown }) => string
  buildSignupHandoffUrl: (
    adminUrl: string,
    options?: {
      inviteCode?: string | null
      locale?: string | null
      searchParams?: unknown
      plan?: string | null
      billing?: string | null
      industry?: string | null
    },
  ) => string | null
}

interface JoinPageModule {
  default: (props: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) => Promise<ReactElement>
}

async function loadHandoffMod(): Promise<JoinHandoffModule> {
  return (await import(/* @vite-ignore */ resolve(WWW_SRC, 'components/join-handoff.ts'))) as unknown as JoinHandoffModule
}

async function loadJoinPageMod(): Promise<JoinPageModule> {
  return (await import(/* @vite-ignore */ resolve(WWW_SRC, 'app/join/page.tsx'))) as unknown as JoinPageModule
}

const shellProps = (locale: 'zh-CN' | 'en') => ({
  locale,
  adminUrl: 'https://admin.example.invalid',
  skipToContentLabel: locale === 'en' ? 'Skip to content' : '跳到正文',
  languageSwitcher: h(
    'div',
    { 'data-test-lang-switcher': 'true' },
    h('button', { type: 'button', className: 'ui-interactive min-h-11 min-w-11' }, locale === 'en' ? 'EN' : '中'),
  ),
})

let host: HTMLDivElement
let root: Root
const networkSpy = vi.fn()

beforeEach(() => {
  networkSpy.mockReset()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', networkSpy)
  vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(networkSpy)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(networkSpy).not.toHaveBeenCalled()
  expect(localStorage.length + sessionStorage.length).toBe(0)
})

async function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing HTMLInputElement value setter')
  await act(async () => {
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('WWW-MARKETING-SIGNUP-PLANS-UI · ① /pricing 套餐对比矩阵、键盘切换与 /join 参数交接', () => {
  it.each(['zh-CN', 'en'] as const)(
    '%s · 渲染三档方案预设、语义对比矩阵表（<caption> + <th scope="col|row">），支持键盘切换周期/档位并同步 /join 查询参数',
    async (locale) => {
      await act(async () => {
        root.render(h(StrictMode, null, h(WwwPricingPage, shellProps(locale))))
      })

      // 语义对比矩阵表与键盘可滚动区域（mwg: responsive-table / accessibility）
      const matrixTable = host.querySelector<HTMLTableElement>('table[data-pricing-comparison-table="true"]')
      expect(matrixTable).not.toBeNull()
      expect(matrixTable?.querySelector('caption')).not.toBeNull()
      expect(matrixTable?.querySelectorAll('thead th[scope="col"]').length ?? 0).toBeGreaterThanOrEqual(4)
      expect(matrixTable?.querySelectorAll('tbody th[scope="row"]').length ?? 0).toBeGreaterThanOrEqual(5)
      const scrollRegion = matrixTable?.closest('[role="region"][tabindex="0"]')
      expect(scrollRegion).not.toBeNull()

      // 计费周期切换按钮（默认 monthly，键盘 ArrowRight 切换至 annual，ArrowLeft 切回 monthly）
      const monthlyBtn = host.querySelector<HTMLButtonElement>('button[data-billing-option="monthly"]')
      const annualBtn = host.querySelector<HTMLButtonElement>('button[data-billing-option="annual"]')
      expect(monthlyBtn).not.toBeNull()
      expect(annualBtn).not.toBeNull()
      if (!monthlyBtn || !annualBtn) return

      expect(monthlyBtn.getAttribute('aria-pressed')).toBe('true')
      expect(annualBtn.getAttribute('aria-pressed')).toBe('false')

      // 默认 monthly 下检查三档 CTA 均携带准确 plan / billing=monthly / lang / from=pricing
      for (const planId of ['starter', 'growth', 'scale'] as const) {
        const card = host.querySelector(`[data-plan-card="${planId}"]`)
        expect(card).not.toBeNull()
        const cta = host.querySelector<HTMLAnchorElement>(`a[data-plan-cta="${planId}"]`)
        expect(cta).not.toBeNull()
        const parsed = new URL(cta?.getAttribute('href') ?? '', 'https://www.example.test')
        expect(parsed.pathname).toBe('/join')
        expect(parsed.searchParams.get('plan')).toBe(planId)
        expect(parsed.searchParams.get('billing')).toBe('monthly')
        expect(parsed.searchParams.get('lang')).toBe(locale)
        expect(parsed.searchParams.get('from')).toBe('pricing')
      }

      // 键盘 ArrowRight 从 monthly 切换到 annual，焦点与 aria-pressed 同步，CTA 参数变更为 billing=annual
      monthlyBtn.focus()
      await act(async () => {
        monthlyBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      })
      expect(annualBtn.getAttribute('aria-pressed')).toBe('true')
      expect(monthlyBtn.getAttribute('aria-pressed')).toBe('false')
      expect(document.activeElement).toBe(annualBtn)

      for (const planId of ['starter', 'growth', 'scale'] as const) {
        const cta = host.querySelector<HTMLAnchorElement>(`a[data-plan-cta="${planId}"]`)
        const parsed = new URL(cta?.getAttribute('href') ?? '', 'https://www.example.test')
        expect(parsed.searchParams.get('plan')).toBe(planId)
        expect(parsed.searchParams.get('billing')).toBe('annual')
        expect(parsed.searchParams.get('lang')).toBe(locale)
        expect(parsed.searchParams.get('from')).toBe('pricing')
      }

      // 档位聚焦选择器支持键盘 ArrowRight / 点击切换，并与对比表高亮列同步
      const starterTierBtn = host.querySelector<HTMLButtonElement>('button[data-tier-select="starter"]')
      const growthTierBtn = host.querySelector<HTMLButtonElement>('button[data-tier-select="growth"]')
      const scaleTierBtn = host.querySelector<HTMLButtonElement>('button[data-tier-select="scale"]')
      expect(starterTierBtn).not.toBeNull()
      expect(growthTierBtn).not.toBeNull()
      expect(scaleTierBtn).not.toBeNull()
      if (!starterTierBtn || !growthTierBtn || !scaleTierBtn) return

      await act(async () => starterTierBtn.click())
      expect(starterTierBtn.getAttribute('aria-pressed')).toBe('true')
      expect(matrixTable?.querySelector('th[data-plan-col="starter"]')?.getAttribute('data-selected-col')).toBe('true')

      starterTierBtn.focus()
      await act(async () => {
        starterTierBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      })
      expect(growthTierBtn.getAttribute('aria-pressed')).toBe('true')
      expect(document.activeElement).toBe(growthTierBtn)
      expect(matrixTable?.querySelector('th[data-plan-col="growth"]')?.getAttribute('data-selected-col')).toBe('true')

      // 严禁虚假促销折扣文案
      expect(host.textContent ?? '').not.toMatch(/限时折扣|买一送一|立减|立省\s*\d+%|save\s+\d+%/i)

      // 正文内全部按钮与 CTA 链接均具备 min-h-11（>=44px）与 .ui-interactive
      const mainControls = host.querySelectorAll('main a, main button')
      expect(mainControls.length).toBeGreaterThan(0)
      for (const ctrl of mainControls) {
        expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.textContent}`).toContain('min-h-11')
        expect(ctrl.className, `控件缺少 ui-interactive: ${ctrl.textContent}`).toContain('ui-interactive')
      }
    },
  )
})

describe('WWW-MARKETING-SIGNUP-PLANS-UI · ② /rates 透明费率披露与“平台不碰钱”PSP 直连边界', () => {
  it.each(['zh-CN', 'en'] as const)('%s · 清晰区分平台零月费/用量计费（×1.30）与第三方 PSP 直连收单费率，零隐藏收费、零虚构 PSP 手续费率', (locale) => {
    const html = renderToStaticMarkup(h(WwwRatesPage, shellProps(locale)))
    const doc = new DOMParser().parseFromString(html, 'text/html')

    const pspSection = doc.querySelector('[data-psp-disclosure="true"]')
    expect(pspSection).not.toBeNull()

    const boundaryTable = doc.querySelector('table[data-rates-boundary-table="true"]')
    expect(boundaryTable).not.toBeNull()
    expect(boundaryTable?.querySelector('caption')).not.toBeNull()
    expect(boundaryTable?.querySelectorAll('thead th[scope="col"]').length ?? 0).toBeGreaterThanOrEqual(4)
    expect(boundaryTable?.querySelectorAll('tbody th[scope="row"]').length ?? 0).toBeGreaterThanOrEqual(3)
    expect(boundaryTable?.closest('[role="region"][tabindex="0"]')).not.toBeNull()

    const text = doc.body.textContent ?? ''
    expect(text).toContain('Airwallex')
    expect(text).toContain('PayPal')
    expect(text).toContain('1.30')
    expect(text).toContain('0%')
    if (locale === 'zh-CN') {
      expect(text).toMatch(/不经手|不碰钱|不设资金池/)
    } else {
      expect(text).toMatch(/never holds|non-custodial|direct/i)
    }

    // 严禁编造具体第三方 PSP 手续费率承诺
    expect(text).not.toMatch(/\b[0-3]\.\d+%\s*(?:手续费|费率|收单|PSP|fee|rate)|\b2\.9%\s*\+\s*\$0\.30|包干费率|最低费率承诺/i)

    // 透明费率页前往 /join 交接入口携带合法参数与 >=44px 触控高度
    const joinCta = doc.querySelector<HTMLAnchorElement>('a[data-rates-join-cta="true"]')
    expect(joinCta).not.toBeNull()
    const parsed = new URL(joinCta?.getAttribute('href') ?? '', 'https://www.example.test')
    expect(parsed.pathname).toBe('/join')
    expect(parsed.searchParams.get('from')).toBe('rates')
    expect(parsed.searchParams.get('lang')).toBe(locale)

    for (const ctrl of doc.querySelectorAll('main a, main button')) {
      expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.textContent}`).toContain('min-h-11')
    }
  })
})

describe('WWW-MARKETING-SIGNUP-PLANS-UI · ③ /cases 行业样板架构验证、诚实红线与行业参数跳入 /join', () => {
  const FORBIDDEN_FAKE_CASE_RE =
    /(?:\+|增长|提升|涨幅|飙升|翻倍|increase[d]?\s+by|boost(?:ed)?|grew\s+by)\s*\d+(?:\.\d+)?%|GMV\s*(?:突破|达|超|\$|¥)|某总|张总|王总|李总|陈总|林总|客户证言|客户评价|老板证言|testimonial/i

  it.each(['zh-CN', 'en'] as const)(
    '%s · 零虚构客户公司/证言/涨幅百分比，展示可核实架构矩阵，支持键盘行业筛选与一键带 industry 参数跳入 /join',
    async (locale) => {
      await act(async () => {
        root.render(h(StrictMode, null, h(WwwCasesPage, shellProps(locale))))
      })

      expect(host.querySelector('[data-honesty-guard="true"]')).not.toBeNull()
      const archTable = host.querySelector<HTMLTableElement>('table[data-cases-architecture-table="true"]')
      expect(archTable).not.toBeNull()
      expect(archTable?.querySelector('caption')).not.toBeNull()
      expect(archTable?.querySelectorAll('thead th[scope="col"]').length ?? 0).toBeGreaterThanOrEqual(3)
      expect(archTable?.querySelectorAll('tbody th[scope="row"]').length ?? 0).toBeGreaterThanOrEqual(4)

      const fullText = host.textContent ?? ''
      expect(fullText).not.toMatch(FORBIDDEN_FAKE_CASE_RE)
      expect(fullText).toContain('IES/LDT')
      expect(fullText).toContain('LFGB/FDA')
      expect(fullText).toContain('20GP/40HQ')

      // 行业卡片带 industry 参数一键跳转 /join
      for (const industryId of ['lighting', 'appliances'] as const) {
        const joinLink = host.querySelector<HTMLAnchorElement>(`a[data-case-join="${industryId}"]`)
        expect(joinLink).not.toBeNull()
        const parsed = new URL(joinLink?.getAttribute('href') ?? '', 'https://www.example.test')
        expect(parsed.pathname).toBe('/join')
        expect(parsed.searchParams.get('industry')).toBe(industryId)
        expect(parsed.searchParams.get('lang')).toBe(locale)
        expect(parsed.searchParams.get('from')).toBe('cases')
      }

      // 行业键盘筛选（all -> lighting -> appliances）
      const allBtn = host.querySelector<HTMLButtonElement>('button[data-industry-filter="all"]')
      const lightingBtn = host.querySelector<HTMLButtonElement>('button[data-industry-filter="lighting"]')
      const appliancesBtn = host.querySelector<HTMLButtonElement>('button[data-industry-filter="appliances"]')
      expect(allBtn).not.toBeNull()
      expect(lightingBtn).not.toBeNull()
      expect(appliancesBtn).not.toBeNull()
      if (!allBtn || !lightingBtn || !appliancesBtn) return

      expect(allBtn.getAttribute('aria-pressed')).toBe('true')
      allBtn.focus()
      await act(async () => {
        allBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      })
      expect(lightingBtn.getAttribute('aria-pressed')).toBe('true')
      expect(document.activeElement).toBe(lightingBtn)
      expect(host.querySelector('[data-case-card="lighting"]')).not.toBeNull()
      expect(host.querySelector('[data-case-card="appliances"]')).toBeNull()

      await act(async () => {
        lightingBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      })
      expect(appliancesBtn.getAttribute('aria-pressed')).toBe('true')
      expect(document.activeElement).toBe(appliancesBtn)
      expect(host.querySelector('[data-case-card="appliances"]')).not.toBeNull()
      expect(host.querySelector('[data-case-card="lighting"]')).toBeNull()

      for (const ctrl of host.querySelectorAll('main a, main button')) {
        expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.textContent}`).toContain('min-h-11')
      }
    },
  )
})

describe('WWW-MARKETING-SIGNUP-PLANS-UI · ④ /join 入驻向导参数白名单解析、预填摘要与控制台安全交接', () => {
  it('parseMarketingJoinHandoff 与 buildJoinWizardHref 严格过滤白名单枚举，剔除未知/恶意/隐私字段', async () => {
    const mod = await loadHandoffMod()
    expect(typeof mod.parseMarketingJoinHandoff).toBe('function')
    expect(typeof mod.buildJoinWizardHref).toBe('function')

    const parsed = mod.parseMarketingJoinHandoff({
      plan: 'scale',
      billing: 'annual',
      industry: 'lighting',
      lang: 'en',
      from: 'pricing',
      email: 'leak@example.invalid',
      company: 'Secret Co',
    })
    expect(parsed).toEqual({
      plan: 'scale',
      billing: 'annual',
      industry: 'lighting',
      lang: 'en',
      from: 'pricing',
    })

    const sanitized = mod.parseMarketingJoinHandoff({
      plan: 'evil<script>',
      billing: 'weekly',
      industry: 'crypto',
      lang: 'fr',
      from: 'hacker',
    })
    expect(sanitized).toEqual({})

    const href = mod.buildJoinWizardHref({
      plan: 'growth',
      billing: 'annual',
      industry: 'appliances',
      lang: 'zh-CN',
      from: 'cases',
      searchParams: { utm_source: 'cases_card', email: 'drop@example.invalid' },
    })
    const url = new URL(href, 'https://www.example.test')
    expect(url.pathname).toBe('/join')
    expect(url.searchParams.get('plan')).toBe('growth')
    expect(url.searchParams.get('billing')).toBe('annual')
    expect(url.searchParams.get('industry')).toBe('appliances')
    expect(url.searchParams.get('lang')).toBe('zh-CN')
    expect(url.searchParams.get('from')).toBe('cases')
    expect(url.searchParams.get('utm_source')).toBe('cases_card')
    expect(url.searchParams.has('email')).toBe(false)
  })

  it.each([
    {
      locale: 'zh-CN' as const,
      query: { plan: 'scale', billing: 'annual', lang: 'zh-CN', from: 'pricing', utm_source: 'pricing_matrix' },
      expectedPlan: 'scale',
      expectedBilling: 'annual',
      expectedIndustry: '',
    },
    {
      locale: 'en' as const,
      query: { plan: 'growth', industry: 'lighting', lang: 'en', from: 'cases', ref: 'blueprint' },
      expectedPlan: 'growth',
      expectedBilling: '',
      expectedIndustry: 'lighting',
    },
    {
      locale: 'zh-CN' as const,
      query: { plan: 'starter', billing: 'monthly', industry: 'appliances', lang: 'zh-CN', from: 'rates' },
      expectedPlan: 'starter',
      expectedBilling: 'monthly',
      expectedIndustry: 'appliances',
    },
  ])(
    '/join 路由与 JoinFunnel 完整接收 $query.from 交接参数（$locale），预填偏好选择器、展示交接摘要并在预检通过后透传至 /login',
    async ({ locale, query, expectedPlan, expectedBilling, expectedIndustry }) => {
      localeState.current = locale
      const joinPageMod = await loadJoinPageMod()
      const element = await joinPageMod.default({ searchParams: Promise.resolve(query) })

      await act(async () => {
        root.render(h(StrictMode, null, element))
      })

      // 展示清晰交接摘要卡（且绝不占用 [role="status"] 或 [role="alert"]）
      const summary = host.querySelector('[data-join-handoff-summary="true"]')
      expect(summary).not.toBeNull()
      expect(host.querySelectorAll('[role="status"]')).toHaveLength(0)
      expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0)

      // 预填偏好选择器，且不伪造填充公司/邮箱/邀请码
      const planSelect = host.querySelector<HTMLSelectElement>('#join-plan')
      const billingSelect = host.querySelector<HTMLSelectElement>('#join-billing')
      const industrySelect = host.querySelector<HTMLSelectElement>('#join-industry')
      const langSelect = host.querySelector<HTMLSelectElement>('#join-lang')
      expect(planSelect?.value).toBe(expectedPlan)
      expect(billingSelect?.value).toBe(expectedBilling)
      expect(industrySelect?.value).toBe(expectedIndustry)
      expect(langSelect?.value).toBe(query.lang)

      const companyInput = host.querySelector<HTMLInputElement>('#join-company')
      const emailInput = host.querySelector<HTMLInputElement>('#join-email')
      const inviteInput = host.querySelector<HTMLInputElement>('#join-invite')
      expect(companyInput?.value).toBe('')
      expect(emailInput?.value).toBe('')
      expect(inviteInput?.value).toBe('')
      if (!companyInput || !emailInput || !inviteInput) return

      // 提交合法预检后，唯一 [role="status"] 为原预检通过提示，且 /login 交接 URL 携带预填枚举参数（不含公司/邮箱）
      await setInputValue(companyInput, 'Sample Export Factory')
      await setInputValue(emailInput, 'owner@private-factory.invalid')
      await setInputValue(inviteInput, 'INV-2026-99')

      const submitBtn = host.querySelector<HTMLButtonElement>('button[type="submit"]')
      expect(submitBtn).not.toBeNull()
      await act(async () => submitBtn?.click())

      const statuses = host.querySelectorAll('[role="status"]')
      expect(statuses).toHaveLength(1)
      expect(statuses[0]?.textContent).toBe((locale === 'en' ? en : zhCN).join.precheckReady)

      const continueLink = host.querySelector<HTMLAnchorElement>('a[data-action="continue-to-console"]')
      expect(continueLink).not.toBeNull()
      const loginUrl = new URL(continueLink?.getAttribute('href') ?? '')
      expect(loginUrl.pathname).toBe('/login')
      expect(loginUrl.searchParams.get('invite')).toBe('INV-2026-99')
      expect(loginUrl.searchParams.get('plan')).toBe(expectedPlan)
      if (expectedBilling) expect(loginUrl.searchParams.get('billing')).toBe(expectedBilling)
      if (expectedIndustry) expect(loginUrl.searchParams.get('industry')).toBe(expectedIndustry)
      expect(loginUrl.searchParams.get('locale')).toBe(query.lang)
      expect(loginUrl.toString()).not.toContain('private-factory')
      expect(loginUrl.toString()).not.toContain('Sample')
    },
  )
})

describe('WWW-MARKETING-SIGNUP-PLANS-UI · ⑤ 双语同屏不混排、Tokens v2 字阶与 >=44px 触控基线', () => {
  it('英文模式在 /pricing、/rates、/cases、/join（含交接摘要）下零中文字符残留；中文模式无中英并排混排标签', async () => {
    const mod = await loadHandoffMod()
    const handoff = mod.parseMarketingJoinHandoff({
      plan: 'growth',
      billing: 'annual',
      industry: 'lighting',
      lang: 'en',
      from: 'pricing',
    })

    const enPages = [
      renderToStaticMarkup(h(WwwPricingPage, shellProps('en'))),
      renderToStaticMarkup(h(WwwRatesPage, shellProps('en'))),
      renderToStaticMarkup(h(WwwCasesPage, shellProps('en'))),
      renderToStaticMarkup(
        h(JoinFunnel, {
          locale: 'en',
          adminUrl: 'https://admin.example.invalid',
          ...(handoff ? { marketingHandoff: handoff } : {}),
        } as Parameters<typeof JoinFunnel>[0]),
      ),
    ]
    for (const html of enPages) {
      expect(html).not.toMatch(/[\u4e00-\u9fff]/)
    }

    const zhHandoff = mod.parseMarketingJoinHandoff({
      plan: 'growth',
      billing: 'annual',
      industry: 'lighting',
      lang: 'zh-CN',
      from: 'pricing',
    })
    const zhPages = [
      renderToStaticMarkup(h(WwwPricingPage, shellProps('zh-CN'))),
      renderToStaticMarkup(h(WwwRatesPage, shellProps('zh-CN'))),
      renderToStaticMarkup(h(WwwCasesPage, shellProps('zh-CN'))),
      renderToStaticMarkup(
        h(JoinFunnel, {
          locale: 'zh-CN',
          adminUrl: 'https://admin.example.invalid',
          ...(zhHandoff ? { marketingHandoff: zhHandoff } : {}),
        } as Parameters<typeof JoinFunnel>[0]),
      ),
    ]
    for (const html of zhPages) {
      expect(html).not.toMatch(/Starter\s*[·/]|Growth\s*[·/]|Scale\s*[·/]|Monthly\s*\/|Annual\s*\/|原型|模拟|prototype/i)
    }
  })

  it('真实 LanguageSwitcher 与改动的官网核心组件遵循 Tokens v2（零硬编码 hex）、标准字阶与 min-h-11 触控目标', async () => {
    const actualLangMod = await vi.importActual<{ LanguageSwitcher: () => Promise<ReactElement> }>('@/components/language-switcher')
    localeState.current = 'zh-CN'
    const switcherEl = await actualLangMod.LanguageSwitcher()
    const switcherHtml = renderToStaticMarkup(switcherEl)
    const switcherDoc = new DOMParser().parseFromString(switcherHtml, 'text/html')
    const switcherBtns = switcherDoc.querySelectorAll('button')
    expect(switcherBtns.length).toBe(2)
    for (const btn of switcherBtns) {
      expect(btn.className).toContain('min-h-11')
    }

    const checkedFiles = [
      'components/www-pricing-page.tsx',
      'components/www-rates-page.tsx',
      'components/www-cases-page.tsx',
      'components/join-funnel.tsx',
      'components/join-handoff.ts',
    ]
    for (const rel of checkedFiles) {
      const src = readFileSync(resolve(WWW_SRC, rel), 'utf8')
      expect(src, `${rel} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    for (const pageRel of ['components/www-pricing-page.tsx', 'components/www-rates-page.tsx', 'components/www-cases-page.tsx']) {
      const src = readFileSync(resolve(WWW_SRC, pageRel), 'utf8')
      expect(src, `${pageRel} 需使用官网标准大标题字阶`).toMatch(/type-display-(?:hero|section)/)
    }
  })
})
