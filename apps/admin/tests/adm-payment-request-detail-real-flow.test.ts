// @vitest-environment happy-dom
// Page item #83 /quotes/payments/[requestId]: the server-rendered page over stored rows, real migrations and the real `admin` database entry.
// Expected values are read back from the database, so the page can only pass by showing what is stored.
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ requireSession: async () => ctx.session, currentSession: async () => ctx.session }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

import { GET as getDetail } from '@/app/api/payment-requests/[requestId]/route'
import en from '@/app/quotes/payments/[requestId]/messages.en.json'
import PaymentRequestDetailPage from '@/app/quotes/payments/[requestId]/page'

const A = { tenantId: '3a000000-0000-4000-8000-000000000001', userId: '3a000000-0000-4000-8000-000000000011' }
const B = { tenantId: '3b000000-0000-4000-8000-000000000001', userId: '3b000000-0000-4000-8000-000000000011' }
const WIRE_A = '3a000000-0000-4000-8000-000000000061'
const LINK_A = '3a000000-0000-4000-8000-000000000062'
const LINK_B = '3b000000-0000-4000-8000-000000000061'
const MISSING = '3c000000-0000-4000-8000-000000000061'
const WIRE_REFERENCE = 'BT-7Q4M9XK2'
const URL_A = 'https://buy.stripe.com/acme-link-1'
const URL_B = 'https://buy.stripe.com/other-link-1'

type Stored = { quote_number: string; sent_at: Date; transfer_reference: string | null; checkout_url: string | null }

describe('#83 payment request detail page', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>

  /** Renders what the server sends for the page body, before any browser script runs. */
  const open = async (session: typeof A, requestId: string) => {
    ctx.session = session
    const page = (await PaymentRequestDetailPage({ params: Promise.resolve({ requestId }) })) as ReactElement<{ children: ReactNode }>
    const body = document.createElement('div')
    body.innerHTML = renderToStaticMarkup(page.props.children)
    return body
  }

  const section = (body: Element, selector: string) => {
    const found = body.querySelector(selector)
    if (!found) throw new Error(`missing ${selector} in: ${body.textContent}`)
    return found
  }
  /** Text of the innermost row that holds the label, without the label itself. */
  const row = (body: Element, label: string) => {
    const holder = Array.from(body.querySelectorAll('*')).filter((el) => el.textContent?.trim() === label && el.parentElement?.textContent?.trim() !== label)[0]
    if (!holder?.parentElement) throw new Error(`missing row "${label}" in: ${body.textContent}`)
    return (holder.parentElement.textContent ?? '').replace(label, '').trim()
  }
  const stored = async (session: typeof A, requestId: string): Promise<Stored> =>
    db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<Stored>(
        `SELECT q.number AS quote_number, q.sent_at, p.transfer_reference, p.checkout_url
           FROM payment_request p JOIN quote q ON q.tenant_id = p.tenant_id AND q.id = p.quote_id WHERE p.id = $1`,
        [requestId],
      )
      const found = res.rows[0]
      if (!found) throw new Error('fixture row missing')
      return found
    })
  const logEvent = (session: typeof A, requestId: string, action: string, summary: string) =>
    db.asTenant({ ...session, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES (app_tenant_id(), 'USER', app_user_id(), $1, 'payment_request', $2::uuid, $3::jsonb)`,
        [action, requestId, JSON.stringify({ summary })],
      ),
    )

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)

    const quote = (t: typeof A, id: string, token: string, total: number, extraCols = '', extraVals = '') => `
      INSERT INTO quote (id, tenant_id, kind, currency${extraCols}) VALUES ('${id}', '${t.tenantId}', 'PROFORMA', 'USD'${extraVals});
      INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
        VALUES ('${t.tenantId}', '${id}', 'Panel light', 1, ${total}, 'MANUAL');
      UPDATE quote SET status = 'SENT', approved_by = '${t.userId}', valid_until = now() + interval '30 days',
        public_token_hash = sha256(convert_to('${token}', 'UTF8')) WHERE id = '${id}';
      INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${t.tenantId}', '${id}', '{"seller":"x"}');
      SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
      SET CONSTRAINTS quote_issued_has_version DEFERRED;`
    const QUOTE_A = '3a000000-0000-4000-8000-000000000041'
    const QUOTE_B = '3b000000-0000-4000-8000-000000000041'
    const PLAN_A = '3a000000-0000-4000-8000-000000000051'
    const PLAN_B = '3b000000-0000-4000-8000-000000000051'
    const PAYOUT_A = '3a000000-0000-4000-8000-000000000022'
    const PAYLINK_A = '3a000000-0000-4000-8000-000000000023'
    const PAYLINK_B = '3b000000-0000-4000-8000-000000000023'
    const INQUIRY_A = '3a000000-0000-4000-8000-000000000031'

    await tdb.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A.tenantId}', 'acme', 'Acme', 'Acme', 'VN', 'lighting', '1.0', 'ACTIVE'),
        ('${B.tenantId}', 'other', 'Other', 'Other', 'MY', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${A.userId}', 'owner@acme.test', 'Acme owner'), ('${B.userId}', 'owner@other.test', 'Other owner');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${B.tenantId}', '${B.userId}', 'OWNER', 'ACTIVE');
      INSERT INTO payment_link_domain (host, provider_label) VALUES ('buy.stripe.com', 'Stripe') ON CONFLICT DO NOTHING;
      INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, buyer_country, message, idempotency_key)
        VALUES ('${INQUIRY_A}', '${A.tenantId}', 'EMAIL', 'Nordic Lumen', 'buyer@nordic.test', 'DE', 'Need 500 panels', 'idem-real-inquiry-0001');
      RESET ROLE;

      SET ROLE app_user;
      SET app.tenant_id = '${A.tenantId}';
      SET app.user_id = '${A.userId}';
      INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint, created_by, created_mfa_at, cooling_off_until)
        VALUES ('${PAYOUT_A}', '${A.tenantId}', 'Acme', 'Test Bank', 'VN', 'USD', '8899', decode(repeat('b2', 40), 'hex'), sha256('acme-bank'::bytea), '${A.userId}', now(), now());
      INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
        VALUES ('${PAYLINK_A}', '${A.tenantId}', 'URL', 'Acme link', '${URL_A}', '${A.userId}');
      RESET ROLE;
      -- The 24-hour cooling-off of a new bank account is not under test here.
      ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
      SET ROLE app_platform;
      UPDATE payout_account SET status = 'ACTIVE', created_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour',
        activated_at = now() - interval '1 hour', activated_by = '${A.userId}' WHERE id = '${PAYOUT_A}';
      RESET ROLE;
      ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;

      SET ROLE app_user;
      ${quote(A, QUOTE_A, 'tok-acme-quote-0000000001', 150000, ', inquiry_id, payout_account_id', `, '${INQUIRY_A}', '${PAYOUT_A}'`)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('${PLAN_A}', '${A.tenantId}', '${QUOTE_A}', 'USD', 150000,
          '[{"seq":1,"kind":"DEPOSIT","label":"Wire deposit","amount_minor":100000},{"seq":2,"kind":"BALANCE","label":"Link balance","amount_minor":50000}]', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${WIRE_A}', '${A.tenantId}', '${PLAN_A}', '${QUOTE_A}', 1, 'DEPOSIT', 'Wire deposit', 'BANK_TRANSFER', '${PAYOUT_A}', '${WIRE_REFERENCE}', 'USD', 100000, now() + interval '14 days', 'idem-real-wire-000001', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${LINK_A}', '${A.tenantId}', '${PLAN_A}', '${QUOTE_A}', 2, 'BALANCE', 'Link balance', 'PAYMENT_LINK', '${PAYLINK_A}', 'USD', 50000, now() + interval '14 days', 'idem-real-link-000001', '${A.userId}');

      SET app.tenant_id = '${B.tenantId}';
      SET app.user_id = '${B.userId}';
      INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
        VALUES ('${PAYLINK_B}', '${B.tenantId}', 'URL', 'Other link', '${URL_B}', '${B.userId}');
      ${quote(B, QUOTE_B, 'tok-other-quote-000000001', 77700)}
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('${PLAN_B}', '${B.tenantId}', '${QUOTE_B}', 'USD', 77700, '[{"seq":1,"kind":"DEPOSIT","label":"Other deposit","amount_minor":77700}]', '${B.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${LINK_B}', '${B.tenantId}', '${PLAN_B}', '${QUOTE_B}', 1, 'DEPOSIT', 'Other deposit', 'PAYMENT_LINK', '${PAYLINK_B}', 'USD', 77700, now() + interval '14 days', 'idem-real-other-00001', '${B.userId}');
      RESET ROLE;
      RESET app.tenant_id;
      RESET app.user_id;
    `)
    await logEvent(A, WIRE_A, 'payment_request.reminded', 'Acme reminder noted by phone')
    await logEvent(B, LINK_B, 'payment_request.reminded', 'Other private reminder')
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('shows the stored wire reference, quote number, buyer and sent time, and no "partially unconnected" notice', async () => {
    const saved = await stored(A, WIRE_A)
    expect(saved.transfer_reference).toBe(WIRE_REFERENCE)
    expect(saved.quote_number).toBeTruthy()

    const body = await open(A, WIRE_A)
    expect(section(body, '[data-pr-amount]').textContent).toBe('USD 1,000.00')
    expect.soft(row(body, en.linkAttributes.transferReferenceLabel)).toBe(WIRE_REFERENCE)
    expect.soft(row(body, en.summary.quoteRefLabel)).toBe(saved.quote_number)
    expect.soft(row(body, en.summary.buyerLabel)).toBe('Nordic Lumen (buyer@nordic.test)')
    const sentAt = `${saved.sent_at.toISOString().slice(0, 16).replace('T', ' ')} UTC`
    expect.soft(section(body, '[data-pr-timeline]').textContent).toContain(sentAt)
    expect.soft(body.textContent).not.toContain(en.states.detailDegradedBadge)
  })

  it('lists the stored events, and says there are none when none are stored', async () => {
    const log = section(await open(A, WIRE_A), '[data-pr-event-log]')
    const items = Array.from(log.querySelectorAll('[data-pr-event-item]')).map((item) => item.textContent)
    expect.soft(items).toHaveLength(1)
    expect.soft(items[0] ?? '').toContain('payment_request.reminded')
    expect.soft(items[0] ?? '').toContain('Acme reminder noted by phone')

    const quiet = section(await open(A, LINK_A), '[data-pr-event-log]')
    expect(quiet.querySelectorAll('[data-pr-event-item]')).toHaveLength(0)
    expect(quiet.textContent).toContain(en.events.empty)
  })

  it('shows no link and disables Copy Link with a reason when no checkout URL is stored', async () => {
    expect((await stored(A, WIRE_A)).checkout_url).toBeNull()
    const body = await open(A, WIRE_A)
    expect.soft(section(body, '[data-pr-link-attributes]').textContent).not.toMatch(/https?:|trade-checkout|\.invalid/)
    expect.soft(body.innerHTML).not.toContain('trade-checkout')

    const copyLink = section(body, '[data-pr-action-trigger="copy"]')
    expect.soft(copyLink.hasAttribute('disabled')).toBe(true)
    const reasonId = copyLink.getAttribute('aria-describedby')
    const reason = Array.from(body.querySelectorAll('[id]')).find((el) => el.id === reasonId)
    expect.soft(reason?.textContent?.trim() ?? '').not.toBe('')
  })

  it('shows the stored link with Copy Link enabled, and invents no wire reference for it', async () => {
    expect((await stored(A, LINK_A)).transfer_reference).toBeNull()
    const body = await open(A, LINK_A)
    expect.soft(row(body, en.linkAttributes.checkoutUrlLabel)).toBe(URL_A)
    expect.soft(row(body, en.linkAttributes.domainLabel)).toBe('buy.stripe.com')
    expect.soft(section(body, '[data-pr-action-trigger="copy"]').hasAttribute('disabled')).toBe(false)
    expect.soft(row(body, en.linkAttributes.transferReferenceLabel)).not.toMatch(/[A-Z]{2,}-[A-Z0-9]+/)
  })

  it('another workspace’s request is not found and looks the same as one that does not exist', async () => {
    /** The page may answer with Next's 404 or with its own no-record state; it may never show a record. */
    const outcome = async (requestId: string) => {
      try {
        const body = await open(A, requestId)
        expect(body.innerHTML).not.toMatch(/Other deposit|other-link-1|Other private reminder|777\.00/)
        expect(body.querySelector('[data-pr-amount]')).toBeNull()
        return section(body, '[data-payment-request-detail-workbench]').getAttribute('data-workbench-state')
      } catch (error) {
        const digest = (error as { digest?: string }).digest
        if (digest !== 'NEXT_HTTP_ERROR_FALLBACK;404') throw error
        return digest
      }
    }
    const foreign = await outcome(LINK_B)
    expect(foreign).not.toBe('ready')
    expect(foreign).toBe(await outcome(MISSING))

    ctx.session = A
    const api = await getDetail(new Request('https://admin.example.test/'), { params: Promise.resolve({ requestId: LINK_B }) })
    expect(api.status).toBe(404)
    expect(await api.json()).toMatchObject({ error: 'not_found' })

    // Its own owner does see it, so the id is real.
    expect(section(await open(B, LINK_B), '[data-pr-amount]').textContent).toBe('USD 777.00')
  })
})
