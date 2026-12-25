// Track 2 #094: the audit log is readable only with audit.view (owner and admin), per tenant.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { GET } from '../src/app/api/audit/events/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const id = (n: number) => `a5094100-0000-4000-8000-${String(n).padStart(12, '0')}`
const owner = { tenantId: id(1), userId: id(11) }
const sales = { tenantId: id(1), userId: id(12) }
const otherOwner = { tenantId: id(2), userId: id(21) }

describe('GET /api/audit/events access', () => {
  let fx: TestDb
  beforeAll(async () => {
    fx = await createTestDb()
    const db = createEntryDb(fx.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [s, slug, role] of [
        [owner, 'aud-a', 'OWNER'],
        [sales, 'aud-s', 'SALES'],
        [otherOwner, 'aud-b', 'OWNER'],
      ] as const) {
        await tx.query(
          "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,$2,$2,'SG','lighting','1.0','ACTIVE') ON CONFLICT (id) DO NOTHING",
          [s.tenantId, slug],
        )
        await tx.query('INSERT INTO user_account(id,email,display_name) VALUES($1,$2,$3)', [s.userId, `${slug}@example.test`, slug])
        await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,$3,'ACTIVE')", [s.tenantId, s.userId, role])
      }
    })
    await db.asTenant({ ...owner, actor: 'MEMBER' }, (tx) =>
      tx.query("INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type) VALUES($1,'USER',$2,'fixture.a','fixture')", [
        owner.tenantId,
        owner.userId,
      ]),
    )
  }, 180_000)
  afterAll(() => fx?.close())

  const read = async (who: typeof owner) => {
    currentSession.mockResolvedValue(who)
    return GET(new Request('https://merchant.example.test/api/audit/events'))
  }

  it('owner reads, sales is refused, another tenant sees nothing of it', async () => {
    const own = await read(owner)
    expect(own.status).toBe(200)
    expect((await own.json()).events.map((e: { action: string }) => e.action)).toContain('fixture.a')
    expect((await read(sales)).status).toBe(403)
    expect(JSON.stringify(await (await read(otherOwner)).json())).not.toContain('fixture.a')
  })
})
