// #73 payment requests, "Create request" by bank transfer. A payment request can only use the bank account that is on the
// quote, and sending a quote never put one there, so every bank-transfer request failed with 503.
// Real quote, send and payment-request routes, real site compile and storefront worker; only the session is injected.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDbMock } = vi.hoisted(() => ({ sessionRef: { current: null as AdminSession | null }, getDbMock: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({ currentSession: async () => sessionRef.current }))

import { POST as sendQuote } from '../src/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createQuote } from '../src/app/api/merchant/quotes/route'
import { POST as createRequest } from '../src/app/api/payment-requests/route'
import { assembleMerchantSiteSpecFromDb, compileAndCutoverStorefrontRelease, configureStorefrontPublishTarget } from '../src/server/merchant-site-compile'
import { createHomeDraft } from '../src/server/pages'

const uid = (n: number) => `8c000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), userId: uid(2) }
const B = { tenantId: uid(3), userId: uid(4) }
const USD = uid(11)
const USD_2 = uid(12)
const EUR = uid(13)
const OTHER_TENANT_USD = uid(14)
const ORIGIN = 'https://admin.example.test'
const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

function buildMinimalHomePage(): PageData {
  return {
    root: { props: { title: 'Aurora Lighting Export Hub', description: 'Industrial LED export manufacturing storefront.' } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'aurora-hero-1',
          _v: 1,
          headline: 'Aurora Lighting Export Hub',
          subheadline: 'Commercial & industrial lighting solutions.',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'aurora-inquiry-1',
          _v: 1,
          title: 'Request a Quote',
          extraFields: ['company', 'country'],
          submitLabel: 'Send Inquiry',
          consentText: 'We use your contact details solely to reply to this inquiry.',
          successMessage: 'Thank you. Your inquiry was submitted.',
        },
      },
    ],
  }
}

describe('#73 bank-transfer payment requests', () => {
  let fx: TestDb
  let adminDb: Db
  let edgeDb: Db
  const runtime = createPlatformBackendRuntime()

  // A payout account that has passed its 24 h cooling-off (aged with the guard off; a test cannot wait).
  async function addAccount(owner: typeof A, id: string, currency: string) {
    await fx.admin.exec(`
      SET ROLE app_user; SET app.tenant_id = '${owner.tenantId}'; SET app.user_id = '${owner.userId}';
      INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint, created_by, created_mfa_at, cooling_off_until)
        VALUES ('${id}', '${owner.tenantId}', 'Collect Co Ltd.', 'HSBC', 'MY', '${currency}', '8899', decode(repeat('b2', 40), 'hex'), sha256('${id}'::bytea), '${owner.userId}', now(), now());
      RESET ROLE; RESET app.tenant_id; RESET app.user_id;
      ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
      SET ROLE app_platform;
      UPDATE payout_account SET status = 'ACTIVE', created_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour',
        activated_at = now() - interval '1 hour', activated_by = '${owner.userId}' WHERE id = '${id}';
      RESET ROLE;
      ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;`)
  }

  async function sendNewQuote(currency: string) {
    const created = await createQuote(
      post('/api/merchant/quotes', {
        kind: 'QUOTE',
        currency,
        lines: [{ kind: 'ITEM', description: 'Linear 60W', quantity: '200', unit: 'pcs', unitPriceMinor: '3200' }],
      }),
    )
    const quoteId = ((await created.json()) as { quote: { id: string } }).quote.id
    const res = await sendQuote(post(`/api/merchant/quotes/${quoteId}/send`, {}), { params: Promise.resolve({ quoteId }) })
    expect(res.status).toBe(200)
    const sent = (await res.json()) as { buyerViewToken: string; buyerViewUrl: string }
    return { quoteId, ...sent }
  }

  const bankTransfer = async (quoteId: string, payoutAccountId?: string) => {
    const res = await createRequest(
      post('/api/payment-requests', {
        quoteId,
        method: 'BANK_TRANSFER',
        payoutAccountId,
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        idempotencyKey: `bank-${quoteId}-${payoutAccountId ?? 'none'}`,
      }),
    )
    return [res.status, ((await res.json()) as { code?: string }).code ?? 'ok'] as const
  }

  const rows = async (sql: string, params: unknown[]) =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<Record<string, unknown>>(sql, params)).rows
    })
  const accountOnQuote = async (quoteId: string) => (await rows('SELECT payout_account_id AS id FROM quote WHERE id = $1', [quoteId]))[0]?.id

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    adminDb = createEntryDb(fx.appDriver, 'admin')
    edgeDb = createEntryDb(fx.appDriver, 'edge')
    getDbMock.mockResolvedValue(adminDb)
    for (const [who, slug] of [
      [A, 'collect-co'],
      [B, 'other-co'],
    ] as const) {
      await fx.admin.exec(`
        SET ROLE app_platform;
        INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
          VALUES ('${who.tenantId}', '${slug}', 'Collect Co Ltd.', '收款公司', 'MY', 'lighting', '1.0', 'ACTIVE');
        INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${who.userId}', 'owner@${slug}.invalid', 'Owner', now());
        INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${who.tenantId}', '${who.userId}', 'OWNER', 'ACTIVE');
        RESET ROLE;`)
    }
    await addAccount(B, OTHER_TENANT_USD, 'USD')
    sessionRef.current = A

    configureStorefrontPublishTarget({ siteEngine: runtime.siteEngine })
    const siteId = await adminDb.asTenant({ ...A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1::uuid, 'en', ARRAY['en']::text[]) ON CONFLICT (tenant_id) DO NOTHING`, [
        A.tenantId,
      ])
      return (await tx.query<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1::uuid', [A.tenantId])).rows[0]?.id ?? ''
    })
    await createHomeDraft(adminDb, A, siteId, 'en', buildMinimalHomePage())
    const assembled = await assembleMerchantSiteSpecFromDb({ db: adminDb, session: A, siteId, activeLocale: 'en' })
    await compileAndCutoverStorefrontRelease({
      target: { siteEngine: runtime.siteEngine },
      repos: createPgDatabaseRepositories(adminDb),
      session: A,
      releaseId: 'rel-collect-1',
      assembled,
    })
  }, 180_000)

  afterAll(async () => {
    configureStorefrontPublishTarget(null)
    await fx?.close()
  })

  it('never takes another tenant’s account and says why a quote without one cannot be collected by bank', async () => {
    const early = await sendNewQuote('USD')
    expect(await accountOnQuote(early.quoteId)).toBeNull()
    expect(await bankTransfer(early.quoteId)).toEqual([412, 'precondition_failed'])
    expect(await bankTransfer(early.quoteId, OTHER_TENANT_USD)).toEqual([412, 'precondition_failed'])

    // an account added after sending cannot be attached to the frozen quote: still a clear refusal, not a 503
    await addAccount(A, EUR, 'EUR')
    await addAccount(A, USD, 'USD')
    expect(await bankTransfer(early.quoteId, USD)).toEqual([412, 'precondition_failed'])
    expect(await rows('SELECT id FROM payment_request WHERE quote_id = $1', [early.quoteId])).toEqual([])
  })

  it('puts the only account of the quote currency on the quote; the buyer sees the request and its amount', async () => {
    const quote = await sendNewQuote('USD')
    expect(await accountOnQuote(quote.quoteId)).toBe(USD)
    expect(await bankTransfer(quote.quoteId, EUR)).toEqual([412, 'precondition_failed'])
    expect(await bankTransfer(quote.quoteId)).toEqual([201, 'ok'])
    expect(
      await rows('SELECT payout_account_id AS account, amount_minor::text AS amount, currency FROM payment_request WHERE quote_id = $1', [quote.quoteId]),
    ).toEqual([{ account: USD, amount: '640000', currency: 'USD' }])

    const worker = createStorefrontWorker({ runtime, pgEdge: { edgeDb } })
    const res = await worker.fetch(new Request(`https://${new URL(quote.buyerViewUrl).hostname}/_api/quote/${quote.buyerViewToken}`))
    expect(res.status).toBe(200)
    const view = JSON.stringify(await res.json())
    expect(view).toContain('640000')
    expect(view).toContain('BANK_TRANSFER')
  })

  it('does not choose among several accounts of one currency', async () => {
    await addAccount(A, USD_2, 'USD')
    const quote = await sendNewQuote('USD')
    expect(await accountOnQuote(quote.quoteId)).toBeNull()
    expect(await bankTransfer(quote.quoteId, USD_2)).toEqual([412, 'precondition_failed'])
  })
})
