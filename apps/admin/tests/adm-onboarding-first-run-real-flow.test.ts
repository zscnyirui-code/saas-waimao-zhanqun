// @vitest-environment happy-dom
// ADM-ONBOARDING-FIRST-RUN-REAL: a brand-new workspace made by the real signup API goes through the whole first run.
// The browser components talk to the real route handlers on migrated PGlite with the session cookie signup issued;
// nothing about the workspace (pin, home page, accepted agreements) is seeded by hand.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const ctx = vi.hoisted(() => ({ getDb: vi.fn(), jar: new Map<string, string>(), locale: 'en' as 'en' | 'zh-CN' }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (ctx.jar.has(name) ? { name, value: ctx.jar.get(name) } : undefined),
    set: (name: string, value: string) => void ctx.jar.set(name, value),
  }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    throw Object.assign(new Error(`Redirected to ${target}`), { digest: `NEXT_REDIRECT;replace;${target};307;` })
  },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => ctx.locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: ctx.locale, messages: MESSAGES[ctx.locale], namespace }),
}))

import { GET as listPacks } from '@/app/api/merchant/industry-packs/route'
import { POST as generateDraft } from '@/app/api/onboarding/generate/route'
import { POST as confirmIndustry } from '@/app/api/onboarding/industry/route'
import { GET as readMarkets, POST as saveMarkets } from '@/app/api/onboarding/markets/route'
import { POST as openSession } from '@/app/api/onboarding/session/route'
import { POST as addSource, GET as listSources } from '@/app/api/onboarding/sources/route'
import { POST as completeSignup } from '@/app/api/signup/complete/route'
import { POST as signupCode } from '@/app/api/signup/email-code/route'
import en from '@/app/onboarding/messages/en.json'
import zh from '@/app/onboarding/messages/zh-CN.json'
import OnboardingPage from '@/app/onboarding/page'
import OnboardingPreflightPage from '@/app/onboarding/preflight/page'
import { AppShell } from '@/components/app-shell'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

type Handler = (request: Request) => Promise<Response>
const ROUTES: Record<string, Handler> = {
  'POST /api/signup/email-code': signupCode,
  'POST /api/signup/complete': completeSignup,
  'POST /api/onboarding/session': openSession,
  'GET /api/merchant/industry-packs': listPacks,
  'POST /api/onboarding/industry': confirmIndustry,
  'GET /api/onboarding/markets': readMarkets,
  'POST /api/onboarding/markets': saveMarkets,
  'GET /api/onboarding/sources': () => listSources(),
  'POST /api/onboarding/sources': addSource,
  'POST /api/onboarding/generate': generateDraft,
}
const LEGAL_VERSION = '2026-12-01'
const PDF = '%PDF-1.4 first catalogue'

describe('ADM-ONBOARDING-FIRST-RUN-REAL first run of a new signup', () => {
  const storage = mkdtempSync(join(tmpdir(), 'first-run-'))
  let t: TestDb
  let host: HTMLDivElement
  let root: Root | null = null
  let calls: string[] = []
  let hold: { readonly key: string; readonly until: Promise<void> } | null = null
  let signups = 0

  beforeAll(async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ACCESS_GATE_PASSWORD', '')
    vi.stubEnv('ADMIN_AUTH_BACKEND', 'pg')
    vi.stubEnv('DATABASE_URL', 'postgres://in-process.invalid/first-run')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', storage)
    t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    ctx.getDb.mockImplementation(async () => createEntryDb(t.appDriver, 'admin'))
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO legal_document_version (doc_type, version, effective_at)
         SELECT d, $1, now() - interval '1 day' FROM unnest(ARRAY['TERMS','PRIVACY','AUP','DPA']) d ON CONFLICT DO NOTHING`,
        [LEGAL_VERSION],
      )
    })
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await t?.close()
    rmSync(storage, { recursive: true, force: true })
  }, 30_000)

  beforeEach(() => {
    ctx.jar.clear()
    ctx.locale = 'en'
    calls = []
    hold = null
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => call(input instanceof Request ? input.url : String(input), init)),
    )
  })

  afterEach(async () => {
    await unmount()
    vi.unstubAllGlobals()
  })

  /** One same-origin browser request, answered by the real handler. Endpoints outside the first run answer 503. */
  async function call(path: string, init?: RequestInit): Promise<Response> {
    const origin = new URL(location.href).origin
    const url = new URL(path, origin)
    const request = new Request(url.href, init)
    request.headers.set('origin', origin)
    const key = `${request.method} ${url.pathname}`
    calls.push(key)
    if (hold?.key === key) await hold.until
    const handler = ROUTES[key]
    return handler ? handler(request) : Response.json({ code: 'external_unavailable' }, { status: 503 })
  }
  const post = (path: string, body?: unknown) =>
    call(path, { method: 'POST', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })

  const rows = <T>(sql: string, params: unknown[] = []) =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
    })
  const pins = async (tenantId: string) =>
    (
      await rows<{ tenant: string; version: string; wizard: string | null }>(
        `SELECT t.industry_pack AS tenant, t.industry_pack_version AS version, s.industry_pack AS wizard
           FROM tenant t LEFT JOIN onboarding_session s ON s.tenant_id = t.id WHERE t.id = $1`,
        [tenantId],
      )
    )[0]

  async function signUp(): Promise<string> {
    signups += 1
    ctx.jar.clear()
    const email = `first-run-${signups}@example.test`
    const challenge = (await (await post('/api/signup/email-code', { email })).json()) as {
      challengeId: string
      devCode: string
      legalDocs: { kind: string; version: string }[]
    }
    const res = await post('/api/signup/complete', {
      email,
      challengeId: challenge.challengeId,
      code: challenge.devCode,
      workspaceName: `First Run ${signups}`,
      workspaceSlug: `first-run-${signups}`,
      locale: 'en',
      acceptedLegalVersions: challenge.legalDocs.map(({ kind, version }) => ({ kind, version })),
    })
    expect(res.status).toBe(200)
    const { tenantId } = (await res.json()) as { tenantId: string }
    // the starting point under test: signup itself pins a default pack nobody chose
    expect(await pins(tenantId)).toEqual({ tenant: 'lighting', version: '1.0', wizard: null })
    return tenantId
  }
  async function startSetup(): Promise<string> {
    const res = await post('/api/onboarding/session')
    expect(res.status).toBe(200)
    return ((await res.json()) as { session: { id: string } }).session.id
  }

  async function unmount() {
    if (!root) return
    const old = root
    root = null
    await act(async () => old.unmount())
    host.remove()
  }
  /** Opens a page from scratch, like a browser load or reload: no component state survives. */
  async function open(page: () => Promise<unknown>) {
    await unmount()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const element = (await page()) as ReactElement<Parameters<typeof AppShell>[0]>
    const children = await AppShell(element.props)
    await act(async () => {
      root?.render(h(NextIntlClientProvider, { locale: ctx.locale, messages: MESSAGES[ctx.locale], timeZone: 'UTC', children }))
    })
  }
  const find = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)
  function get<T extends HTMLElement>(selector: string): T {
    const el = find<T>(selector)
    if (!el) throw new Error(`Missing element: ${selector}`)
    return el
  }
  const click = (el: HTMLElement) => act(async () => el.click())
  const press = (selector: string) => click(get(selector))
  /** Waits for the page to reach a state. Never overlaps two act() calls, so a timeout cannot leak into the next test. */
  async function until(check: () => void) {
    const deadline = Date.now() + 8_000
    for (;;) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
      try {
        return check()
      } catch (error) {
        if (Date.now() > deadline) throw error
      }
    }
  }
  async function pressStartSetup() {
    const label = (ctx.locale === 'en' ? en : zh).l09.resume.action
    const button = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
    if (!button) throw new Error(`Missing button: ${label}`)
    await click(button)
  }
  async function goTo(step: string) {
    for (let i = 0; i < 6 && !find(`[data-onboarding-step="${step}"]`); i++) await press('[data-onboarding-action="next"]')
    get(`[data-onboarding-step="${step}"]`)
  }
  async function chooseFile(name: string, content: string, type: string) {
    const input = get<HTMLInputElement>('[data-slot="upload-dropzone"] input[type="file"]')
    Object.defineProperty(input, 'files', { configurable: true, value: [new File([content], name, { type })] })
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
  }
  const fileRow = (name: string) => {
    const row = Array.from(host.querySelectorAll<HTMLElement>('[data-onboarding-file-state]')).find((el) => el.textContent?.includes(name))
    if (!row) throw new Error(`No upload row for ${name}`)
    return row
  }
  const readyTags = () => {
    const label = (ctx.locale === 'en' ? en : zh).l05.doneLabel
    return Array.from(host.querySelectorAll('[data-onboarding-step="generate"] li span')).filter((s) => s.textContent?.trim() === label).length
  }

  it('lets a new signup choose another industry once, then stores its markets and languages', async () => {
    const other = await signUp()
    await startSetup()
    const tenantId = await signUp()
    const sessionId = await startSetup()
    const choice = { sessionId, industryCode: 'furniture', businessType: 'oem' }

    const first = await post('/api/onboarding/industry', choice)
    expect([first.status, await first.json()]).toEqual([200, { changed: true }])
    expect(await pins(tenantId)).toEqual({ tenant: 'furniture', version: '1.0', wizard: 'furniture' })
    const replay = await post('/api/onboarding/industry', choice)
    expect([replay.status, await replay.json()]).toEqual([200, { changed: false }])
    expect(await rows("SELECT 1 FROM onboarding_event WHERE tenant_id = $1 AND event = 'STEP_COMPLETED' AND step = 'INDUSTRY'", [tenantId])).toHaveLength(1)

    const markets = await post('/api/onboarding/markets', { sessionId, targetMarkets: ['DE', 'US'], siteLocales: ['en', 'zh-CN'], defaultLocale: 'en' })
    expect(markets.status).toBe(200)
    expect(await rows('SELECT target_markets, site_locales, current_step FROM onboarding_session WHERE tenant_id = $1', [tenantId])).toEqual([
      { target_markets: ['DE', 'US'], site_locales: ['en', 'zh-CN'], current_step: 'MATERIALS' },
    ])
    expect(await rows('SELECT default_locale, locales FROM site WHERE tenant_id = $1', [tenantId])).toEqual([
      { default_locale: 'en', locales: ['en', 'zh-CN'] },
    ])
    // the neighbour that signed up the same way is still on the untouched default
    expect(await pins(other)).toEqual({ tenant: 'lighting', version: '1.0', wizard: null })
  })

  it('accepts the industry signup had preselected, and then keeps a confirmed choice fixed', async () => {
    const tenantId = await signUp()
    const sessionId = await startSetup()
    const choice = { sessionId, industryCode: 'lighting', businessType: 'brand' }
    const first = await post('/api/onboarding/industry', choice)
    expect([first.status, await first.json()]).toEqual([200, { changed: true }])
    // signup's audit row is still there, but the pin is now the merchant's own choice
    const change = await post('/api/onboarding/industry', { ...choice, industryCode: 'machinery' })
    expect(change.status).toBe(409)
    expect(await change.json()).toMatchObject({ code: 'conflict' })
    expect(await pins(tenantId)).toEqual({ tenant: 'lighting', version: '1.0', wizard: 'lighting' })
  })

  it('saves step 1 from the page and shows the saved progress after a reload', async () => {
    const tenantId = await signUp()
    await open(OnboardingPage)
    await pressStartSetup()
    await until(() => expect(host.textContent).toContain(en.l09.resume.steps.INDUSTRY))
    await press('[data-onboarding-confirm-action="load-packs"]')
    await until(() => get('input[name="onboarding-published-industry"][value="furniture"]'))
    await press('input[name="onboarding-published-industry"][value="furniture"]')
    await press('input[name="onboarding-business-type"][value="hybrid"]')
    await press('[data-onboarding-confirm-action="submit"]')
    await until(() => {
      const alert = find('[data-onboarding-confirm-alert]')
      if (!alert) get('[data-onboarding-confirm-status="saved"]')
    })
    expect(find('[data-onboarding-confirm-alert]')?.textContent ?? null).toBeNull()

    await press('[data-onboarding-market-code="US"]') // default selection is DE and US
    await press('[data-onboarding-markets-action="save"]')
    await until(() => get('[data-onboarding-markets-status="saved"]'))
    expect(await pins(tenantId)).toEqual({ tenant: 'furniture', version: '1.0', wizard: 'furniture' })

    await open(OnboardingPage)
    await pressStartSetup()
    await until(() => expect(host.textContent).toContain(en.l09.resume.steps.MATERIALS))
    await press('[data-onboarding-markets-action="load"]')
    await until(() => get('[data-onboarding-markets-status="loaded"]'))
    expect(get<HTMLInputElement>('[data-onboarding-market-code="DE"]').checked).toBe(true)
    expect(get<HTMLInputElement>('[data-onboarding-market-code="US"]').checked).toBe(false)
  })

  it('uploads a file chosen in step 2 and keeps it among the workspace materials', async () => {
    const tenantId = await signUp()
    await startSetup()
    await open(OnboardingPage)
    await goTo('upload')
    await chooseFile('catalogue.pdf', PDF, 'application/pdf')
    await until(() => expect(fileRow('catalogue.pdf').dataset.onboardingFileState).toBe('stored'))

    const stored = await rows<{ storage_key: string }>('SELECT file_name, storage_key FROM source_file WHERE tenant_id = $1', [tenantId])
    expect(stored).toMatchObject([{ file_name: 'catalogue.pdf' }])
    const path = join(storage, 'objects', String(stored[0]?.storage_key))
    expect(existsSync(path)).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe(PDF)
    const listed = (await (await call('/api/onboarding/sources')).json()) as { sources: { fileName: string; status: string }[] }
    expect(listed.sources).toMatchObject([{ fileName: 'catalogue.pdf', status: 'PENDING' }])
  })

  it('says so when a chosen file could not be stored', async () => {
    const tenantId = await signUp()
    await startSetup()
    await open(OnboardingPage)
    await goTo('upload')
    await chooseFile('setup.exe', 'MZ', 'application/octet-stream')
    await until(() => expect(fileRow('setup.exe').dataset.onboardingFileState).toBe('failed'))
    expect(fileRow('setup.exe').querySelector('[role="alert"]')?.textContent?.trim()).toBeTruthy()
    expect(fileRow('setup.exe').textContent).not.toContain(en.l04.queuePending)
    expect(await rows('SELECT 1 FROM source_file WHERE tenant_id = $1', [tenantId])).toHaveLength(0)
  })

  it('creates the real draft pages in step 5 and only then reports them', async () => {
    const tenantId = await signUp()
    await startSetup()
    await open(OnboardingPage)
    await goTo('theme')
    await press('[data-onboarding-theme="architectural"]')
    await goTo('generate')

    let release = () => {}
    hold = { key: 'POST /api/onboarding/generate', until: new Promise((resolve) => (release = resolve)) }
    await press('[data-onboarding-action="start-draft"]')
    const status = () => get('[data-onboarding-status="draft-ready"]')
    expect(status().getAttribute('role')).toBe('status')
    expect(status().dataset.onboardingDraftState).toBe('saving')
    expect(status().textContent).not.toContain(en.l05.readyStatus)
    expect(readyTags()).toBe(0)

    release()
    await until(() => expect(status().dataset.onboardingDraftState).toBe('stored'))
    expect(calls.filter((c) => c === 'POST /api/onboarding/generate')).toHaveLength(1)
    const pages = await rows<{ route: string }>('SELECT route FROM page WHERE tenant_id = $1 ORDER BY route', [tenantId])
    expect(pages.map((p) => p.route)).toEqual(['/', '/company', '/contact', '/privacy', '/terms'])
    expect(await rows("SELECT settings -> 'theme' ->> 'id' AS theme FROM site WHERE tenant_id = $1", [tenantId])).toEqual([{ theme: 'lighting-architectural' }])
  })

  it.each(['en', 'zh-CN'] as const)('does not call the draft ready when the server refuses it (%s)', async (locale) => {
    const tenantId = await signUp()
    ctx.locale = locale
    await open(OnboardingPage)
    await goTo('generate')
    ctx.jar.clear() // signed out in another tab
    await press('[data-onboarding-action="start-draft"]')
    const status = () => get('[data-onboarding-status="draft-ready"]')
    await until(() => expect(status().dataset.onboardingDraftState).toBe('failed'))
    expect(status().textContent?.trim()).toBeTruthy()
    expect(status().textContent).not.toContain((locale === 'en' ? en : zh).l05.readyStatus)
    if (locale === 'en') expect(status().textContent).not.toMatch(/[\u4e00-\u9fff]/)
    else expect(status().textContent).toMatch(/[\u4e00-\u9fff]/)
    expect(readyTags()).toBe(0)
    expect(await rows('SELECT 1 FROM page WHERE tenant_id = $1', [tenantId])).toHaveLength(1) // signup's starter home page only
  })

  it('keeps industry and markets open after a draft was generated without them', async () => {
    const tenantId = await signUp()
    const sessionId = await startSetup()
    await open(OnboardingPage)
    await goTo('generate')
    await press('[data-onboarding-action="start-draft"]')
    await until(() => expect(get('[data-onboarding-status="draft-ready"]').dataset.onboardingDraftState).toBe('stored'))

    const industry = await post('/api/onboarding/industry', { sessionId, industryCode: 'furniture', businessType: 'oem' })
    expect([industry.status, await industry.json()]).toEqual([200, { changed: true }])
    const markets = await post('/api/onboarding/markets', { sessionId, targetMarkets: ['DE'], siteLocales: ['en'], defaultLocale: 'en' })
    expect(markets.status).toBe(200)
    expect(await pins(tenantId)).toEqual({ tenant: 'furniture', version: '1.0', wizard: 'furniture' })
    expect(await rows('SELECT completed_steps FROM onboarding_session WHERE tenant_id = $1', [tenantId])).toEqual([
      { completed_steps: ['INDUSTRY', 'STYLE', 'PREVIEW', 'MARKETS'] },
    ])
  })

  it('adds the missing language drafts without rewriting existing ones, and restores theme and checklist after a reload', async () => {
    const tenantId = await signUp()
    const sessionId = await startSetup()
    await post('/api/onboarding/industry', { sessionId, industryCode: 'lighting', businessType: 'oem' })
    await post('/api/onboarding/markets', { sessionId, targetMarkets: ['DE'], siteLocales: ['en', 'zh-CN'], defaultLocale: 'en' })
    const home = async () =>
      (
        await rows<{ en: unknown; zh: unknown }>(
          `SELECT draft_data -> 'locales' -> 'en' AS en, draft_data -> 'locales' -> 'zh-CN' AS zh FROM page WHERE tenant_id = $1 AND route = '/'`,
          [tenantId],
        )
      )[0]
    const before = await home()
    expect(before?.zh).toBeNull()

    await open(OnboardingPage)
    await goTo('generate')
    expect(readyTags()).toBe(0) // the signup home page alone is not a generated draft
    await open(OnboardingPage)
    await goTo('theme')
    await press('[data-onboarding-theme="architectural"]')
    await goTo('generate')
    await press('[data-onboarding-action="start-draft"]')
    await until(() => expect(get('[data-onboarding-status="draft-ready"]').dataset.onboardingDraftState).toBe('stored'))
    expect(await rows(`SELECT route FROM page WHERE tenant_id = $1 AND NOT (draft_data -> 'locales' ?& ARRAY['en','zh-CN'])`, [tenantId])).toEqual([])
    expect((await home())?.en).toEqual(before?.en)

    await open(OnboardingPage)
    await goTo('theme')
    expect(get('[data-onboarding-theme="architectural"]').getAttribute('aria-pressed')).toBe('true')
    await goTo('generate')
    expect(readyTags()).toBe(5)
    await press('[data-onboarding-action="start-draft"]')
    await until(() => expect(get('[data-onboarding-status="draft-ready"]').dataset.onboardingDraftState).toBe('stored'))
    expect(await rows("SELECT settings -> 'theme' ->> 'id' AS theme FROM site WHERE tenant_id = $1", [tenantId])).toEqual([{ theme: 'lighting-architectural' }])
  })

  it('does not present unsaved choices as saved', async () => {
    await signUp()
    await open(OnboardingPage)
    expect(host.textContent).toContain(en.l09.unsavedNotice)
    await goTo('capture')
    await press('[data-onboarding-field="evidence-attached"]')
    await press('[data-onboarding-action="confirm-fact"]')
    const status = get('[data-onboarding-status="fact-confirmed"]')
    expect(status.textContent).toContain('not saved')
    expect(status.className).not.toContain('text-ok')
  })

  // Last: publishes a newer agreement version for every workspace.
  it('counts agreements accepted at signup on the publish checklist until a newer version takes effect', async () => {
    await signUp()
    const pillar = () => get('[data-preflight-pillar="legal_agreement"]').dataset.pillarStatus
    await open(OnboardingPreflightPage)
    expect(pillar()).toBe('pass')
    expect(find('[data-qahold-blocker="LEGAL_AGREEMENT_PENDING"]')).toBeNull()

    await rows(
      "INSERT INTO legal_document_version (doc_type, version, effective_at) VALUES ('TERMS', '2026-12-20', now() - interval '1 minute') RETURNING 1 AS ok",
    )
    await open(OnboardingPreflightPage)
    expect(pillar()).toBe('blocked')
    // a cookie from an earlier re-signing does not stand in for the newer version
    ctx.jar.set('admin_legal_reconsent_v', 'TERMS:v2.0,DPA:v2.0,PRIVACY:v2.0')
    await open(OnboardingPreflightPage)
    expect(pillar()).toBe('blocked')
  })
})
