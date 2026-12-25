// E4-03, bank transfer part, and #33 export receipts: the merchant records that it returned money itself (the platform moves none),
// bounded by what it received, after two-factor confirmation; the record and the generated exports survive a reload.
// Real sign-in, two-factor setup, handlers, migrations and `admin` database entry; only the clock and the cookie jar are controlled.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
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
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as confirmTwoFactor } from '@/app/api/account/2fa/totp/confirm/route'
import { POST as enrollTwoFactor } from '@/app/api/account/2fa/totp/enroll/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import { normalizeTotpEnrollment } from '@/app/settings/two-factor/two-factor-model'
import { configureAdminAuthBackend } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const PROVIDER_ENV = ['AIRWALLEX_CLIENT_ID', 'AIRWALLEX_API_KEY', 'HYPERSWITCH_API_KEY', 'HYPERSWITCH_BASE_URL']

const id = (tenant: 'a' | 'b', n: number) => `7${tenant}000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenant: id('a', 1), card: id('a', 61), wire: id('a', 62), slip: id('a', 71) }
const B = { tenant: id('b', 1), wire: id('b', 62), slip: id('b', 71) }

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

/** A route file that does not exist answers 404, exactly as the running server does */
async function call(method: string, route: string, params: Record<string, string>, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const file = new URL(`../src/app/api/${route}/route.ts`, import.meta.url)
  if (!existsSync(fileURLToPath(file))) return new Response(null, { status: 404 })
  const handler = ((await import(/* @vite-ignore */ fileURLToPath(file))) as Record<string, Handler | undefined>)[method]
  if (!handler) return new Response(null, { status: 405 })
  const path = route.replace(/\[(\w+)\]/g, (_all, key: string) => params[key] ?? '')
  const request = new Request(`${ORIGIN}/api/${path}`, {
    method,
    headers: { origin: ORIGIN, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  return handler(request, { params: Promise.resolve(params) })
}

/** One sent quote of 2,000.00: a bank transfer awaiting confirmation with a buyer slip and, in A only, a settled provider payment */
function workspaceSql(t: 'a' | 'b', owner: string): string {
  const tenant = id(t, 1)
  const withCard = t === 'a'
  return `
    ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
    SET ROLE app_user;
    SET app.tenant_id = '${tenant}';
    SET app.user_id = '${owner}';
    INSERT INTO payout_account (id, tenant_id, label, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
        status, created_by, created_mfa_at, created_at, cooling_off_until, activated_at)
      VALUES ('${id(t, 22)}', '${tenant}', 'USD main ${t}', 'Holder ${t}', 'Bank of ${t}', 'MY', 'USD', '8899', decode(repeat('b2', 40), 'hex'),
        sha256('bank-${t}'::bytea), 'ACTIVE', '${owner}', now(), now() - interval '3 days', now() - interval '2 days', now() - interval '2 days');
    RESET ROLE;
    ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;
    SET ROLE app_platform;
    INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, buyer_country, message, idempotency_key)
      VALUES ('${id(t, 31)}', '${tenant}', 'EMAIL', 'Buyer ${t}', 'buyer-${t}@example.test', 'DE', 'Need panels', 'idem-inquiry-${t}-00001');
    RESET ROLE;
    SET ROLE app_user;
    INSERT INTO quote (id, tenant_id, kind, currency, inquiry_id, payout_account_id)
      VALUES ('${id(t, 41)}', '${tenant}', 'PROFORMA', 'USD', '${id(t, 31)}', '${id(t, 22)}');
    INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
      VALUES ('${tenant}', '${id(t, 41)}', 'Panel', 200, 1000, 'MANUAL');
    UPDATE quote SET status = 'SENT', approved_by = '${owner}', valid_until = now() + interval '30 days',
      public_token_hash = sha256(convert_to('refund-payout-quote-${t}', 'UTF8')) WHERE id = '${id(t, 41)}';
    INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${tenant}', '${id(t, 41)}', '{"seller":"${t}"}');
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
    SET CONSTRAINTS quote_issued_has_version DEFERRED;
    INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
      VALUES ('${id(t, 51)}', '${tenant}', '${id(t, 41)}', 'USD', 200000,
        '[{"seq":1,"kind":"DEPOSIT","label":"Deposit","amount_minor":100000},{"seq":2,"kind":"BALANCE","label":"Balance","amount_minor":100000}]', '${owner}');
    INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id,
        transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
      VALUES ('${id(t, 62)}', '${tenant}', '${id(t, 51)}', '${id(t, 41)}', 2, 'BALANCE', 'x', 'BANK_TRANSFER', '${id(t, 22)}',
        'WIRE-${t.toUpperCase()}-0002', 'USD', 1, now() + interval '14 days', 'idem-wire-${t}-000000002', '${owner}');
    ${
      withCard
        ? `INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, credential_last4, connected_by)
      VALUES ('${id(t, 21)}', '${tenant}', 'AIRWALLEX', 'DIRECT', decode(repeat('a1', 32), 'hex'), 'AW99', '${owner}');
    RESET ROLE;
    SET ROLE app_platform;
    INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status) VALUES
      ('${tenant}', '${id(t, 21)}', 'PAYMENTS', 'ACTIVE'), ('${tenant}', '${id(t, 21)}', 'METHOD:CARD', 'ACTIVE');
    RESET ROLE;
    SET ROLE app_user;
    INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
        currency, amount_minor, expires_at, idempotency_key, created_by)
      VALUES ('${id(t, 61)}', '${tenant}', '${id(t, 51)}', '${id(t, 41)}', 1, 'DEPOSIT', 'x', 'PSP', '${id(t, 21)}', 'AIRWALLEX',
        'USD', 1, now() + interval '14 days', 'idem-card-${t}-000000001', '${owner}');
    RESET ROLE;
    SET ROLE app_platform;
    UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = '${id(t, 61)}';`
        : ''
    }
    RESET ROLE;
    SET ROLE app_platform;
    INSERT INTO bank_transfer_claim (id, tenant_id, payment_request_id, currency, amount_minor, payer_reference, slip_storage_key,
        slip_sha256, slip_mime_type, slip_size_bytes)
      VALUES ('${id(t, 71)}', '${tenant}', '${id(t, 62)}', 'USD', 100000, 'BUYER-REF-${t.toUpperCase()}', 'slips/${id(t, 62)}/buyer-slip.pdf',
        repeat('ab', 32), 'application/pdf', 2048);
    RESET ROLE;
    RESET app.tenant_id;
    RESET app.user_id;`
}

describe('money a merchant returned by bank transfer, and stored settlement exports', () => {
  let tdb: TestDb
  const jars = new Map<string, Map<string, string>>()
  const keys = new Map<string, string>()

  const as = (who: string) => {
    browser.jar = jars.get(who) ?? new Map()
  }
  const signIn = async (who: string) => {
    browser.jar = new Map()
    const form = new FormData()
    form.set('email', `${who}@return.test`)
    const sent = await requestCode({ step: 'email' }, form)
    form.set('code', sent.devCode ?? '')
    await expect(verifyCode(sent, form)).rejects.toThrow('redirect:/')
    jars.set(who, browser.jar)
  }
  /** A code is accepted once, so every use moves to the next 30-second window */
  const nextCode = (who: string) => {
    vi.setSystemTime(Date.now() + 31_000)
    return computeMerchantTotpCodeAt(keys.get(who) ?? '', Date.now())
  }
  const turnOnTwoFactor = async (who: string) => {
    as(who)
    const post = (body?: unknown) =>
      new Request(`${ORIGIN}/api/account/2fa`, {
        method: 'POST',
        headers: { origin: ORIGIN, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    keys.set(who, normalizeTotpEnrollment(await (await enrollTwoFactor(post())).json())?.manualKey ?? '')
    expect((await confirmTwoFactor(post({ code: nextCode(who) }))).status).toBe(200)
  }
  const stored = <T extends object>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const rows = () =>
    stored<{ tenant_id: string; payment_request_id: string; amount_minor: string; currency: string; bank_reference: string; reason: string }>(
      `SELECT tenant_id, payment_request_id, amount_minor::text AS amount_minor, currency, bank_reference, reason FROM bank_return ORDER BY created_at, id`,
    )
  const returnBody = (over: Record<string, unknown> = {}) => ({
    amountMinor: '40000',
    currency: 'USD',
    returnedOn: new Date().toISOString().slice(0, 10),
    bankReference: 'out-2026-0001',
    reason: 'Two panels short shipped',
    confirmedSentByUs: true,
    ...over,
  })
  const record = (request: string, code: string | null, over?: Record<string, unknown>) =>
    call('POST', 'payment-requests/[requestId]/bank-returns', { requestId: request }, returnBody(over), code === null ? {} : { 'x-step-up-code': code })
  const read = (request: string) => call('GET', 'payment-requests/[requestId]/bank-returns', { requestId: request })

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    for (const name of PROVIDER_ENV) vi.stubEnv(name, '')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
    const people = [
      ['owner-a', A.tenant, 'OWNER', id('a', 11)],
      ['finance-a', A.tenant, 'FINANCE', id('a', 12)],
      ['sales-a', A.tenant, 'SALES', id('a', 13)],
      ['owner-b', B.tenant, 'OWNER', id('b', 11)],
    ] as const
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [tenant, slug] of [
        [A.tenant, 'return-a'],
        [B.tenant, 'return-b'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2::text, $2::text, $2::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [tenant, slug],
        )
      }
      for (const [name, tenant, role, user] of people) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2::text, $2::text)', [user, `${name}@return.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, user, role])
      }
    })
    await tdb.admin.exec(workspaceSql('a', id('a', 11)))
    await tdb.admin.exec(workspaceSql('b', id('b', 11)))
    for (const [name] of people) await signIn(name)
    for (const [name] of people) await turnOnTwoFactor(name)
  }, 120_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await tdb?.close()
  })

  it('refuses a return while no money has been received', async () => {
    as('owner-a')
    expect((await record(A.wire, nextCode('owner-a'))).status).toBe(409)
    expect(await rows()).toEqual([])
  })

  it('records a partial return by finance once the transfer is received, and keeps it after a reload', async () => {
    as('owner-a')
    const received = await call(
      'POST',
      'payments/bank-slips/[id]/reconcile',
      { id: A.slip },
      { bankSerialNumber: 'SWIFT-IN-77', receivedCurrency: 'USD', receivedMinor: '100000', voucherVerified: true },
    )
    expect(received.status).toBe(200)

    as('sales-a')
    expect((await record(A.wire, nextCode('sales-a'))).status).toBe(403)
    as('owner-b')
    expect((await record(A.wire, nextCode('owner-b'))).status).toBe(404)
    expect((await read(A.wire)).status).toBe(404)
    as('finance-a')
    expect((await record(A.wire, null)).status).toBe(428)
    expect((await record(A.wire, '000000')).status).toBe(428)
    expect((await record(A.wire, nextCode('finance-a'), { confirmedSentByUs: false })).status).toBe(400)
    expect((await record(A.wire, nextCode('finance-a'), { currency: 'EUR' })).status).toBe(400)
    expect((await record(A.wire, nextCode('finance-a'), { returnedOn: '2999-01-01' })).status).toBe(400)
    expect(await rows()).toEqual([])

    const done = await record(A.wire, nextCode('finance-a'))
    expect(done.status).toBe(201)
    expect(await rows()).toEqual([
      {
        tenant_id: A.tenant,
        payment_request_id: A.wire,
        amount_minor: '40000',
        currency: 'USD',
        bank_reference: 'OUT-2026-0001',
        reason: 'Two panels short shipped',
      },
    ])
    expect(await (await read(A.wire)).json()).toMatchObject({
      currency: 'USD',
      receivedMinor: '100000',
      returnedMinor: '40000',
      remainingMinor: '60000',
      canRecord: true,
      movedByPlatform: false,
      returns: [{ amountMinor: '40000', bankReference: 'OUT-2026-0001', reason: 'Two panels short shipped' }],
    })
    as('sales-a')
    expect(await (await read(A.wire)).json()).toMatchObject({ returnedMinor: '40000', canRecord: false })
  })

  it('never returns more than was received, counts one bank reference once, and refuses provider payments', async () => {
    as('owner-a')
    expect((await record(A.wire, nextCode('owner-a'), { amountMinor: '60001', bankReference: 'OUT-2026-0002' })).status).toBe(409)
    expect((await record(A.wire, nextCode('owner-a'), { amountMinor: '100' })).status).toBe(409)
    expect((await record(A.card, nextCode('owner-a'), { bankReference: 'OUT-2026-0003' })).status).toBe(409)
    expect(await rows()).toHaveLength(1)
    // The database holds the same limit for the merchant role, and its rows can neither be changed nor removed
    const asMember = (sql: string) =>
      tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_user')
        await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [A.tenant, id('a', 11)])
        await tx.query(sql)
      })
    await expect(
      asMember(`INSERT INTO bank_return (tenant_id, payment_request_id, currency, amount_minor, returned_on, bank_reference, reason, recorded_by, recorded_mfa_at)
        VALUES ('${A.tenant}', '${A.wire}', 'USD', 60001, current_date, 'DIRECT-1', 'x', '${id('a', 11)}', now())`),
    ).rejects.toThrow()
    await expect(asMember('UPDATE bank_return SET amount_minor = 1')).rejects.toThrow()
    await expect(asMember('DELETE FROM bank_return')).rejects.toThrow()
  })

  it('shows the return in reconciliation and in the refund overview', async () => {
    as('finance-a')
    const ledger = (await (await call('GET', 'merchant/ledger/transactions', {})).json()) as {
      transactions: { id: string; refundedMinor: string }[]
      bankReturns: unknown[]
    }
    expect(ledger.transactions.find((t) => t.id === A.wire)?.refundedMinor).toBe('40000')
    expect(ledger.bankReturns).toEqual([expect.objectContaining({ paymentRequestId: A.wire, amountMinor: '40000', bankReference: 'OUT-2026-0001' })])
    const settlements = (await (await call('GET', 'finance/settlements', {})).json()) as {
      items: { periodType: string; refundMinor: string }[]
    }
    expect(settlements.items.find((i) => i.periodType === 'monthly')?.refundMinor).toBe('40000')
    const overview = (await (await call('GET', 'payments/refund-payout/overview', {})).json()) as { payments: { id: string; refundedMinor: string }[] }
    expect(overview.payments.find((p) => p.id === A.wire)?.refundedMinor).toBe('40000')
  })

  it('lists generated settlement exports again after a reload, for this workspace only', async () => {
    as('finance-a')
    const created = (await (
      await call('POST', 'finance/settlements/exports', {}, { periodType: 'all', currency: 'ALL', billingPeriod: '', rowCount: 0, checksumDigest: 'x' })
    ).json()) as { exportId: string; csv: string }
    const list = async () => (await call('GET', 'finance/settlements/exports', {})).json() as Promise<{ exports: unknown[] }>
    expect((await list()).exports).toEqual([expect.objectContaining({ exportId: created.exportId, csv: created.csv })])
    as('sales-a')
    expect((await call('GET', 'finance/settlements/exports', {})).status).toBe(403)
    as('owner-b')
    expect((await list()).exports).toEqual([])
  })
})
