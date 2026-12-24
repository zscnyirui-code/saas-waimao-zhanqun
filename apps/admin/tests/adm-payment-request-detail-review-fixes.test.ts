// @vitest-environment happy-dom
// Regression cases from the independent review of #83 /quotes/payments/[requestId].
// The real server page is mounted in a browser DOM; its fetches reach the real route handlers over PGlite with the real migrations.
import { act, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ requireSession: async () => ctx.session, currentSession: async () => ctx.session }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

import { POST as markOffline } from '@/app/api/payment-requests/[requestId]/mark-offline/route'
import { GET as getDetail } from '@/app/api/payment-requests/[requestId]/route'
import { POST as share } from '@/app/api/payment-requests/[requestId]/share/route'
import { GET as getStatus } from '@/app/api/payment-requests/[requestId]/status/route'
import PaymentRequestDetailPage from '@/app/quotes/payments/[requestId]/page'

type Session = { tenantId: string; userId: string }
/** A never connected a payment provider. C has one, but the platform suspended it, so its PSP request has no usable connection. */
const A: Session = { tenantId: '4a000000-0000-4000-8000-000000000001', userId: '4a000000-0000-4000-8000-000000000011' }
const C: Session = { tenantId: '4c000000-0000-4000-8000-000000000001', userId: '4c000000-0000-4000-8000-000000000011' }
const WIRE = '4a000000-0000-4000-8000-000000000061'
const WIRE_PARTIAL = '4a000000-0000-4000-8000-000000000062'
const LINK = '4a000000-0000-4000-8000-000000000063'
const PSP = '4c000000-0000-4000-8000-000000000061'
const LINK_URL = 'https://buy.stripe.com/pay/7d1f0c52-93ab-4e6d-8f21-5b6c7d8e9f01?ref=Order-7&next=%2Fdone'
const ORIGIN = 'https://admin.example.test'

describe('#83 payment request detail page: review fixes', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let root: Root | undefined
  let host: HTMLElement
  let posts: { path: string; status: number }[] = []

  const post = (path: string, body: string) => {
    const request = new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
    // The DOM's Request drops Origin from its init, as a browser does before adding its own.
    request.headers.set('origin', ORIGIN)
    return request
  }

  /** What the browser would reach: only the real handlers, anything else is a failure of the test setup. */
  const dispatch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const { pathname } = new URL(String(input), ORIGIN)
    const [, id = '', action = ''] = /^\/api\/payment-requests\/([^/]+)(?:\/([^/]+))?$/.exec(pathname) ?? []
    const params = { params: Promise.resolve({ requestId: id }) }
    const method = init?.method ?? 'GET'
    if (id && method === 'GET' && action === '') return getDetail(new Request(`${ORIGIN}${pathname}`), params)
    if (id && method === 'GET' && action === 'status') return getStatus(new Request(`${ORIGIN}${pathname}`), params)
    if (id && method === 'POST' && action === 'share') {
      const res = await share(post(pathname, String(init?.body)), params)
      posts.push({ path: pathname, status: res.status })
      return res
    }
    throw new Error(`unexpected request: ${method} ${pathname}`)
  }

  const close = async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.innerHTML = ''
  }
  const open = async (session: Session, requestId: string) => {
    await close()
    ctx.session = session
    const page = (await PaymentRequestDetailPage({ params: Promise.resolve({ requestId }) })) as ReactElement<{ children: ReactNode }>
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root?.render(page.props.children))
    get('[data-workbench-state="ready"]')
  }
  const get = <E extends Element = HTMLElement>(selector: string): E => {
    const found = document.body.querySelector<E>(selector)
    if (!found) throw new Error(`missing ${selector} in: ${document.body.textContent}`)
    return found
  }
  const trigger = (action: string) => get<HTMLButtonElement>(`[data-pr-action-trigger="${action}"]`)
  const reasonFor = (action: string) => document.getElementById(trigger(action).getAttribute('aria-describedby') ?? '')?.textContent?.trim() ?? ''
  const click = (button: HTMLElement) => act(async () => button.click())
  const waitFor = (check: () => void) => act(async () => vi.waitFor(check, { timeout: 5_000 }))
  /** The value printed next to a label, for example "Outstanding Balance". */
  const amountFor = (label: string) => {
    const el = Array.from(host.querySelectorAll('p')).find((p) => p.textContent === label)
    if (!el) throw new Error(`missing label "${label}"`)
    return el.nextElementSibling?.textContent?.trim()
  }
  const storedShares = (requestId: string) =>
    db.asTenant({ ...A, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE target_id = $1::uuid AND action LIKE '%share%'`, [requestId])
      return res.rows[0]?.n
    })
  const recordWire = async (amountMinor: string, bankReference: string, requestId = WIRE_PARTIAL) => {
    ctx.session = A
    const res = await markOffline(
      post(`/api/payment-requests/${requestId}/mark-offline`, JSON.stringify({ bankReference, receivedAmountMinor: amountMinor, note: 'Seen on statement' })),
      { params: Promise.resolve({ requestId }) },
    )
    expect(res.status).toBe(200)
  }

  beforeAll(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', dispatch)
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    for (const name of ['RESEND_API_KEY', 'SMTP_HOST', 'POSTMARK_SERVER_TOKEN']) vi.stubEnv(name, '')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)

    const quote = (t: Session, id: string, token: string, total: number, payout?: string) => `
      INSERT INTO quote (id, tenant_id, kind, currency, payout_account_id) VALUES ('${id}', '${t.tenantId}', 'PROFORMA', 'USD', ${payout ? `'${payout}'` : 'NULL'});
      INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
        VALUES ('${t.tenantId}', '${id}', 'Panel light', 1, ${total}, 'MANUAL');
      UPDATE quote SET status = 'SENT', approved_by = '${t.userId}', valid_until = now() + interval '30 days',
        public_token_hash = sha256(convert_to('${token}', 'UTF8')) WHERE id = '${id}';
      INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${t.tenantId}', '${id}', '{"seller":"x"}');
      SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
      SET CONSTRAINTS quote_issued_has_version DEFERRED;`
    const QUOTE_A = '4a000000-0000-4000-8000-000000000041'
    const QUOTE_C = '4c000000-0000-4000-8000-000000000041'
    const PLAN_A = '4a000000-0000-4000-8000-000000000051'
    const PLAN_C = '4c000000-0000-4000-8000-000000000051'
    const PAYOUT_A = '4a000000-0000-4000-8000-000000000022'
    const PAYLINK_A = '4a000000-0000-4000-8000-000000000023'
    const CONN_C = '4c000000-0000-4000-8000-000000000021'

    await tdb.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A.tenantId}', 'acme', 'Acme', 'Acme', 'VN', 'lighting', '1.0', 'ACTIVE'),
        ('${C.tenantId}', 'casa', 'Casa', 'Casa', 'MY', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${A.userId}', 'owner@acme.test', 'Acme owner'), ('${C.userId}', 'owner@casa.test', 'Casa owner');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${C.tenantId}', '${C.userId}', 'OWNER', 'ACTIVE');
      INSERT INTO payment_link_domain (host, provider_label) VALUES ('buy.stripe.com', 'Stripe') ON CONFLICT DO NOTHING;
      RESET ROLE;

      SET ROLE app_user;
      SET app.tenant_id = '${A.tenantId}';
      SET app.user_id = '${A.userId}';
      INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint, created_by, created_mfa_at, cooling_off_until)
        VALUES ('${PAYOUT_A}', '${A.tenantId}', 'Acme', 'Test Bank', 'VN', 'USD', '8899', decode(repeat('b2', 40), 'hex'), sha256('acme-bank'::bytea), '${A.userId}', now(), now());
      INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
        VALUES ('${PAYLINK_A}', '${A.tenantId}', 'URL', 'Acme link', '${LINK_URL}', '${A.userId}');
      RESET ROLE;
      -- The 24-hour cooling-off of a new bank account is not under test here.
      ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
      SET ROLE app_platform;
      UPDATE payout_account SET status = 'ACTIVE', created_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour',
        activated_at = now() - interval '1 hour', activated_by = '${A.userId}' WHERE id = '${PAYOUT_A}';
      RESET ROLE;
      ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;

      SET ROLE app_user;
      ${quote(A, QUOTE_A, 'tok-acme-review-000000001', 250000, PAYOUT_A)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('${PLAN_A}', '${A.tenantId}', '${QUOTE_A}', 'USD', 250000,
          '[{"seq":1,"kind":"DEPOSIT","label":"Wire deposit","amount_minor":100000},{"seq":2,"kind":"BALANCE","label":"Wire balance","amount_minor":100000},{"seq":3,"kind":"CUSTOM","label":"Link tooling","amount_minor":50000}]', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by) VALUES
        ('${WIRE}', '${A.tenantId}', '${PLAN_A}', '${QUOTE_A}', 1, 'DEPOSIT', 'x', 'BANK_TRANSFER', '${PAYOUT_A}', 'BT-7Q4M9XK2', 'USD', 1, now() + interval '14 days', 'idem-review-wire-00001', '${A.userId}'),
        ('${WIRE_PARTIAL}', '${A.tenantId}', '${PLAN_A}', '${QUOTE_A}', 2, 'BALANCE', 'x', 'BANK_TRANSFER', '${PAYOUT_A}', 'BT-8R5N2YL3', 'USD', 1, now() + interval '14 days', 'idem-review-wire-00002', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${LINK}', '${A.tenantId}', '${PLAN_A}', '${QUOTE_A}', 3, 'CUSTOM', 'x', 'PAYMENT_LINK', '${PAYLINK_A}', 'USD', 1, now() + interval '14 days', 'idem-review-link-00001', '${A.userId}');

      SET app.tenant_id = '${C.tenantId}';
      SET app.user_id = '${C.userId}';
      INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, credential_last4, connected_by)
        VALUES ('${CONN_C}', '${C.tenantId}', 'AIRWALLEX', 'DIRECT', decode(repeat('a1', 32), 'hex'), 'AW99', '${C.userId}');
      RESET ROLE;
      SET ROLE app_platform;
      INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status) VALUES ('${C.tenantId}', '${CONN_C}', 'PAYMENTS', 'ACTIVE');
      RESET ROLE;
      SET ROLE app_user;
      ${quote(C, QUOTE_C, 'tok-casa-review-000000001', 60000)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('${PLAN_C}', '${C.tenantId}', '${QUOTE_C}', 'USD', 60000, '[{"seq":1,"kind":"DEPOSIT","label":"Card deposit","amount_minor":60000}]', '${C.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${PSP}', '${C.tenantId}', '${PLAN_C}', '${QUOTE_C}', 1, 'DEPOSIT', 'x', 'PSP', '${CONN_C}', 'AIRWALLEX', 'USD', 1, now() + interval '14 days', 'idem-review-psp-000001', '${C.userId}');
      RESET ROLE;
      SET ROLE app_platform;
      UPDATE psp_connection SET status = 'SUSPENDED', suspended_reason = 'Chargeback review' WHERE id = '${CONN_C}';
      RESET ROLE;
      RESET app.tenant_id;
      RESET app.user_id;
    `)
  }, 120_000)

  afterEach(close)
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it.each([
    ['bank transfer', WIRE],
    ['payment link', LINK],
  ])('without a payment provider, a pending %s request can be shared, and the share is stored', async (_name, requestId) => {
    posts = []
    await open(A, requestId)
    expect.soft(document.querySelector('[data-rd26-banner]')).toBeNull()
    expect.soft(host.textContent).not.toMatch(/Payment channel restricted|(Configure|Go to) PSP/)
    expect(trigger('share').disabled).toBe(false)

    expect(await storedShares(requestId)).toBe(0)
    await click(trigger('share'))
    await click(get('[data-pr-confirm-submit="share"]'))
    await waitFor(() => expect(document.body.textContent).toContain('Payment share receipt generated'))
    expect(posts).toEqual([{ path: `/api/payment-requests/${requestId}/share`, status: 200 }])
    expect(await storedShares(requestId)).toBe(1)
  })

  it.each([
    ['bank transfer', WIRE],
    ['payment link', LINK],
  ])('without a payment provider, Remind on a pending %s request is disabled because of e-mail, not the provider', async (_name, requestId) => {
    await open(A, requestId)
    expect(trigger('remind').disabled).toBe(true)
    expect(reasonFor('remind')).toMatch(/e-?mail/i)
    expect(reasonFor('remind')).not.toMatch(/PSP|payment channel/i)
  })

  it('a pending PSP request without a usable provider connection still cannot be shared, and says why', async () => {
    await open(C, PSP)
    expect(host.textContent).toContain('Pending Payment')
    expect(trigger('share').disabled).toBe(true)
    expect(reasonFor('share')).toMatch(/PSP|payment channel/i)
    expect(get('[data-rd26-banner] a').getAttribute('href')).toBe('/settings/payments')
  })

  it('another workspace cannot share the request, and nothing is stored', async () => {
    const before = await storedShares(WIRE)
    ctx.session = C
    const path = `/api/payment-requests/${WIRE}/share`
    const res = await share(post(path, '{"channel":"portal"}'), { params: Promise.resolve({ requestId: WIRE }) })
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ error: 'not_found' })
    expect(await storedShares(WIRE)).toBe(before)
  })

  it('"Refresh status now" shows paid in full after the rest was recorded elsewhere', async () => {
    await recordWire('40000', 'SWIFT-REVIEW-001')
    await open(A, WIRE_PARTIAL)
    expect(amountFor('Reconciled Amount')).toBe('USD 400.00')
    expect(amountFor('Outstanding Balance')).toBe('USD 600.00')

    await recordWire('60000', 'SWIFT-REVIEW-002')
    const refresh = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Refresh status now')
    if (!refresh) throw new Error('missing refresh button')
    await click(refresh)
    await waitFor(() => expect(amountFor('Outstanding Balance')).toBe('USD 0.00'))
    expect(amountFor('Reconciled Amount')).toBe('USD 1,000.00')
    expect(get('[data-timeline-step="PAID"]').getAttribute('data-timeline-status')).toBe('completed')
    expect(host.textContent).not.toContain('Partially Paid')
  })

  const refreshNow = async () => {
    const refresh = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Refresh status now')
    if (!refresh) throw new Error('missing refresh button')
    await click(refresh)
  }

  it('"Refresh status now" shows a partial payment recorded elsewhere', async () => {
    await open(A, WIRE)
    expect(amountFor('Outstanding Balance')).toBe('USD 1,000.00')

    await recordWire('40000', 'SWIFT-REVIEW-003', WIRE)
    await refreshNow()
    await waitFor(() => expect(amountFor('Outstanding Balance')).toBe('USD 600.00'))
    expect(amountFor('Reconciled Amount')).toBe('USD 400.00')
  })

  it('"Refresh status now" on a request disputed since it was opened shows what a reload shows', async () => {
    await open(C, PSP)
    expect(amountFor('Reconciled Amount')).toBe('USD 0.00')

    await tdb.admin.exec(`
      SET ROLE app_platform;
      UPDATE payment_request SET status = 'PROCESSING' WHERE id = '${PSP}';
      UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = '${PSP}';
      INSERT INTO dispute (tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, opened_at)
        VALUES ('${C.tenantId}', '${PSP}', 'AIRWALLEX', 'dp_review_1', 'USD', 60000, now());
      UPDATE payment_request SET status = 'DISPUTED' WHERE id = '${PSP}';
      RESET ROLE;
    `)
    await refreshNow()
    await waitFor(() => expect(amountFor('Reconciled Amount')).toBe('USD 600.00'))
    expect(amountFor('Outstanding Balance')).toBe('USD 0.00')
  })

  it('Copy Link puts the stored URL on the clipboard byte for byte, including a UUID in it', async () => {
    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    await open(A, LINK)
    await click(trigger('copy'))
    await click(get('[data-pr-confirm-submit="copy"]'))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    expect(writeText.mock.calls[0]?.[0]).toBe(LINK_URL)
  })
})
