// Batch 34: the price of the AI reply draft can be read beside a list, only by the workspace that owns the inquiry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/merchant/inquiries/[inquiryId]/ai-status/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))

const uid = (n: number) => `b3400000-4444-4000-8000-${String(n).padStart(12, '0')}`
const own = { tenantId: uid(1), userId: uid(11) }
const other = { tenantId: uid(2), userId: uid(12) }

describe('GET ai-status', () => {
  let tdb: TestDb
  const sql = (text: string, values: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [own.tenantId, own.userId])
      await tx.query(text, values)
    })
  const read = async (session: typeof own) => {
    who.session = session
    const res = await GET(new Request('https://admin.test/api?uiLocale=en'), { params: Promise.resolve({ inquiryId: uid(31) }) })
    return { http: res.status, ...((await res.json()) as { state?: string }) }
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [p, slug] of [
      [own, 'acme'],
      [other, 'other'],
    ] as const) {
      await sql(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Acme', 'Acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [p.tenantId, slug],
      )
      await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [p.userId, `${slug}@x.test`])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [p.tenantId, p.userId])
    }
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message, idempotency_key)
       VALUES ($1, $2, 'WEB_FORM', 'Jonas', 'jonas@buyer.example.test', '500 pcs?', 'inquiry-key-0000-0001')`,
      [uid(31), own.tenantId],
    )
  }, 120_000)
  afterAll(async () => {
    await tdb.close()
  })

  it('answers the owner and hides the inquiry from another workspace', async () => {
    expect(await read(own)).toMatchObject({ http: 200, state: expect.any(String) })
    expect(await read(other)).toMatchObject({ http: 404 })
  })
})
