// @vitest-environment happy-dom
// From sign-up to a website in the merchant's own trade: the style step of the setup wizard opens with the two designs of
// the trade, the first chosen, and going on builds the draft in it. The browser components talk to the real route
// handlers on migrated PGlite with the session cookie sign-up issued.
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { DEMO_ROUTES } from '../../renderer/tests/w2-demos-rules.ts'
import { demosOf, LEGAL, onPlatform } from './w2-industry-kit'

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

import { POST as generateDraft } from '@/app/api/onboarding/generate/route'
import { POST as openSession } from '@/app/api/onboarding/session/route'
import { POST as saveWizard } from '@/app/api/onboarding/wizard/route'
import { POST as completeSignup } from '@/app/api/signup/complete/route'
import { POST as signupCode } from '@/app/api/signup/email-code/route'
import OnboardingPage from '@/app/onboarding/page'
import { resolveStyleSchemeProfiles } from '@/app/onboarding/style-preview/style-preview-model'

const ROUTES: Record<string, (request: Request) => Promise<Response>> = {
  'POST /api/signup/email-code': signupCode,
  'POST /api/signup/complete': completeSignup,
  'POST /api/onboarding/session': openSession,
  'POST /api/onboarding/generate': generateDraft,
  'POST /api/onboarding/wizard': saveWizard,
}

describe('the style step of a shop that has just signed up', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root | null = null
  let sent: { key: string; body: Record<string, unknown> }[] = []
  let broken = false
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
    broken = false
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
    if (broken && key.endsWith('/generate')) return Response.json({ code: 'internal' }, { status: 500 })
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
  /** On from the style step until the draft is made */
  async function goOn() {
    await press(host.querySelector<HTMLElement>('[data-onboarding-action="next"]'))
    const ready = () => host.querySelector('[data-onboarding-status="draft-ready"]')
    if (!ready()) await press(host.querySelector<HTMLElement>('[data-onboarding-action="start-draft"]'))
    for (let n = 0; n < 40 && !ready() && !host.querySelector('[role="alert"]'); n++) await settle()
  }
  const themeOf = async (tenantId: string) => ((await settingsOf(tenantId))?.theme as { id?: string } | undefined)?.id
  const demoRoutes = Object.values(DEMO_ROUTES)

  it.each([
    ['furniture', 'en'],
    ['electronics', 'zh-CN'],
    ['small_appliance', 'en'],
  ] as const)('%s: opens with the two designs of the trade before the three styles, the first chosen, and going on builds it (%s)', async (trade, locale) => {
    const tenantId = await signUp(`go-${trade.replaceAll('_', '-')}`, trade)
    // signing up itself applies no design
    expect((await pagesOf(tenantId)).map((p) => p.route)).toEqual(['/'])
    ctx.locale = locale
    await open('theme')
    expect(shownIds()).toEqual(demosOf(trade))
    const styles = [...host.querySelectorAll<HTMLElement>('[data-onboarding-theme]')]
    expect(styles).toHaveLength(3)
    for (const design of designs())
      for (const style of styles) expect(design.compareDocumentPosition(style) & Node.DOCUMENT_POSITION_FOLLOWING, 'designs come first').toBeTruthy()
    // a picture of each, drawn or as its colours
    for (const design of designs()) {
      const box = design.matches('input') ? design.closest('label') : design
      expect(box?.querySelector('[data-look-thumbnail], [data-theme-color]'), design.dataset.demoId).not.toBeNull()
    }
    expect(chosenIds()).toEqual([demosOf(trade)[0]])

    await goOn()
    expect(host.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
    expect(sent.filter((r) => r.key.endsWith('/generate')).map((r) => r.body.demoId)).toEqual([demosOf(trade)[0]])
    expect(await themeOf(tenantId)).toBe(demosOf(trade)[0])
    expect((await pagesOf(tenantId)).map((p) => p.route)).toEqual(expect.arrayContaining([...demoRoutes, '/company', '/privacy', '/terms']))

    await open('theme')
    expect(chosenIds()).toEqual([demosOf(trade)[0]])
  })

  it('keeps the other design when it is chosen, also over a reload before and after the draft', async () => {
    const tenantId = await signUp('second-design', 'furniture')
    const [, second] = demosOf('furniture') as [string, string]
    await open('theme')
    await choose(second)
    expect(chosenIds()).toEqual([second])
    await open('theme')
    expect(chosenIds()).toEqual([second])
    await goOn()
    expect(await themeOf(tenantId)).toBe(second)
    await open('theme')
    expect(chosenIds()).toEqual([second])
  })

  it('makes the draft in a plain style when one of the three is chosen instead', async () => {
    const tenantId = await signUp('plain-style', 'furniture')
    await open('theme')
    expect(chosenIds()).toHaveLength(1)
    await press(host.querySelector<HTMLElement>('[data-onboarding-theme="catalog"]'))
    expect(chosenIds()).toEqual([])
    await open('theme')
    expect(chosenIds()).toEqual([])
    await goOn()
    expect(sent.filter((r) => r.key.endsWith('/generate'))[0]?.body ?? {}).not.toHaveProperty('demoId')
    expect(await themeOf(tenantId)).toBe(resolveStyleSchemeProfiles('furniture')[2].builtinThemeId)
    expect((await pagesOf(tenantId)).map((p) => p.route)).not.toContain('/oem')
  })

  it('chooses no design for a shop that has saved a style, and shows both', async () => {
    const tenantId = await signUp('styled', 'small_appliance')
    await sql(
      `UPDATE site SET settings = '{"schemaVersion":1,"defaultLocale":"en","locales":["en"],"theme":{"id":"appliance-minimal"}}' WHERE tenant_id = $1`,
      [tenantId],
    )
    await open('theme')
    expect(shownIds()).toEqual(demosOf('small_appliance'))
    expect(chosenIds()).toEqual([])
  })

  it('says it when the draft fails, and the same button finishes it', async () => {
    const tenantId = await signUp('try-again', 'furniture')
    await open('theme')
    expect(chosenIds()).toEqual([demosOf('furniture')[0]])
    broken = true
    await goOn()
    expect(host.querySelector('[role="alert"]')?.textContent?.trim()).toBeTruthy()
    expect(host.querySelector('[data-onboarding-status="draft-ready"]')).toBeNull()
    broken = false
    await press(host.querySelector<HTMLElement>('[data-onboarding-action="start-draft"]'))
    for (let n = 0; n < 40 && !host.querySelector('[data-onboarding-status="draft-ready"]'); n++) await settle()
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(await themeOf(tenantId)).toBe(demosOf('furniture')[0])
  })
})
