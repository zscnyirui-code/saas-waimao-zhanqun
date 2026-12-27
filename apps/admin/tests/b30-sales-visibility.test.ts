// A2-06 across the routes: with the switch on, a SALES member reads only what is theirs. Real handlers, migrated database.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }
type Json = Record<string, unknown>

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb, hasConfiguredDatabaseUrl: () => true }))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => ctx.session,
  requireApiSession: async () => ctx.session,
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as duplicateQuote } from '@/app/api/merchant/quotes/[quoteId]/duplicate/route'
import { GET as readQuotePdf } from '@/app/api/merchant/quotes/[quoteId]/pdf/route'
import { GET as readQuote } from '@/app/api/merchant/quotes/[quoteId]/route'
import { POST as sendQuote } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createQuote, GET as listQuotes } from '@/app/api/merchant/quotes/route'
import { GET as search } from '@/app/api/merchant/search/route'
import { GET as readRequest } from '@/app/api/payment-requests/[requestId]/route'
import { POST as createRequest, GET as listRequests } from '@/app/api/payment-requests/route'
import { handOffContact } from '@/server/contact-handoff'
import { loadD6ShowsOperationsWorkspace } from '@/server/d6-f7-operations-pg'

const ORIGIN = 'https://admin.neutral-host.test'

describe('b30 a sales member sees their own only', () => {
  let tdb: TestDb

  const sql = <T extends Json>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  function request(path: string, method = 'GET', body?: unknown): Request {
    const req = new Request(`${ORIGIN}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const headers = new Map([['origin', ORIGIN]])
    if (body !== undefined) headers.set('content-type', 'application/json')
    Object.defineProperty(req, 'headers', { value: { get: (name: string) => headers.get(name.toLowerCase()) ?? null } })
    return req
  }

  async function member(tenantId: string, role: string): Promise<Session> {
    const userId = randomUUID()
    await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [userId, `${userId.slice(0, 8)}@example.test`, `${role} person`])
    await sql(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [tenantId, userId, role])
    return { tenantId, userId }
  }

  async function workspace(restricted: boolean) {
    const tenantId = randomUUID()
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, sales_sees_own_inquiries_only)
       VALUES ($1, $2, 'Own Co', 'O', 'CN', 'lighting', '1.0', 'ACTIVE', $3)`,
      [tenantId, `ov-${tenantId.slice(0, 8)}`, restricted],
    )
    const owner = await member(tenantId, 'OWNER')
    const sales = await member(tenantId, 'SALES')
    return { tenantId, owner, sales }
  }

  async function inquiry(tenantId: string, name: string, assignee: string | null): Promise<string> {
    const id = randomUUID()
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message, assignee_id)
       VALUES ($1, $2, 'WEB_FORM', $3, $4, 'Please quote', $5)`,
      [id, tenantId, name, `${name.toLowerCase()}@example.test`, assignee],
    )
    return id
  }

  async function as<T>(who: Session, run: () => Promise<T>): Promise<T> {
    ctx.session = who
    return run()
  }

  const line = { description: 'Panel', quantity: '1', unit: 'pcs', unitPriceMinor: '17500' }
  async function quote(who: Session, inquiryId?: string): Promise<string> {
    const res = await as(who, () =>
      createQuote(request('/api/merchant/quotes', 'POST', { currency: 'USD', lines: [line], ...(inquiryId ? { inquiryId } : {}) })),
    )
    expect(res.status).toBe(201)
    return ((await res.json()) as { quote: { id: string } }).quote.id
  }
  const byQuote = (id: string) => ({ params: Promise.resolve({ quoteId: id }) })
  const send = (who: Session, id: string) => as(who, () => sendQuote(request(`/api/merchant/quotes/${id}/send`, 'POST', {}), byQuote(id)))

  /** what each quote route answers this member for this quote */
  async function reach(who: Session, id: string) {
    ctx.session = who
    const detail = await readQuote(request(`/api/merchant/quotes/${id}`), byQuote(id))
    const pdf = await readQuotePdf(request(`/api/merchant/quotes/${id}/pdf?kind=quote`), byQuote(id))
    return [detail.status, pdf.status]
  }

  async function listed(who: Session) {
    const res = await as(who, () => listQuotes(request('/api/merchant/quotes')))
    const body = (await res.json()) as { quotes: { id: string }[]; quoteTotal: number; awaitingTotal: number }
    return { ids: body.quotes.map((q) => q.id).sort(), total: body.quoteTotal, awaiting: body.awaitingTotal }
  }

  async function fixture(restricted: boolean) {
    const w = await workspace(restricted)
    const mineInquiry = await inquiry(w.tenantId, 'Mina', w.sales.userId)
    const otherInquiry = await inquiry(w.tenantId, 'Otto', null)
    const mine = await quote(w.owner, mineInquiry)
    const hidden = await quote(w.owner, otherInquiry)
    const loose = await quote(w.owner)
    const own = await quote(w.sales)
    expect((await send(w.owner, hidden)).status).toBe(200)
    return { ...w, mine, hidden, loose, own }
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  async function bankAccount(owner: Session): Promise<void> {
    const account = randomUUID()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                     created_by, created_mfa_at, created_at, cooling_off_until, status, activated_at, activated_by)
         VALUES ($1::uuid, $2, 'Own Co', 'Synthetic Bank', 'CN', 'USD', '0001', decode(repeat('b2', 40), 'hex'), sha256(convert_to($1::text, 'UTF8')),
                 $3::uuid, now(), now() - interval '48 hours', now() - interval '24 hours', 'ACTIVE', now(), $3::uuid)`,
        [account, owner.tenantId, owner.userId],
      )
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard')
    })
  }

  async function paymentRequest(owner: Session, quoteId: string): Promise<string> {
    const res = await as(owner, () =>
      createRequest(
        request('/api/payment-requests', 'POST', {
          quoteId,
          method: 'BANK_TRANSFER',
          expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          idempotencyKey: `b30-request-${quoteId}`,
        }),
      ),
    )
    expect(res.status).toBe(201)
    return ((await res.json()) as { paymentRequest: { id: string } }).paymentRequest.id
  }

  it('quote list, detail, PDF, copy and search: only their inquiry or their own quote', async () => {
    const f = await fixture(true)
    expect(await listed(f.sales)).toEqual({ ids: [f.mine, f.own].sort(), total: 2, awaiting: 0 })
    expect(await reach(f.sales, f.mine)).toEqual([200, 200])
    expect(await reach(f.sales, f.own)).toEqual([200, 200])
    expect(await reach(f.sales, f.hidden)).toEqual([404, 404])
    expect(await reach(f.sales, f.loose)).toEqual([404, 404])
    expect((await as(f.sales, () => duplicateQuote(request(`/api/merchant/quotes/${f.hidden}/duplicate`, 'POST', {}), byQuote(f.hidden)))).status).toBe(404)
    const hits = await (await as(f.sales, () => search(request('/api/merchant/search?q=Otto')))).json()
    expect(JSON.stringify(hits)).not.toContain('otto@example.test')
    expect(JSON.stringify(hits)).not.toContain(f.hidden)
  })

  it('every other role, and everyone with the switch off, sees all four', async () => {
    const on = await fixture(true)
    const off = await fixture(false)
    const all = (f: typeof on) => [f.mine, f.hidden, f.loose, f.own].sort()
    for (const who of [on.owner, await member(on.tenantId, 'ADMIN'), await member(on.tenantId, 'FINANCE')]) {
      expect((await listed(who)).ids).toEqual(all(on))
    }
    expect((await listed(off.sales)).ids).toEqual(all(off))
    expect(await reach(off.sales, off.hidden)).toEqual([200, 200])
    // a second workspace reads nothing of the first
    expect(await reach(off.owner, on.mine)).toEqual([404, 404])
  })

  it('payment requests of a hidden quote are hidden with it', async () => {
    const f = await fixture(true)
    await bankAccount(f.owner)
    // sent after the account exists, so both carry it
    const hidden = await quote(f.owner, await inquiry(f.tenantId, 'Olga', null))
    expect((await send(f.owner, hidden)).status).toBe(200)
    expect((await send(f.owner, f.mine)).status).toBe(200)
    const hiddenRequest = await paymentRequest(f.owner, hidden)
    const mineRequest = await paymentRequest(f.owner, f.mine)
    const ids = async (who: Session) => {
      const res = await as(who, () => listRequests(request('/api/payment-requests')))
      return ((await res.json()) as { paymentRequests: { id: string }[] }).paymentRequests.map((r) => r.id).sort()
    }
    expect(await ids(f.sales)).toEqual([mineRequest])
    expect(await ids(f.owner)).toEqual([hiddenRequest, mineRequest].sort())
    const one = (id: string) => as(f.sales, () => readRequest(request(`/api/payment-requests/${id}`), { params: Promise.resolve({ requestId: id }) }))
    expect((await one(hiddenRequest)).status).toBe(404)
    expect((await one(mineRequest)).status).toBe(200)
  })

  it('a sales member who may send still gets the next free quote number', async () => {
    const f = await fixture(true)
    await sql(
      `INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by)
       SELECT tenant_id, id, 'quote.send', $3 FROM membership WHERE tenant_id = $1 AND user_id = $2`,
      [f.tenantId, f.sales.userId, f.owner.userId],
    )
    expect((await send(f.sales, f.own)).status).toBe(200)
    const numbers = await sql<{ number_seq: number }>(`SELECT number_seq FROM quote WHERE tenant_id = $1 AND number_seq IS NOT NULL ORDER BY 1`, [f.tenantId])
    expect(numbers.map((n) => n.number_seq)).toEqual([1, 2])
  })

  it('booth leads: a sales member sees the ones of their own inquiries', async () => {
    const f = await workspace(true)
    const show = randomUUID()
    await sql(
      `INSERT INTO trade_show_event (id, tenant_id, show_name, city_country, booth_no, checkin_slug, starts_on, ends_on)
       VALUES ($1, $2, 'Fair', 'Canton', 'A1', $3, current_date, current_date)`,
      [show, f.tenantId, `fair-${show.slice(0, 8)}`],
    )
    for (const [name, assignee] of [
      ['Mina', f.sales.userId],
      ['Otto', null],
    ] as const) {
      const lead = randomUUID()
      await sql(
        `INSERT INTO trade_show_lead (id, tenant_id, show_id, buyer_name, buyer_company, buyer_email, source_method)
         VALUES ($1, $2, $3, $4, 'Booth Co', $5, 'MANUAL_IMPORT')`,
        [lead, f.tenantId, show, name, `${name.toLowerCase()}@booth.test`],
      )
      await sql(
        `INSERT INTO inquiry (tenant_id, channel, external_ref, buyer_name, message, assignee_id)
         VALUES ($1, 'TRADE_SHOW', $2, $3, 'Booth', $4)`,
        [f.tenantId, `show:${show}:lead:${lead}`, name, assignee],
      )
      await sql(
        `INSERT INTO trade_show_followup_task (tenant_id, show_id, lead_id, due_on, reminder_note)
         VALUES ($1, $2, $3, current_date, $4)`,
        [f.tenantId, show, lead, `Call ${name}`],
      )
    }
    const seen = async (who: Session) => JSON.stringify(await loadD6ShowsOperationsWorkspace(who as never))
    const sales = await seen(f.sales)
    expect(sales).toContain('mina@booth.test')
    expect(sales).not.toContain('otto@booth.test')
    expect(sales).not.toContain('Call Otto')
    expect(await seen(f.owner)).toContain('otto@booth.test')
  })
  it('a restricted member can still hand their customer to a colleague, and moves nobody else’s inquiry', async () => {
    const f = await workspace(true)
    const colleague = await member(f.tenantId, 'SALES')
    const contact = randomUUID()
    await sql(`INSERT INTO contact (id, tenant_id, name, email) VALUES ($1, $2, 'Mina', 'mina@example.test')`, [contact, f.tenantId])
    const mine = await inquiry(f.tenantId, 'Mina', f.sales.userId)
    const others = await inquiry(f.tenantId, 'Mona', f.owner.userId)
    await sql('UPDATE inquiry SET contact_id = $1 WHERE id = ANY($2::uuid[])', [contact, [mine, others]])
    const db = createEntryDb(tdb.appDriver, 'admin')
    const result = await handOffContact(db, f.sales, contact, colleague.userId, 'yours now')
    expect(typeof result).not.toBe('string')
    const rows = await sql<{ id: string; assignee_id: string }>('SELECT id, assignee_id FROM inquiry WHERE contact_id = $1', [contact])
    expect(Object.fromEntries(rows.map((r) => [r.id, r.assignee_id]))).toEqual({ [mine]: colleague.userId, [others]: f.owner.userId })
  })

  it('the studio names the colleague an inquiry is assigned to', async () => {
    const f = await workspace(false)
    await inquiry(f.tenantId, 'Mina', f.sales.userId)
    vi.stubEnv('DATABASE_URL', 'postgres://unused.invalid/test')
    const page = (await import('@/app/inquiries/studio/page')).default
    const rendered = await as(f.owner, () => page())
    const seen = new Set<unknown>()
    const find = (node: unknown): Json[] | null => {
      if (!node || typeof node !== 'object' || seen.has(node)) return null
      seen.add(node)
      const snapshot = (node as { initialSnapshot?: { inquiries: Json[] } }).initialSnapshot
      if (snapshot) return snapshot.inquiries
      for (const value of Object.values(node)) {
        const found = find(value)
        if (found) return found
      }
      return null
    }
    expect(find(rendered)).toMatchObject([{ isMine: false, assigneeDisplay: 'SALES person' }])
  })

  it('a quote the buyer has opened no longer counts as awaiting a view', async () => {
    const f = await workspace(false)
    const id = await quote(f.owner)
    expect((await send(f.owner, id)).status).toBe(200)
    expect((await listed(f.owner)).awaiting).toBe(1)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE quote DISABLE TRIGGER quote_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE quote SET status = 'VIEWED', first_viewed_at = now() WHERE id = $1 RETURNING id`, [id])
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE quote ENABLE TRIGGER quote_guard')
    })
    expect((await listed(f.owner)).awaiting).toBe(0)
  })
})
