import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from '../src/testing.ts'

const tenantId = randomUUID()
const other = randomUUID()
const members = { OWNER: randomUUID(), EDITOR: randomUUID(), SALES: randomUUID(), VIEWER: randomUUID() }
const session = (userId: string) => ({ tenantId, actor: 'MEMBER' as const, userId })
let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const id of [tenantId, other]) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES($1,$2,'Test','测试','VN','lighting','1.0')",
        [id, 'l-' + id.slice(0, 12)],
      )
    }
    for (const [role, id] of Object.entries(members)) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Test')", [id, id + '@example.test'])
      await tx.query('INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, id, role])
    }
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'SALES')", [other, members.SALES])
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
})

describe('ADM-SET: active merchant membership row locks', () => {
  for (const role of ['EDITOR', 'SALES'] as const) {
    it(role + ' can lock the current membership with the tenant in a business transaction', async () => {
      const id = members[role]
      const rows = await t.db.asTenant(
        session(id),
        async (tx) =>
          (
            await tx.query(
              `SELECT m.user_id, m.role FROM membership m JOIN tenant t ON t.id=m.tenant_id
           WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE') FOR SHARE OF t,m`,
              [tenantId, id],
            )
          ).rows,
      )
      expect(rows).toEqual([{ user_id: id, role }])
    })

    it(role + ' cannot update membership data while a routine read lock is available', async () => {
      const id = members[role]
      // Even a same-value write is member administration. Accept a filtered row or an explicit privilege denial.
      const result = await t.db
        .asTenant(
          session(id),
          async (tx) => (await tx.query('UPDATE membership SET status = status WHERE tenant_id = $1 AND user_id = $2 RETURNING id', [tenantId, id])).rows,
        )
        .catch((err: unknown) => {
          if ((err as { code?: string }).code !== '42501') throw err
          return []
        })
      expect(result).toEqual([])
    })
  }
  it('does not include peer or other-tenant rows in an ordinary sales lock', async () => {
    const rows = await t.db.asTenant(
      session(members.SALES),
      async (tx) =>
        (
          await tx.query('SELECT tenant_id,user_id FROM membership WHERE tenant_id IN ($1,$2) AND user_id IN ($3,$4) FOR SHARE', [
            tenantId,
            other,
            members.EDITOR,
            members.SALES,
          ])
        ).rows,
    )
    expect(rows).toEqual([{ tenant_id: tenantId, user_id: members.SALES }])
  })
  it('keeps routine owner administration working and excludes suspended memberships from self-locks', async () => {
    const updated = await t.db.asTenant(
      session(members.OWNER),
      async (tx) =>
        (
          await tx.query("UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE tenant_id=$1 AND user_id=$2 RETURNING status", [
            tenantId,
            members.VIEWER,
          ])
        ).rows,
    )
    expect(updated).toEqual([{ status: 'SUSPENDED' }])
    await expect(
      t.db.asTenant(session(members.VIEWER), async (tx) =>
        tx.query('SELECT id FROM membership WHERE tenant_id=$1 AND user_id=$2 FOR SHARE', [tenantId, members.VIEWER]),
      ),
    ).rejects.toThrow(/ACTIVE/)
  })
  it('allows routine platform membership maintenance without invoking member-only actions', async () => {
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const result = await tx.query('UPDATE membership SET status = status WHERE tenant_id=$1 AND user_id=$2 RETURNING role', [tenantId, members.EDITOR])
      expect(result.rows).toEqual([{ role: 'EDITOR' }])
    })
  })
})
