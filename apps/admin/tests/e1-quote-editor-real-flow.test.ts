// Page item #80 /quotes/editor/[quoteId]: open a stored quote, save the editor's body, reload, send by role, download the PDF.
// Real route handlers, migrations and `admin` database entry; only the session is controlled.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET as pdfRoute } from '@/app/api/merchant/quotes/[quoteId]/pdf/route'
import { GET as readRoute, PATCH as saveRoute } from '@/app/api/merchant/quotes/[quoteId]/route'
import { POST as sendRoute } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'

const ORIGIN = 'https://admin.neutral-host.test'
const tenantA = '11111111-1111-4111-8111-111111111111'
const tenantB = '22222222-2222-4222-8222-222222222222'
const owner = { tenantId: tenantA, userId: 'aaaaaaaa-1111-4111-8111-111111111111' }
const sales = { tenantId: tenantA, userId: 'aaaaaaaa-2222-4222-8222-222222222222' }
const outsider = { tenantId: tenantB, userId: 'bbbbbbbb-1111-4111-8111-111111111111' }

describe('#80 quote editor', () => {
  let tdb: TestDb
  let id = ''
  const params = () => ({ params: Promise.resolve({ quoteId: id }) })
  const request = (method: string, path: string, body?: unknown) =>
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { origin: ORIGIN, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  const read = async () => (await readRoute(request('GET', `/api/merchant/quotes/${id}`), params())).json()
  const save = (body: unknown) => saveRoute(request('PATCH', `/api/merchant/quotes/${id}`, body), params())
  const send = (body: unknown) => sendRoute(request('POST', `/api/merchant/quotes/${id}/send`, body), params())
  const pdf = (query: string) => pdfRoute(request('GET', `/api/merchant/quotes/${id}/pdf?${query}`), params())

  beforeAll(async () => {
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    await tdb.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
        ('${tenantA}','quote-a','Acme Lighting 照明有限公司','A','CN','lighting','1.0','ACTIVE'),
        ('${tenantB}','quote-b','Other Co','B','CN','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${owner.userId}','owner@a.example.test','o'), ('${sales.userId}','sales@a.example.test','s'), ('${outsider.userId}','owner@b.example.test','b');
      INSERT INTO membership(tenant_id,user_id,role) VALUES
        ('${tenantA}','${owner.userId}','OWNER'), ('${tenantA}','${sales.userId}','SALES'), ('${tenantB}','${outsider.userId}','OWNER');`)
    ctx.session = owner
    const created = await createMerchantQuoteDraft(db, owner, {
      currency: 'USD',
      incoterm: 'FOB',
      incotermPlace: 'Ningbo',
      lines: [
        { description: 'LED 面板灯 600x600', quantity: '100', unit: 'pcs', unitPriceMinor: '2400' },
        { kind: 'SHIPPING', description: 'Sea freight', quantity: '1', unitPriceMinor: '35000' },
      ],
    })
    id = created.id
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('SALES saves the editor body and reads it back; a stale copy is refused', async () => {
    ctx.session = sales
    const before = await read()
    expect(before).toMatchObject({ actorRole: 'SALES', canDirectSend: false, storedQuote: true })
    expect(before.quote).toMatchObject({ freightMinor: '35000', freightLabel: 'Sea freight', incoterm: 'FOB' })
    expect(before.quote.lines).toHaveLength(1)

    const body = {
      expectedVersion: before.quote.version,
      expectedUpdatedAt: before.quote.updatedAtIso,
      incoterm: 'CIF',
      incotermPlace: 'Hamburg',
      paymentTerms: '30% deposit',
      leadTime: '21 days',
      validUntil: '2030-01-31T23:59:59.000Z',
      notes: '出口纸箱包装',
      lines: [
        { kind: 'ITEM', productId: null, description: 'LED 面板灯 600x600', quantity: '150', unit: 'pcs', unitPriceMinor: '2400' },
        { kind: 'SHIPPING', description: 'Sea freight', quantity: '1', unitPriceMinor: '50000' },
      ],
    }
    expect((await save(body)).status).toBe(200)
    const after = await read()
    expect(after.quote).toMatchObject({ totalMinor: '410000', freightMinor: '50000', notes: '出口纸箱包装', incoterm: 'CIF' })
    expect(after.quote.lines[0].quantity).toBe('150')
    expect((await save(body)).status).toBe(409)
  })

  it('SALES cannot send; OWNER sends and gets the buyer link', async () => {
    ctx.session = sales
    expect((await send({})).status).toBe(403)
    ctx.session = owner
    const current = await read()
    expect(current.canDirectSend).toBe(true)
    const res = await send({ expectedVersion: current.quote.version, expectedUpdatedAt: current.quote.updatedAtIso, deliveryChannel: 'SHARE_LINK_ONLY' })
    expect(res.status).toBe(200)
    const sent = await res.json()
    expect(sent.emailDispatched).toBe(false)
    expect(sent.buyerViewUrl).toMatch(/^https?:\/\//)
    expect((await read()).quote.status).toBe('SENT')
  })

  it('serves a PDF with the stored figures and CJK text', async () => {
    ctx.session = owner
    const meta = await (await pdf('kind=pi')).json()
    expect(meta.fileName).toMatch(/^QT-\d{4}-0001-proforma\.pdf$/)
    const res = await pdf('kind=pi&download=1')
    expect(res.headers.get('content-type')).toBe('application/pdf')
    const body = Buffer.from(await res.arrayBuffer()).toString('latin1')
    expect(body.startsWith('%PDF-1.')).toBe(true)
    expect(body).toContain('USD 4,100.00')
    expect(body).toContain('USD 500.00')
    // 面板灯 as UTF-16BE in the CJK font
    expect(body).toContain('9762677F706F')
  })

  it('another tenant gets 404 everywhere', async () => {
    ctx.session = outsider
    expect((await readRoute(request('GET', `/api/merchant/quotes/${id}`), params())).status).toBe(404)
    expect((await save({ notes: 'x' })).status).toBe(404)
    expect((await send({})).status).toBe(404)
    expect((await pdf('kind=quote')).status).toBe(404)
    expect((await pdf('kind=quote&download=1')).status).toBe(404)
  })
})
