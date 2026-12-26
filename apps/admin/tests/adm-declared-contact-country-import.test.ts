// Importing a contact list through the real route: a two-letter name or company never becomes the buyer's country.
import type { Db } from '@platform/db'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { POST } from '@/app/api/r3r4/d6-f7/route'

type Row = Record<string, unknown>
type Session = { readonly tenantId: string; readonly userId: string }

const ORIGIN = 'https://admin.neutral-host.test'
let tdb: TestDb
let db: Db

async function sql<T extends Row = Row>(text: string, params: readonly unknown[] = []): Promise<T[]> {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, [...params])).rows
  })
}

async function member(tenantId: string, email: string, role: string): Promise<Session> {
  const [u] = await sql('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id::text AS id', [email])
  const userId = String(u?.id)
  await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')", [tenantId, userId, role])
  return { tenantId, userId }
}

async function workspace(slug: string): Promise<Session> {
  const [t] = await sql(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $1, $1, 'DE', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS id`,
    [slug],
  )
  return member(String(t?.id), `owner@${slug}.example`, 'OWNER')
}

async function importList(session: Session, contactsText: string): Promise<number> {
  mocks.session.mockResolvedValue(session)
  const form = new FormData()
  const fields = {
    action: 'import_declared_contacts',
    declaredSource: 'OWN_PAST_CUSTOMERS',
    sourceStatement: 'Invoiced customers from our own ERP',
    explicitOptIn: 'true',
    contactsText,
  }
  for (const [key, value] of Object.entries(fields)) form.set(key, value)
  const res = await POST(new Request(`${ORIGIN}/api/r3r4/d6-f7`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json' }, body: form }))
  return res.status
}

const stored = (session: Session) =>
  sql('SELECT buyer_name, buyer_company, buyer_country FROM outreach_declared_contact WHERE tenant_id = $1::uuid ORDER BY buyer_email_norm', [session.tenantId])

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  mocks.getDb.mockResolvedValue(db)
}, 120_000)

afterAll(async () => {
  await tdb.close()
})

describe('declared contact import', () => {
  it('stores the country column, not a two-letter name or company', async () => {
    const owner = await workspace('country-a')
    const other = await workspace('country-b')
    expect(await importList(owner, 'email,name,company,country\nal@x.example,Al,AB,DE\njo@x.example,Jo,Jo Trading,FR')).toBe(200)
    expect(await stored(owner)).toEqual([
      { buyer_name: 'Al', buyer_company: 'AB', buyer_country: 'DE' },
      { buyer_name: 'Jo', buyer_company: 'Jo Trading', buyer_country: 'FR' },
    ])
    expect(await stored(other)).toEqual([])
  })

  it('refuses a viewer and stores nothing', async () => {
    const owner = await workspace('country-c')
    const viewer = await member(owner.tenantId, 'viewer@country-c.example', 'VIEWER')
    expect(await importList(viewer, 'al@x.example,Al,AB,DE')).toBe(403)
    expect(await stored(owner)).toEqual([])
  })
})
