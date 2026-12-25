// I3-05: a merchant reaches every stored audit entry, not only the newest hundred (list, filters, CSV export; per tenant).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { GET } from '@/app/api/audit/events/route'
import { POST } from '@/app/api/audit/exports/route'
import { totpEnv } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (n: number) => `a1305000-0000-4000-8000-${String(n).padStart(12, '0')}`
const owner = { tenantId: id(1), userId: id(11) }
const other = { tenantId: id(2), userId: id(21) }

describe('merchant audit log beyond the newest hundred entries', () => {
  let tdb: TestDb
  let totpKey = ''

  const list = async (who: typeof owner, query = '') => {
    ctx.session = who
    const res = await GET(new Request(`${ORIGIN}/api/audit/events${query}`))
    return (await res.json()) as { events: Array<{ id: string; action: string }>; nextCursor: string | null }
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-audit-paging-secret-0123456789')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [s, slug] of [
        [owner, 'audit-old-a'],
        [other, 'audit-old-b'],
      ] as const) {
        await tx.query(
          "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,$2,$2,'SG','lighting','1.0','ACTIVE')",
          [s.tenantId, slug],
        )
        await tx.query('INSERT INTO user_account(id,email,display_name) VALUES($1,$2,$3)', [s.userId, `${slug}@example.test`, slug])
        await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'OWNER','ACTIVE')", [s.tenantId, s.userId])
      }
    })
    const insert = (sql: string) => db.asTenant({ ...owner, actor: 'MEMBER' }, (tx) => tx.query(sql, [owner.tenantId, owner.userId]))
    // Separate transactions: the database stamps created_at, so the role change is older than the 120 releases.
    await insert("INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type) VALUES($1,'USER',$2,'member.role_changed','membership')")
    await insert(
      "INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type) SELECT $1,'USER',$2,'site.release_published','release' FROM generate_series(1,120)",
    )
    totpKey = (await enrollMerchantTotpFactorInDb(db, { userId: owner.userId, accountEmail: 'o@example.test', env: totpEnv() })).base32Key
    await confirmMerchantTotpFactorInDb(db, { userId: owner.userId, code: computeMerchantTotpCodeAt(totpKey, Date.now() - 30_000), env: totpEnv() })
  }, 180_000)
  afterAll(() => tdb?.close())

  it('pages to the oldest entry and filters across all stored rows', async () => {
    const first = await list(owner)
    expect(first.events).toHaveLength(100)
    const second = await list(owner, `?before=${first.nextCursor}`)
    expect(second.events).toHaveLength(21)
    expect(second.nextCursor).toBeNull()
    expect(second.events.at(-1)?.action).toBe('member.role_changed')
    expect(new Set([...first.events, ...second.events].map((e) => e.id)).size).toBe(121)

    for (const query of ['?category=MEMBER', '?actor=audit-old&category=MEMBER']) {
      expect((await list(owner, query)).events.map((e) => e.action)).toEqual(['member.role_changed'])
    }
    expect((await list(owner, '?actor=nobody')).events).toEqual([])
    expect((await list(other, `?before=${first.nextCursor}`)).events).toEqual([])
    expect((await list(other, '?category=MEMBER')).events).toEqual([])
  })

  it('exports the filtered old entry', async () => {
    ctx.session = owner
    const stepUpCode = computeMerchantTotpCodeAt(totpKey, Date.now())
    const res = await POST(
      new Request(`${ORIGIN}/api/audit/exports`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ format: 'csv', stepUpCode, filters: { category: 'MEMBER' } }),
      }),
    )
    expect(res.status).toBe(201)
    const body = (await res.json()) as { recordCount: number; csv: string }
    expect(body.recordCount).toBe(1)
    expect(body.csv).toContain('member.role_changed')
  })
})
