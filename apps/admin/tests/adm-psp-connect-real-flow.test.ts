// Page item #106 /settings/payments: a workspace stores its own Airwallex credentials (E2-06, E2-10, R-125).
// Real sign-in, two-factor, handlers, migrations and `admin` database entry; only the clock and the cookie jar are controlled.
// No provider is connected here, so nothing may ever read as tested, connected or live. All credentials below are synthetic.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { computeMerchantTotpCodeAt } from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const browser = vi.hoisted(() => ({ jar: new Map<string, string>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (key: string) => (browser.jar.has(key) ? { value: browser.jar.get(key) } : undefined),
    set: (key: string, value: string) => browser.jar.set(key, value),
    delete: (key: string) => browser.jar.delete(key),
  }),
}))

import { POST as confirmTotp } from '@/app/api/account/2fa/totp/confirm/route'
import { POST as enrollTotp } from '@/app/api/account/2fa/totp/enroll/route'
import { POST as goLiveRoute } from '@/app/api/merchant/psp/connections/[id]/go-live/route'
import { POST as sandboxTestRoute } from '@/app/api/merchant/psp/connections/[id]/sandbox-test/route'
import { GET as listConnections, PUT as saveConnection } from '@/app/api/merchant/psp/connections/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import { normalizePspOnboardingSnapshot, type PspOnboardingSnapshotInput } from '@/app/settings/payments/psp-onboarding-model'
import { normalizeTotpEnrollment } from '@/app/settings/two-factor/two-factor-model'
import { configureAdminAuthBackend } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const PATH = '/api/merchant/psp/connections'
const API_SECRET = ['synthetic', 'api', 'value', '7K2M'].join('-')
const HOOK_SECRET = ['synthetic', 'hook', 'value', '9QX4'].join('-')
const NEXT_API_SECRET = ['synthetic', 'next', 'value', '5T8W'].join('-')
const AIRWALLEX = {
  provider: 'AIRWALLEX',
  publicClientId: 'awx_client_acme_01',
  apiSecret: API_SECRET,
  webhookSecret: HOOK_SECRET,
  returnUrl: 'https://pay.acme.test/checkout/return',
}
type Person = { jar: Map<string, string>; totpKey: string }
type Body = {
  code?: string
  reason?: string
  b007SandboxAvailable?: boolean
  connections?: PspOnboardingSnapshotInput[]
  connection?: PspOnboardingSnapshotInput
}

describe('#106 payment provider connection', () => {
  let tdb: TestDb
  let owner: Person
  let admin: Person
  let finance: Person
  let sales: Person
  let outsider: Person
  const nobody: Person = { jar: new Map(), totpKey: '' }

  const post = (path: string, method: string, body: unknown, code?: string) =>
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { origin: ORIGIN, 'content-type': 'application/json', ...(code ? { 'x-step-up-code': code } : {}) },
      body: JSON.stringify(body),
    })
  /** A code is accepted once, so every use moves to the next 30-second window */
  const nextCode = (person: Person) => {
    vi.setSystemTime(Date.now() + 31_000)
    return computeMerchantTotpCodeAt(person.totpKey, Date.now())
  }
  const signIn = async (email: string, withTwoFactor: boolean): Promise<Person> => {
    const person: Person = { jar: new Map(), totpKey: '' }
    browser.jar = person.jar
    const form = new FormData()
    form.set('email', email)
    const sent = await requestCode({ step: 'email' }, form)
    form.set('code', sent.devCode ?? '')
    await expect(verifyCode(sent, form)).rejects.toThrow('redirect:/')
    if (withTwoFactor) {
      const started = await enrollTotp(new Request(`${ORIGIN}/api/account/2fa/totp/enroll`, { method: 'POST', headers: { origin: ORIGIN } }))
      person.totpKey = normalizeTotpEnrollment(await started.json())?.manualKey ?? ''
      const done = await confirmTotp(post('/api/account/2fa/totp/confirm', 'POST', { code: nextCode(person) }))
      expect(done.status).toBe(200)
    }
    return person
  }

  const save = async (person: Person, body: unknown, code?: string) => {
    browser.jar = person.jar
    const res = await saveConnection(post(PATH, 'PUT', body, code))
    const text = await res.text()
    return { status: res.status, text, body: JSON.parse(text) as Body }
  }
  const act = async (person: Person, handler: typeof goLiveRoute, name: string, id: string, code?: string) => {
    browser.jar = person.jar
    const res = await handler(post(`${PATH}/${id}/${name}`, 'POST', { provider: 'AIRWALLEX', complianceTermsSigned: true }, code), {
      params: Promise.resolve({ id }),
    })
    return { status: res.status, body: (await res.json()) as Body }
  }
  const goLive = (person: Person, id: string, code?: string) => act(person, goLiveRoute, 'go-live', id, code)
  const sandboxTest = (person: Person, id: string) => act(person, sandboxTestRoute, 'sandbox-test', id)
  /** What the page shows after a reload: the same reading of the answer as the workbench */
  const reload = async (person: Person) => {
    browser.jar = person.jar
    const res = await listConnections()
    expect(res.status).toBe(200)
    const text = await res.text()
    const body = JSON.parse(text) as Body & PspOnboardingSnapshotInput
    return { text, connections: body.connections ?? [], shown: normalizePspOnboardingSnapshot(body.connections?.[0] ?? body) }
  }
  /** Reads across workspaces with the platform role: row security hides everything from a bare connection */
  const stored = <T extends Record<string, unknown>>(sql: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql)).rows
    })
  const rows = () =>
    stored<{ id: string; tenant: string; mode: string; status: string; live_at: string | null; keys: string; hook: string; whole: string }>(
      `SELECT c.id, t.slug AS tenant, c.mode, c.status, c.live_at, encode(c.credentials_enc, 'hex') AS keys,
              encode(c.webhook_secret_enc, 'hex') AS hook, to_jsonb(c)::text AS whole
         FROM psp_connection c JOIN tenant t ON t.id = c.tenant_id ORDER BY t.slug`,
    )
  const expectNoSecret = (text: string) => {
    for (const secret of [API_SECRET, HOOK_SECRET, NEXT_API_SECRET]) {
      const bytes = Buffer.from(secret)
      for (const form of [secret, bytes.toString('hex'), bytes.toString('base64'), Buffer.from(bytes.toString('base64')).toString('hex')]) {
        expect(text).not.toContain(form)
      }
    }
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    vi.stubEnv('FIELD_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'))
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other']) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
      }
      for (const [slug, email, role] of [
        ['acme', 'owner@acme.test', 'OWNER'],
        ['acme', 'admin@acme.test', 'ADMIN'],
        ['acme', 'finance@acme.test', 'FINANCE'],
        ['acme', 'sales@acme.test', 'SALES'],
        ['other', 'owner@other.test', 'OWNER'],
      ] as const) {
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
        await tx.query(
          "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2",
          [slug, email, role],
        )
      }
    })
    owner = await signIn('owner@acme.test', true)
    outsider = await signIn('owner@other.test', true)
    admin = await signIn('admin@acme.test', false)
    finance = await signIn('finance@acme.test', false)
    sales = await signIn('sales@acme.test', true)
  }, 120_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await tdb?.close()
  })

  it('starts with no connection and says the provider sandbox is not available', async () => {
    for (const person of [owner, finance]) {
      const { connections, shown } = await reload(person)
      expect(connections).toEqual([])
      expect(shown).toMatchObject({ backendConnected: true, b007SandboxAvailable: false, environment: 'DRAFT', apiSecretMask: null, liveActivatedAtIso: null })
    }
  })

  it('is closed to visitors and to roles without payment-provider permission', async () => {
    for (const [person, status, code] of [
      [nobody, 401, 'unauthenticated'],
      [sales, 403, 'forbidden'],
      [admin, 403, 'forbidden'],
    ] as const) {
      browser.jar = person.jar
      const read = await listConnections()
      expect([read.status, ((await read.json()) as Body).code]).toEqual([status, code])
      const written = await save(person, AIRWALLEX, person.totpKey ? nextCode(person) : '123456')
      expect([written.status, written.body.code]).toEqual([status, code])
    }
    expect(await rows()).toEqual([])
  })

  it('stores credentials only after a fresh two-factor code', async () => {
    const missing = await save(owner, AIRWALLEX)
    expect([missing.status, missing.body.code, missing.body.reason]).toEqual([403, 'forbidden', 'step_up_required'])
    const code = nextCode(owner)
    const wrong = await save(owner, AIRWALLEX, code === '000000' ? '111111' : '000000')
    expect([wrong.status, wrong.body.code]).toEqual([403, 'forbidden'])
    expect(await rows()).toEqual([])
  })

  it('refuses incomplete or unsafe input and stores nothing', async () => {
    for (const change of [
      { provider: 'UNKNOWN' },
      { publicClientId: '  ' },
      { apiSecret: undefined },
      { webhookSecret: undefined },
      { returnUrl: 'http://pay.acme.test/checkout/return' },
    ]) {
      const res = await save(owner, { ...AIRWALLEX, ...change }, nextCode(owner))
      expect([res.status, res.body.code], JSON.stringify(Object.keys(change))).toEqual([400, 'invalid_input'])
    }
    expect(await rows()).toEqual([])
  })

  it('says plainly that channels the platform cannot connect yet are not available', async () => {
    const wire = {
      beneficiaryBankName: 'Example Bank',
      accountHolder: 'Acme Lighting',
      swiftBic: 'EXAMMYKL',
      currency: 'USD',
      wireAccount: 'SYNTHETIC00001234',
      returnUrl: AIRWALLEX.returnUrl,
    }
    for (const body of [
      { ...AIRWALLEX, provider: 'STRIPE' },
      { ...AIRWALLEX, provider: 'PAYPAL' },
      { ...wire, provider: 'OFFLINE_WIRE' },
    ]) {
      const res = await save(owner, body, nextCode(owner))
      expect([res.status, res.body.code, res.body.reason], body.provider).toEqual([412, 'precondition_failed', 'provider_not_available'])
    }
    expect(await rows()).toEqual([])
    expect(await stored('SELECT id FROM payout_account')).toEqual([])
  })

  it('keeps the saved connection after a reload, masked, encrypted and not presented as connected', async () => {
    const saved = await save(owner, AIRWALLEX, nextCode(owner))
    expect(saved.status).toBe(200)

    const after = await reload(owner)
    expect(after.connections).toHaveLength(1)
    expect(after.shown).toMatchObject({
      provider: 'AIRWALLEX',
      publicClientId: 'awx_client_acme_01',
      environment: 'DRAFT',
      b007SandboxAvailable: false,
      liveActivatedAtIso: null,
      sandboxDiagnostics: { state: 'B007_PENDING_PLATFORM', verifiedWebhooks: [] },
    })
    expect(after.shown.apiSecretMask).toMatch(/7K2M$/)
    expect(after.shown.webhookSecretMask).toBeTruthy()
    // The save answer must not claim to keep anything a reload would lose
    expect(saved.body.connection).toEqual(after.connections[0])

    const [row, ...others] = await rows()
    expect(others).toEqual([])
    expect(row).toMatchObject({ tenant: 'acme', mode: 'TEST', status: 'ACTIVE', live_at: null })
    const audit = await stored<{ line: string }>('SELECT to_jsonb(a)::text AS line FROM audit_log a')
    for (const text of [saved.text, after.text, row?.whole ?? '', ...audit.map((r) => r.line)]) expectNoSecret(text)
    // Only the provider can report an ability to take payments
    expect(await stored('SELECT id FROM psp_capability')).toEqual([])
  })

  it('updates the same connection: with the same client ID blank secrets are kept and a new secret replaces the old one', async () => {
    const [before] = await rows()
    const { apiSecret: _a, webhookSecret: _w, ...withoutSecrets } = AIRWALLEX
    expect((await save(owner, withoutSecrets, nextCode(owner))).status).toBe(200)
    expect((await reload(owner)).shown).toMatchObject({ publicClientId: 'awx_client_acme_01', apiSecretMask: expect.stringMatching(/7K2M$/) })
    expect((await rows()).map((r) => [r.id, r.keys, r.hook])).toEqual([[before?.id, before?.keys, before?.hook]])

    const rotation = { ...withoutSecrets, apiSecret: NEXT_API_SECRET }
    for (let attempt = 0; attempt < 2; attempt += 1) expect((await save(owner, rotation, nextCode(owner))).status).toBe(200)
    const now = await rows()
    expect(now.map((r) => [r.id, r.hook])).toEqual([[before?.id, before?.hook]])
    expect(now[0]?.keys).not.toBe(before?.keys)
    expectNoSecret(now[0]?.whole ?? '')
    expect((await reload(owner)).shown.apiSecretMask).toMatch(/5T8W$/)
  })

  it('never pairs a different client ID with stored secrets: both secrets must come with it', async () => {
    const { apiSecret: _a, webhookSecret: _w, ...withoutSecrets } = AIRWALLEX
    const auditIds = () => stored<{ id: string }>('SELECT id FROM audit_log ORDER BY id')
    const expectRefused = async (body: unknown) => {
      const [before, audited] = [await rows(), await auditIds()]
      expect(before).toHaveLength(1)
      const res = await save(owner, body, nextCode(owner))
      expect([res.status, res.body.code]).toEqual([400, 'invalid_input'])
      expect(await rows()).toEqual(before)
      expect(await auditIds()).toEqual(audited)
    }
    const switched = { ...withoutSecrets, publicClientId: 'awx_client_acme_02' }
    await expectRefused(switched)
    await expectRefused({ ...switched, apiSecret: API_SECRET })
    await expectRefused({ ...switched, webhookSecret: HOOK_SECRET })

    const [old] = await rows()
    expect((await save(owner, { ...switched, apiSecret: API_SECRET, webhookSecret: HOOK_SECRET }, nextCode(owner))).status).toBe(200)
    const [now, ...others] = await rows()
    expect([now?.id, others]).toEqual([old?.id, []])
    expect(now?.keys).not.toBe(old?.keys)
    expect(now?.hook).not.toBe(old?.hook)
    expect((await reload(owner)).shown).toMatchObject({ publicClientId: 'awx_client_acme_02', apiSecretMask: expect.stringMatching(/7K2M$/) })

    // A page opened before the change still holds the old client ID and sends only a new webhook secret
    await expectRefused({ ...withoutSecrets, webhookSecret: HOOK_SECRET })
  })

  it('refuses the sandbox test and go-live while no provider has confirmed the connection', async () => {
    const before = await rows()
    const id = before[0]?.id ?? ''
    const tested = await sandboxTest(owner, id)
    expect([tested.status, tested.body.code, tested.body.reason]).toEqual([503, 'external_unavailable', 'provider_not_connected'])
    expect(tested.body.b007SandboxAvailable).toBe(false)
    const live = await goLive(owner, id, nextCode(owner))
    expect([live.status, live.body.code, live.body.reason]).toEqual([412, 'precondition_failed', 'provider_not_connected'])

    for (const refused of [await sandboxTest(sales, id), await goLive(sales, id, nextCode(sales))]) {
      expect([refused.status, refused.body.code, refused.body.reason]).toEqual([403, 'forbidden', undefined])
    }
    for (const refused of [await sandboxTest(nobody, id), await goLive(nobody, id, '123456')]) expect(refused.status).toBe(401)
    expect(await rows()).toEqual(before)
    expect((await reload(owner)).shown).toMatchObject({ environment: 'DRAFT', liveActivatedAtIso: null })
    expect(await stored('SELECT id FROM psp_capability')).toEqual([])
  })

  it('another workspace sees nothing of it, cannot act on it, and saves only its own', async () => {
    const [acme] = await rows()
    const id = acme?.id ?? ''
    expect(id).not.toBe('')
    expect((await reload(outsider)).connections).toEqual([])
    for (const refused of [await sandboxTest(outsider, id), await goLive(outsider, id, nextCode(outsider))]) {
      expect([refused.status, refused.body.code]).toEqual([404, 'not_found'])
    }
    expect((await save(outsider, { ...AIRWALLEX, id, publicClientId: 'awx_client_other_01' }, nextCode(outsider))).status).toBe(200)

    const now = await rows()
    expect(now.map((r) => r.tenant)).toEqual(['acme', 'other'])
    expect(now[0]).toEqual(acme)
    expect((await reload(outsider)).shown.publicClientId).toBe('awx_client_other_01')
    expect((await reload(owner)).shown.publicClientId).toBe('awx_client_acme_02')
  })
})
