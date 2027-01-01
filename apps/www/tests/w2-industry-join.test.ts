// @vitest-environment happy-dom
// The website offers the ten trades sign-up knows: on /join, from every design on /templates, and in the link that hands
// the visitor over to sign-up. Links that were shared before keep working.
import { BUILTIN_DEMOS, getBuiltinDemo } from '@platform/renderer/builtin-demos'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DemoDetailView } from '@/components/detail-pages/demo-detail-view'
import { buildTemplateJoinHref } from '@/components/detail-pages/detail-pages-model'
import { buildJoinWizardHref, buildSignupHandoffUrl, parseMarketingJoinHandoff } from '@/components/join-handoff'

const state = vi.hoisted(() => ({ locale: 'en' as 'en' | 'zh-CN' }))
vi.mock('next-intl/server', () => ({ getLocale: async () => state.locale, getTranslations: async () => (key: string) => key }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))
vi.mock('@/server/admin-url', () => ({ resolveWwwAdminUrl: () => 'https://merchant.example.test' }))

import JoinPage from '@/app/join/page'

const ADMIN = 'https://merchant.example.test'
/** The value of the select for each trade: small appliances keep the one of the links shared before */
const TRADES: Readonly<Record<string, readonly [value: string, en: RegExp, zh: RegExp]>> = {
  auto_parts: ['auto_parts', /auto|vehicle/i, /汽车|汽配/],
  beauty_personal_care: ['beauty_personal_care', /beauty/i, /美妆|美容/],
  building_materials: ['building_materials', /building/i, /建材|建筑/],
  electronics: ['electronics', /electronic/i, /电子/],
  furniture: ['furniture', /furniture/i, /家具/],
  lighting: ['lighting', /light/i, /灯|照明/],
  machinery: ['machinery', /machin/i, /机械/],
  packaging: ['packaging', /packag/i, /包装/],
  small_appliance: ['appliances', /appliance/i, /小家电/],
  textiles: ['textiles', /textile/i, /纺织/],
}
const CODES = Object.keys(TRADES)
const canonical = (value: string | null | undefined) => (value === 'appliances' ? 'small_appliance' : value)
const queryOf = (href: string) => href.split('?')[1] ?? ''

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  state.locale = 'en'
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

async function open(query = '') {
  const page = (await JoinPage({ searchParams: Promise.resolve(Object.fromEntries(new URLSearchParams(query))) })) as ReactElement
  await act(async () => root.render(h('div', null, page)))
}
const select = () => {
  const el = host.querySelector<HTMLSelectElement>('#join-industry')
  if (!el) throw new Error('no industry select')
  return el
}
async function fill(id: string, value: string) {
  const el = host.querySelector<HTMLInputElement>(`#${id}`)
  if (!el) throw new Error(`no #${id}`)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
/** Fills in the form and reads where the button leads */
async function handedOver() {
  await fill('join-company', 'Muar Works')
  await fill('join-email', 'owner@muar.test')
  await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')?.click())
  const link = host.querySelector<HTMLAnchorElement>('a[data-action="continue-to-console"]')
  if (!link) throw new Error('no way on to sign-up')
  return new URL(link.getAttribute('href') ?? '')
}

describe('/join', () => {
  it.each(['en', 'zh-CN'] as const)('offers the ten trades and "not chosen", by name (%s)', async (locale) => {
    state.locale = locale
    await open()
    const options = [...select().options]
    expect(options.map((o) => o.value).sort()).toEqual(['', ...CODES.map((code) => TRADES[code]?.[0])].sort())
    for (const code of CODES) {
      const [value, en, zh] = TRADES[code] as readonly [string, RegExp, RegExp]
      expect(options.find((o) => o.value === value)?.textContent, code).toMatch(locale === 'en' ? en : zh)
    }
    expect(select().value).toBe('')
  })

  it.each(CODES)('has %s chosen from a link and hands it over to sign-up', async (code) => {
    await open(`industry=${code}`)
    expect(select().value).toBe(TRADES[code]?.[0])
    const to = await handedOver()
    expect([to.origin, to.pathname]).toEqual([ADMIN, '/login'])
    expect(canonical(to.searchParams.get('industry'))).toBe(code)
  })

  it('hands over the trade chosen in the list', async () => {
    await open('industry=lighting')
    await act(async () => {
      select().value = 'textiles'
      select().dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(select().value).toBe('textiles')
    expect((await handedOver()).searchParams.get('industry')).toBe('textiles')
  })

  it.each([
    ['industry=appliances', 'small_appliance'],
    ['template=appliances', 'small_appliance'],
    ['template=lighting', 'lighting'],
  ])('still takes the old link ?%s (guard)', async (query, code) => {
    await open(query)
    expect(select().value).toBe(TRADES[code]?.[0])
    expect(canonical((await handedOver()).searchParams.get('industry'))).toBe(code)
  })

  it.each(['industry=chemicals', 'industry=constructor', 'industry=__proto__', 'template=demo3'])('chooses nothing for ?%s (guard)', async (query) => {
    await open(query)
    expect(select().value).toBe('')
    expect((await handedOver()).searchParams.has('industry')).toBe(false)
  })
})

describe('the links between the pages', () => {
  it.each(CODES)('carry %s all the way', (code) => {
    const join = buildJoinWizardHref({ industry: code as never })
    const { industry } = parseMarketingJoinHandoff(queryOf(join))
    expect(canonical(industry)).toBe(code)
    expect(canonical(new URL(buildSignupHandoffUrl(ADMIN, { industry }) ?? '').searchParams.get('industry'))).toBe(code)
    expect(canonical(new URL(buildSignupHandoffUrl(ADMIN, { industry: code }) ?? '').searchParams.get('industry'))).toBe(code)
  })

  it.each(['chemicals', 'constructor', '__proto__', 'toString'])('never carry %s (guard)', (value) => {
    expect(buildJoinWizardHref({ industry: value as never })).toBe('/join')
    expect(new URL(buildSignupHandoffUrl(ADMIN, { industry: value }) ?? '').searchParams.has('industry')).toBe(false)
    expect(parseMarketingJoinHandoff(`industry=${value}`)).toEqual({})
  })

  it('of the two template pages are what they were (guard)', () => {
    expect([buildTemplateJoinHref('lighting'), buildTemplateJoinHref('appliances')]).toEqual(['/join?template=lighting', '/join?template=appliances'])
  })

  it.each(BUILTIN_DEMOS.map((d) => [d.id, d.industry]))('"use this design" on %s names its trade %s', (id, trade) => {
    const demo = getBuiltinDemo(id)
    if (!demo) throw new Error(id)
    const html = renderToStaticMarkup(h(DemoDetailView, { locale: 'en', adminUrl: ADMIN, skipToContentLabel: 'skip', languageSwitcher: null, demo }))
    const article = /<article>[\s\S]*<\/article>/.exec(html)?.[0] ?? ''
    const links = [...article.matchAll(/href="(\/join[^"]*)"/g)].map((m) => String(m[1]).replaceAll('&amp;', '&'))
    expect(links).toHaveLength(1)
    expect(canonical(parseMarketingJoinHandoff(queryOf(String(links[0]))).industry)).toBe(trade)
  })
})
