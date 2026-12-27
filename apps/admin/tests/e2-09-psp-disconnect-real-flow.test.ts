// E2-09: a merchant disconnects the payment provider. It needs a fresh two-factor code, erases the stored keys and ends
// unpaid provider links at once (0600 psp_connection_disconnected_shape, 0620 psp_connection_disconnect_expire).
// Real sign-in, two-factor, route handlers, migrations and entry roles on PGlite; only the clock and the cookie jar are
// controlled. No provider is contacted. All credentials and addresses below are synthetic.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { computeMerchantTotpCodeAt } from '../../../packages/db-repositories/src/merchant-auth-pg.ts'
import { readPublicQuoteByTokenInDb } from '../../../packages/db-repositories/src/public-quote-read.ts'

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
import { GET as listConnections, PUT as saveConnection } from '@/app/api/merchant/psp/connections/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import { normalizeTotpEnrollment } from '@/app/settings/two-factor/two-factor-model'
import { configureAdminAuthBackend } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const PATH = '/api/merchant/psp/connections'
const ROUTE = '../src/app/api/merchant/psp/connections/[id]/disconnect/route'
const API_SECRET = ['synthetic', 'api', 'value', '7K2M'].join('-')
const HOOK_SECRET = ['synthetic', 'hook', 'value', '9QX4'].join('-')
const NEXT_API_SECRET = ['synthetic', 'next', 'value', '5T8W'].join('-')
const KEYS = { provider: 'AIRWALLEX', publicClientId: 'awx_client_acme_01', apiSecret: API_SECRET, webhookSecret: HOOK_SECRET }
const FIELD_KEY = Buffer.alloc(32, 7).toString('base64')
const buyerToken = (slug: string) => `psp-disconnect-buyer-token-${slug}-0123456789`
const checkout = (slug: string, seq: number) => `https://checkout.psp-test.invalid/${slug}/${seq}`

type Handler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>
type Person = { jar: Map<string, string>; totpKey: string }
type Body = { code?: string; reason?: string; connections?: { id: string; publicClientId: string; apiSecretMask: string }[] }

describe('E2-09 disconnect the payment provider', () => {
  let tdb: TestDb
  let owner: Person
  let admin: Person
  let sales: Person
  let finance: Person
  let outsider: Person
  let acmeId = ''
  let otherId = ''
  const tenants: Record<string, string> = {}
  const nobody: Person = { jar: new Map(), totpKey: '' }

  const post = (path: string, method: string, body: unknown, code?: string, origin = ORIGIN) =>
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { origin, 'content-type': 'application/json', ...(code ? { 'x-step-up-code': code } : {}) },
      body: JSON.stringify(body),
    })
  /** A code is accepted once, so every use moves to the next 30-second window */
  const nextCode = (person: Person) => {
    vi.setSystemTime(Date.now() + 31_000)
    return computeMerchantTotpCodeAt(person.totpKey, Date.now())
  }
  const enroll = async (person: Person) => {
    browser.jar = person.jar
    const started = await enrollTotp(new Request(`${ORIGIN}/api/account/2fa/totp/enroll`, { method: 'POST', headers: { origin: ORIGIN } }))
    person.totpKey = normalizeTotpEnrollment(await started.json())?.manualKey ?? ''
    expect((await confirmTotp(post('/api/account/2fa/totp/confirm', 'POST', { code: nextCode(person) }))).status).toBe(200)
  }
  const signIn = async (email: string, withTwoFactor: boolean): Promise<Person> => {
    const person: Person = { jar: new Map(), totpKey: '' }
    browser.jar = person.jar
    const form = new FormData()
    form.set('email', email)
    const sent = await requestCode({ step: 'email' }, form)
    form.set('code', sent.devCode ?? '')
    await expect(verifyCode(sent, form)).rejects.toThrow('redirect:/')
    if (withTwoFactor) await enroll(person)
    return person
  }

  const save = async (person: Person, body: unknown) => {
    browser.jar = person.jar
    const code = nextCode(person)
    return (await saveConnection(post(PATH, 'PUT', body, code))).status
  }
  const disconnect = async (person: Person, id: string, code?: string, origin?: string) => {
    browser.jar = person.jar
    const { POST } = (await import(/* @vite-ignore */ ROUTE)) as { POST: Handler }
    const res = await POST(post(`${PATH}/${id}/disconnect`, 'POST', {}, code, origin), { params: Promise.resolve({ id }) })
    const text = await res.text()
    return { status: res.status, text, body: JSON.parse(text) as Body, cache: res.headers.get('cache-control') }
  }
  const listed = async (person: Person) => {
    browser.jar = person.jar
    const res = await listConnections()
    expect(res.status).toBe(200)
    return ((await res.json()) as Body).connections ?? []
  }

  const asPlatform = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const connections = (slug: string) =>
    asPlatform<{ id: string; status: string; keys: string | null; hook: string | null; by: string | null; at: string | null; mfa: string | null; whole: string }>(
      `SELECT c.id, c.status, encode(c.credentials_enc, 'hex') AS keys, encode(c.webhook_secret_enc, 'hex') AS hook, u.email AS by,
              c.disconnected_at::text AS at, c.disconnect_mfa_at::text AS mfa, to_jsonb(c)::text AS whole
         FROM psp_connection c LEFT JOIN user_account u ON u.id = c.disconnected_by
        WHERE c.tenant_id = $1::uuid ORDER BY c.created_at, c.id`,
      [tenants[slug]],
    )
  const requests = (slug: string) =>
    asPlatform<{ seq: number; status: string; whole: string }>(
      'SELECT milestone_seq AS seq, status, to_jsonb(r)::text AS whole FROM payment_request r WHERE tenant_id = $1::uuid ORDER BY milestone_seq, created_at',
      [tenants[slug]],
    )
  const statuses = async (slug: string) => (await requests(slug)).map((r) => [Number(r.seq), r.status])
  const audits = () =>
    asPlatform<{ tenant_id: string; actor_type: string; actor: string; action: string; target_type: string; target_id: string; line: string }>(
      `SELECT a.tenant_id, a.actor_type, u.email AS actor, a.action, a.target_type, a.target_id, to_jsonb(a)::text AS line
         FROM audit_log a LEFT JOIN user_account u ON u.id = a.actor_id WHERE a.action = 'psp.connection_disconnected' ORDER BY a.id`,
    )
  /** Everything a refused or repeated call must leave alone */
  const everything = async () => ({
    acme: [await connections('acme'), await requests('acme')],
    other: [await connections('other'), await requests('other')],
    audits: await audits(),
  })
  /** What the buyer's quote page is given: the real buyer entry, row security included */
  const buyerSees = async (slug: string) => {
    const edge = createEntryDb(tdb.appDriver, 'edge')
    const quote = await readPublicQuoteByTokenInDb(edge, { tenantId: tenants[slug] ?? '' }, buyerToken(slug))
    return quote.paymentRequests.map((r) => [r.milestoneSeq, r.status, r.checkoutUrl])
  }
  const expectNoSecret = (text: string) => {
    for (const secret of [API_SECRET, HOOK_SECRET, NEXT_API_SECRET]) {
      const bytes = Buffer.from(secret)
      for (const form of [secret, bytes.toString('hex'), bytes.toString('base64')]) expect(text).not.toContain(form)
    }
  }

  /** A sent quote with a payment plan; the provider can take payments. Built with the roles that own each step. */
  const seedQuote = async (slug: string, email: string, connectionId: string, milestones: number) => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const tenantId = tenants[slug] ?? ''
    const userId = (await asPlatform<{ id: string }>('SELECT id FROM user_account WHERE email = $1', [email]))[0]?.id ?? ''
    await asPlatform(
      "INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status) VALUES ($1::uuid, $2::uuid, 'PAYMENTS', 'ACTIVE') RETURNING id",
      [tenantId, connectionId],
    )
    return db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      const quote = (await tx.query<{ id: string }>("INSERT INTO quote (tenant_id, kind, currency, created_by) VALUES ($1, 'QUOTE', 'USD', $2) RETURNING id", [tenantId, userId]))
        .rows[0]?.id
      await tx.query(
        "INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit_price_minor, price_source) VALUES ($1, $2, 0, 'ITEM', 'Lamp', $3, 1000, 'MANUAL')",
        [tenantId, quote, milestones],
      )
      await tx.query(
        `UPDATE quote SET status = 'SENT', approved_by = $2, valid_until = now() + interval '7 days', public_token_hash = sha256(convert_to($3, 'UTF8')) WHERE id = $1`,
        [quote, userId, buyerToken(slug)],
      )
      await tx.query(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1, $2, '{"schemaVersion":1,"lines":[]}')`, [tenantId, quote])
      const list = Array.from({ length: milestones }, (_, i) => ({ seq: i + 1, kind: 'CUSTOM', label: `Part ${i + 1}`, amount_minor: 1000 }))
      const plan = (
        await tx.query<{ id: string }>(
          "INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones, created_by) VALUES ($1, $2, 'USD', $3, $4::jsonb, $5) RETURNING id",
          [tenantId, quote, milestones * 1000, JSON.stringify(list), userId],
        )
      ).rows[0]?.id
      const add = (seq: number, method: 'PSP' | 'PAYMENT_LINK', linkId: string | null, connection: string | null, tag = '') =>
        tx.query(
          `INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, method, psp_connection_id, provider, payment_link_id, currency,
                                        expires_at, idempotency_key, checkout_url, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'USD', now() + interval '7 days', $9, $10, $11)`,
          [
            tenantId,
            plan,
            quote,
            seq,
            method,
            connection,
            connection ? 'AIRWALLEX' : null,
            linkId,
            `idem-psp-disconnect-${slug}-${seq}${tag}`,
            connection ? checkout(slug, seq) : null,
            userId,
          ],
        )
      for (let seq = 1; seq <= Math.min(milestones, 3); seq += 1) await add(seq, 'PSP', null, connectionId)
      if (milestones > 3) {
        // The merchant's own pasted link (E2-13) does not go through this provider connection
        const link = (
          await tx.query<{ id: string }>("INSERT INTO payment_link (tenant_id, kind, label, url, created_by) VALUES ($1, 'URL', 'Own', $2, $3) RETURNING id", [
            tenantId,
            checkout(slug, 4),
            userId,
          ])
        ).rows[0]?.id
        await add(4, 'PAYMENT_LINK', link ?? null, null)
      }
    })
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    vi.stubEnv('FIELD_ENCRYPTION_KEY', FIELD_KEY)
    // Nothing here may reach a provider
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('outside call')
      }),
    )
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("INSERT INTO payment_link_domain (host, provider_label) VALUES ('checkout.psp-test.invalid', 'Synthetic')")
      for (const slug of ['acme', 'other']) {
        const row = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
        tenants[slug] = row.rows[0]?.id ?? ''
      }
      for (const [slug, email, role] of [
        ['acme', 'owner@acme.test', 'OWNER'],
        ['acme', 'admin@acme.test', 'ADMIN'],
        ['acme', 'sales@acme.test', 'SALES'],
        ['acme', 'finance@acme.test', 'FINANCE'],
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
    admin = await signIn('admin@acme.test', true)
    sales = await signIn('sales@acme.test', true)
    finance = await signIn('finance@acme.test', false)

    expect(await save(owner, KEYS)).toBe(200)
    expect(await save(outsider, { ...KEYS, publicClientId: 'awx_client_other_01' })).toBe(200)
    acmeId = (await connections('acme'))[0]?.id ?? ''
    otherId = (await connections('other'))[0]?.id ?? ''
    await seedQuote('acme', 'owner@acme.test', acmeId, 4)
    await seedQuote('other', 'owner@other.test', otherId, 1)
    // Milestone 2 is paid, milestone 3 is being paid; the provider's own flow (platform role) moves them
    for (const [seq, status] of [
      [2, 'SUCCEEDED'],
      [3, 'PROCESSING'],
    ] as const) {
      await asPlatform('UPDATE payment_request SET status = $3 WHERE tenant_id = $1::uuid AND milestone_seq = $2 RETURNING id', [tenants.acme, seq, status])
    }
  }, 180_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    await tdb?.close()
  })

  it('starts connected, with a payable link in front of the buyer (fixture check)', async () => {
    const [row, ...more] = await connections('acme')
    expect([row?.status, more]).toEqual(['ACTIVE', []])
    expect(row?.keys).toMatch(/^[0-9a-f]{40,}$/)
    expect(row?.hook).toMatch(/^[0-9a-f]{40,}$/)
    expect(await buyerSees('acme')).toEqual([
      [1, 'PENDING', checkout('acme', 1)],
      [2, 'SUCCEEDED', checkout('acme', 2)],
      [3, 'PROCESSING', checkout('acme', 3)],
      [4, 'PENDING', checkout('acme', 4)],
    ])
    expect(await buyerSees('other')).toEqual([[1, 'PENDING', checkout('other', 1)]])
  })

  it('is closed to visitors, to roles without payment-provider permission and to other sites', async () => {
    const before = await everything()
    for (const [person, status, code] of [
      [nobody, 401, 'unauthenticated'],
      [admin, 403, 'forbidden'],
      [sales, 403, 'forbidden'],
    ] as const) {
      const res = await disconnect(person, acmeId, person.totpKey ? nextCode(person) : '123456')
      // No reason: the role is refused, not the code
      expect([res.status, res.body.code, res.body.reason]).toEqual([status, code, undefined])
      expect(res.cache).toBe('private, no-store')
    }
    const foreign = await disconnect(owner, acmeId, nextCode(owner), 'https://elsewhere.test')
    expect([foreign.status, foreign.body.code]).toEqual([403, 'forbidden'])
    expect(await everything()).toEqual(before)
  })

  it('needs a fresh second factor: none, a wrong one, a used one and a member without an authenticator are refused', async () => {
    const before = await everything()
    const missing = await disconnect(owner, acmeId)
    expect([missing.status, missing.body.code, missing.body.reason]).toEqual([403, 'forbidden', 'step_up_required'])
    const good = nextCode(owner)
    const wrong = await disconnect(owner, acmeId, good === '000000' ? '111111' : '000000')
    expect([wrong.status, wrong.body.code, wrong.body.reason]).toEqual([403, 'forbidden', 'step_up_failed'])

    // The code that saved the keys a moment ago does not also disconnect them
    browser.jar = owner.jar
    const used = nextCode(owner)
    const { apiSecret: _a, webhookSecret: _w, ...sameClient } = KEYS
    expect((await saveConnection(post(PATH, 'PUT', sameClient, used))).status).toBe(200)
    const saved = await everything()
    const replayed = await disconnect(owner, acmeId, used)
    expect([replayed.status, replayed.body.code, replayed.body.reason]).toEqual([403, 'forbidden', 'step_up_failed'])
    expect(await everything()).toEqual(saved)

    const bare = await disconnect(finance, acmeId, '123456')
    expect([bare.status, bare.body.code, bare.body.reason]).toEqual([403, 'forbidden', 'two_factor_required'])
    expect(await everything()).toEqual(saved)
    expect(saved.acme[1]).toEqual(before.acme[1])
    expect((await connections('acme'))[0]).toMatchObject({ status: 'ACTIVE', at: null, mfa: null })
  })

  it("answers another workspace's connection exactly like one that does not exist, and changes neither workspace", async () => {
    const before = await everything()
    const foreign = await disconnect(outsider, acmeId, nextCode(outsider))
    const absent = await disconnect(outsider, '00000000-0000-4000-8000-000000000000', nextCode(outsider))
    const malformed = await disconnect(outsider, 'psp-default-connection', nextCode(outsider))
    for (const res of [foreign, absent, malformed]) expect([res.status, res.body.code]).toEqual([404, 'not_found'])
    expect(foreign.body).toEqual(absent.body)
    expect(await everything()).toEqual(before)
  })

  it('erases the keys, ends the unpaid link at once, keeps paid and other money, and records who did it', async () => {
    const before = await everything()
    // Erasing encrypts nothing, so a missing encryption key must not keep a merchant from pulling the plug
    vi.stubEnv('FIELD_ENCRYPTION_KEY', '')
    const code = nextCode(owner)
    const done = await disconnect(owner, acmeId, code).finally(() => vi.stubEnv('FIELD_ENCRYPTION_KEY', FIELD_KEY))
    expect(done.status).toBe(200)
    expect(done.cache).toBe('private, no-store')

    const [row, ...more] = await connections('acme')
    expect(more).toEqual([])
    expect(row).toMatchObject({ id: acmeId, status: 'DISCONNECTED', keys: null, hook: null, by: 'owner@acme.test' })
    expect(row?.at).toBeTruthy()
    expect(row?.mfa).toBeTruthy()
    expect(await listed(owner)).toEqual([])

    // Only the unpaid request of this provider ends; the others keep every column
    expect(await statuses('acme')).toEqual([
      [1, 'EXPIRED'],
      [2, 'SUCCEEDED'],
      [3, 'PROCESSING'],
      [4, 'PENDING'],
    ])
    const [, ...untouched] = await requests('acme')
    expect(untouched).toEqual((before.acme[1] as typeof untouched).slice(1))
    // The buyer who opens the same quote link again is no longer offered the ended payment
    expect(await buyerSees('acme')).toEqual([
      [2, 'SUCCEEDED', checkout('acme', 2)],
      [3, 'PROCESSING', checkout('acme', 3)],
      [4, 'PENDING', checkout('acme', 4)],
    ])

    expect(await connections('other')).toEqual(before.other[0])
    expect(await requests('other')).toEqual(before.other[1])
    expect(await buyerSees('other')).toEqual([[1, 'PENDING', checkout('other', 1)]])
    expect(await listed(outsider)).toHaveLength(1)

    const log = await audits()
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ tenant_id: tenants.acme, actor_type: 'USER', actor: 'owner@acme.test', target_type: 'psp_connection', target_id: acmeId })
    const formerKeys = before.acme[0] as Awaited<ReturnType<typeof connections>>
    for (const text of [done.text, log[0]?.line ?? '', row?.whole ?? '']) {
      expectNoSecret(text)
      expect(text).not.toContain(formerKeys[0]?.keys)
      expect(text).not.toContain(formerKeys[0]?.hook)
    }
    expect(log[0]?.line).not.toContain(code)
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
  })

  it('takes effect once: repeating it, with the same or a new code, changes nothing more', async () => {
    const after = await everything()
    expect(after.audits).toHaveLength(1)
    const code = nextCode(owner)
    for (const again of [await disconnect(owner, acmeId, code), await disconnect(owner, acmeId, code), await disconnect(owner, acmeId, nextCode(owner))]) {
      // Whether a repeat reads as done or as gone is the implementer's choice; a server error is not
      expect([200, 403, 404]).toContain(again.status)
      expect(await everything()).toEqual(after)
    }
  })

  // The provider's notification has no receiver in this code base yet and its signing key is erased here, so only the
  // database side of E3-07 can be shown: a verified late event is stored once and still settles the earlier payment.
  it('still lets a late event settle a payment that was under way, once, and never revives the ended one', async () => {
    const late = (event: string) =>
      asPlatform<{ id: string }>(
        `INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id, amount_minor, currency, occurred_at)
         SELECT tenant_id, psp_connection_id, provider, $2, 'WEBHOOK', 'payment_intent.succeeded', 'PAYMENT_SUCCEEDED', id, amount_minor, currency, now()
           FROM payment_request WHERE tenant_id = $1::uuid AND milestone_seq = 3
         ON CONFLICT DO NOTHING RETURNING id`,
        [tenants.acme, event],
      )
    expect((await connections('acme'))[0]?.status).toBe('DISCONNECTED')
    let stored = 0
    for (let n = 0; n < 10; n += 1) stored += (await late('evt_late_0001')).length
    expect(stored).toBe(1)
    const settle = (seq: number) =>
      asPlatform("UPDATE payment_request SET status = 'SUCCEEDED' WHERE tenant_id = $1::uuid AND milestone_seq = $2 RETURNING id", [tenants.acme, seq])
    expect(await settle(3)).toHaveLength(1)
    await expect(settle(1)).rejects.toThrow(/EXPIRED/)
    expect(await statuses('acme')).toEqual([
      [1, 'EXPIRED'],
      [2, 'SUCCEEDED'],
      [3, 'SUCCEEDED'],
      [4, 'PENDING'],
    ])
  })

  it('connects again as a new connection with new keys, leaving the old one and its ended link as they are', async () => {
    const [old] = await connections('acme')
    expect(old?.status).toBe('DISCONNECTED')
    // The old keys are gone, so the same client ID alone is not enough
    browser.jar = owner.jar
    const bare = await saveConnection(post(PATH, 'PUT', { provider: 'AIRWALLEX', publicClientId: KEYS.publicClientId }, nextCode(owner)))
    expect([bare.status, ((await bare.json()) as Body).code]).toEqual([400, 'invalid_input'])

    expect(await save(owner, { ...KEYS, apiSecret: NEXT_API_SECRET })).toBe(200)
    const now = await connections('acme')
    expect(now).toHaveLength(2)
    expect(now.find((row) => row.id === acmeId)).toEqual(old)
    const fresh = now.find((row) => row.id !== acmeId)
    expect(fresh).toMatchObject({ status: 'ACTIVE', at: null, by: null })
    expect((await listed(owner)).map((c) => [c.id, c.apiSecretMask.slice(-4)])).toEqual([[fresh?.id, '5T8W']])
    expect((await statuses('acme'))[0]).toEqual([1, 'EXPIRED'])

    // A page still open on the old connection must not take the new one down
    const stale = await disconnect(owner, acmeId, nextCode(owner))
    expect([200, 404]).toContain(stale.status)
    expect(await connections('acme')).toEqual(now)
    expect(await audits()).toHaveLength(1)
  })

  it('lets finance disconnect too, with their own second factor and their own name on the record', async () => {
    await enroll(finance)
    const active = (await connections('acme')).find((row) => row.status === 'ACTIVE')
    expect(active).toBeDefined()
    expect((await disconnect(finance, active?.id ?? '', nextCode(finance))).status).toBe(200)
    expect((await connections('acme')).find((row) => row.id === active?.id)).toMatchObject({
      status: 'DISCONNECTED',
      keys: null,
      hook: null,
      by: 'finance@acme.test',
    })
    expect((await audits()).map((row) => [row.actor, row.target_id])).toEqual([
      ['owner@acme.test', acmeId],
      ['finance@acme.test', active?.id],
    ])
  })
})
