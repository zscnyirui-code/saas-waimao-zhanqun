// E2-05 / E2-08 on /settings/payments: the owner saves a receiving bank account, turns it on after the cooling period, and
// only the buyer of a quote with an unpaid bank transfer request into it sees the account.
// Real sign-in, two-factor, handlers, migrations and database entries. All bank details below are synthetic.
import { readFileSync } from 'node:fs'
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
import { POST as changeRoute } from '@/app/api/merchant/payout-accounts/[accountId]/route'
import { POST as addRoute, GET as listRoute } from '@/app/api/merchant/payout-accounts/route'
import { GET as listNotifications } from '@/app/api/notifications/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import { normalizeTotpEnrollment } from '@/app/settings/two-factor/two-factor-model'
import { configureAdminAuthBackend } from '@/server/auth'
import { approveAndSendMerchantQuote, createMerchantPaymentRequest, createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import { duplicateMerchantQuote } from '@/server/quote-list'
import { currentSession } from '@/server/session'

const ORIGIN = 'https://admin.neutral-host.test'
const PATH = '/api/merchant/payout-accounts'
const NUMBER = ['SYNTH', '0000', '7788', '9911'].join('')
const ACCOUNT = {
  holderName: 'Acme Lighting Sdn Bhd',
  bankName: 'Example Bank',
  bankCountry: 'my',
  currency: 'USD',
  accountNumber: 'synth 0000 7788-9911',
  swiftBic: 'EXAMMYKL',
  bankAddress: '1 Example Road',
}
type Person = { jar: Map<string, string>; totpKey: string }
type Account = { id: string; status: string; accountLast4: string; canActivate: boolean; replaces: boolean }
type Body = { code?: string; reason?: string; accounts?: Account[] }

describe('payout account for bank transfers', () => {
  let tdb: TestDb
  let owner: Person
  let finance: Person
  let sales: Person
  let outsider: Person
  const nobody: Person = { jar: new Map(), totpKey: '' }

  const post = (path: string, body: unknown, code?: string) =>
    new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', ...(code ? { 'x-step-up-code': code } : {}) },
      body: JSON.stringify(body),
    })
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
      expect((await confirmTotp(post('/api/account/2fa/totp/confirm', { code: nextCode(person) }))).status).toBe(200)
    }
    return person
  }
  const answer = async (res: Response) => {
    const text = await res.text()
    return { status: res.status, text, body: JSON.parse(text) as Body }
  }
  const add = async (person: Person, body: unknown, code?: string) => {
    browser.jar = person.jar
    return answer(await addRoute(post(PATH, body, code)))
  }
  const list = async (person: Person) => {
    browser.jar = person.jar
    return answer(await listRoute())
  }
  const change = async (person: Person, id: string, action: string) => {
    browser.jar = person.jar
    return answer(await changeRoute(post(`${PATH}/${id}`, { action }), { params: Promise.resolve({ accountId: id }) }))
  }
  const stored = <T extends Record<string, unknown>>(sql: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql)).rows
    })
  /** The 24 hours cannot be waited for and the guard trigger forbids moving them, so only the test switches it off */
  const endCoolingPeriod = () =>
    tdb.admin.execInTransaction(`ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
      SET LOCAL ROLE app_platform;
      UPDATE payout_account SET created_at = created_at - interval '25 hours', cooling_off_until = cooling_off_until - interval '25 hours' WHERE status = 'PENDING';
      RESET ROLE;
      ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;`)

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
      await tx.query("INSERT INTO payment_link_domain (host, provider_label) VALUES ('pay.payout-test.invalid', 'Synthetic')")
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
    finance = await signIn('finance@acme.test', false)
    sales = await signIn('sales@acme.test', false)
  }, 180_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await tdb?.close()
  })

  it('is owner only and needs a fresh two-factor code', async () => {
    for (const [person, status] of [
      [nobody, 401],
      [finance, 403],
      [sales, 403],
    ] as const) {
      expect((await list(person)).status).toBe(status)
      expect((await add(person, ACCOUNT, '123456')).status).toBe(status)
    }
    const missing = await add(owner, ACCOUNT)
    expect([missing.status, missing.body.reason]).toEqual([403, 'step_up_required'])
    expect((await add(owner, { ...ACCOUNT, accountNumber: '!!' }, nextCode(owner))).status).toBe(400)
    expect(await stored('SELECT id FROM payout_account')).toEqual([])
  })

  it('stores the account encrypted, keeps it off until the cooling period is over, and hides it from other workspaces', async () => {
    const saved = await add(owner, ACCOUNT, nextCode(owner))
    expect(saved.status).toBe(201)
    expect(saved.body.accounts).toMatchObject([{ status: 'PENDING', accountLast4: '9911', canActivate: false }])
    expect(saved.text).not.toContain(NUMBER)
    const [row] = await stored<{ whole: string; hex: string }>("SELECT to_jsonb(p)::text AS whole, encode(details_enc, 'hex') AS hex FROM payout_account p")
    expect(row?.whole).not.toContain(NUMBER)
    expect(row?.hex).not.toContain(Buffer.from(NUMBER).toString('hex'))

    const id = saved.body.accounts?.[0]?.id as string
    const early = await change(owner, id, 'activate')
    expect([early.status, early.body.reason]).toEqual([412, 'cooling_off'])
    const twice = await add(owner, ACCOUNT, nextCode(owner))
    expect([twice.status, twice.body.reason]).toEqual([409, 'change_pending'])
    expect((await list(outsider)).body.accounts).toEqual([])
    expect((await change(outsider, id, 'cancel')).status).toBe(404)
    expect((await change(finance, id, 'cancel')).status).toBe(403)

    await endCoolingPeriod()
    const on = await change(owner, id, 'activate')
    expect([on.status, on.body.accounts?.[0]?.status]).toEqual([200, 'ACTIVE'])
    expect((await list(owner)).body.accounts).toMatchObject([{ id, status: 'ACTIVE' }])
  })

  /** What each member's bell shows, and the delivery rows behind it, read back from Postgres */
  const notices = () =>
    stored<{ email: string; slug: string; event: string; payload: unknown; whole: string; delivery: string | null; provider: string | null }>(
      `SELECT u.email, t.slug, split_part(split_part(n.dedupe_key, ':', 1), '.', 2) AS event, n.payload, to_jsonb(n)::text AS whole, d.status AS delivery, d.provider
         FROM notification n
         JOIN tenant t ON t.id = n.tenant_id
         JOIN user_account u ON u.id = n.user_id
         LEFT JOIN notification_delivery d ON d.tenant_id = n.tenant_id AND d.notification_id = n.id AND d.channel = 'EMAIL'
        WHERE n.dedupe_key LIKE 'payout_account.%'
        ORDER BY n.created_at, n.dedupe_key, u.email`,
    )

  it('tells every owner and admin when an account is added and turned on, and queues the e-mails', async () => {
    const rows = await notices()
    expect(rows.map((r) => [r.event, r.email, r.slug, r.delivery, r.provider])).toEqual([
      ['added', 'admin@acme.test', 'acme', 'QUEUED', null],
      ['added', 'owner@acme.test', 'acme', 'QUEUED', null],
      ['activated', 'admin@acme.test', 'acme', 'QUEUED', null],
      ['activated', 'owner@acme.test', 'acme', 'QUEUED', null],
    ])
    for (const row of rows) {
      expect(row.payload).toEqual({ kind: 'payout_account', event: row.event, bankName: 'Example Bank', accountLast4: '9911', currency: 'USD' })
      expect(row.whole).not.toContain(NUMBER)
    }
    const bell = async (person: Person) => {
      browser.jar = person.jar
      const res = await listNotifications()
      return ((await res.json()) as { items: { eventType: string; bankAccount?: unknown }[] }).items.filter((item) => item.bankAccount)
    }
    expect(await bell(owner)).toMatchObject([
      { eventType: 'security.alert', bankAccount: { event: 'activated', bankName: 'Example Bank', accountLast4: '9911', currency: 'USD' } },
      { eventType: 'security.alert', bankAccount: { event: 'added', accountLast4: '9911' } },
    ])
    expect(await bell(sales)).toEqual([])
    expect(await bell(finance)).toEqual([])
    expect(await bell(outsider)).toEqual([])
  })

  it('does not store an account whose notice cannot be written', async () => {
    const count = async () => (await stored('SELECT id FROM payout_account')).length
    const before = await count()
    await tdb.admin.execInTransaction(`ALTER TABLE notification ADD CONSTRAINT test_no_notice CHECK (false) NOT VALID;`)
    const refused = await add(owner, { ...ACCOUNT, currency: 'EUR', accountNumber: 'SYNTH1234' }, nextCode(owner))
    await tdb.admin.execInTransaction('ALTER TABLE notification DROP CONSTRAINT test_no_notice;')
    expect(refused.status).toBeGreaterThanOrEqual(400)
    expect(await count()).toBe(before)
  })

  it('shows the account only to the buyer of a quote with an unpaid bank transfer request into it', async () => {
    browser.jar = owner.jar
    const session = await currentSession()
    if (!session) throw new Error('no session')
    const db = createEntryDb(tdb.appDriver, 'admin')
    const edge = createEntryDb(tdb.appDriver, 'edge')
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString()
    const sendQuote = async () => {
      const draft = await createMerchantQuoteDraft(db, session, {
        currency: 'USD',
        lines: [{ description: 'Lamp', quantity: '10', unitPriceMinor: '100' }],
      })
      return approveAndSendMerchantQuote(db, session, draft.id, { validUntil: expiresAt })
    }
    const request = (quoteId: string, method: 'BANK_TRANSFER' | 'PAYMENT_LINK') =>
      createMerchantPaymentRequest(db, session, {
        quoteId,
        method,
        planMilestones: [{ seq: 1, kind: 'DEPOSIT', label: 'All', amountMinor: '1000' }],
        expiresAt,
        idempotencyKey: `idem-payout-${quoteId}`,
        ...(method === 'PAYMENT_LINK' ? { paymentLinkLabel: 'Link', paymentLinkUrl: 'https://pay.payout-test.invalid/x' } : {}),
      })
    const wire = await sendQuote()
    const link = await sendQuote()
    const unrequested = await sendQuote()
    await request(wire.id, 'BANK_TRANSFER')
    await request(link.id, 'PAYMENT_LINK')

    const view = (token: string) => readPublicQuoteByTokenInDb(edge, { tenantId: session.tenantId }, token)
    const readable = (tenantId: string, token: string, quoteId: string = wire.id) =>
      edge.asPublic({ tenantId }, async (tx) => {
        await tx.query("SELECT set_config('app.buyer_token', $1, true)", [token])
        return (await tx.query('SELECT request_id FROM e2_buyer_bank_accounts($1::uuid)', [quoteId])).rows.length
      })

    expect((await view(wire.buyerViewToken)).paymentRequests[0]?.bankAccount).toEqual({
      holderName: 'Acme Lighting Sdn Bhd',
      bankName: 'Example Bank',
      bankCountry: 'MY',
      swiftBic: 'EXAMMYKL',
      currency: 'USD',
      accountNumber: NUMBER,
      bankAddress: '1 Example Road',
    })
    expect(await readable(session.tenantId, wire.buyerViewToken)).toBe(1)
    // The same account is on every one of these quotes; only the one that asks for a bank transfer opens it
    expect((await view(link.buyerViewToken)).paymentRequests[0]?.bankAccount).toBeNull()
    expect(await readable(session.tenantId, link.buyerViewToken, link.id)).toBe(0)
    expect(await readable(session.tenantId, unrequested.buyerViewToken, unrequested.id)).toBe(0)
    // A token opens its own quote only, even when it asks for the quote that has the account
    expect(await readable(session.tenantId, link.buyerViewToken)).toBe(0)
    expect(await readable(session.tenantId, 'not-a-real-buyer-token-000000')).toBe(0)
    const [other] = await stored<{ id: string }>("SELECT id FROM tenant WHERE slug = 'other'")
    expect(await readable(other?.id as string, wire.buyerViewToken)).toBe(0)
    // The account table itself, and the request's link to it, stay closed to the buyer
    for (const sql of ['SELECT id FROM payout_account', 'SELECT payout_account_id FROM payment_request']) {
      await expect(edge.asPublic({ tenantId: session.tenantId }, (tx) => tx.query(sql))).rejects.toThrow(/permission denied/)
    }

    // A replaced account is not paid into any more, even by an earlier request
    const fakeValue = 'x'.repeat(8)
    vi.stubEnv('RESEND_API_KEY', fakeValue)
    const sent: { to: string[]; text: string }[] = []
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body))
      return Response.json({ id: `stub-${sent.length}` })
    })
    const next = await add(owner, { ...ACCOUNT, accountNumber: 'SYNTH9999' }, nextCode(owner))
    vi.unstubAllGlobals()
    vi.stubEnv('RESEND_API_KEY', '')
    expect(sent.map((mail) => mail.to[0]).sort()).toEqual(['admin@acme.test', 'owner@acme.test'])
    for (const mail of sent) {
      expect(mail.text).toContain('9999')
      expect(mail.text).not.toContain('SYNTH9999')
    }
    expect((await notices()).map((r) => r.delivery)).toEqual(['QUEUED', 'QUEUED', 'QUEUED', 'QUEUED', 'SENT', 'SENT'])
    expect(next.body.accounts?.find((a) => a.status === 'PENDING')).toMatchObject({ replaces: true })
    expect(await readable(session.tenantId, wire.buyerViewToken)).toBe(1)
    await endCoolingPeriod()
    await change(owner, next.body.accounts?.find((a) => a.status === 'PENDING')?.id as string, 'activate')
    expect((await view(wire.buyerViewToken)).paymentRequests[0]?.bankAccount).toBeNull()
  })

  it('accepts one multi-currency account number once per currency and turns both on', async () => {
    const saved = await add(owner, { ...ACCOUNT, currency: 'EUR', accountNumber: 'SYNTH9999' }, nextCode(owner))
    expect(saved.status).toBe(201)
    await endCoolingPeriod()
    const id = saved.body.accounts?.find((a) => a.status === 'PENDING')?.id as string
    const on = await change(owner, id, 'activate')
    expect([on.status, on.body.accounts?.filter((a) => a.status === 'ACTIVE').length]).toEqual([200, 2])
  })

  it('sends a copy or a draft that still names a replaced account into the current one', async () => {
    browser.jar = owner.jar
    const session = await currentSession()
    if (!session) throw new Error('no session')
    const db = createEntryDb(tdb.appDriver, 'admin')
    const usd = async (status: string) => (await stored<{ id: string }>(`SELECT id FROM payout_account WHERE currency = 'USD' AND status = '${status}'`))[0]?.id
    const current = await usd('ACTIVE')
    const replaced = await usd('RETIRED')
    const [old] = await stored<{ id: string }>(`SELECT id FROM quote WHERE payout_account_id = '${replaced}' LIMIT 1`)
    const accountOf = async (id: string) =>
      (await stored<{ payout_account_id: string | null }>(`SELECT payout_account_id FROM quote WHERE id = '${id}'`))[0]?.payout_account_id
    const send = (id: string) => approveAndSendMerchantQuote(db, session, id, { validUntil: new Date(Date.now() + 86_400_000).toISOString() })

    const copy = await duplicateMerchantQuote(db, session, old?.id as string)
    expect(await accountOf(copy.id)).toBeNull()
    await send(copy.id)
    expect(await accountOf(copy.id)).toBe(current)

    // A draft saved while the old account was still in use
    const draft = await createMerchantQuoteDraft(db, session, { currency: 'USD', lines: [{ description: 'Lamp', quantity: '1', unitPriceMinor: '100' }] })
    await stored(`UPDATE quote SET payout_account_id = '${replaced}' WHERE id = '${draft.id}'`)
    await send(draft.id)
    expect(await accountOf(draft.id)).toBe(current)
  })

  it('points from the read-only refunds page to the page where the account is changed', () => {
    const page = readFileSync(new URL('../src/app/payments/refund-payout/refund-payout-workbench.tsx', import.meta.url), 'utf8')
    expect(page).toContain('href="/settings/payments#payout-account"')
  })
})
