// @vitest-environment happy-dom
// What stopped a new merchant in a full zh-CN run: verification typed twice, stale T0 words, photos that vanish.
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

import { PUT as putAsset, POST as startAsset } from '@/app/api/merchant/assets/uploads/route'
import { GET as kybStatus } from '@/app/api/merchant/kyb/status/route'
import { GET as listPsp } from '@/app/api/merchant/psp/connections/route'
import { POST as generateDraft } from '@/app/api/onboarding/generate/route'
import { GET as readMarkets, POST as saveMarkets } from '@/app/api/onboarding/markets/route'
import { POST as openSession } from '@/app/api/onboarding/session/route'
import { POST as addSource, GET as listSources } from '@/app/api/onboarding/sources/route'
import { POST as saveWizard } from '@/app/api/onboarding/wizard/route'
import { POST as completeSignup } from '@/app/api/signup/complete/route'
import { POST as signupCode } from '@/app/api/signup/email-code/route'
import BrandPage from '@/app/content/brand/page'
import wizardZh from '@/app/onboarding/messages/zh-CN.json'
import OnboardingPage from '@/app/onboarding/page'
import planZh from '@/app/onboarding/plan-estimate/messages.zh-CN.json'
import SettingsKybPage from '@/app/settings/kyb/page'
import { KYB_DRAFT_TTL_MS, kybDraftKey, pruneKybDrafts } from '@/app/settings/verification/kyb-draft'
import SettingsVerificationPage from '@/app/settings/verification/page'
import { buildDefaultVerificationContext } from '@/app/settings/verification/verification-model'
import receiptEn from '@/app/site/releases/delivery-receipt-messages.en.json'
import receiptZh from '@/app/site/releases/delivery-receipt-messages.zh-CN.json'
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
  'POST /api/merchant/assets/uploads': startAsset,
  'PUT /api/merchant/assets/uploads': putAsset,
  'GET /api/merchant/psp/connections': () => listPsp(),
  'GET /api/merchant/kyb/status': kybStatus,
}
const LEGAL_VERSION = '2026-12-01'

describe('b39 new merchant: verification, level words, photos', () => {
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

  const approve = async (tenantId: string) => {
    await rows(
      `INSERT INTO kyb_case (tenant_id, status, submitted_at, decided_at, approved_at, registration_country, registration_no, legal_name, legal_representative, registered_address)
       VALUES ($1, 'APPROVED', now(), now(), now(), 'MY', '201801012345', 'Acme Sdn Bhd', 'Tan', '8 Jalan Ampang')`,
      [tenantId],
    )
    await rows("UPDATE tenant SET kyc_verified_at = now(), trust_level = 'T1' WHERE id = $1", [tenantId])
  }
  const owner = (n: number) => host.querySelectorAll<HTMLInputElement>('input[name^="uboFullName"]')[n] as HTMLInputElement
  const type = async (el: HTMLInputElement, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })

  it('has one verification form: reached from the wizard, top-up said first, entries kept, no file kept', async () => {
    ctx.locale = 'zh-CN'
    await signUp()
    expect(wizardZh.l11.tasks.kyb.href).toBe('/settings/verification')

    await open(SettingsKybPage)
    expect(find('[data-section="materials-form"]')).toBeNull()
    expect(get('main#main').querySelector('a[href="/settings/verification"]')).not.toBeNull()

    await open(SettingsVerificationPage)
    const notice = get('[data-kyb-topup-first]')
    expect(notice.textContent).toContain('充值')
    expect(notice.compareDocumentPosition(get('[data-slot="kyb-submission-form"]'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

    expect(get('[data-kyb-draft-note]').textContent).toMatch(/14 天.*当前标签页/)
    await type(get<HTMLInputElement>('input[name="legalName"]'), 'Acme Lighting Sdn Bhd')
    await type(get<HTMLInputElement>('input[name="legalRepresentative"]'), 'Tan Wei Ming')
    await type(owner(0), 'Lim Mei Ling')
    // add two, remove the first added: the remaining ids are not consecutive
    await press('[data-slot="ubo-add-btn"]')
    await press('[data-slot="ubo-add-btn"]')
    await act(async () => host.querySelectorAll<HTMLButtonElement>('[data-slot="ubo-remove-btn"]')[1]?.click())
    const file = get<HTMLInputElement>('input[type="file"]')
    Object.defineProperty(file, 'files', { value: [new File(['%PDF-SECRET'], 'licence.pdf', { type: 'application/pdf' })], configurable: true })
    await act(async () => file.dispatchEvent(new Event('change', { bubbles: true })))

    await open(SettingsVerificationPage)
    expect(get<HTMLInputElement>('input[name="legalName"]').value).toBe('Acme Lighting Sdn Bhd')
    expect(get<HTMLInputElement>('input[name="legalRepresentative"]').value).toBe('Tan Wei Ming')
    await press('[data-slot="ubo-add-btn"]')
    const ids = [...host.querySelectorAll('input[name^="uboFullName"]')].map((el) => el.id)
    expect(ids).toHaveLength(3)
    expect(new Set(ids).size).toBe(3)
    const local = JSON.stringify({ ...localStorage })
    expect(local).toContain('Acme Lighting')
    expect(local).not.toMatch(/Tan Wei Ming|Lim Mei Ling|uboRows/)
    expect(JSON.stringify({ ...sessionStorage })).toContain('Lim Mei Ling')
    const kept = local + JSON.stringify({ ...sessionStorage })
    expect(kept).not.toContain('licence.pdf')
    expect(kept).not.toContain(Buffer.from('%PDF-SECRET').toString('base64'))

    // a closed tab keeps the company fields only
    sessionStorage.clear()
    await open(SettingsVerificationPage)
    expect(get<HTMLInputElement>('input[name="legalName"]').value).toBe('Acme Lighting Sdn Bhd')
    expect(get<HTMLInputElement>('input[name="legalRepresentative"]').value).toBe('')

    // another member of the same workspace, then another workspace, on the same browser: nothing
    const mine = new Map(ctx.jar)
    const [me] = await rows<{ tenant_id: string; user_id: string }>(
      'SELECT m.tenant_id, m.user_id FROM membership m JOIN tenant t ON t.id = m.tenant_id ORDER BY t.created_at DESC LIMIT 1',
    )
    const refs = (userId: string) => buildDefaultVerificationContext({ rawTenantId: me?.tenant_id ?? '', rawUserId: userId })
    expect(localStorage.getItem(kybDraftKey(refs(me?.user_id ?? '').workspaceRef, refs(me?.user_id ?? '').accountRef))).not.toBeNull()
    expect(localStorage.getItem(kybDraftKey(refs('another-member').workspaceRef, refs('another-member').accountRef))).toBeNull()
    ctx.jar.clear()
    await signUp()
    await open(SettingsVerificationPage)
    expect(get<HTMLInputElement>('input[name="legalName"]').value).toBe('')

    // signing out clears what was typed
    ctx.jar.clear()
    for (const [k, v] of mine) ctx.jar.set(k, v)
    await open(SettingsVerificationPage)
    await type(get<HTMLInputElement>('input[name="legalRepresentative"]'), 'Tan Wei Ming')
    await act(async () =>
      get('[data-kyb-signout]')
        .closest('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    )
    expect(Object.keys({ ...localStorage, ...sessionStorage }).filter((k) => k.startsWith('kyb-filing:'))).toEqual([])
  })

  it('drops a kept company draft after 14 days', () => {
    localStorage.setItem(kybDraftKey('WSP-old', 'ACT-old'), JSON.stringify({ savedAt: Date.now() - KYB_DRAFT_TTL_MS, company: { legalName: 'Old' } }))
    localStorage.setItem(kybDraftKey('WSP-new', 'ACT-new'), JSON.stringify({ savedAt: Date.now() - KYB_DRAFT_TTL_MS + 60_000, company: {} }))
    pruneKybDrafts()
    expect(Object.keys(localStorage).filter((k) => k.startsWith('kyb-filing:'))).toEqual([kybDraftKey('WSP-new', 'ACT-new')])
    localStorage.clear()
  })

  it('stops calling a verified workspace unverified', async () => {
    ctx.locale = 'zh-CN'
    const tenantId = await signUp()
    await startSetup()
    await approve(tenantId)
    const psp = (await (await call('/api/merchant/psp/connections')).json()) as { kybTier?: string }
    expect(psp.kybTier).toBe('T1')

    await open(OnboardingPage)
    await goTo('launch')
    expect(get('[data-onboarding-step="launch"]').textContent).not.toMatch(/当前为 T0|当前 T0/)
    for (const words of [receiptZh, receiptEn]) {
      const said = JSON.stringify(words.receipt.tls)
      expect(said).not.toMatch(/内部预览|internal preview/)
      expect(said).toMatch(/T1/)
    }
  })

  it('counts an active bank account as the payment task, and promises no page it does not make', async () => {
    const tenantId = await signUp()
    await startSetup()
    const [owner] = await rows<{ user_id: string }>("SELECT user_id FROM membership WHERE tenant_id = $1 AND role = 'OWNER'", [tenantId])
    // the real cooling-off takes 24 hours; its own triggers are not under test here
    await t.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payout_account DISABLE TRIGGER USER')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO payout_account (tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint, status, created_by, created_mfa_at, cooling_off_until, activated_at)
         VALUES ($1, 'Acme', 'Bank', 'MY', 'USD', '1234', decode(repeat('01', 40), 'hex'), decode(repeat('02', 32), 'hex'), 'ACTIVE', $2, now(), now() + interval '24 hours', now() + interval '25 hours')`,
        [tenantId, owner?.user_id],
      )
    })
    await open(OnboardingPage)
    await goTo('launch')
    expect(get('[data-onboarding-task="payment"]').hasAttribute('data-onboarding-task-done')).toBe(true)

    expect(planZh.summary.themes.architectural.name).toBe(wizardZh.l10.themes.architectural.name.match(/：(.+?)（/)?.[1])
    for (const key of ['certificates', 'faq'] as const) expect(planZh.estimator.pages[key].title).toContain('开通时不生成')
  })

  it('turns the photos taken in the wizard into photo assets', async () => {
    const tenantId = await signUp()
    await startSetup()
    await open(OnboardingPage)
    await goTo('capture')
    const input = get<HTMLInputElement>('[data-onboarding-step="capture"] input[type="file"]')
    const jpeg = new File(
      [Buffer.from('ffd8ffe000104a46494600010100000100010000ffdb004300' + '01'.repeat(64) + 'ffc0000b080001000101011100ffd9', 'hex')],
      'lamp.jpg',
      { type: 'image/jpeg' },
    )
    Object.defineProperty(input, 'files', { value: [jpeg], configurable: true })
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
    await vi.waitFor(
      async () => expect(await rows('SELECT kind, origin FROM asset WHERE tenant_id = $1', [tenantId])).toEqual([{ kind: 'IMAGE', origin: 'UPLOADED' }]),
      {
        timeout: 15_000,
      },
    )
    expect(await rows('SELECT count(*)::int AS n FROM source_file WHERE tenant_id = $1', [tenantId])).toEqual([{ n: 1 }])
  })

  it('does not ask for the contrast of a brand that was never stored', async () => {
    await signUp()
    await open(BrandPage as never)
    await act(async () => new Promise((r) => setTimeout(r, 50)))
    expect(calls.some((c) => c.startsWith('GET /api/'))).toBe(true) // the page did load its data
    expect(calls).not.toContain('GET /api/company/brand/color-contrast')
  })
})
