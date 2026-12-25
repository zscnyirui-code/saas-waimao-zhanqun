// Ledger #73 ADMIN:/payments/refund-payout: stored collections, refunds and bank slips are shown, a refund and a slip confirmation
// persist, and moving money out is never offered. Real sign-in, two-factor setup, handlers, migrations and `admin` database entry;
// only the clock and the browser cookie jar are controlled. No payment provider is configured, so nothing may claim to be sent.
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

import { POST as confirmTwoFactor } from '@/app/api/account/2fa/totp/confirm/route'
import { POST as enrollTwoFactor } from '@/app/api/account/2fa/totp/enroll/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import {
  normalizePaymentRefundPayoutSnapshot,
  type PaymentRefundPayoutSnapshotInput,
  type RefundablePaymentItemInput,
} from '@/app/payments/refund-payout/refund-payout-model'
import { normalizeTotpEnrollment } from '@/app/settings/two-factor/two-factor-model'
import { configureAdminAuthBackend } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const PROVIDER_ENV = ['AIRWALLEX_CLIENT_ID', 'AIRWALLEX_API_KEY', 'HYPERSWITCH_API_KEY', 'HYPERSWITCH_BASE_URL']

const id = (tenant: 'a' | 'b', n: number) => `7${tenant}000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenant: id('a', 1), card: id('a', 61), wire: id('a', 62), slip: id('a', 71), account: id('a', 22) }
const B = { tenant: id('b', 1), wire: id('b', 62), slip: id('b', 71) }

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
type Overview = Omit<PaymentRefundPayoutSnapshotInput, 'payments'> & {
  payments: readonly (RefundablePaymentItemInput & { pendingRefundMinor: string })[]
  notOffered: readonly string[]
}

/** A route file that does not exist answers 404, exactly as the running server does */
async function call(method: string, route: string, params: Record<string, string>, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const file = new URL(`../src/app/api/payments/${route}/route.ts`, import.meta.url)
  if (!existsSync(fileURLToPath(file))) return new Response(null, { status: 404 })
  const handler = ((await import(/* @vite-ignore */ fileURLToPath(file))) as Record<string, Handler | undefined>)[method]
  if (!handler) return new Response(null, { status: 405 })
  const path = route.replace(/\[(\w+)\]/g, (_all, key: string) => params[key] ?? '')
  const request = new Request(`${ORIGIN}/api/payments/${path}`, {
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

describe('#73 refunds, bank slips and collection accounts', () => {
  let tdb: TestDb
  const jars = new Map<string, Map<string, string>>()
  const keys = new Map<string, string>()

  const as = (who: string) => {
    browser.jar = jars.get(who) ?? new Map()
  }
  const signIn = async (who: string) => {
    browser.jar = new Map()
    const form = new FormData()
    form.set('email', `${who}@refund.test`)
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

  const getOverview = () => call('GET', 'refund-payout/overview', {})
  const readOverview = async () => {
    const res = await getOverview()
    expect(res.status).toBe(200)
    const raw = (await res.json()) as Overview
    // What the page itself renders from the response
    return { raw, page: normalizePaymentRefundPayoutSnapshot(raw) }
  }
  const refundBody = (over: Record<string, unknown> = {}) => ({
    paymentId: A.card,
    refundMinor: '40000',
    currency: 'USD',
    reasonCode: 'PARTIAL_SHIPMENT_SHORTAGE',
    note: 'Credit memo 17',
    idempotencyKey: 'refund-attempt-000001',
    ...over,
  })
  const refund = (code: string | null, over?: Record<string, unknown>) =>
    call('POST', 'refunds', {}, refundBody(over), code === null ? {} : { 'x-step-up-code': code })
  const reconcile = (slip: string, over: Record<string, unknown> = {}) =>
    call(
      'POST',
      'bank-slips/[id]/reconcile',
      { id: slip },
      { bankSerialNumber: 'SWIFT-20260301-77', receivedCurrency: 'USD', receivedMinor: '100000', voucherVerified: true, ...over },
    )
  /** Reads what is really stored, across workspaces */
  const stored = <T extends object>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const refunds = () =>
    stored<{ payment_request_id: string; amount_minor: string; reason: string; status: string }>(
      'SELECT payment_request_id, amount_minor::text AS amount_minor, reason, status FROM refund ORDER BY created_at',
    )
  const wire = (request: string) =>
    stored<{ request: string; slip: string; note: string | null }>(
      `SELECT p.status AS request, c.status AS slip, c.review_note AS note
         FROM payment_request p JOIN bank_transfer_claim c ON c.payment_request_id = p.id WHERE p.id = $1`,
      [request],
    )
  const untouched = [{ request: 'PENDING', slip: 'SUBMITTED', note: null }]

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
        [A.tenant, 'refund-a'],
        [B.tenant, 'refund-b'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2::text, $2::text, $2::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [tenant, slug],
        )
      }
      for (const [name, tenant, role, user] of people) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2::text, $2::text)', [user, `${name}@refund.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, user, role])
      }
    })
    await tdb.admin.exec(workspaceSql('a', id('a', 11)))
    await tdb.admin.exec(workspaceSql('b', id('b', 11)))
    for (const [name] of people) await signIn(name)
    await turnOnTwoFactor('owner-a')
    await turnOnTwoFactor('owner-b')
  }, 120_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await tdb?.close()
  })

  it('shows the stored payment, bank slip and collection account to the owner and to finance', async () => {
    as('nobody')
    expect((await getOverview()).status).toBe(401)

    as('owner-a')
    const { raw, page } = await readOverview()
    // A test-mode connection is never presented as live
    expect(page.channelStatus.channelMode).toBe('PSP_SANDBOX')
    expect(page.stepUpEnrolled).toBe(true)
    expect(page.payments.find((p) => p.rawId === A.card)).toMatchObject({
      buyerName: 'Buyer a',
      settlementMethod: 'PSP',
      currency: 'USD',
      paidMinor: 100000n,
      refundedMinor: 0n,
      refundableMinor: 100000n,
      status: 'SUCCEEDED',
    })
    expect(page.payments.filter((p) => p.refundableMinor > 0n).map((p) => p.rawId)).toEqual([A.card])
    expect(page.bankSlips).toEqual([
      expect.objectContaining({
        rawId: A.slip,
        payerName: 'Buyer a',
        expectedCurrency: 'USD',
        expectedAmountMinor: 100000n,
        uploadedSlipSerial: 'BUYER-REF-A',
        voucherFileName: 'buyer-slip.pdf',
        status: 'PENDING_REVIEW',
      }),
    ])
    expect(page.payoutAccounts).toEqual([
      expect.objectContaining({ rawId: A.account, bankName: 'Bank of a', accountHolder: 'Holder a', currency: 'USD', accountLast4: '8899' }),
    ])
    expect(JSON.stringify(raw)).not.toMatch(/details|fingerprint/i)

    as('finance-a')
    const finance = await readOverview()
    expect(finance.page.payments.map((p) => p.rawId)).toContain(A.card)
    expect(finance.page.stepUpEnrolled).toBe(false)
  })

  it('says that changing the account and paying out are not offered, and does neither', async () => {
    as('owner-a')
    expect([...(await readOverview()).raw.notOffered].sort()).toEqual(['PAYOUT_ACCOUNT_CHANGE', 'PAYOUT_REQUEST'])
    const change = { accountId: A.account, bankName: 'Other Bank', accountHolder: 'Holder a', currency: 'USD', accountLast4: '7741' }
    const ask = { payoutAccountId: A.account, quoteRef: 'PI-1', amountMinor: '5000', currency: 'USD' }
    expect([404, 501]).toContain((await call('PUT', 'payout-account', {}, change, { 'x-step-up-code': nextCode('owner-a') })).status)
    expect([404, 501]).toContain((await call('POST', 'payout-requests', {}, ask)).status)
    const accounts = await stored('SELECT bank_name, account_last4 FROM payout_account WHERE tenant_id = $1', [A.tenant])
    expect(accounts).toEqual([{ bank_name: 'Bank of a', account_last4: '8899' }])
  })

  it('refuses sales for the page, refunds and bank slips', async () => {
    as('sales-a')
    for (const res of [await getOverview(), await refund('123456'), await reconcile(A.slip)]) {
      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({ code: 'forbidden' })
    }
    expect(await refunds()).toEqual([])
    expect(await wire(A.wire)).toEqual(untouched)
  })

  it('shows a second workspace only its own records and lets it change nothing here', async () => {
    as('owner-b')
    const { raw, page } = await readOverview()
    expect(page.channelStatus.channelMode).toBe('B007_UNCONNECTED')
    expect(page.bankSlips.map((s) => s.rawId)).toEqual([B.slip])
    expect(JSON.stringify(raw)).not.toMatch(/7a000000-|Buyer a|Bank of a/)

    for (const res of [await refund(nextCode('owner-b')), await reconcile(A.slip)]) {
      expect(res.status).toBe(404)
      expect(await res.json()).toMatchObject({ code: 'not_found' })
    }
    expect(await refunds()).toEqual([])
    expect(await wire(A.wire)).toEqual(untouched)
  })

  it('rejects unusable refund and slip details without storing anything', async () => {
    as('owner-a')
    for (const over of [{ refundMinor: '0' }, { refundMinor: '10.5' }, { refundMinor: undefined }, { currency: 'EUR' }, { reasonCode: 'BECAUSE' }]) {
      const res = await refund(nextCode('owner-a'), over)
      expect([over, res.status]).toEqual([over, 400])
      expect(await res.json()).toMatchObject({ code: 'invalid_input' })
    }
    for (const over of [{ receivedMinor: '99999' }, { receivedCurrency: 'EUR' }, { voucherVerified: false }, { bankSerialNumber: '?' }]) {
      const res = await reconcile(A.slip, over)
      expect([over, res.status]).toEqual([over, 400])
      expect(await res.json()).toMatchObject({ code: 'invalid_input' })
    }
    expect(await refunds()).toEqual([])
    expect(await wire(A.wire)).toEqual(untouched)
  })

  it('needs the current authenticator code for a refund', async () => {
    as('owner-a')
    const good = nextCode('owner-a')
    for (const code of [null, good === '000000' ? '111111' : '000000']) {
      const res = await refund(code)
      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({ code: 'forbidden' })
    }
    expect(await refunds()).toEqual([])
  })

  it('records a refund once, keeps it after a reload and never refunds more than was paid', async () => {
    as('owner-a')
    const res = await refund(nextCode('owner-a'))
    expect(res.status).toBe(201)
    const body = await res.json()
    // Recorded here, not sent: no provider is configured
    expect(body).toMatchObject({ refund: { id: expect.any(String), amountMinor: '40000', currency: 'USD', providerRef: null }, pspGatewayConnected: false })

    const repeat = await refund(nextCode('owner-a'))
    expect(repeat.status).toBe(409)
    expect(await repeat.json()).toMatchObject({ code: 'conflict' })
    const tooMuch = await refund(nextCode('owner-a'), { refundMinor: '60001', idempotencyKey: 'refund-attempt-000002' })
    expect(tooMuch.status).toBe(409)

    const rows = await refunds()
    expect(rows).toEqual([{ payment_request_id: A.card, amount_minor: '40000', reason: expect.any(String), status: 'PENDING' }])
    expect(rows[0]?.reason).toContain('PARTIAL_SHIPMENT_SHORTAGE')
    expect(rows[0]?.reason).toContain('Credit memo 17')

    as('finance-a')
    const { raw, page } = await readOverview()
    expect(page.payments.find((p) => p.rawId === A.card)).toMatchObject({ refundedMinor: 40000n, refundableMinor: 60000n, status: 'PARTIALLY_REFUNDED' })
    expect(raw.payments.find((p) => p.id === A.card)?.pendingRefundMinor).toBe('40000')
  })

  it('confirms a bank slip once and offers no provider refund for that transfer', async () => {
    as('finance-a')
    const res = await reconcile(A.slip)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ reconciliation: { id: expect.any(String) }, paymentRequest: { id: A.wire, status: 'SUCCEEDED' } })
    const repeat = await reconcile(A.slip, { bankSerialNumber: 'SWIFT-SECOND-88' })
    expect(repeat.status).toBe(409)
    expect(await repeat.json()).toMatchObject({ code: 'conflict' })
    expect(await wire(A.wire)).toEqual([{ request: 'SUCCEEDED', slip: 'ACCEPTED', note: expect.stringContaining('SWIFT-20260301-77') }])

    as('owner-a')
    const { page } = await readOverview()
    expect(page.bankSlips.find((s) => s.rawId === A.slip)?.status).toBe('RECONCILED')
    expect(page.payments.find((p) => p.rawId === A.wire)).toMatchObject({ settlementMethod: 'BANK_TRANSFER', paidMinor: 100000n, refundedMinor: 0n })
    const back = await refund(nextCode('owner-a'), { paymentId: A.wire, refundMinor: '1000', idempotencyKey: 'refund-attempt-000003' })
    expect(back.status).toBe(409)
    expect((await refunds()).filter((r) => r.payment_request_id === A.wire)).toEqual([])
    expect(await wire(B.wire)).toEqual(untouched)
  })
})
