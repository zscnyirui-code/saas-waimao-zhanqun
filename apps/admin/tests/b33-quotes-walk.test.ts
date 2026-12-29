// @vitest-environment happy-dom
// Batch 33, lane Q: faults a new merchant met between quoting and being paid. Real migrations and server functions.
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/quotes',
  useSearchParams: () => new URLSearchParams(),
}))

import { QuoteEditorWorkbench } from '@/app/quotes/editor/[quoteId]/quote-editor-workbench'
import { PaymentRequestDetailWorkbench } from '@/app/quotes/payments/[requestId]/payment-request-detail-workbench'
import { PayoutAccountPanel } from '@/app/settings/payments/payout-account-panel'
import { PspOnboardingWorkbench } from '@/app/settings/payments/psp-onboarding-workbench'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import { BuyerLinkReceipt } from '@/components/sales/buyer-link-receipt'
import { minorPriceHint } from '@/components/sales/minor-price-hint'
import { listMerchantQuotesAndPayments } from '@/server/merchant-quotes-payments'
import { readMerchantPaymentRequestDetail } from '@/server/payment-request-detail-api'

const id = (tenant: 'a' | 'b', n: number) => `7${tenant}000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = id('a', 1)
const B = id('b', 1)
const OWNER = { tenantId: A, userId: id('a', 11) }
const SALES = { tenantId: A, userId: id('a', 13) }
const OTHER = { tenantId: B, userId: id('b', 11) }

/** One issued quote of 2,000.00 USD with a bank account and a bank transfer request for its 1,000.00 balance */
function workspaceSql(t: 'a' | 'b', owner: string): string {
  const tenant = id(t, 1)
  return `
    ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
    SET ROLE app_user; SET app.tenant_id = '${tenant}'; SET app.user_id = '${owner}';
    INSERT INTO payout_account (id, tenant_id, label, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
        status, created_by, created_mfa_at, created_at, cooling_off_until, activated_at)
      VALUES ('${id(t, 22)}', '${tenant}', 'USD main', 'Holder', 'Bank', 'MY', 'USD', '8899', decode(repeat('b2', 40), 'hex'),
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
      public_token_hash = sha256(convert_to('b33-quote-${t}', 'UTF8')) WHERE id = '${id(t, 41)}';
    INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${tenant}', '${id(t, 41)}', '{"seller":"${t}"}');
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
    SET CONSTRAINTS quote_issued_has_version DEFERRED;
    INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
      VALUES ('${id(t, 51)}', '${tenant}', '${id(t, 41)}', 'USD', 200000,
        '[{"seq":1,"kind":"DEPOSIT","label":"Deposit","amount_minor":100000},{"seq":2,"kind":"BALANCE","label":"Balance","amount_minor":100000}]', '${owner}');
    INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id,
        transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
      VALUES ('${id(t, 62)}', '${tenant}', '${id(t, 51)}', '${id(t, 41)}', 1, 'DEPOSIT', 'x', 'BANK_TRANSFER', '${id(t, 22)}',
        'WIRE-${t.toUpperCase()}-0001', 'USD', 1, now() + interval '14 days', 'idem-wire-${t}-000000001', '${owner}');
    RESET ROLE; RESET app.tenant_id; RESET app.user_id;`
}

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
const stored = <T extends object>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

let host: HTMLDivElement
let root: Root | null = null
async function render(element: ReactElement) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root?.render(element))
}
const click = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click())
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  host?.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [tenant, slug] of [
      [A, 'walk-a'],
      [B, 'walk-b'],
    ]) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
    }
    for (const [tenant, who, role, userId] of [
      [A, 'owner-a', 'OWNER', OWNER.userId],
      [A, 'sales-a', 'SALES', SALES.userId],
      [B, 'owner-b', 'OWNER', OTHER.userId],
    ]) {
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [userId, `${who}@walk.test`])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, userId, role])
    }
    await tx.query('UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1', [A])
  })
  await tdb.admin.exec(workspaceSql('a', OWNER.userId))
  await tdb.admin.exec(workspaceSql('b', OTHER.userId))
}, 180_000)
afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

const issued = {
  id: 'quote-1',
  kind: 'QUOTATION',
  number: 'QT-2026-0001',
  status: 'ACCEPTED',
  displayStatus: 'accepted',
  currency: 'USD',
  totalMinor: '17500',
  createdAtIso: '2026-12-20T00:00:00.000Z',
  updatedAtIso: '2026-12-20T00:00:00.000Z',
}
const snapshotWith = (over: object) =>
  ({
    quotes: [issued],
    paymentRequests: [],
    channels: { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] },
    ...over,
  }) as unknown as MerchantQuotesSnapshotView
const desk = (snapshot: MerchantQuotesSnapshotView, locale: 'en' | 'zh-CN' = 'en') =>
  render(h(SalesQuotesDesktop, { locale, liveEnabled: true, canCreate: true, initialSnapshot: snapshot }))

describe('batch 33 quotes and payments', () => {
  it.each([
    ['en', 'Payment requests', 'No payment requests yet'],
    ['zh-CN', '收款单', '还没有收款单'],
  ] as const)('%s: the empty payment requests tab says so and leads to the list', async (locale, tab, title) => {
    await desk(snapshotWith({}), locale)
    await click([...document.querySelectorAll('[role="radio"], button')].find((b) => b.textContent === tab))
    expect(host.textContent).toContain(title)
    expect(host.querySelector('table a[href="/payments"]')).not.toBeNull()
  })

  it('a workspace with only a bank account creates the request from the quote', async () => {
    const posts: unknown[] = []
    const snapshot = snapshotWith({
      channels: {
        pspConnections: [],
        payoutAccounts: [{ id: 'acct', label: null, bankName: 'Bank', currency: 'USD', accountLast4: '8899' }],
        paymentLinks: [],
        enabledLinkDomains: [],
      },
    })
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (init.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) })
        const paymentRequest = {
          id: 'pr-1',
          quoteId: 'quote-1',
          label: 'x',
          currency: 'USD',
          amountMinor: '17500',
          status: 'PENDING',
          method: 'BANK_TRANSFER',
          settlementEnvironment: 'OFFLINE_MANUAL',
          expiresAtIso: '2027-01-12T00:00:00.000Z',
        }
        return Response.json({ paymentRequest, buyerMail: 'sent' }, { status: 201 })
      }
      return Response.json(snapshot)
    })
    await desk(snapshot)
    await click(button('View'))
    await click(document.querySelector('[data-quote-live-action="create-payment-request"]'))
    expect(posts).toEqual([{ url: '/api/payment-requests', body: expect.objectContaining({ quoteId: 'quote-1', method: 'BANK_TRANSFER' }) }])
    expect(document.querySelector('[data-quote-guard-state]')).toBeNull()
    expect(document.querySelector('[data-buyer-mail-notice]')?.textContent).toContain('has been e-mailed')
  })

  it('received this month sums confirmed money per currency, only of requests the member may see', async () => {
    const received = async (who: typeof OWNER) => (await listMerchantQuotesAndPayments(db, who)).receivedThisMonth
    expect(await received(OWNER)).toEqual([])
    await tdb.admin.exec('ALTER TABLE payment_request DISABLE TRIGGER USER')
    await stored("UPDATE payment_request SET status = 'SUCCEEDED', paid_at = now() WHERE id = $1 RETURNING id", [id('a', 62)])
    await tdb.admin.exec('ALTER TABLE payment_request ENABLE TRIGGER USER')
    expect(await received(OWNER)).toEqual([{ currency: 'USD', amountMinor: '100000' }])
    expect(await received(OTHER)).toEqual([])
    expect(await received(SALES)).toEqual([])
    await stored('UPDATE inquiry SET assignee_id = $1 WHERE id = $2', [SALES.userId, id('a', 31)])
    expect(await received(SALES)).toEqual([{ currency: 'USD', amountMinor: '100000' }])

    await desk(snapshotWith({ receivedThisMonth: [{ currency: 'USD', amountMinor: '277500' }] }))
    expect(host.querySelector('[data-kpi-card="received-month"]')?.textContent).toContain('USD 2,775.00')
  })

  it('the request timeline does not borrow the quote being sent and viewed before the request existed', async () => {
    await stored('UPDATE quote SET first_viewed_at = now() WHERE id = $1', [id('b', 41)]).catch(() => {})
    const { paymentRequest } = await readMerchantPaymentRequestDetail(db, OTHER, id('b', 62))
    for (const at of [paymentRequest.sentAtIso, paymentRequest.viewedAtIso]) {
      if (at !== null) expect(Date.parse(at)).toBeGreaterThanOrEqual(Date.parse(paymentRequest.createdAtIso))
    }
    expect(paymentRequest.sentAtIso).toBeNull()
  })

  it('a slip the buyer sends is e-mailed once to owner and author of that workspace only', async () => {
    await stored(
      `INSERT INTO bank_transfer_claim (id, tenant_id, payment_request_id, currency, amount_minor, payer_reference, slip_storage_key,
         slip_sha256, slip_mime_type, slip_size_bytes)
       VALUES ($1, $2, $3, 'USD', 100000, 'REF-B', 'slips/b/slip.pdf', repeat('ab', 32), 'application/pdf', 2048)`,
      [id('b', 71), B, id('b', 62)],
    )
    const mails = () =>
      stored<{ tenant_id: string; user_id: string }>(
        `SELECT d.tenant_id, n.user_id FROM notification_delivery d JOIN notification n ON n.tenant_id = d.tenant_id AND n.id = d.notification_id
          WHERE n.event_type = 'payment.slip_uploaded' AND d.channel = 'EMAIL'`,
      )
    expect(await mails()).toEqual([{ tenant_id: B, user_id: OTHER.userId }])

    // a mail that cannot be queued takes neither the slip nor the bell notice with it
    await tdb.admin.exec(`CREATE FUNCTION b33_no_mail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no mail'; END $$;
      CREATE TRIGGER b33_no_mail BEFORE INSERT ON notification_delivery FOR EACH ROW EXECUTE FUNCTION b33_no_mail()`)
    await stored(
      `INSERT INTO bank_transfer_claim (id, tenant_id, payment_request_id, currency, amount_minor, payer_reference, slip_storage_key,
         slip_sha256, slip_mime_type, slip_size_bytes)
       VALUES ($1, $2, $3, 'USD', 100000, 'REF-C', 'slips/b/slip2.pdf', repeat('cd', 32), 'application/pdf', 2048)`,
      [id('b', 72), B, id('b', 62)],
    )
    await tdb.admin.exec('DROP TRIGGER b33_no_mail ON notification_delivery; DROP FUNCTION b33_no_mail()')
    const bells = await stored(`SELECT id FROM notification WHERE dedupe_key = $1`, [`payment.slip_uploaded:${id('b', 72)}`])
    expect(bells).toHaveLength(1)
  })

  it.each([
    ['en', 'Copy link', 'Reply with this link'],
    ['zh-CN', '复制链接', '在询盘回复里发送链接'],
  ])('%s: the link of a sent quote can be copied or taken into the inquiry reply', async (locale, copyText, replyText) => {
    const written: string[] = []
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void written.push(t) } })
    await render(h(BuyerLinkReceipt, { locale, url: 'https://shop.test/q/tok', number: 'QT-1', quoteId: 'q-1', inquiryId: 'inq-1' }))
    await click(button(copyText))
    expect(written).toEqual(['https://shop.test/q/tok'])
    const reply = [...host.querySelectorAll('a')].find((a) => a.textContent === replyText)
    expect(reply?.getAttribute('href')).toBe('/inquiries/inq-1?quote=q-1')
  })

  it('the quote list names its inquiry only inside the workspace', async () => {
    const inquiries = async (who: typeof OWNER) => (await listMerchantQuotesAndPayments(db, who)).quotes.map((q) => q.inquiryId)
    expect(await inquiries(OWNER)).toEqual([id('a', 31)])
    expect(await inquiries(OTHER)).toEqual([id('b', 31)])
  })

  it('the bank form says before saving that two-factor sign-in is needed', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ accounts: [] }))
    await render(h(PayoutAccountPanel, { locale: 'en' }))
    await act(async () => void (await new Promise((done) => setTimeout(done, 20))))
    expect(host.querySelector('[data-payout-two-factor] a')?.getAttribute('href')).toBe('/settings/two-factor')
  })

  it('bank transfer is not listed as unavailable', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ accounts: [] }))
    await render(h(PspOnboardingWorkbench, { locale: 'en' } as never))
    const wire = document.querySelector('[data-provider-card="OFFLINE_WIRE"]')
    expect(wire?.textContent).toContain('Set up above')
    expect(wire?.textContent).not.toContain('Not available yet')
  })

  it('a price field says what the typed number is worth, and what to type for a decimal one', () => {
    expect(minorPriceHint('en', 'USD', '1850')).toBe('= USD 18.50')
    expect(minorPriceHint('en', 'USD', '18.50')).toBe('Type 1850 for USD 18.50.')
    expect(minorPriceHint('zh-CN', 'KWD', '1.5')).toBe('KWD 1.500 请输入 1500。')
    expect(minorPriceHint('en', 'JPY', '7600')).toBe('= JPY 7600')
    expect(minorPriceHint('en', 'USD', '18.505')).toBe('')
    expect(minorPriceHint('en', '', '1850')).toBe('')
  })

  const draftSnapshot = {
    storedQuote: true,
    emailConfigured: false,
    canDirectSend: true,
    actorRole: 'OWNER',
    quote: {
      id: '5a000000-0000-4000-8000-000000000001',
      number: null,
      version: 1,
      status: 'DRAFT',
      currency: 'USD',
      incoterm: 'FOB',
      validUntilIso: '2099-01-01',
      lines: [{ id: 'l1', description: 'Panel', quantity: '1', unit: 'pcs', unitPriceMinor: '100' }],
    },
  }

  it.each([
    ['en', 'Approving e-mails nothing', 'not configured'],
    ['zh-CN', '批准后系统不发邮件', '未接入'],
  ] as const)('%s: the approve dialog says only what is true, and the issued number replaces the short code', async (locale, truth, lie) => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ quote: { ...draftSnapshot.quote, status: 'SENT', number: 'QT-2026-0001' }, buyerViewUrl: 'https://shop.test/quote?token=t' }),
    )
    await render(h(QuoteEditorWorkbench, { quoteId: draftSnapshot.quote.id, locale, initialSnapshot: draftSnapshot as never, autoFetch: false }))
    await click(host.querySelector('[data-quote-action="open-send-confirm"]'))
    const notice = host.querySelector('[data-email-channel-notice]')?.textContent ?? ''
    expect(notice).toContain(truth)
    expect(notice).not.toContain(lie)
    await click(host.querySelector('[data-send-confirm-action="confirm"]'))
    await act(async () => void (await new Promise((done) => setTimeout(done, 20))))
    expect(host.textContent).toContain('QT-2026-0001')
    expect(host.textContent).not.toMatch(/QTE-[A-Z0-9]{6}/)
  })

  it('choosing bank wire leads to the one bank form: no second fields and no second save', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ accounts: [] }))
    await render(h(PspOnboardingWorkbench, { locale: 'en', bankFormAbove: true } as never))
    await act(async () => void (await new Promise((done) => setTimeout(done, 20))))
    await click(document.querySelector('input[name="pspProvider"][value="OFFLINE_WIRE"]'))
    expect(document.querySelector('[data-provider-card="OFFLINE_WIRE"]')?.textContent).toContain('Set up above')
    expect(document.querySelector('[data-bank-form-above] a')?.getAttribute('href')).toBe('#payout-account')
    expect(document.querySelector('[data-secret-input="wire-account"], [data-input="return-url"], [data-action="save-credentials"]')).toBeNull()
  })

  it('pending payments does not ask for a provider when a bank account can be paid', async () => {
    const account = { id: 'acct', label: null, bankName: 'Bank', currency: 'USD', accountLast4: '8899' }
    await desk(snapshotWith({ channels: { pspConnections: [], payoutAccounts: [account], paymentLinks: [], enabledLinkDomains: [] } }))
    const card = host.querySelector('[data-kpi-card="pending-pay"]')?.textContent
    expect(card).toContain('0')
    expect(card).not.toContain('Connect a payment provider')
    expect(card).toContain('Payment requests not paid yet')
  })

  it.each([
    ['en', 'Time not recorded', 'Pending'],
    ['zh-CN', '未记录时间', '待'],
  ] as const)('%s: a paid request does not call a completed step pending', async (locale, notRecorded, pending) => {
    await tdb.admin.exec('ALTER TABLE payment_request DISABLE TRIGGER USER')
    await stored("UPDATE payment_request SET status = 'SUCCEEDED', paid_at = now() WHERE id = $1 RETURNING id", [id('b', 62)])
    await tdb.admin.exec('ALTER TABLE payment_request ENABLE TRIGGER USER')
    const snapshot = await readMerchantPaymentRequestDetail(db, OTHER, id('b', 62))
    await render(h(PaymentRequestDetailWorkbench, { requestId: id('b', 62), locale, initialSnapshot: snapshot as never, pollingEnabled: false }))
    const sent = host.querySelector('[data-timeline-step="SENT"]')?.textContent ?? ''
    expect(sent).toContain(notRecorded)
    expect(sent).not.toContain(pending)
  })
})
