// /inquiries/<id>?quote=<quote id>: the server writes the reply text from a sent quote of this inquiry that the member may see.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }
let session: Session | null = null
const ctx = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb, hasConfiguredDatabaseUrl: () => true }))
vi.mock('@/server/session', () => ({
  currentSession: async () => session,
  requireSession: async () => session,
  requireApiSession: async () => session,
}))

import { POST as sendQuote } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createQuote } from '@/app/api/merchant/quotes/route'
import { readQuoteReplyPrefill } from '@/server/quote-reply-prefill'

describe('b33 reply text from a quote', () => {
  let tdb: TestDb
  let db: never
  const sql = (text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query(text, params)).rows
    })

  function request(path: string, body: unknown): Request {
    const origin = 'https://admin.neutral-host.test'
    const req = new Request(`${origin}${path}`, { method: 'POST', body: JSON.stringify(body) })
    const headers = new Map([
      ['origin', origin],
      ['content-type', 'application/json'],
    ])
    Object.defineProperty(req, 'headers', { value: { get: (name: string) => headers.get(name.toLowerCase()) ?? null } })
    return req
  }

  async function member(tenantId: string, role: string): Promise<Session> {
    const userId = randomUUID()
    await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'P')`, [userId, `${userId.slice(0, 8)}@example.test`])
    await sql(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [tenantId, userId, role])
    return { tenantId, userId }
  }
  async function workspace() {
    const tenantId = randomUUID()
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, sales_sees_own_inquiries_only)
       VALUES ($1, $2, 'Own Co', 'O', 'CN', 'lighting', '1.0', 'ACTIVE', true)`,
      [tenantId, `rp-${tenantId.slice(0, 8)}`],
    )
    return { tenantId, owner: await member(tenantId, 'OWNER'), sales: await member(tenantId, 'SALES') }
  }
  async function inquiry(tenantId: string) {
    const id = randomUUID()
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message) VALUES ($1, $2, 'WEB_FORM', 'Ann', 'ann@example.test', 'Quote')`,
      [id, tenantId],
    )
    return id
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin') as never
    ctx.getDb.mockResolvedValue(db)
  }, 120_000)
  afterAll(async () => tdb?.close?.())

  it('writes the facts of a sent quote and nothing for anyone or anything else', async () => {
    const a = await workspace()
    const b = await workspace()
    const [mine, other] = [await inquiry(a.tenantId), await inquiry(a.tenantId)]
    session = a.owner
    const line = { description: 'Panel', quantity: '1', unit: 'pcs', unitPriceMinor: '125000' }
    const made = await createQuote(request('/api/merchant/quotes', { currency: 'USD', lines: [line], inquiryId: mine }))
    const quoteId = ((await made.json()) as { quote: { id: string } }).quote.id
    expect(await readQuoteReplyPrefill(db, a.owner as never, mine, quoteId)).toBeNull()
    expect((await sendQuote(request(`/api/merchant/quotes/${quoteId}/send`, {}), { params: Promise.resolve({ quoteId }) })).status).toBe(200)
    const prefill = await readQuoteReplyPrefill(db, a.owner as never, mine, quoteId)
    expect(prefill?.subject).toMatch(/^Quotation QT-\d{4}-0001$/)
    expect(prefill?.body).toContain('1,250.00')

    expect(await readQuoteReplyPrefill(db, a.owner as never, other, quoteId)).toBeNull()
    expect(await readQuoteReplyPrefill(db, a.sales as never, mine, quoteId)).toBeNull()
    expect(await readQuoteReplyPrefill(db, b.owner as never, mine, quoteId)).toBeNull()
    expect(await readQuoteReplyPrefill(db, a.owner as never, mine, 'free text')).toBeNull()

    const state = async (set: string) => {
      await tdb.admin.exec('ALTER TABLE quote DISABLE TRIGGER USER')
      await sql(`UPDATE quote SET ${set} WHERE id = $1`, [quoteId])
      await tdb.admin.exec('ALTER TABLE quote ENABLE TRIGGER USER')
      return readQuoteReplyPrefill(db, a.owner as never, mine, quoteId)
    }
    // withdrawn, then replaced by a revision: the old total is never offered
    const [{ hash } = { hash: '' }] = (await sql(`SELECT encode(public_token_hash, 'hex') AS hash FROM quote WHERE id = $1`, [quoteId])) as { hash: string }[]
    expect(await state(`public_token_hash = NULL`)).toBeNull()
    expect(await state(`public_token_hash = decode('${hash}', 'hex')`)).not.toBeNull()
    expect(await state(`status = 'REVISED', revised_at = now()`)).toBeNull()
  })
})
