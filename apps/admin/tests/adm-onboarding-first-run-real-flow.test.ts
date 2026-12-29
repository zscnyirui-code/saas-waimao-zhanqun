// @vitest-environment happy-dom
// ADM-ONBOARDING-FIRST-RUN-REAL: a brand-new workspace made by the real signup API goes through the whole first run.
// The browser components talk to the real route handlers on migrated PGlite with the session cookie signup issued;
// nothing about the workspace (pin, home page, accepted agreements) is seeded by hand.
import { mkdtempSync, rmSync } from 'node:fs'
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

import { POST as generateDraft } from '@/app/api/onboarding/generate/route'
import { GET as readMarkets, POST as saveMarkets } from '@/app/api/onboarding/markets/route'
import { POST as openSession } from '@/app/api/onboarding/session/route'
import { POST as addSource, GET as listSources } from '@/app/api/onboarding/sources/route'
import { POST as saveWizard } from '@/app/api/onboarding/wizard/route'
import { POST as completeSignup } from '@/app/api/signup/complete/route'
import { POST as signupCode } from '@/app/api/signup/email-code/route'
import OnboardingPage from '@/app/onboarding/page'
import { AppShell } from '@/components/app-shell'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

type Handler = (request: Request) => Promise<Response>
const ROUTES: Record<string, Handler> = {
  'POST /api/signup/email-code': signupCode,
  'POST /api/signup/complete': completeSignup,
  'POST /api/onboarding/session': openSession,
  'GET /api/onboarding/markets': readMarkets,
  'POST /api/onboarding/markets': saveMarkets,
  'GET /api/onboarding/sources': () => listSources(),
  'POST /api/onboarding/sources': addSource,
  'POST /api/onboarding/generate': generateDraft,
  'POST /api/onboarding/wizard': saveWizard,
}
const LEGAL_VERSION = '2026-12-01'

describe('ADM-ONBOARDING-FIRST-RUN-REAL first run of a new signup', () => {
  const storage = mkdtempSync(join(tmpdir(), 'first-run-'))
  let t: TestDb
  let host: HTMLDivElement
  let root: Root | null = null
  let calls: string[] = []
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
  async function goTo(step: string) {
    for (let i = 0; i < 6 && !find(`[data-onboarding-step="${step}"]`); i++) await press('[data-onboarding-action="next"]')
    get(`[data-onboarding-step="${step}"]`)
  }

  it('still lets a merchant who generated a draft first save the business type and then the markets', async () => {
    const tenantId = await signUp()
    const sessionId = await startSetup()
    expect((await post('/api/onboarding/wizard', { theme: 'architectural' })).status).toBe(200)
    const made = await post('/api/onboarding/generate', { scheme: 'B', theme: 'architectural', builtinThemeId: 'lighting-architectural', locale: 'en' })
    expect(made.status).toBe(201)

    expect((await post('/api/onboarding/wizard', { businessType: 'oem' })).status).toBe(200)
    const markets = await post('/api/onboarding/markets', { sessionId, targetMarkets: ['DE'], siteLocales: ['en'], defaultLocale: 'en' })
    expect(markets.status).toBe(200)
    const [row] = await rows<{ completed_steps: string[] }>('SELECT completed_steps FROM onboarding_session WHERE tenant_id = $1', [tenantId])
    expect(row?.completed_steps).toEqual(['INDUSTRY', 'STYLE', 'PREVIEW', 'MARKETS'])
    // saving it a second time is still refused
    expect((await post('/api/onboarding/wizard', { businessType: 'brand' })).status).toBe(409)
  })

  it('lists the missing minimum materials, and each one only for this workspace until it is supplied', async () => {
    const other = await signUp()
    await rows(
      `INSERT INTO company_profile (tenant_id, contacts) VALUES ($1, '{"email":{"value":"a@example.test","public":true}}') ON CONFLICT (tenant_id) DO UPDATE SET contacts = EXCLUDED.contacts RETURNING 1 AS ok`,
      [other],
    )
    const tenantId = await signUp()
    await open(OnboardingPage)
    await goTo('upload')
    expect(get('[data-onboarding-missing="products"]').textContent).toContain('0 / 3')
    get('[data-onboarding-missing="contact"]')

    await rows(
      `INSERT INTO company_profile (tenant_id, contacts) VALUES ($1, '{"email":{"value":"b@example.test","public":true}}') ON CONFLICT (tenant_id) DO UPDATE SET contacts = EXCLUDED.contacts RETURNING 1 AS ok`,
      [tenantId],
    )
    await open(OnboardingPage)
    await goTo('upload')
    expect(find('[data-onboarding-missing="contact"]')).toBeNull()
    get('[data-onboarding-missing="products"]')
  })

  it('links the launch tasks to their pages and shows one as done only when the records say so', async () => {
    const tenantId = await signUp()
    await open(OnboardingPage)
    await goTo('launch')
    const href = (key: string) => get(`[data-onboarding-task="${key}"] a`).getAttribute('href')
    expect([href('kyb'), href('payment'), href('team')]).toEqual(['/settings/verification', '/settings/payments', '/settings/members'])
    expect(host.querySelectorAll('[data-onboarding-task-done]')).toHaveLength(0)

    await rows(`INSERT INTO product (tenant_id, name_zh, slug) SELECT $1, 'p' || n, 'p' || n FROM generate_series(1, 4) n RETURNING 1 AS ok`, [tenantId])
    await open(OnboardingPage)
    await goTo('launch')
    expect(Array.from(host.querySelectorAll('[data-onboarding-task-done]'), (el) => el.getAttribute('data-onboarding-task'))).toEqual(['products'])
  })

  it('says that saving an old-site address declares ownership', async () => {
    await signUp()
    await open(OnboardingPage)
    await goTo('upload')
    expect(get('#onboarding-source-url-hint').textContent).toContain('you declare that your company owns')
  })
})
