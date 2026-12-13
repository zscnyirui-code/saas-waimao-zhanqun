// B2-12, R-059, R-103: confirmedFor uses the tenant calendar; getMany still returns recorded facts.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createPgDatabaseRepositories } from '../src/index.ts'

async function seed(t: TestDb, index: number, zone: string | null) {
  const tenantId = randomUUID(),
    userId = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
   VALUES($1,$2,'Fixture','样例','VN','lighting','1.0','ACTIVE')`,
      [tenantId, 'fact-day-' + index],
    )
    if (zone !== null) await tx.query('UPDATE tenant SET time_zone=$2 WHERE id=$1', [tenantId, zone])
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [userId, 'owner' + index + '@fact-day.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
  })
  const session = { tenantId, userId, actor: 'MEMBER' } as const
  const ids = await t.db.asTenant(session, async (tx) => {
    // Confirm first, then shorten validity normally (0340). Span both local days and UTC midnight.
    const rows = []
    for (const [i, days] of [-1, 0, 1, 2, 3, null, null].entries()) {
      const id = randomUUID()
      await tx.query(
        `INSERT INTO fact(id,tenant_id,subject_type,attribute_key,value,origin)
    VALUES ($1,$2,'COMPANY',$3,'{"t":"text","text":"fixture"}','OWNER_INPUT')`,
        [id, tenantId, 'calendar_' + i],
      )
      if (i !== 6) {
        await tx.query("UPDATE fact SET status='CONFIRMED',confirmed_by=$2,confirmed_at=now() WHERE id=$1", [id, userId])
        if (days !== null) await tx.query("UPDATE fact SET valid_until=(now() AT TIME ZONE 'UTC')::date + $2::int WHERE id=$1", [id, days])
      }
      rows.push(id)
    }
    return rows
  })
  const day = () =>
    t.db.asTenant({ ...session, readOnly: true }, async (tx) => {
      const clock = zone === null ? "'UTC'" : 'time_zone'
      const result = await tx.query<{ today: string }>(`SELECT to_char(now() AT TIME ZONE ${clock},'YYYY-MM-DD') AS today FROM tenant WHERE id=$1`, [tenantId])
      const today = result.rows[0]?.today
      if (!today) throw new Error('missing tenant day')
      return today
    })
  return { tenantId, userId, ids, day }
}

it.each(['full', '0001-0340', '0001-0006'] as const)(
  '%s: filters at the start of the stored tenant day; only the pre-timezone baseline uses UTC',
  async (range) => {
    const files = range === 'full' ? loadMigrations() : loadMigrations(undefined, { range })
    const t = await createTestDb({ files, cache: false })
    try {
      // The two local dates are 26 hours apart: at least one differs from the UTC date at any hour.
      const legacy = range === '0001-0006'
      const east = await seed(t, 1, legacy ? null : 'Pacific/Kiritimati')
      const west = await seed(t, 2, legacy ? null : 'Etc/GMT+12')
      const repos = createPgDatabaseRepositories(t.db)
      const allIds = [...east.ids, ...west.ids]
      for (const { tenantId, userId, ids, day } of [east, west]) {
        for (const actor of [userId, undefined]) {
          const reader = repos.factReaderForTenant(tenantId, actor)
          const raw = await reader.getMany(allIds)
          expect([...raw.keys()].sort()).toEqual([...ids].sort())
          const facts = ids.map((id) => raw.get(id))
          expect(facts.map((f) => f?.status)).toEqual([...Array(6).fill('CONFIRMED'), 'DRAFT'])
          const before = await day()
          let eligible = await reader.confirmedFor('COMPANY', null)
          const today = await day()
          // If a real midnight split the two transactions, read against the new day.
          if (today !== before) eligible = await reader.confirmedFor('COMPANY', null)
          const expected = facts.filter((f) => f?.status === 'CONFIRMED' && (f.validUntil === null || f.validUntil > today))
          expect(facts.some((f) => f?.validUntil === today)).toBe(true)
          expect(expected.some((f) => f?.validUntil === null)).toBe(true)
          expect(expected.some((f) => f?.validUntil && f.validUntil > today)).toBe(true)
          expect.soft(eligible).toStrictEqual(expected)
          expect(await reader.getMany(allIds)).toStrictEqual(raw)
        }
      }
    } finally {
      await t.close()
    }
  },
  150_000,
)
