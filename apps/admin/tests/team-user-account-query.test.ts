import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'

describe('Track 2 team SSR queries use real user_account table under app_user RLS (real PGlite)', () => {
  let tdb: TestDb
  let tenantA = ''
  let tenantB = ''
  let ownerA = ''
  let salesA = ''
  let suspendedA = ''
  let ownerB = ''

  beforeAll(async () => {
    tdb = await createTestDb()
    const seeded = await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'seed team user_account test' }, async (tx) => {
      const pv = (await tx.query<{ pack_code: string; version: string }>('SELECT pack_code, version FROM pack_version LIMIT 1')).rows[0]
      const pack = pv?.pack_code ?? 'lighting'
      const ver = pv?.version ?? '1.0.0'
      if (!pv) {
        await tx.query("INSERT INTO industry_pack (code, name_zh, name_en) VALUES ('lighting', '照明', 'Lighting') ON CONFLICT DO NOTHING")
        await tx.query("INSERT INTO pack_version (pack_code, version, spec) VALUES ('lighting', '1.0.0', '{}'::jsonb) ON CONFLICT DO NOTHING")
      }

      const ta =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('team-ua-a', 'Team UA A', '团队测试A', 'SG', $1, $2, 'ACTIVE') RETURNING id::text AS id",
            [pack, ver],
          )
        ).rows[0]?.id ?? ''
      const tb =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('team-ua-b', 'Team UA B', '团队测试B', 'SG', $1, $2, 'ACTIVE') RETURNING id::text AS id",
            [pack, ver],
          )
        ).rows[0]?.id ?? ''

      const mkUser = async (email: string, name: string) =>
        (await tx.query<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id::text AS id', [email, name])).rows[0]
          ?.id ?? ''

      const ua = await mkUser('owner-a@team-ua.test', 'Owner A')
      const sa = await mkUser('sales-a@team-ua.test', 'Sales A')
      const susa = await mkUser('suspended-a@team-ua.test', 'Suspended A')
      const ub = await mkUser('owner-b@team-ua.test', 'Owner B')

      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [ta, ua])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'SALES', 'ACTIVE')", [ta, sa])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status, suspended_at) VALUES ($1::uuid, $2::uuid, 'VIEWER', 'SUSPENDED', now())", [
        ta,
        susa,
      ])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tb, ub])

      return { ta, tb, ua, sa, susa, ub }
    })

    tenantA = seeded.ta
    tenantB = seeded.tb
    ownerA = seeded.ua
    salesA = seeded.sa
    suspendedA = seeded.susa
    ownerB = seeded.ub
  }, 60_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('roles-invite and member-offboard SQL queries succeed against user_account with strict tenant isolation', async () => {
    const activeRows = await tdb.db.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER', readOnly: true }, async (tx) => {
      return (
        await tx.query<{ user_id: string; display_name: string | null; email: string; role: string; status: string }>(
          `SELECT m.user_id, u.display_name, u.email, m.role, m.status
           FROM membership m
           JOIN user_account u ON u.id = m.user_id
           WHERE m.tenant_id = $1 AND m.status = 'ACTIVE'
           ORDER BY m.created_at ASC`,
          [tenantA],
        )
      ).rows
    })

    expect(activeRows.map((r) => r.user_id)).toEqual([ownerA, salesA])
    expect(activeRows.map((r) => r.email)).toEqual(['owner-a@team-ua.test', 'sales-a@team-ua.test'])

    const allRows = await tdb.db.asTenant({ tenantId: tenantA, userId: ownerA, actor: 'MEMBER', readOnly: true }, async (tx) => {
      return (
        await tx.query<{ user_id: string; display_name: string | null; email: string; role: string; status: string; suspended_at: string | null }>(
          `SELECT m.user_id, u.display_name, u.email, m.role, m.status, m.suspended_at::text AS suspended_at
           FROM membership m
           JOIN user_account u ON u.id = m.user_id
           WHERE m.tenant_id = $1
           ORDER BY m.created_at ASC`,
          [tenantA],
        )
      ).rows
    })

    expect(allRows.map((r) => r.user_id)).toEqual([ownerA, salesA, suspendedA])
    expect(allRows.find((r) => r.user_id === suspendedA)?.suspended_at).toBeTruthy()
    expect(allRows.some((r) => r.user_id === ownerB)).toBe(false)
    expect(tenantB).toBeTruthy()
  })
})
