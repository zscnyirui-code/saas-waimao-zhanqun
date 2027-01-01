// @vitest-environment happy-dom
// Second thoughts in the setup wizard. Another trade after a draft was made: the design saved for the old trade is
// forgotten, the first design of the new one is chosen, and the new draft carries nothing of the old design but the
// merchant's own words. And a design that cannot be read in the merchant's own colours says that it took them away.
// The browser components talk to the real route handlers on migrated PGlite with the session cookie sign-up issued.
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { DEMO_HEADLINES, getBuiltinDemo } from '@platform/renderer/builtin-demos'
import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { applyOverrides, checkContrast } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { buildPage, flat } from '../../renderer/tests/w2-demos-rules.ts'
import { contentOf, demosOf, LEGAL, onPlatform, type Section } from './w2-industry-kit'

const ctx = vi.hoisted(() => ({ getDb: vi.fn(), jar: new Map<string, string>(), locale: 'en' as 'en' | 'zh-CN' }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/on-page-code', () => ({ mayShowCodeOnPage: async () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (ctx.jar.has(name) ? { name, value: ctx.jar.get(name) } : undefined),
    set: (name: string, value: string) => void ctx.jar.set(name, value),
  }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    throw new Error(`Redirected to ${target}`)
  },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => ctx.locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: ctx.locale, messages: MESSAGES[ctx.locale], namespace }),
}))

import { PUT as saveLook } from '@/app/api/merchant/sites/[siteId]/theme/route'
import { POST as generateDraft } from '@/app/api/onboarding/generate/route'
import { POST as changeTrade } from '@/app/api/onboarding/industry-pack/route'
import { POST as openSession } from '@/app/api/onboarding/session/route'
import { POST as saveWizard } from '@/app/api/onboarding/wizard/route'
import { POST as completeSignup } from '@/app/api/signup/complete/route'
import { POST as signupCode } from '@/app/api/signup/email-code/route'
import { saveSiteLook } from '@/app/editor/site-look'
import OnboardingPage from '@/app/onboarding/page'
import { loadTemplateSnapshot } from '@/server/site-template-switch'

const ROUTES: Record<string, (request: Request) => Promise<Response>> = {
  'POST /api/signup/email-code': signupCode,
  'POST /api/signup/complete': completeSignup,
  'POST /api/onboarding/session': openSession,
  'POST /api/onboarding/generate': generateDraft,
  'POST /api/onboarding/wizard': saveWizard,
  'POST /api/onboarding/industry-pack': changeTrade,
}

describe('second thoughts in the setup wizard', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root | null = null
  let sent: { key: string; body: Record<string, unknown> }[] = []
  const { sql, legalDocs, pagesOf, settingsOf } = onPlatform(() => tdb)

  beforeAll(async () => {
    for (const [key, value] of Object.entries({
      APP_PROFILE: 'local',
      ACCESS_GATE_PASSWORD: '',
      ADMIN_AUTH_BACKEND: 'pg',
      DATABASE_URL: 'postgres://in-process.invalid/trades',
    }))
      vi.stubEnv(key, value)
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await legalDocs()
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })
  beforeEach(() => {
    ctx.jar.clear()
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
    const request = new Request(new URL(path, origin).href, init)
    request.headers.set('origin', origin)
    const key = `${request.method} ${new URL(request.url).pathname}`
    if (init?.body) sent.push({ key, body: JSON.parse(String(init.body)) })
    const site = /^PUT \/api\/merchant\/sites\/([^/]+)\/theme$/.exec(key)?.[1]
    if (site) return saveLook(request, { params: Promise.resolve({ siteId: site }) } as never)
    const handler = ROUTES[key]
    return handler ? handler(request) : Response.json({ code: 'external_unavailable' }, { status: 503 })
  }
  const post = (path: string, body: unknown) => call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  async function signUp(slug: string, industry: string): Promise<string> {
    const email = `owner@${slug}.test`
    const { challengeId, devCode } = await (await post('/api/signup/email-code', { email })).json()
    const res = await post('/api/signup/complete', {
      email,
      challengeId,
      code: devCode,
      workspaceName: slug,
      workspaceSlug: slug,
      locale: 'en',
      acceptedLegalVersions: LEGAL,
      industry,
    })
    expect(res.status, await res.clone().text()).toBe(200)
    sent = []
    return (await res.json()).tenantId
  }

  async function unmount() {
    const old = root
    root = null
    if (old) await act(async () => old.unmount())
    host?.remove()
  }
  const settle = () => act(async () => new Promise((done) => setTimeout(done, 30)))
  /** Like a browser load: nothing in the components survives */
  async function open(step: string) {
    await unmount()
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await show(step)
  }
  /** What the server draws now, into the page as it is: after a change of trade the browser does not load again */
  async function show(step: string) {
    const children = (await OnboardingPage({ searchParams: Promise.resolve({ step }) })) as ReactElement
    await act(async () => root?.render(h(NextIntlClientProvider, { locale: ctx.locale, messages: MESSAGES[ctx.locale], timeZone: 'UTC', children })))
    await settle()
  }
  const press = async (el: HTMLElement | null | undefined) => {
    if (!el) throw new Error('nothing to press')
    await act(async () => el.click())
    await settle()
  }
  const designs = () => [...host.querySelectorAll<HTMLElement>('[data-demo-id]')]
  const shownIds = () => designs().map((el) => el.dataset.demoId)
  const isChosen = (el: HTMLElement) =>
    el.getAttribute('aria-pressed') === 'true' ||
    el.getAttribute('aria-checked') === 'true' ||
    (el as HTMLInputElement).checked === true ||
    el.querySelector<HTMLInputElement>('input[type="radio"]')?.checked === true
  const chosenIds = () =>
    designs()
      .filter(isChosen)
      .map((el) => el.dataset.demoId)
  const choose = async (id: string) => {
    const card = designs().find((el) => el.dataset.demoId === id)
    await press(card?.querySelector<HTMLElement>('input[type="radio"]') ?? card)
  }
  /** On from the style step until a new draft is made, also over one that is there */
  async function goOn() {
    await press(host.querySelector<HTMLElement>('[data-onboarding-action="next"]'))
    const before = drafts().length
    await press(host.querySelector<HTMLElement>('[data-onboarding-action="start-draft"]'))
    const idle = () => host.querySelector<HTMLButtonElement>('[data-onboarding-action="start-draft"]')?.disabled === false
    for (let n = 0; n < 60 && !(idle() && drafts().length > before); n++) await settle()
    expect(host.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
    expect(host.querySelector('[data-onboarding-status="draft-ready"]')).not.toBeNull()
  }
  const drafts = () => sent.filter((r) => r.key.endsWith('/generate'))
  const themeOf = async (tenantId: string) => (await settingsOf(tenantId))?.theme as { id?: string; overrides?: { color?: object } } | undefined
  const savedDesign = async (tenantId: string) =>
    (await sql<{ id: string | null }>("SELECT step_data #>> '{WIZARD,demoId}' AS id FROM onboarding_session WHERE tenant_id = $1", [tenantId]))[0]?.id ?? null
  const move = async (industryCode: string) => (await post('/api/onboarding/industry-pack', { industryCode })).status

  /** The first words of the home page, which the designs keep apart from their pages */
  const openingOf = (demoId: string, locale: 'en' | 'zh-CN') => DEMO_HEADLINES[demoId]?.[locale === 'en' ? 0 : 1] ?? `no headline for ${demoId}`
  /** Every headline and section title of a design, page by page */
  function headlines(demoId: string, locale: 'en' | 'zh-CN'): Set<string> {
    const demo = getBuiltinDemo(demoId)
    if (!demo) throw new Error(`no ${demoId}`)
    return new Set([openingOf(demoId, locale), ...demo.pages.flatMap(({ kind }) => flat(buildPage(demo, kind, locale).content)).flatMap(saysOf)])
  }
  const saysOf = (block: Section) => {
    const { headline, title, text } = block.props as Record<string, unknown>
    return [headline, title, block.type === 'Heading' ? text : undefined].filter((v): v is string => typeof v === 'string' && v.trim() !== '')
  }
  async function expectNothingOf(tenantId: string, old: string, now: string, locale: 'en' | 'zh-CN' = 'en') {
    const gone = [...headlines(old, locale)].filter((words) => !headlines(now, locale).has(words))
    expect(gone).toContain(openingOf(old, locale))
    for (const page of await pagesOf(tenantId)) {
      const says = flat(page.doc.locales[locale]?.content ?? []).flatMap(saysOf)
      expect(
        says.filter((words) => gone.includes(words)),
        `${page.route} ${locale}`,
      ).toEqual([])
    }
    const opening = (content: readonly Section[]) => flat(content).flatMap((b) => (b.type === 'Hero' ? saysOf(b) : []))
    expect(opening(contentOf(await pagesOf(tenantId), '/', locale))).toEqual([openingOf(now, locale)])
  }

  describe('another trade after the draft', () => {
    it.each([
      ['furniture', 'textiles'],
      ['electronics', 'small_appliance'],
      ['machinery', 'packaging'],
      ['textiles', 'lighting'],
    ] as const)('%s to %s: the old design is forgotten, the first of the new trade is chosen, and nothing of the old one stays', async (from, to) => {
      const tenantId = await signUp(`to-${to.replaceAll('_', '-')}`, from)
      await sql("UPDATE site SET locales = ARRAY['en','zh-CN'] WHERE tenant_id = $1", [tenantId])
      const [old, now] = [demosOf(from)[0] as string, demosOf(to)[0] as string]
      await open('theme')
      await goOn()
      expect((await themeOf(tenantId))?.id).toBe(old)
      expect(await savedDesign(tenantId)).toBe(old)
      expect(flat(contentOf(await pagesOf(tenantId), '/')).flatMap(saysOf)).toContain(openingOf(old, 'en'))

      expect(await move(to)).toBe(200)
      expect(await savedDesign(tenantId)).toBeNull()
      await open('theme')
      expect(shownIds()).toEqual(demosOf(to))
      expect(chosenIds()).toEqual([now])
      await goOn()
      expect(drafts().at(-1)?.body.demoId).toBe(now)
      expect((await themeOf(tenantId))?.id).toBe(now)
      for (const locale of ['en', 'zh-CN'] as const) await expectNothingOf(tenantId, old, now, locale)
      await open('theme')
      expect(chosenIds()).toEqual([now])
    })

    it('without loading the page again, and when the second design was the one chosen', async () => {
      const tenantId = await signUp('stays-open', 'furniture')
      const second = demosOf('furniture')[1] as string
      await open('theme')
      await choose(second)
      await goOn()
      await press(host.querySelector<HTMLElement>('footer button'))
      expect(chosenIds()).toEqual([second])
      expect(await move('textiles')).toBe(200)
      await show('theme')
      const now = demosOf('textiles')[0] as string
      expect(chosenIds()).toEqual([now])
      await goOn()
      expect(drafts().at(-1)?.body.demoId).toBe(now)
      await expectNothingOf(tenantId, second, now)
    })

    it('also when the design was only chosen and no draft made yet', async () => {
      const tenantId = await signUp('only-chosen', 'furniture')
      await open('theme')
      await choose(demosOf('furniture')[1] as string)
      expect(await move('packaging')).toBe(200)
      expect(await savedDesign(tenantId)).toBeNull()
      await open('theme')
      expect(chosenIds()).toEqual([demosOf('packaging')[0]])
    })

    it('keeps the words the merchant wrote into the old design', async () => {
      const tenantId = await signUp('own-words', 'furniture')
      const [old, now] = [demosOf('furniture')[0] as string, demosOf('textiles')[0] as string]
      await open('theme')
      await goOn()
      const mine: Record<string, string> = { '/': 'Chairs by Aunt Mei', '/factory': 'Three workshops in Muar' }
      for (const [route, words] of Object.entries(mine)) {
        const page = (await pagesOf(tenantId)).find((p) => p.route === route)
        const said = flat(page?.doc.locales.en?.content ?? []).find((b) => saysOf(b).length > 0)
        if (!page || !said) throw new Error(`nothing to write on ${route}`)
        const props = said.props as Record<string, unknown>
        props[['headline', 'title', 'text'].find((key) => typeof props[key] === 'string') as string] = words
        await sql('UPDATE page SET draft_data = $2::jsonb, draft_version = draft_version + 1 WHERE id = $1', [page.id, JSON.stringify(page.doc)])
      }
      expect(await move('textiles')).toBe(200)
      await open('theme')
      expect(chosenIds()).toEqual([now])
      await goOn()
      const pages = await pagesOf(tenantId)
      for (const [route, words] of Object.entries(mine))
        expect(
          flat(contentOf(pages, route))
            .flatMap(saysOf)
            .filter((w) => w === words),
          route,
        ).toEqual([words])
      // and only those: the rest of the old design is gone
      const gone = [...headlines(old, 'en')].filter((words) => !headlines(now, 'en').has(words))
      expect(
        pages
          .flatMap((p) => flat(p.doc.locales.en?.content ?? []))
          .flatMap(saysOf)
          .filter((w) => gone.includes(w)),
      ).toEqual([])
    })

    it('forgets nothing when the trade stays the same or may not change, nor in another workspace (guard)', async () => {
      const other = await signUp('neighbour', 'furniture')
      await open('theme')
      await choose(demosOf('furniture')[1] as string)
      const tenantId = await signUp('same-trade', 'furniture')
      await open('theme')
      await choose(demosOf('furniture')[1] as string)
      expect(await move('furniture')).toBe(200)
      expect(await savedDesign(tenantId)).toBe(demosOf('furniture')[1])
      await sql("INSERT INTO product (tenant_id, name_zh, slug, status) VALUES ($1, '椅子', 'chair', 'DRAFT')", [tenantId])
      expect(await move('textiles')).toBe(409)
      expect(await savedDesign(tenantId)).toBe(demosOf('furniture')[1])
      await sql('DELETE FROM product WHERE tenant_id = $1', [tenantId])
      expect(await move('textiles')).toBe(200)
      expect(await savedDesign(other)).toBe(demosOf('furniture')[1])
    })
  })

  describe('another trade when the setup was never opened', () => {
    const rowOf = async (tenantId: string) => (await sql('SELECT * FROM onboarding_session WHERE tenant_id = $1', [tenantId]))[0]
    const moves = async (tenantId: string) =>
      (
        await sql<{ to: string }>(
          "SELECT metadata ->> 'to' AS to FROM audit_log WHERE tenant_id = $1 AND action = 'tenant.industry_pack.changed' ORDER BY created_at",
          [tenantId],
        )
      ).map((r) => r.to)
    /** Signs up and takes a design from the Templates panel of the editor, without a step of the setup */
    async function fromTemplates(slug: string, trade: string, demoId: string) {
      const tenantId = await signUp(slug, trade)
      const userId = (await sql<{ id: string }>('SELECT user_id AS id FROM membership WHERE tenant_id = $1', [tenantId]))[0]?.id as string
      const site = await loadTemplateSnapshot(await ctx.getDb(), { tenantId, userId } as never)
      const seen = { siteId: site.siteId, themeId: '', overrides: {}, updatedAt: site.updatedAt }
      expect(await saveSiteLook(seen, { themeId: getBuiltinDemo(demoId)?.themeId ?? demoId, rearrangeBlocks: true })).toMatchObject({ ok: true })
      expect(flat(contentOf(await pagesOf(tenantId), '/')).flatMap(saysOf)).toContain(openingOf(demoId, 'en'))
      expect(await rowOf(tenantId), 'the setup was not opened').toBeUndefined()
      return tenantId
    }
    async function expectFirstOf(tenantId: string, trade: string, old: string) {
      const now = demosOf(trade)[0] as string
      expect(await savedDesign(tenantId)).toBeNull()
      await open('theme')
      expect(shownIds()).toEqual(demosOf(trade))
      expect(chosenIds()).toEqual([now])
      await goOn()
      expect(drafts().at(-1)?.body.demoId).toBe(now)
      expect((await themeOf(tenantId))?.id).toBe(now)
      await expectNothingOf(tenantId, old, now)
    }

    it('furniture to machinery: the first machine design is chosen, and generating untouched makes it', async () => {
      const waiting = await fromTemplates('no-row-neighbour', 'furniture', demosOf('furniture')[0] as string)
      const busy = await signUp('row-neighbour', 'furniture')
      await open('theme')
      await choose(demosOf('furniture')[1] as string)
      const before = await rowOf(busy)
      expect(before).toBeDefined()

      const tenantId = await fromTemplates('from-templates', 'furniture', demosOf('furniture')[0] as string)
      expect(await move('machinery')).toBe(200)
      await expectFirstOf(tenantId, 'machinery', demosOf('furniture')[0] as string)
      // nobody else's progress is touched, nor made
      expect(await rowOf(busy)).toEqual(before)
      expect(await rowOf(waiting)).toBeUndefined()
    })

    it('sent twice and on to a third trade it is the same, with one record of each change', async () => {
      const old = demosOf('furniture')[1] as string
      const tenantId = await fromTemplates('from-templates-again', 'furniture', old)
      for (const trade of ['machinery', 'machinery', 'packaging', 'packaging']) expect(await move(trade)).toBe(200)
      expect(await moves(tenantId)).toEqual(['machinery', 'packaging'])
      expect(await sql('SELECT 1 FROM onboarding_session WHERE tenant_id = $1', [tenantId])).toHaveLength(1)
      await expectFirstOf(tenantId, 'packaging', old)
    })

    it('back to the first trade: its first design is chosen, not the one taken before', async () => {
      const old = demosOf('furniture')[1] as string
      const tenantId = await fromTemplates('from-templates-back', 'furniture', old)
      for (const trade of ['machinery', 'furniture']) expect(await move(trade)).toBe(200)
      await expectFirstOf(tenantId, 'furniture', old)
    })

    it('leaves the setup to be done from its first step', async () => {
      const tenantId = await fromTemplates('from-templates-setup', 'furniture', demosOf('furniture')[0] as string)
      expect(await move('machinery')).toBe(200)
      expect(await rowOf(tenantId)).toMatchObject({ status: 'IN_PROGRESS', current_step: 'INDUSTRY', completed_steps: [] })
      const res = await post('/api/onboarding/wizard', { businessType: 'oem' })
      expect(res.ok, await res.clone().text()).toBe(true)
      expect(await rowOf(tenantId)).toMatchObject({ industry_pack: 'machinery', current_step: 'MARKETS', completed_steps: ['INDUSTRY'] })
    })

    it('a change that is refused makes no progress record (guard)', async () => {
      const tenantId = await fromTemplates('from-templates-fixed', 'furniture', demosOf('furniture')[0] as string)
      await sql("INSERT INTO product (tenant_id, name_zh, slug, status) VALUES ($1, '椅子', 'chair', 'DRAFT')", [tenantId])
      expect(await move('machinery')).toBe(409)
      expect(await rowOf(tenantId)).toBeUndefined()
    })
  })

  describe('the draft of the old trade', () => {
    const SAVED = { en: /site draft is saved/i, 'zh-CN': /网站草稿已保存/ } as const
    /** The fifth step in the list of steps, seen from another step */
    const ticked = () => host.querySelectorAll('[data-slot="stepper-item"]')[4]?.getAttribute('data-state') === 'done'
    function expectDraft(there: boolean, locale: 'en' | 'zh-CN') {
      const said = host.querySelector('[data-onboarding-step="generate"]')?.textContent ?? ''
      expect(said).not.toBe('')
      expect(SAVED[locale].test(said), `said to be saved: ${there}`).toBe(there)
      expect(host.querySelector('[data-onboarding-status="draft-ready"]') !== null).toBe(there)
    }

    it.each(['en', 'zh-CN'] as const)('is not called the saved draft, nor is the step ticked, until there is one of the new trade (%s)', async (locale) => {
      await signUp(`old-draft-${locale.toLowerCase()}`, 'furniture')
      ctx.locale = locale
      await open('theme')
      await goOn()
      await open('generate')
      expectDraft(true, locale)
      await open('theme')
      expect(ticked()).toBe(true)

      expect(await move('machinery')).toBe(200)
      // the page as it is first, then as after a load
      await show('theme')
      expect(ticked()).toBe(false)
      await open('theme')
      expect(ticked()).toBe(false)
      await open('generate')
      expectDraft(false, locale)

      await open('theme')
      await goOn()
      expectDraft(true, locale)
      await open('generate')
      expectDraft(true, locale)
      await open('theme')
      expect(ticked()).toBe(true)
    })
  })

  describe('colours of the merchant that a design cannot be read in', () => {
    const LINE = '[data-onboarding-status="colors-removed"]'
    const lines = () => [...host.querySelectorAll<HTMLElement>(LINE)]
    const saveColours = (tenantId: string, color: object) =>
      sql('UPDATE site SET settings = $2::jsonb WHERE tenant_id = $1', [
        tenantId,
        JSON.stringify({ schemaVersion: 1, defaultLocale: 'en', locales: ['en'], theme: { id: demosOf('furniture')[1], overrides: { color } } }),
      ])
    const problems = (demoId: string, color: object) => checkContrast(applyOverrides(getBuiltinThemeById(demoId)?.tokens as never, { color })).length
    const UNREADABLE = { primary: '#fde68a', onPrimary: '#ffffff' }
    const READABLE = { primary: '#1e3a8a', onPrimary: '#ffffff' }
    const demoId = demosOf('furniture')[0] as string

    it.each([
      ['en', /colou?r/i, /read/i],
      ['zh-CN', /颜色|配色/, /看清|看不清|辨认|读|对比/],
    ] as const)('says in one line that they were taken away, once (%s)', async (locale, what, why) => {
      expect(problems(demoId, UNREADABLE)).toBeGreaterThan(0)
      const tenantId = await signUp(`pale-${locale.toLowerCase()}`, 'furniture')
      await saveColours(tenantId, UNREADABLE)
      ctx.locale = locale
      await open('theme')
      await choose(demoId)
      expect(lines()).toEqual([])
      await goOn()
      expect((await themeOf(tenantId))?.overrides?.color).toBeUndefined()
      expect(lines()).toHaveLength(1)
      const said = lines()[0]?.textContent?.trim() ?? ''
      expect(said).toMatch(what)
      expect(said).toMatch(why)
      expect(said.length).toBeLessThanOrEqual(160)
      expect(said).not.toContain('\n')
      // read out without being looked for
      expect(lines()[0]?.closest('[role="status"], [role="alert"], [aria-live]')).not.toBeNull()

      // nothing is left to take away the second time
      await press(host.querySelector<HTMLElement>('footer button'))
      await goOn()
      expect(drafts()).toHaveLength(2)
      expect(lines()).toEqual([])
    })

    it('says nothing when the colours can be read, and keeps them (guard)', async () => {
      expect(problems(demoId, READABLE)).toBe(0)
      const tenantId = await signUp('navy', 'furniture')
      await saveColours(tenantId, READABLE)
      await open('theme')
      await choose(demoId)
      await goOn()
      expect((await themeOf(tenantId))?.overrides?.color).toEqual(READABLE)
      expect(lines()).toEqual([])
    })

    it('says nothing to a merchant without colours of their own (guard)', async () => {
      await signUp('plain', 'furniture')
      await open('theme')
      await goOn()
      expect(lines()).toEqual([])
    })
  })
})
