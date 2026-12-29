// Batch 50: what the customer drawer says about one buyer, from the stored rows: messages, withdrawal, expiry, money
// received per currency, quote acceptance and possible duplicates. Real migrations and handlers; only the session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { loadCustomerRows } from '@/app/customers/customer-rows'
import { DrawerDuplicates } from '@/app/customers/drawer-duplicates'
import en from '@/app/customers/open-deals/en.json'
import { NewDeal } from '@/app/customers/open-deals/new-deal'
import { readCustomerTimeline } from '@/server/customer-timeline'
import { readFollowUpDateHref } from '@/server/follow-up-date-link'
import { parsePatchMerchantInquiryInput, patchMerchantInquiry } from '@/server/merchant-inquiry-patch-events'
import { withdrawMerchantQuote } from '@/server/quote-list'

describe('customer history', () => {
  let tdb: TestDb
  type Member = { tenantId: string; userId: string }
  let a: Member
  let b: Member
  let anna: string
  let ben: string
  let gmail1: string

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    let withdrawn = ''
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const id = async (sql: string, p: unknown[]) => ((await tx.query<{ id: string }>(sql, p)).rows[0] as { id: string }).id
      const owner = async (slug: string) => {
        const tenantId = await id(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
        const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
        return { tenantId, userId }
      }
      a = await owner('acme')
      b = await owner('other')
      const t = a.tenantId
      await tx.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [t, a.userId])
      const company = await id("INSERT INTO company (tenant_id, name) VALUES ($1, 'Schmidt Licht GmbH') RETURNING id", [t])
      const contact = (name: string, email: string, companyId: string | null) =>
        id('INSERT INTO contact (tenant_id, name, email, company_id) VALUES ($1, $2, $3, $4) RETURNING id', [t, name, email, companyId])
      anna = await contact('Anna', 'anna@buyer50.test', company)
      ben = await contact('Ben', 'ben@buyer50.test', null)
      gmail1 = await contact('Gil', 'gil@gmail.com', null)
      await contact('Gus', 'gus@gmail.com', null)
      const inquiryId = await id(
        `INSERT INTO inquiry (tenant_id, contact_id, channel, buyer_name, buyer_email, message, idempotency_key)
         VALUES ($1, $2, 'EMAIL', 'Anna', 'anna@buyer50.test', 'Need panels', 'idem-b50-inquiry') RETURNING id`,
        [t, anna],
      )
      const issued = async (currency: string, amount: number, validFor: string) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const quoteId = await id("INSERT INTO quote (tenant_id, kind, currency, inquiry_id) VALUES ($1, 'PROFORMA', $2, $3) RETURNING id", [
          t,
          currency,
          inquiryId,
        ])
        await tx.query(
          "INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES ($1, $2, 'Panel', 1, $3, 'MANUAL')",
          [t, quoteId, amount],
        )
        await tx.query('SET LOCAL ROLE app_user')
        await tx.query(
          `UPDATE quote SET status = 'SENT', approved_by = $2, valid_until = now() + $3::interval,
             public_token_hash = sha256(convert_to(id::text, 'UTF8')) WHERE id = $1`,
          [quoteId, a.userId, validFor],
        )
        await tx.query(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1, $2, '{"seller":"Fixture"}')`, [t, quoteId])
        await tx.query('SET CONSTRAINTS quote_issued_has_version IMMEDIATE')
        await tx.query('SET CONSTRAINTS quote_issued_has_version DEFERRED')
        await tx.query('SET LOCAL ROLE app_platform')
        return quoteId
      }
      const paid = await issued('USD', 1260000, '30 days')
      withdrawn = await issued('EUR', 50000, '30 days')
      await issued('USD', 70000, '1 millisecond')
      // only the buyer's own link accepts
      await tx.query("SELECT set_config('app.buyer_token', $1, true)", [paid])
      await tx.query('SET LOCAL ROLE app_public')
      await tx.query("UPDATE quote SET status = 'ACCEPTED' WHERE id = $1", [paid])
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO quote_comment (tenant_id, quote_id, body, created_at) VALUES ($1, $2, 'Please change the quantity to 1200', now() + interval '1 minute')",
        [t, paid],
      )
      const planId = await id(
        `INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones, created_by)
         VALUES ($1, $2, 'USD', 1260000, '[{"seq":1,"kind":"CUSTOM","label":"Deposit","amount_minor":1260000}]', $3) RETURNING id`,
        [t, paid, a.userId],
      )
      await tx.query("INSERT INTO payment_link_domain (host, provider_label) VALUES ('pay.b50.invalid', 'B50')")
      const linkId = await id(
        "INSERT INTO payment_link (tenant_id, kind, label, url, created_by) VALUES ($1, 'URL', 'Link', 'https://pay.b50.invalid/x', $2) RETURNING id",
        [t, a.userId],
      )
      const requestId = await id(
        `INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id,
           currency, amount_minor, expires_at, idempotency_key, created_by)
         VALUES ($1, $2, $3, 1, 'CUSTOM', 'Deposit', 'PAYMENT_LINK', $4, 'USD', 1260000, now() + interval '14 days', 'idem-b50-payment', $5) RETURNING id`,
        [t, planId, paid, linkId, a.userId],
      )
      await tx.query('SET LOCAL ROLE app_user')
      await tx.query("UPDATE payment_request SET status = 'SUCCEEDED', reconciled_by = $2, reconcile_note = 'on the statement' WHERE id = $1", [
        requestId,
        a.userId,
      ])
    })
    await withdrawMerchantQuote(createEntryDb(tdb.appDriver, 'admin'), a, withdrawn)
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('the timeline includes the buyer message, the withdrawal and the expiry', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const events = (await readCustomerTimeline(db, a, anna))?.events ?? []
    const kinds = events.map((e) => e.kind)
    expect(kinds).toEqual(expect.arrayContaining(['quoteMessage', 'quoteWithdrawn', 'quoteExpired', 'quoteAccepted', 'paymentReceived']))
    expect(kinds.filter((k) => k === 'quoteExpired')).toHaveLength(1)
    expect(events.find((e) => e.kind === 'quoteMessage')?.text).toBe('Please change the quantity to 1200')
    expect(await readCustomerTimeline(db, b, anna)).toBeNull()
  })

  it('shows confirmed money per currency, acceptance, and suggests only safe duplicates', async () => {
    const rows = (await loadCustomerRows(a))?.rows ?? []
    const row = (id: string) => rows.find((r) => r.id === id)
    expect(row(anna)?.revenueDisplay).toBe('USD 12,600.00')
    expect(row(anna)?.acceptance).toEqual({ accepted: 1, sent: 3 })
    expect(row(ben)?.revenueDisplay).toBe('—')
    expect(row(anna)?.duplicates?.map((d) => d.id)).toEqual([ben])
    expect(row(ben)?.duplicates?.map((d) => d.id)).toEqual([anna])
    expect(row(gmail1)?.duplicates).toEqual([])
    expect((await loadCustomerRows(b))?.rows).toEqual([])
  })
  it('offers the merge next to a match, and only to members who may merge', async () => {
    const row = (await loadCustomerRows(a))?.rows.find((r) => r.id === anna)
    if (!row) throw new Error('row missing')
    for (const [locale, merge] of [
      ['en', 'Merge this one'],
      ['zh-CN', '合并这一条'],
    ] as const) {
      const allowed = renderToStaticMarkup(createElement(DrawerDuplicates, { row, locale, canMerge: true }))
      expect(allowed).toContain('ben@buyer50.test')
      expect(allowed).toContain(merge)
      const readOnly = renderToStaticMarkup(createElement(DrawerDuplicates, { row, locale, canMerge: false }))
      expect(readOnly).toContain('ben@buyer50.test')
      expect(readOnly).not.toContain(merge)
    }
  })

  it('an inquiry links to the follow-up date form, which opens with that buyer chosen', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const inquiry = (await readCustomerTimeline(db, a, anna))?.events.find((e) => e.kind === 'inquiry')
    const inquiryId = inquiry?.href?.split('/').at(-1) as string
    expect(await readFollowUpDateHref(db, a, inquiryId)).toBe(`/customers/open-deals?contact=${anna}`)
    await expect(readFollowUpDateHref(db, b, inquiryId)).rejects.toThrow()
    const contacts = [{ id: anna, label: 'Anna' }]
    const form = renderToStaticMarkup(createElement(NewDeal, { t: en.create, contacts, contactId: anna }))
    expect(form).toContain('type="date"')
    expect(form).toContain(`value="${anna}" selected=""`)
    expect(renderToStaticMarkup(createElement(NewDeal, { t: en.create, contacts }))).not.toContain('type="date"')
  })
  it('a lost inquiry shows in the timeline with its reason, and the customer counts as lost until it is reopened', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const stage = async (id: string) => (await loadCustomerRows(a))?.rows.find((r) => r.id === id)?.stage
    let inquiryId = ''
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO inquiry (tenant_id, contact_id, channel, buyer_name, buyer_email, message, idempotency_key, status)
         VALUES ($1, $2, 'EMAIL', 'Gil', 'gil@gmail.com', 'Need tubes', 'idem-b50-lost-inquiry', 'IN_PROGRESS') RETURNING id`,
        [a.tenantId, gmail1],
      )
      inquiryId = rows[0]?.id as string
    })
    expect(await stage(gmail1)).toBe('active')
    const input = parsePatchMerchantInquiryInput({ status: 'LOST', note: 'Chose a cheaper supplier, mail li@rival.test' })
    if (!input) throw new Error('input')
    await patchMerchantInquiry(db, a, inquiryId, input)
    expect(await stage(gmail1)).toBe('lost')
    const lost = (await readCustomerTimeline(db, a, gmail1))?.events.find((e) => e.kind === 'inquiryLost')
    expect(lost).toMatchObject({ href: `/inquiries/${inquiryId}`, text: 'Chose a cheaper supplier, mail li@rival.test' })
    // won still comes first, and another open inquiry keeps the customer active
    expect(await stage(anna)).not.toBe('lost')
    const again = parsePatchMerchantInquiryInput({ status: 'IN_PROGRESS' })
    if (!again) throw new Error('input')
    await patchMerchantInquiry(db, a, inquiryId, again)
    expect(await stage(gmail1)).toBe('active')
  })
})
