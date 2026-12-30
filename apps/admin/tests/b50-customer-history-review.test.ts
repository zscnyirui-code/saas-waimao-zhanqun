// Batch 50 review: the follow-up form beyond 200 contacts, duplicate suggestions that stay small and safe, lost versus live
// quotes, one owner per quote, what a restricted sales member sees, test payments, and sorting money of two currencies.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { loadOwnDealWorkspaceInDb } from '../../../packages/db-repositories/src/own-deal-create.ts'

const browser = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))

import { loadCustomerRows } from '@/app/customers/customer-rows'
import { DrawerDuplicates } from '@/app/customers/drawer-duplicates'
import en from '@/app/customers/open-deals/en.json'
import { NewDeal } from '@/app/customers/open-deals/new-deal'
import { SalesCustomersDesktop } from '@/components/desktop/sales-customers'
import type { DesktopCustomerRow } from '@/components/desktop/sales-view-state'
import { readCustomerTimeline } from '@/server/customer-timeline'

describe('customer history, review', () => {
  let tdb: TestDb
  type Member = { tenantId: string; userId: string }
  let a: Member
  let sales: Member
  const ids: Record<string, string> = {}

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.exec('ALTER TABLE psp_connection DISABLE TRIGGER USER; ALTER TABLE payment_request DISABLE TRIGGER USER;')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const id = async (sql: string, p: unknown[]) => ((await tx.query<{ id: string }>(sql, p)).rows[0] as { id: string }).id
      const t = await id(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ('acme', 'acme', 'acme', 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [],
      )
      const member = async (email: string, role: string) => {
        const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [t, userId, role])
        return { tenantId: t, userId }
      }
      a = await member('owner@seller.test', 'OWNER')
      sales = await member('sales@seller.test', 'SALES')
      await tx.query('UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1', [t])
      const contact = async (key: string, email: string, company: string | null, by: string = a.userId) => {
        const companyId = company
          ? ((await tx.query<{ id: string }>('SELECT id FROM company WHERE tenant_id = $1 AND name = $2', [t, company])).rows[0]?.id ??
            (await id('INSERT INTO company (tenant_id, name) VALUES ($1, $2) RETURNING id', [t, company])))
          : null
        ids[key] = await id('INSERT INTO contact (tenant_id, name, email, company_id, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id', [
          t,
          key,
          email,
          companyId,
          by,
        ])
      }
      // oldest first: more than 200 newer contacts follow
      await contact('oldest', 'old@oldbuyer.test', null)
      await tx.query(
        `INSERT INTO contact (tenant_id, name, email, updated_at)
         SELECT $1, 'f' || n, 'f' || n || '@f' || n || '.test', now() + interval '1 day' FROM generate_series(1, 205) n`,
        [t],
      )
      for (let n = 1; n <= 7; n += 1) await contact(`na${n}`, `na${n}@n${n}.test`, 'N/A')
      for (let n = 1; n <= 7; n += 1) await contact(`big${n}`, `big${n}@b${n}.test`, 'Big Co')
      await contact('hot1', 'h1@hotmail.de', null)
      await contact('hot2', 'h2@hotmail.de', null)
      await contact('yun1', 'y1@139.com', null)
      await contact('yun2', 'y2@139.com', null)
      await contact('own1', 'o1@seller.test', null)
      await contact('own2', 'o2@seller.test', null)
      await contact('accepted', 'ac@acc.test', null)
      await contact('open', 'op@opn.test', null)
      await contact('other', 'ot@oth.test', null)
      await contact('mine', 'mi@min.test', null, sales.userId)

      await tx.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [t, a.userId])
      const inquiry = (contactId: string, key: string, status: string) =>
        id(
          `INSERT INTO inquiry (tenant_id, contact_id, channel, buyer_name, message, idempotency_key, status)
           VALUES ($1, $2, 'EMAIL', 'Buyer', 'Need panels', $3, $4) RETURNING id`,
          [t, contactId, `idem-b50-review-${key}`, status],
        )
      const quote = async (inquiryId: string | null, contactId: string | null, currency: string, status: string, by: string = a.userId) => {
        await tx.query("SELECT set_config('app.user_id', $1, true)", [by])
        const quoteId = await id(
          "INSERT INTO quote (tenant_id, kind, currency, inquiry_id, contact_id, created_by) VALUES ($1, 'PROFORMA', $2, $3, $4, $5) RETURNING id",
          [t, currency, inquiryId, contactId, by],
        )
        await tx.query(
          "INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES ($1, $2, 'Panel', 1, 1000, 'MANUAL')",
          [t, quoteId],
        )
        await tx.query("SELECT set_config('app.user_id', $1, true)", [a.userId])
        await tx.query('SET LOCAL ROLE app_user')
        await tx.query(
          `UPDATE quote SET status = 'SENT', approved_by = $2, valid_until = now() + interval '30 days',
             public_token_hash = sha256(convert_to(id::text, 'UTF8')) WHERE id = $1`,
          [quoteId, a.userId],
        )
        await tx.query(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1, $2, '{"seller":"Fixture"}')`, [t, quoteId])
        await tx.query('SET CONSTRAINTS quote_issued_has_version IMMEDIATE')
        await tx.query('SET CONSTRAINTS quote_issued_has_version DEFERRED')
        if (status === 'ACCEPTED') {
          await tx.query("SELECT set_config('app.buyer_token', $1, true)", [quoteId])
          await tx.query('SET LOCAL ROLE app_public')
          await tx.query("UPDATE quote SET status = 'ACCEPTED' WHERE id = $1", [quoteId])
        }
        await tx.query('SET LOCAL ROLE app_platform')
        return quoteId
      }
      await inquiry(ids.accepted as string, 'acc', 'LOST')
      await quote(null, ids.accepted as string, 'USD', 'ACCEPTED')
      await inquiry(ids.open as string, 'opn', 'LOST')
      await quote(null, ids.open as string, 'EUR', 'SENT')
      // the inquiry is one contact's, the quote was made for another
      const theirs = await inquiry(ids.other as string, 'oth', 'QUOTED')
      await quote(theirs, ids.big1 as string, 'USD', 'SENT')
      const mineQuote = await quote(null, ids.mine as string, 'USD', 'SENT', sales.userId)

      const planId = await id(
        `INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones, created_by)
         VALUES ($1, $2, 'USD', 1000, '[{"seq":1,"kind":"CUSTOM","label":"Deposit","amount_minor":1000}]', $3) RETURNING id`,
        [t, mineQuote, a.userId],
      )
      const connection = await id(
        `INSERT INTO psp_connection (tenant_id, provider, adapter, mode, credentials_enc, credential_last4, connected_by)
         VALUES ($1, 'AIRWALLEX', 'DIRECT', 'TEST', decode(repeat('a1', 32), 'hex'), 'AW99', $2) RETURNING id`,
        [t, a.userId],
      )
      await tx.query(
        `INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
           livemode, currency, amount_minor, status, paid_at, expires_at, idempotency_key, created_by)
         VALUES ($1, $2, $3, 1, 'CUSTOM', 'Deposit', 'PSP', $4, 'AIRWALLEX', false, 'USD', 1000, 'SUCCEEDED', now(),
           now() + interval '14 days', 'idem-b50-review-payment', $5)`,
        [t, planId, mineQuote, connection, a.userId],
      )
    })
    await tdb.admin.exec('ALTER TABLE psp_connection ENABLE TRIGGER USER; ALTER TABLE payment_request ENABLE TRIGGER USER;')
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  const rows = async (who: Member) => (await loadCustomerRows(who))?.rows ?? []
  const row = async (key: string, who: Member = a) => (await rows(who)).find((r) => r.id === ids[key]) as DesktopCustomerRow

  it('keeps the requested contact in the deal form past 200, and says when it is not visible', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const load = (who: Member, contactId?: string) => loadOwnDealWorkspaceInDb(db, who.tenantId, who.userId, contactId)
    expect((await load(a))?.contacts.map((c) => c.id)).not.toContain(ids.oldest)
    expect((await load(a, ids.oldest))?.contacts.map((c) => c.id)).toContain(ids.oldest)
    expect((await load(sales, ids.oldest))?.contacts.map((c) => c.id)).not.toContain(ids.oldest)
    const form = renderToStaticMarkup(createElement(NewDeal, { t: en.create, contacts: [], contactId: ids.oldest }))
    expect(form).toContain('type="date"')
    expect(form).toContain(en.create.contactUnavailable)
  })

  it('suggests at most five safe duplicates and counts the rest', async () => {
    expect((await row('na1')).duplicates).toEqual([])
    const big = await row('big1')
    expect(big.duplicates).toHaveLength(5)
    expect(big.duplicateCount).toBe(6)
    const html = renderToStaticMarkup(createElement(DrawerDuplicates, { row: big, locale: 'en', canMerge: false }))
    expect(html).toContain('1 more')
    for (const key of ['hot1', 'yun1', 'own1']) expect((await row(key)).duplicates, key).toEqual([])
  })

  it('does not call a buyer with an accepted or open quote lost', async () => {
    expect((await row('accepted')).stage).not.toBe('lost')
    expect((await row('open')).stage).not.toBe('lost')
  })

  it("counts a quote once, for the quote's own contact", async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    expect((await row('big1')).acceptance).toEqual({ accepted: 0, sent: 1 })
    expect((await row('other')).acceptance).toBeNull()
    const sent = async (key: string) => (await readCustomerTimeline(db, a, ids[key] as string))?.events.filter((e) => e.kind === 'quoteSent').length
    expect([await sent('big1'), await sent('other')]).toEqual([1, 0])
  })

  it('shows a restricted sales member their own quote, and marks a test payment', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    expect((await row('mine', sales)).acceptance).toEqual({ accepted: 0, sent: 1 })
    expect((await row('mine', sales)).revenueDisplay).toBe('—')
    const events = (await readCustomerTimeline(db, sales, ids.mine as string))?.events ?? []
    expect(events.map((e) => e.kind)).toContain('quoteSent')
    expect(events.find((e) => e.kind === 'paymentReceived')?.test).toBe(true)
  })

  it('offers sorting by money only when the rows are in one currency', () => {
    const item = (key: string, currency: string): DesktopCustomerRow => ({
      id: key,
      company: key,
      contact: key,
      email: `${key}@x.test`,
      country: 'DE',
      domain: 'x.test',
      inquiriesCount: 1,
      revenueAmount: 1,
      revenueDisplay: `${currency} 1.00`,
      revenueCurrencies: [currency],
      lastInteraction: '2026-01-01',
      stage: 'active',
      tag: '—',
      source: '—',
      owner: '—',
    })
    const headers = (items: DesktopCustomerRow[]) =>
      renderToStaticMarkup(
        createElement(SalesCustomersDesktop, {
          locale: 'en',
          items,
          liveCrm: false,
          importHref: '/customers/import',
          importLabel: 'Import',
          followUpsHref: '/customers/follow-ups',
          followUpsLabel: 'Due',
        }),
      ).split('data-slot="sortable-header"').length - 1
    expect(headers([item('a', 'USD'), item('b', 'USD')])).toBe(6)
    expect(headers([item('a', 'USD'), item('b', 'EUR')])).toBe(5)
  })
})
