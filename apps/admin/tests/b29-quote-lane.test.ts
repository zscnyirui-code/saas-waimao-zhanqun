// Batch 29, quotes: the document speaks the buyer's language. Real handlers on the migrated database.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }
type Json = Record<string, unknown>

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { PATCH as patchQuote } from '@/app/api/merchant/quotes/[quoteId]/route'
import { POST as sendQuote } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createQuote } from '@/app/api/merchant/quotes/route'

import { readMerchantQuoteEditorSnapshot } from '@/server/quote-editor-server'

const ORIGIN = 'https://admin.neutral-host.test'

describe('b29 quote language', () => {
  let tdb: TestDb

  const sql = <T extends Json>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  function request(path: string, method: string, body: unknown): Request {
    const req = new Request(`${ORIGIN}${path}`, { method, body: JSON.stringify(body) })
    const headers = new Map([
      ['origin', ORIGIN],
      ['content-type', 'application/json'],
    ])
    Object.defineProperty(req, 'headers', { value: { get: (name: string) => headers.get(name.toLowerCase()) ?? null } })
    return req
  }

  async function workspace(siteLocale: string): Promise<Session> {
    const tenantId = randomUUID()
    const userId = randomUUID()
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Lang Co', 'L', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, `ql-${tenantId.slice(0, 8)}`],
    )
    await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'O')`, [userId, `${userId.slice(0, 8)}@example.test`])
    await sql(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, userId])
    await sql(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, $2, ARRAY[$2]::text[])`, [tenantId, siteLocale])
    return { tenantId, userId }
  }

  async function inquiry(who: Session, language: string | null, contactLanguage: string | null = null): Promise<string> {
    const contactId = randomUUID()
    await sql(`INSERT INTO contact (id, tenant_id, name, email, language) VALUES ($1, $2, 'Bob', $3, $4)`, [
      contactId,
      who.tenantId,
      `${contactId.slice(0, 8)}@example.test`,
      contactLanguage,
    ])
    const id = randomUUID()
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, status, buyer_name, buyer_email, message, language, contact_id)
       VALUES ($1, $2, 'WEB_FORM', 'NEW', 'Bob', 'bob@example.test', 'Please quote', $3, $4)`,
      [id, who.tenantId, language, contactId],
    )
    return id
  }

  const line = { description: 'LED panel', quantity: '10', unit: 'pcs', unitPriceMinor: '2400' }

  async function draft(who: Session, extra: Json = {}): Promise<{ id: string; locale: string }> {
    ctx.session = who
    const res = await createQuote(request('/api/merchant/quotes', 'POST', { currency: 'USD', lines: [line], ...extra }))
    expect(res.status).toBe(201)
    return ((await res.json()) as { quote: { id: string; locale: string } }).quote
  }

  async function patch(who: Session, id: string, body: Json) {
    ctx.session = who
    const res = await patchQuote(request(`/api/merchant/quotes/${id}`, 'PATCH', body), { params: Promise.resolve({ quoteId: id }) })
    return { status: res.status, body: (await res.json()) as { quote?: { locale?: string } } }
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('takes the language from the inquiry, then the customer, then the site', async () => {
    const who = await workspace('zh-CN')
    expect((await draft(who, { inquiryId: await inquiry(who, 'en') })).locale).toBe('en')
    expect((await draft(who, { inquiryId: await inquiry(who, 'zh-Hant-TW') })).locale).toBe('zh-TW')
    // the buyer page has no French
    expect((await draft(who, { inquiryId: await inquiry(who, 'fr', 'en') })).locale).toBe('en')
    expect((await draft(who, { inquiryId: await inquiry(who, null) })).locale).toBe('zh-CN')
    expect((await draft(who)).locale).toBe('zh-CN')
  })

  it('lets the draft language change and freezes it once issued', async () => {
    const who = await workspace('zh-CN')
    const quote = await draft(who)
    const changed = await patch(who, quote.id, { locale: 'en' })
    expect([changed.status, changed.body.quote?.locale]).toEqual([200, 'en'])
    expect((await patch(who, quote.id, { notes: 'x' })).body.quote?.locale).toBe('en')
    expect((await patch(who, quote.id, { locale: 'fr' })).status).toBe(400)

    ctx.session = who
    const sent = await sendQuote(request(`/api/merchant/quotes/${quote.id}/send`, 'POST', {}), { params: Promise.resolve({ quoteId: quote.id }) })
    expect(sent.status).toBe(200)
    expect((await patch(who, quote.id, { locale: 'zh-CN' })).status).toBe(409)
    expect((await sql<{ locale: string }>('SELECT locale FROM quote WHERE id = $1', [quote.id]))[0]?.locale).toBe('en')
  })
  it('tells the editor that nothing could take the money for this draft', async () => {
    const who = await workspace('en')
    const quote = await draft(who)
    const db = createEntryDb(tdb.appDriver, 'admin')
    const snapshot = await readMerchantQuoteEditorSnapshot(db, who, quote.id)
    expect([snapshot.bankGap, snapshot.quote.locale]).toEqual(['none', 'en'])
  })
})
