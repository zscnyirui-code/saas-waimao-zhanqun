import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createEntryDb } from '../../../packages/db/src/connect'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { GET } from '@/app/api/r3r4/growth/route'

const ORIGIN = 'https://admin.example.test'
type Session = { tenantId: string; userId: string }
let tdb: TestDb
let a: Session
let b: Session
let viewer: Session

async function sql(text: string, params: unknown[] = []) {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query(text, params)).rows
  })
}

async function exportProducts(session: Session) {
  mocks.session.mockResolvedValue(session)
  return GET(new Request(`${ORIGIN}/api/r3r4/growth?export=products`))
}

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  async function seed(label: string): Promise<Session> {
    const [tenant] = await sql(
      "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,$2,'SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
      [`g6-full-csv-${label}`, `Synthetic QA ${label}`],
    )
    const [user] = await sql('INSERT INTO user_account (email,display_name) VALUES ($1,$2) RETURNING id::text AS id', [
      `g6-full-csv-${label}@example.test`,
      `QA ${label}`,
    ])
    if (!tenant || !user) throw new Error('Synthetic QA fixture could not be created')
    const tenantId = String(tenant.id)
    const userId = String(user.id)
    await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [tenantId, userId])
    return { tenantId, userId }
  }
  a = await seed('a')
  b = await seed('b')
  const [user] = await sql("INSERT INTO user_account (email,display_name) VALUES ('g6-full-csv-viewer@example.test','QA viewer') RETURNING id::text AS id")
  if (!user) throw new Error('Synthetic QA viewer fixture could not be created')
  viewer = { tenantId: a.tenantId, userId: String(user.id) }
  await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'VIEWER','ACTIVE')", [viewer.tenantId, viewer.userId])
  // Deliberately tie every timestamp: a unique tie-breaker is required for stable ordering.
  await sql(
    "INSERT INTO product(tenant_id,sku,model_no,name_zh,slug,status,created_at) SELECT $1::uuid,'QA-A-'||g,'QA-M-'||g,'QA item '||g,'qa-a-'||g,'ACTIVE','2026-01-01T00:00:00Z' FROM generate_series(1,1001) g",
    [a.tenantId],
  )
  await sql("INSERT INTO product(tenant_id,sku,model_no,name_zh,slug,status) VALUES ($1::uuid,'QA-B-ONLY','QA-B','QA B only','qa-b-only','ACTIVE')", [
    b.tenantId,
  ])
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

it('exports every one of 1001 own products exactly once in stable order, excludes other tenants and rejects VIEWER', async () => {
  const expected = (await sql('SELECT sku FROM product WHERE tenant_id=$1::uuid ORDER BY created_at DESC,id DESC', [a.tenantId])).map((row) => String(row.sku))
  expect(expected).toHaveLength(1001)
  const first = await exportProducts(a)
  expect(first.status).toBe(200)
  expect(first.headers.get('content-type')).toContain('text/csv')
  const csv = await first.text()
  const lines = csv.trimEnd().split('\n')
  expect(lines[0]).toBe('sku,model_no,name_zh,slug,status')
  const rows = lines.slice(1).map((row) => row.match(/^"([^"]+)"/)?.[1])
  expect(rows).toEqual(expected)
  expect(new Set(rows).size).toBe(1001)
  expect(csv).not.toContain('QA-B-ONLY')
  const second = await exportProducts(a)
  expect(second.status).toBe(200)
  expect(await second.text()).toBe(csv)
  const other = await exportProducts(b)
  expect(other.status).toBe(200)
  const otherCsv = await other.text()
  expect(otherCsv).toContain('QA-B-ONLY')
  expect(otherCsv).not.toContain('QA-A-')
  expect(otherCsv.trimEnd().split('\n')).toHaveLength(2)
  const denied = await exportProducts(viewer)
  expect(denied.status).toBe(403)
  expect((await denied.json()).code).toBe('forbidden_dataset_role')
}, 60_000)
