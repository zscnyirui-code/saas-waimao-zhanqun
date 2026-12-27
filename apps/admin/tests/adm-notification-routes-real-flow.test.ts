// A6-03: the two merchant events that must not be missed or doubled, raised by the real routes: money marked as received
// and a site going live. Real migrations; only the session and the mail provider are stood in for.
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ requireSession: async () => ctx.session, currentSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as markOffline } from '@/app/api/payment-requests/[requestId]/mark-offline/route'
import { POST as marketing } from '@/app/api/r3/marketing/route'
import { MORE_EVENTS } from '@/app/settings/notify-preferences/more-events-panel'
import { configureStorefrontPublishTarget, resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { sweepNotifications } from '@/server/notification-sweep'

const uid = (n: number) => `a6000000-1226-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), userId: uid(11) }
const [B, ADMIN, FINANCE, SALES, EDITOR, OTHER, SITE, QUOTE, PLAN, LINK, PAYLINK, INQUIRY] = [2, 12, 13, 14, 15, 16, 21, 41, 51, 62, 23, 31].map(
  uid,
) as string[] as [string, string, string, string, string, string, string, string, string, string, string, string]
const ORIGIN = 'https://admin.neutral-host.test'

describe('A6-03 events raised by real routes', () => {
  let tdb: TestDb
  let staticRoot = ''
  const mails: { to: string[]; subject: string }[] = []
  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(text, params)).rows
    })
  const notified = async (event: string) =>
    (
      await sql<{ user_id: string; emails: number }>(
        `SELECT n.user_id, (SELECT count(*)::int FROM notification_delivery d WHERE d.notification_id = n.id) AS emails
           FROM notification n WHERE n.event_type = $1 ORDER BY n.user_id`,
        [event],
      )
    ).map((r) => [r.user_id, r.emails])
  const sweepTwice = async () => {
    const db = createEntryDb(tdb.appDriver, 'worker')
    await sweepNotifications(db)
    await sweepNotifications(db)
  }
  const mailsTo = (user: string) => mails.filter((m) => m.to[0] === `${user}@example.invalid`).length

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'residential-agent.com')
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'a6-routes-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      mails.push(JSON.parse(init.body))
      return Response.json({ id: `mail-${mails.length}` })
    })
    configureStorefrontPublishTarget(null)
    resetDefaultStorefrontPublishBundle()
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A.tenantId}', 'a6r-a', 'Acme', 'Acme', 'VN', 'lighting', '1.0', 'ACTIVE'),
        ('${B}', 'a6r-b', 'Other', 'Other', 'MY', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES
        ${[A.userId, ADMIN, FINANCE, SALES, EDITOR, OTHER].map((u) => `('${u}', '${u}@example.invalid', 'Member', 'en')`).join(',')};
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${A.tenantId}', '${ADMIN}', 'ADMIN', 'ACTIVE'),
        ('${A.tenantId}', '${FINANCE}', 'FINANCE', 'ACTIVE'), ('${A.tenantId}', '${SALES}', 'SALES', 'ACTIVE'),
        ('${A.tenantId}', '${EDITOR}', 'EDITOR', 'ACTIVE'), ('${B}', '${OTHER}', 'OWNER', 'ACTIVE');
      INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES
        ('${A.tenantId}', '${FINANCE}', 'payment.succeeded', '{}'), ('${A.tenantId}', '${ADMIN}', 'site.published', '{}');
      INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ('${SITE}', '${A.tenantId}', 'en', ARRAY['en']);
      INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
        VALUES ('a6r-a.residential-agent.com', '${A.tenantId}', '${SITE}', NULL, 'SUBDOMAIN_ONLY');
      INSERT INTO payment_link_domain (host, provider_label) VALUES ('buy.stripe.com', 'Stripe') ON CONFLICT DO NOTHING;
      INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, buyer_country, message, idempotency_key)
        VALUES ('${INQUIRY}', '${A.tenantId}', 'EMAIL', 'Buyer', 'buyer@example.invalid', 'DE', 'Need panels', 'idem-a6r-inquiry-0001');
      RESET ROLE;

      SET ROLE app_user;
      SET app.tenant_id = '${A.tenantId}';
      SET app.user_id = '${A.userId}';
      INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
        VALUES ('${PAYLINK}', '${A.tenantId}', 'URL', 'Acme link', 'https://buy.stripe.com/a6-link-1', '${A.userId}');
      SET app.user_id = '${SALES}';
      INSERT INTO quote (id, tenant_id, kind, currency, inquiry_id, created_by) VALUES ('${QUOTE}', '${A.tenantId}', 'PROFORMA', 'USD', '${INQUIRY}', '${SALES}');
      INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
        VALUES ('${A.tenantId}', '${QUOTE}', 'Panel light', 1, 50000, 'MANUAL');
      SET app.user_id = '${A.userId}';
      UPDATE quote SET status = 'SENT', approved_by = '${A.userId}', valid_until = now() + interval '30 days',
        public_token_hash = sha256(convert_to('tok-a6r-quote-0000000001', 'UTF8')) WHERE id = '${QUOTE}';
      INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${A.tenantId}', '${QUOTE}', '{"seller":"x"}');
      SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
      SET CONSTRAINTS quote_issued_has_version DEFERRED;
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('${PLAN}', '${A.tenantId}', '${QUOTE}', 'USD', 50000, '[{"seq":1,"kind":"DEPOSIT","label":"Deposit","amount_minor":50000}]', '${A.userId}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${LINK}', '${A.tenantId}', '${PLAN}', '${QUOTE}', 1, 'DEPOSIT', 'Deposit', 'PAYMENT_LINK', '${PAYLINK}', 'USD', 50000, now() + interval '14 days', 'idem-a6r-link-000001', '${A.userId}');
      RESET ROLE;
      RESET app.tenant_id;
      RESET app.user_id;
    `)
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  })

  it('tells owner, finance and the quote author about received money once each, and mails those who kept e-mail on', async () => {
    const post = () => {
      ctx.session = A
      return markOffline(
        new Request(`http://localhost/api/payment-requests/${LINK}/mark-offline`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: 'http://localhost', host: 'localhost' },
          body: JSON.stringify({ bankReference: 'A6WIRE1', receivedAmountMinor: '50000', note: 'seen on the statement' }),
        }),
        { params: Promise.resolve({ requestId: LINK }) },
      )
    }
    expect((await post()).status).toBe(200)
    expect((await post()).status).toBe(409)
    await sweepTwice()
    expect(await notified('payment.succeeded')).toEqual([
      [A.userId, 1],
      [FINANCE, 0],
      [SALES, 1],
    ])
    expect([A.userId, FINANCE, SALES, ADMIN, EDITOR, OTHER].map(mailsTo)).toEqual([1, 0, 1, 0, 0, 0])
  })

  it('tells owner and admins that the site went live, once, when the publish route succeeds', async () => {
    ctx.session = A
    const body = new FormData()
    for (const [k, v] of Object.entries({
      action: 'create_campaign',
      campaignName: 'Notice Launch',
      channel: 'LINKEDIN_ADS',
      campaignType: 'NEW_PRODUCT',
      objective: 'RFQ_LEAD_GEN',
      startDate: '2027-09-01',
      endDate: '2027-09-30',
      headline: 'Notice launch headline',
      utmCampaign: `notice-${randomUUID().slice(0, 8)}`,
      autoCreateLanding: 'true',
    }))
      body.set(k, v)
    const res = await marketing(new Request(`${ORIGIN}/api/r3/marketing`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json' }, body }))
    expect(res.status).toBeLessThan(400)
    expect(await sql(`SELECT 1 AS x FROM site_release WHERE status = 'LIVE'`)).toHaveLength(1)
    await sweepTwice()
    expect(await notified('site.published')).toEqual([
      [A.userId, 1],
      [ADMIN, 0],
    ])
    expect([A.userId, ADMIN, EDITOR, OTHER].map(mailsTo)).toEqual([2, 0, 0, 0])
  }, 120_000)

  it('offers no switch for an event nothing in the product raises', () => {
    expect([...MORE_EVENTS]).toEqual(['payment.succeeded', 'kyb.decided', 'certificate.expiring', 'domain.status_changed', 'wallet.empty', 'budget.reached'])
  })
})
