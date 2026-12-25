// #39「标记洽谈中」：PATCH 真实路由写进 inquiry.status，重新读取仍是洽谈中；另一工作区和只读成员改不了。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { getDb, session } = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: 'x' }) }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({ readSession: session, SESSION_COOKIE: 'fixture' }))

import { PATCH } from '@/app/api/merchant/inquiries/[inquiryId]/route'

const id = (n: number) => `b3900000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = id(1)
const B = id(2)
const OWNER_A = id(11)
const VIEWER_A = id(12)
const OWNER_B = id(13)
let db: TestDb

beforeAll(async () => {
  db = await createTestDb({ files: loadMigrations() })
  getDb.mockResolvedValue(db.db)
  await db.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const u of [OWNER_A, VIEWER_A, OWNER_B])
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'M')", [u, `${u.slice(-2)}@example.test`])
    for (const [i, t] of [A, B].entries())
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'M','M','MY','lighting','1.0','ACTIVE')",
        [t, `negotiating-${i}`],
      )
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER'),($1,$3,'VIEWER'),($4,$5,'OWNER')", [A, OWNER_A, VIEWER_A, B, OWNER_B])
  })
}, 120_000)
afterAll(async () => {
  await db?.close()
})

async function mark(tenantId: string, userId: string, inquiry: string) {
  session.mockResolvedValue({ tenantId, userId })
  const url = `https://admin.example.test/api/merchant/inquiries/${inquiry}`
  const request = new Request(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Origin: 'https://admin.example.test', Host: 'admin.example.test' },
    body: JSON.stringify({ status: 'NEGOTIATING' }),
  })
  return (await PATCH(request, { params: Promise.resolve({ inquiryId: inquiry }) })).status
}
const asPlatform = (sql: string, params: unknown[]) =>
  db.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<{ id: string; status: string }>(sql, params)).rows[0]
  })
const seed = async (status: string) =>
  (await asPlatform("INSERT INTO inquiry(tenant_id,channel,status,message) VALUES ($1,'WEB_FORM',$2,'hello') RETURNING id, status", [A, status]))?.id ?? ''
const stored = async (inquiry: string) => (await asPlatform('SELECT id, status FROM inquiry WHERE id=$1', [inquiry]))?.status

it('stores negotiating; other workspaces, viewers and untouched inquiries are refused', async () => {
  const inquiry = await seed('IN_PROGRESS')
  expect(await mark(B, OWNER_B, inquiry)).toBe(404)
  expect(await mark(A, VIEWER_A, inquiry)).toBe(403)
  expect(await stored(inquiry)).toBe('IN_PROGRESS')
  expect(await mark(A, OWNER_A, inquiry)).toBe(200)
  expect(await stored(inquiry)).toBe('NEGOTIATING')

  const fresh = await seed('NEW')
  expect(await mark(A, OWNER_A, fresh)).toBe(409)
  expect(await stored(fresh)).toBe('NEW')
})
