// E1-07 / E1-09: after a quote is withdrawn or its validity date passes, the buyer link is dead. The editor page and
// the PDF must say so, the way the quote list already does, instead of presenting the quote as sent and valid.
// Real route handlers, migrations and `admin` database entry; only the session is controlled.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET as pdfRoute } from '@/app/api/merchant/quotes/[quoteId]/pdf/route'
import { GET as readRoute } from '@/app/api/merchant/quotes/[quoteId]/route'
import { POST as sendRoute } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as withdrawRoute } from '@/app/api/merchant/quotes/[quoteId]/withdraw/route'
import { QuoteEditorWorkbench } from '@/app/quotes/editor/[quoteId]/quote-editor-workbench'
import { createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'

const ORIGIN = 'https://admin.neutral-host.test'
const tenantA = '11111111-1111-4111-8111-111111111111'
const tenantB = '22222222-2222-4222-8222-222222222222'
const owner = { tenantId: tenantA, userId: 'aaaaaaaa-1111-4111-8111-111111111111' }
const sales = { tenantId: tenantA, userId: 'aaaaaaaa-2222-4222-8222-222222222222' }
const outsider = { tenantId: tenantB, userId: 'bbbbbbbb-1111-4111-8111-111111111111' }

describe('withdrawn and expired quotes in the editor and the PDF', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>

  const params = (quoteId: string) => ({ params: Promise.resolve({ quoteId }) })
  const get = (path: string) => new Request(`${ORIGIN}${path}`, { headers: { origin: ORIGIN } })
  const post = (path: string) =>
    new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{}' })
  const read = (id: string) => readRoute(get(`/api/merchant/quotes/${id}`), params(id))
  const withdraw = (id: string) => withdrawRoute(post(`/api/merchant/quotes/${id}/withdraw`), params(id))
  /** The Latin text drawn on the page */
  const pdfText = async (id: string) => {
    const res = await pdfRoute(get(`/api/merchant/quotes/${id}/pdf?kind=quote&download=1`), params(id))
    expect(res.status).toBe(200)
    const raw = Buffer.from(await res.arrayBuffer()).toString('latin1')
    return [...raw.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((m) => m[1]).join('\n')
  }
  const editorHtml = async (id: string, locale: 'en' | 'zh-CN' = 'en') =>
    renderToStaticMarkup(createElement(QuoteEditorWorkbench, { quoteId: id, locale, initialSnapshot: await (await read(id)).json() }))

  async function sentQuote(): Promise<string> {
    ctx.session = owner
    const { id } = await createMerchantQuoteDraft(db, owner, {
      currency: 'USD',
      lines: [{ description: 'Brass valve', quantity: '500', unitPriceMinor: '420' }],
    })
    const res = await sendRoute(post(`/api/merchant/quotes/${id}/send`), params(id))
    expect(res.status).toBe(200)
    return id
  }
  // Moves the clock for one stored quote; the guard trigger rightly refuses this to the application.
  const forceRow = (id: string, assignments: string) =>
    tdb.admin.execInTransaction(`ALTER TABLE quote DISABLE TRIGGER quote_guard;
      SET LOCAL ROLE app_platform;
      UPDATE quote SET ${assignments} WHERE id = '${id}';
      RESET ROLE;
      ALTER TABLE quote ENABLE TRIGGER quote_guard;`)

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    await tdb.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
        ('${tenantA}','quote-a','Acme Lighting','A','CN','lighting','1.0','ACTIVE'),
        ('${tenantB}','quote-b','Other Co','B','CN','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${owner.userId}','owner@a.example.test','o'), ('${sales.userId}','sales@a.example.test','s'), ('${outsider.userId}','owner@b.example.test','b');
      INSERT INTO membership(tenant_id,user_id,role) VALUES
        ('${tenantA}','${owner.userId}','OWNER'), ('${tenantA}','${sales.userId}','SALES'), ('${tenantB}','${outsider.userId}','OWNER');`)
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('a live sent quote still reads as sent, without a withdrawn or expired mark', async () => {
    const id = await sentQuote()
    expect(await editorHtml(id)).toContain('data-quote-status="SENT"')
    expect(await pdfText(id)).not.toMatch(/withdrawn|expired/i)
  })

  it('the editor shows a withdrawn quote as withdrawn in both languages, also after a repeated withdrawal', async () => {
    const id = await sentQuote()
    expect((await withdraw(id)).status).toBe(200)
    expect((await withdraw(id)).status).toBe(200)
    const en = await editorHtml(id)
    expect(en).toContain('data-quote-status="WITHDRAWN"')
    expect(en).toContain('data-quote-readonly="true"')
    expect(en).toContain('Withdrawn (Locked)')
    expect(await editorHtml(id, 'zh-CN')).toContain('已撤回锁定')
  })

  it('the PDF of a withdrawn quote says it is withdrawn', async () => {
    const id = await sentQuote()
    expect((await withdraw(id)).status).toBe(200)
    expect(await pdfText(id)).toMatch(/withdrawn/i)
  })

  it('the editor shows a sent quote past its validity date as expired', async () => {
    const id = await sentQuote()
    await forceRow(id, `valid_until = now() - interval '1 day'`)
    expect(await editorHtml(id)).toContain('data-quote-status="EXPIRED"')
  })

  it('the PDF of a sent quote past its validity date says it is expired', async () => {
    const id = await sentQuote()
    await forceRow(id, `valid_until = now() - interval '1 day'`)
    expect(await pdfText(id)).toMatch(/expired/i)
  })

  it('an accepted quote stays accepted after the validity date', async () => {
    const id = await sentQuote()
    await forceRow(
      id,
      `status = 'ACCEPTED', first_viewed_at = now() - interval '3 days', accepted_at = now() - interval '2 days', valid_until = now() - interval '1 day'`,
    )
    expect(await editorHtml(id)).toContain('data-quote-status="ACCEPTED"')
    expect(await pdfText(id)).not.toMatch(/expired|withdrawn/i)
  })

  it('a member without the send permission or another workspace cannot withdraw, and the quote stays sent', async () => {
    const id = await sentQuote()
    ctx.session = sales
    expect((await withdraw(id)).status).toBe(403)
    ctx.session = outsider
    expect((await withdraw(id)).status).toBe(404)
    expect((await read(id)).status).toBe(404)
    ctx.session = owner
    expect(await editorHtml(id)).toContain('data-quote-status="SENT"')
  })
})
