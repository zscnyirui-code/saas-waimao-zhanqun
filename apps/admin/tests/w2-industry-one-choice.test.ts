// @vitest-environment happy-dom
// One website, one look in use. A design saved in the setup wizard is what the style comparison and the cost estimate
// go by: neither shows another style as the chosen one. Making the draft from the comparison is a new choice and takes
// the place of the design. And the wizard offers each theme of a trade once, and names the trades from the shared list.
// The real pages and browser components talk to the real route handlers on migrated PGlite.
import { INDUSTRY_NAMES, SIGNUP_INDUSTRIES } from '@platform/core/industries'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { demosOf, onPlatform, type Shop, TEN } from './w2-industry-kit'

const ctx = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, locale: 'en' as 'en' | 'zh-CN', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn(), refresh: vi.fn() }) }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => ctx.locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: ctx.locale, messages: MESSAGES[ctx.locale], namespace }),
}))

import { GET as facts } from '@/app/api/merchant/facts/route'
import { POST as generateDraft } from '@/app/api/onboarding/generate/route'
import { GET as markets } from '@/app/api/onboarding/markets/route'
import { POST as openSession } from '@/app/api/onboarding/session/route'
import { POST as saveWizard } from '@/app/api/onboarding/wizard/route'
import { GET as releases } from '@/app/api/releases/route'
import OnboardingPage from '@/app/onboarding/page'
import EstimatePage from '@/app/onboarding/plan-estimate/page'
import ComparisonPage from '@/app/onboarding/style-preview/page'

const ROUTES: Record<string, (request: Request) => Promise<Response>> = {
  'GET /api/onboarding/markets': markets,
  'GET /api/merchant/facts': facts,
  'GET /api/releases': releases,
  'POST /api/onboarding/session': openSession,
  'POST /api/onboarding/generate': generateDraft,
  'POST /api/onboarding/wizard': saveWizard,
}
const LOCALES = ['en', 'zh-CN'] as const

describe('the look in use', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root | null = null
  let sent: { key: string; status: number; body: Record<string, unknown> }[] = []
  const { sql, openShop, ensurePacks, addMember, settingsOf } = onPlatform(() => tdb)

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://in-process.invalid/looks')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await ensurePacks()
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })
  beforeEach(() => {
    ctx.locale = 'en'
    sent = []
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => call(String(input), init))
  })
  afterEach(async () => {
    await unmount()
    vi.unstubAllGlobals()
  })

  async function call(path: string, init?: RequestInit): Promise<Response> {
    const origin = new URL(location.href).origin
    const url = new URL(path, origin)
    const request = new Request(url.href, init)
    request.headers.set('origin', origin)
    const key = `${request.method} ${url.pathname}`
    const answer = (await ROUTES[key]?.(request)) ?? Response.json({ code: 'external_unavailable' }, { status: 503 })
    if (init?.body) sent.push({ key, status: answer.status, body: JSON.parse(String(init.body)) })
    return answer
  }
  const post = (path: string, body: unknown) => call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  async function unmount() {
    const old = root
    root = null
    if (old) await act(async () => old.unmount())
    host?.remove()
  }
  const settle = () => act(async () => new Promise((done) => setTimeout(done, 30)))
  /** Like a browser load: nothing in the components survives */
  async function show(children: ReactElement) {
    await unmount()
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root?.render(h(NextIntlClientProvider, { locale: ctx.locale, messages: MESSAGES[ctx.locale], timeZone: 'UTC', children })))
    await settle()
  }
  const wizard = async (step = 'theme') => show((await OnboardingPage({ searchParams: Promise.resolve({ step }) })) as ReactElement)
  const comparison = async (search = {}) => {
    await show((await ComparisonPage({ searchParams: Promise.resolve(search) })) as ReactElement)
    const phase = () => host.querySelector('[data-context-phase]')?.getAttribute('data-context-phase')
    for (let i = 0; i < 60 && phase() === 'loading'; i++) await settle()
    expect(phase()).toBe('ready')
  }
  const estimate = async (search = {}) => show((await EstimatePage({ searchParams: Promise.resolve(search) })) as ReactElement)
  const press = async (selector: string) => {
    const el = host.querySelector<HTMLElement>(selector)
    if (!el) throw new Error(`no ${selector}`)
    await act(async () => el.click())
    await settle()
  }
  const pressed = (attribute: string) =>
    [...host.querySelectorAll(`[${attribute}]`)].filter((el) => el.getAttribute('aria-pressed') === 'true').map((el) => el.getAttribute(attribute))
  const schemes = () => pressed('data-style-scheme-option')
  const estimated = () => pressed('data-theme-choice')
  const styles = () => [...host.querySelectorAll<HTMLElement>('[data-onboarding-theme]')]
  const isChosen = (el: HTMLElement) =>
    el.getAttribute('aria-pressed') === 'true' ||
    el.getAttribute('aria-checked') === 'true' ||
    (el as HTMLInputElement).checked === true ||
    el.querySelector<HTMLInputElement>('input[type="radio"]')?.checked === true
  const designs = () => [...host.querySelectorAll<HTMLElement>('[data-demo-id]')].filter(isChosen).map((el) => el.dataset.demoId)

  const as = (shop: Shop) => {
    ctx.session = { tenantId: shop.tenantId, userId: shop.userId }
  }
  async function shopOf(slug: string, trade: string): Promise<Shop> {
    const shop = await openShop(slug, trade)
    as(shop)
    return shop
  }
  async function save(choice: { demoId: string } | { theme: string }) {
    const res = await post('/api/onboarding/wizard', choice)
    expect(res.ok, await res.clone().text()).toBe(true)
    sent = []
  }
  const savedDesign = async (shop: Shop) =>
    (await sql<{ id: string | null }>("SELECT step_data #>> '{WIZARD,demoId}' AS id FROM onboarding_session WHERE tenant_id = $1", [shop.tenantId]))[0]?.id ??
    null
  const themeOf = async (shop: Shop) => ((await settingsOf(shop.tenantId))?.theme as { id?: string } | undefined)?.id
  /** As the wizard's own button does it */
  const makeDraft = async (demoId: string) => {
    const res = await post('/api/onboarding/generate', {
      scheme: 'A',
      theme: 'technical',
      builtinThemeId: 'lighting-industrial',
      locale: 'en',
      demoId,
    })
    expect(res.status, await res.clone().text()).toBe(201)
    sent = []
  }
  const CHOSEN = { en: /^(selected|current|chosen)/i, 'zh-CN': /^(已选|当前)/ } as const

  describe('with a design saved in the wizard', () => {
    it.each([
      ['lighting', 'en', false],
      ['lighting', 'zh-CN', true],
      ['furniture', 'en', true],
      ['small_appliance', 'zh-CN', false],
    ] as const)('neither the comparison nor the estimate shows a style as chosen (%s, %s, draft made: %s)', async (trade, locale, made) => {
      const shop = await shopOf(`look-${trade.replaceAll('_', '-')}-${made ? 'made' : 'new'}`, trade)
      const demo = demosOf(trade)[1] as string
      await save({ demoId: demo })
      if (made) await makeDraft(demo)
      ctx.locale = locale

      await comparison()
      expect(host.querySelectorAll('[data-style-scheme-option]').length).toBeGreaterThan(0)
      expect(schemes()).toEqual([])
      // nor in words: the small mark on each card
      for (const mark of host.querySelectorAll('[data-style-scheme-option] span'))
        if (!mark.children.length) expect(mark.textContent?.trim()).not.toMatch(CHOSEN[locale])
      // and its way on to the estimate does not choose one either
      const on = new URL(host.querySelector<HTMLAnchorElement>('a[data-style-footer-link="plan-estimate"]')?.getAttribute('href') ?? '', location.href)
      expect(on.pathname).toBe('/onboarding/plan-estimate')
      await estimate(Object.fromEntries(on.searchParams))
      expect(host.querySelectorAll('[data-theme-choice]').length).toBeGreaterThan(0)
      expect(estimated()).toEqual([])
      await estimate()
      expect(estimated()).toEqual([])

      // looking changes nothing
      expect(await savedDesign(shop)).toBe(demo)
      await wizard()
      expect(designs()).toEqual([demo])
      expect(pressed('data-onboarding-theme')).toEqual([])
    })

    it('making the draft from the comparison is a new choice: the design is let go, and every page shows the style in use', async () => {
      const neighbour = await shopOf('look-neighbour', 'lighting')
      const demo = demosOf('lighting')[0] as string
      await save({ demoId: demo })
      const shop = await shopOf('look-changed', 'lighting')
      await save({ demoId: demo })
      await makeDraft(demo)
      expect(await themeOf(shop)).toBe(demo)

      await comparison()
      await press('[data-style-scheme-option="B"]')
      expect(schemes()).toEqual(['B'])
      // trying one on is not choosing it
      expect(await savedDesign(shop)).toBe(demo)
      for (let n = 0; n < 2; n++) {
        await press('[data-style-action="generate-draft"]')
        for (let i = 0; i < 60 && !host.querySelector('[data-generation-receipt]'); i++) await settle()
        expect(host.querySelector('[data-generation-receipt]')).not.toBeNull()
        expect(await savedDesign(shop)).toBeNull()
      }
      expect(await themeOf(shop)).toBe('lighting-architectural')
      for (const made of sent.filter((s) => s.key.endsWith('/generate'))) expect(made).toMatchObject({ status: 201, body: { scheme: 'B' } })

      await wizard()
      expect(designs()).toEqual([])
      expect(pressed('data-onboarding-theme')).toEqual(['architectural'])
      await comparison()
      expect(schemes()).toEqual(['B'])
      await estimate()
      expect(estimated()).toEqual(['architectural'])
      expect(await savedDesign(neighbour)).toBe(demo)
    })

    it('the same in a trade with one theme: the draft is made in it, not in one of another trade', async () => {
      const shop = await shopOf('look-changed-chairs', 'furniture')
      await save({ demoId: demosOf('furniture')[0] as string })
      await comparison()
      await press('[data-style-scheme-option]')
      await press('[data-style-action="generate-draft"]')
      for (let i = 0; i < 60 && !host.querySelector('[data-generation-receipt]'); i++) await settle()
      expect(await themeOf(shop)).toBe('furniture-warm')
      expect(await savedDesign(shop)).toBeNull()
      await wizard()
      expect(designs()).toEqual([])
      expect(pressed('data-onboarding-theme')).toHaveLength(1)
    })

    it('a draft that was refused lets nothing go', async () => {
      const shop = await shopOf('look-refused', 'lighting')
      const demo = demosOf('lighting')[0] as string
      await save({ demoId: demo })
      ctx.session = { tenantId: shop.tenantId, userId: await addMember(shop.tenantId, 'FINANCE') }
      const res = await post('/api/onboarding/generate', { scheme: 'B', theme: 'architectural', builtinThemeId: 'lighting-architectural', locale: 'en' })
      expect(res.status).toBe(403)
      expect(await savedDesign(shop)).toBe(demo)
    })

    it('a style picked on the estimate takes its place, as before (guard)', async () => {
      const shop = await shopOf('look-estimate', 'lighting')
      await save({ demoId: demosOf('lighting')[0] as string })
      await estimate()
      await press('[data-theme-choice="catalog"]')
      expect(estimated()).toEqual(['catalog'])
      expect(await savedDesign(shop)).toBeNull()
      await comparison()
      expect(schemes()).toEqual(['C'])
    })

    it('a style named in the address is still the one opened (guard)', async () => {
      await shopOf('look-address', 'lighting')
      await save({ demoId: demosOf('lighting')[0] as string })
      await comparison({ scheme: 'B' })
      expect(schemes()).toEqual(['B'])
    })
  })

  describe('the themes of a trade in the wizard', () => {
    const THREE = ['lighting', 'small_appliance']
    const ONLY: Record<string, string> = {
      machinery: 'machinery-midnight',
      furniture: 'furniture-warm',
      textiles: 'textiles-ruby',
      auto_parts: 'auto-parts-studio',
      packaging: 'packaging-forest',
      electronics: 'electronics-midnight',
      building_materials: 'building-warm',
      beauty_personal_care: 'beauty-ruby',
    }
    it.each(TEN)('each is offered once (%s), in both languages, and no other trade is told of lamps', async (trade) => {
      await shopOf(`themes-${trade.replaceAll('_', '-')}`, trade)
      const count = THREE.includes(trade) ? 3 : 1
      for (const locale of LOCALES) {
        ctx.locale = locale
        await wizard()
        expect(styles(), locale).toHaveLength(count)
        const words = styles().map((el) => el.textContent ?? '')
        expect(new Set(words).size).toBe(count)
        // what is said around them counts them right
        const step = host.querySelector('[data-onboarding-step="theme"]')
        const headings = [...(step?.querySelectorAll('h2, h3, h4, legend') ?? [])].map((el) => el.textContent ?? '').join(' | ')
        if (count === 1) expect(headings).not.toMatch(/\b(3|three)\b|[3三]\s*套/i)
        if (trade !== 'lighting') for (const text of words) expect(text).not.toMatch(/fixture|luminaire|lighting|lamp|照明|灯/i)
      }
    })

    it.each(['furniture', 'packaging'] as const)('the only one of %s can be chosen, is kept, and is what the draft is made in', async (trade) => {
      const shop = await shopOf(`only-${trade}`, trade)
      await wizard()
      expect(styles()).toHaveLength(1)
      expect(designs()).toEqual([demosOf(trade)[0]])
      await press('[data-onboarding-theme]')
      expect(designs()).toEqual([])
      await wizard()
      expect(pressed('data-onboarding-theme')).toHaveLength(1)
      await press('[data-onboarding-action="next"]')
      await press('[data-onboarding-action="start-draft"]')
      for (let i = 0; i < 60 && !host.querySelector('[data-onboarding-status="draft-ready"]'); i++) await settle()
      expect(sent.filter((s) => s.key.endsWith('/generate'))[0]?.body).not.toHaveProperty('demoId')
      expect(await themeOf(shop)).toBe(ONLY[trade])
      await wizard()
      expect(pressed('data-onboarding-theme')).toHaveLength(1)
    })

    it.each(['technical', 'architectural', 'catalog'])('is shown as chosen also when "%s" was saved for it earlier', async (theme) => {
      await shopOf(`earlier-${theme}`, 'furniture')
      await save({ theme })
      await wizard()
      expect(styles()).toHaveLength(1)
      expect(pressed('data-onboarding-theme')).toHaveLength(1)
      expect(designs()).toEqual([])
    })
  })

  describe('the trades in the wizard', () => {
    const choices = () =>
      [...host.querySelectorAll<HTMLInputElement>('[data-industry-pack-choice] input[type="radio"]')].map((r) => [
        r.value,
        (r.labels?.[0] ?? r.closest('label'))?.textContent?.trim(),
      ])

    it.each(LOCALES)('have the names and the order of the shared list, whatever the database calls them (%s)', async (locale) => {
      await shopOf(`names-${locale.toLowerCase()}`, 'textiles')
      ctx.locale = locale
      const named = SIGNUP_INDUSTRIES.map((code) => [code, INDUSTRY_NAMES[code][locale]])
      await wizard('industry')
      expect(choices()).toEqual(named)
      expect(host.querySelector<HTMLInputElement>('[data-industry-pack-choice] input:checked')?.value).toBe('textiles')
    })

    it('leave out one that is switched off, in the same order', async () => {
      await shopOf('names-without', 'textiles')
      await sql("UPDATE industry_pack SET enabled = false WHERE code = 'machinery'")
      try {
        await wizard('industry')
        expect(choices().map(([code]) => code)).toEqual(SIGNUP_INDUSTRIES.filter((code) => code !== 'machinery'))
      } finally {
        await sql("UPDATE industry_pack SET enabled = true WHERE code = 'machinery'")
      }
    })
  })
})
