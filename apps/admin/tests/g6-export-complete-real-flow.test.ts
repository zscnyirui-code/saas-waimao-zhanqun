import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { GET as getOpenApi } from '@/app/api/open/v1/[resource]/route'
import { GET as getGrowth, POST as postGrowth } from '@/app/api/r3r4/growth/route'
import { csvCell } from '@/server/r3r4-growth-store'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session }))

const ORIGIN = 'http://admin.test'
let tdb: TestDb
let tenantId: string
let ownerId: string
let salesId: string

async function sql(text: string, params: unknown[] = []) {
  return (
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<Record<string, unknown>>(text, params)
    })
  ).rows
}
const one = async (text: string, params: unknown[] = []): Promise<string> => String((await sql(text, params))[0]?.id)

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  tenantId = await one(
    "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ('g6-complete','G6 Co','G6 Co','SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
  )
  const member = async (role: string): Promise<string> => {
    const id = await one('INSERT INTO user_account (email,display_name) VALUES ($1,$1) RETURNING id::text AS id', [`g6-complete-${role}@example.test`])
    await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,$3,'ACTIVE')", [tenantId, id, role])
    return id
  }
  ownerId = await member('OWNER')
  salesId = await member('SALES')
  const productId = await one(
    "INSERT INTO product(tenant_id,sku,model_no,name_zh,slug,status) VALUES ($1::uuid,'LED-1','M1','筒灯','led-downlight','ACTIVE') RETURNING id::text AS id",
    [tenantId],
  )
  await sql(
    `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, status, origin)
     VALUES ($1::uuid, 'PRODUCT', $2::uuid, 'lumens', '{"t":"number","n":900,"unit":"lm"}'::jsonb, 'DRAFT', 'OWNER_INPUT')`,
    [tenantId, productId],
  )
  const inquiry = (name: string, assignee: string | null, isTest: boolean) =>
    sql(
      `INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, buyer_phone, buyer_company, buyer_country, subject, message, assignee_id, is_test)
       VALUES ($1::uuid, 'WEB_FORM', $2, $2 || '@buyer.test', '+4930123456', 'Buyer GmbH', 'DE', 'RFQ', 'Need 500 pcs of ' || $2, $3::uuid, $4)`,
      [tenantId, name, assignee, isTest],
    )
  await inquiry('mine', salesId, false)
  await inquiry('unassigned', null, false)
  await inquiry('selftest', null, true)
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

async function download(userId: string, dataset: string) {
  mocks.session.mockResolvedValue({ tenantId, userId })
  const res = await getGrowth(new Request(`${ORIGIN}/api/r3r4/growth?export=${dataset}`))
  expect(res.status).toBe(200)
  const bytes = new Uint8Array(await res.arrayBuffer())
  return { bytes, text: new TextDecoder().decode(bytes) }
}

it('inquiry export carries the buyer contact and message, leaves out platform self-tests and keeps SALES to their own', async () => {
  const owner = await download(ownerId, 'inquiries')
  const [header] = owner.text.split('\n')
  expect(header).toBe('inquiry_id,channel,buyer_name,buyer_company,buyer_country,subject,created_at,buyer_email,buyer_phone,status,message')
  expect(owner.text).toContain('mine@buyer.test')
  expect(owner.text).toContain('+4930123456')
  expect(owner.text).toContain('Need 500 pcs of unassigned')
  expect(owner.text).not.toContain('selftest')
  await sql('UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1::uuid', [tenantId])
  const sales = await download(salesId, 'inquiries')
  expect(sales.text).toContain('mine@buyer.test')
  expect(sales.text).not.toContain('unassigned')
})

it('fact export names the product each fact belongs to, and the download opens in Excel as UTF-8', async () => {
  const facts = await download(ownerId, 'facts')
  expect(facts.text.split('\n')[0]).toBe(
    'fact_id,subject_type,subject_id,attribute_key,value_json,status,risk_level,origin,valid_until,created_at,product_slug',
  )
  expect(facts.text).toContain('"led-downlight"')
  expect([...facts.bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
})

it('issues a key once in both languages and the key export returns every row with the signed-in columns', async () => {
  mocks.session.mockResolvedValue({ tenantId, userId: ownerId })
  const form = new FormData()
  for (const [k, v] of Object.entries({ action: 'create_api_key', keyLabel: 'ERP', returnTo: '/settings/data-api' })) form.set(k, v)
  for (const scope of ['facts:read', 'products:read', 'inquiries:read']) form.append('scopes', scope)
  const issued = await postGrowth(new Request(`${ORIGIN}/api/r3r4/growth`, { method: 'POST', headers: { accept: 'text/html', origin: ORIGIN }, body: form }))
  // G6-02: the post is answered with a redirect; the key is on the receipt page it leads to.
  expect(issued.status).toBe(303)
  const cookie = (issued.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  const receipt = await getGrowth(new Request(issued.headers.get('location') ?? '', { headers: { cookie } }))
  expect(receipt.status).toBe(200)
  const html = await receipt.text()
  expect(html).toContain('Copy it now')
  expect(html).toContain('请立即复制保存')
  const apiKey = /tp_live_[0-9a-f]{36}/.exec(html)?.[0] ?? ''

  await sql(
    "INSERT INTO product(tenant_id,sku,model_no,name_zh,slug,status) SELECT $1::uuid,'B-'||g,'M-'||g,'item '||g,'item-'||g,'ACTIVE' FROM generate_series(1,1000) g",
    [tenantId],
  )
  await sql(
    `INSERT INTO inquiry (tenant_id, channel, buyer_name, subject, message)
     SELECT $1::uuid, 'WEB_FORM', 'bulk ' || g, 'RFQ', 'bulk message ' || g FROM generate_series(1,1001) g`,
    [tenantId],
  )
  await sql('UPDATE tenant SET sales_sees_own_inquiries_only = false WHERE id = $1::uuid', [tenantId])
  const open = async (resource: string, query = '') => {
    const res = await getOpenApi(new Request(`${ORIGIN}/api/open/v1/${resource}${query}`, { headers: { 'X-API-Key': apiKey } }), {
      params: Promise.resolve({ resource }),
    })
    expect(res.status).toBe(200)
    return res.text()
  }
  expect((JSON.parse(await open('products')) as { count: number }).count).toBe(1001)
  const inquiries = JSON.parse(await open('inquiries')) as { count: number; items: Record<string, unknown>[] }
  // 1001 bulk inquiries plus the two real ones; the platform self-test stays out.
  expect(inquiries.count).toBe(1003)
  expect(inquiries.items.find((i) => i.buyer_name === 'mine')).toMatchObject({
    buyer_email: 'mine@buyer.test',
    buyer_phone: '+4930123456',
    status: 'NEW',
    message: 'Need 500 pcs of mine',
  })
  // The rows share timestamps, so compare the CSVs line by line irrespective of tie order.
  for (const resource of ['facts', 'inquiries']) {
    const signedIn = (await download(ownerId, resource)).text.replace(/^\uFEFF/, '').split('\n')
    expect((await open(resource, '?format=csv')).split('\n').sort()).toEqual(signedIn.sort())
  }
}, 60_000)

it('keeps ledger debits numeric while still neutralising spreadsheet formulas', () => {
  expect(csvCell('-1300000')).toBe('"-1300000"')
  expect(csvCell('-1+cmd')).toBe(`"'-1+cmd"`)
  expect(csvCell('=1+1')).toBe(`"'=1+1"`)
})
