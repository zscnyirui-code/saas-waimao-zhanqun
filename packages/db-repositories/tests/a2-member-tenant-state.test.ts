// A2 / R-035: status of the tenant already selected in the MEMBER transaction.
// An onboarding tenant need not have chosen a pack yet. No catalog or website decision here.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const tenant = (n: number) => `a2020001-0000-4000-8000-${String(n).padStart(12, '0')}`
const user = (n: number) => `a2020002-0000-4000-8000-${String(n).padStart(12, '0')}`
const member = (tn: number, un = 1) => ({ tenantId: tenant(tn), userId: user(un), actor: 'MEMBER' as const, readOnly: true })
const repository = () => import('../src/member-tenant-state.ts')
const forbidden = { name: 'AppError', code: 'forbidden' }
let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, status] of ['ONBOARDING', 'ACTIVE', 'SUSPENDED', 'CLOSED', 'ACTIVE'].entries()) {
      const unpinned = status === 'ONBOARDING'
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Fixture','示例','VN',$3,$4,$5)",
        [tenant(i + 1), 'a2-state-' + i, unpinned ? null : 'lighting', unpinned ? null : '1.0', status],
      )
    }
    for (const n of [1, 2]) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [user(n), 'a2-state-' + n + '@example.test'])
    }
    for (const tn of [1, 2, 3, 4, 5]) {
      await tx.query('INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,$3)', [tenant(tn), user(1), tn === 2 ? 'VIEWER' : 'OWNER'])
    }
    await tx.query("INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES ($1,$2,'EDITOR','SUSPENDED',now())", [tenant(2), user(2)])
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

async function snapshot() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
    ARRAY(SELECT concat(id,':',xmin::text) FROM tenant ORDER BY id) AS tenants,
    ARRAY(SELECT concat(tenant_id,':',user_id,':',xmin::text) FROM membership ORDER BY tenant_id,user_id) AS members,
    ARRAY(SELECT concat(id,':',xmin::text) FROM audit_log ORDER BY id) AS audits`)
    ).rows
  })
}

it('reads only the selected tenant status for an unpinned onboarding owner and the same user as active viewer; no writes', async () => {
  const { readMemberTenantState: read } = await repository()
  const before = await snapshot()
  expect(await t.db.asTenant(member(1), read)).toStrictEqual({ status: 'ONBOARDING' })
  expect(await t.db.asTenant(member(2), read)).toStrictEqual({ status: 'ACTIVE' })
  expect(await t.db.asTenant(member(1), read)).toStrictEqual({ status: 'ONBOARDING' })
  expect(await snapshot()).toStrictEqual(before)
})

it('declines suspended and closed tenants even for a current owner', async () => {
  const { readMemberTenantState: read } = await repository()
  for (const tn of [3, 4]) await expect(t.db.asTenant(member(tn), read)).rejects.toMatchObject(forbidden)
})

it('reflects a committed suspension when the member starts the next transaction', async () => {
  const { readMemberTenantState: read } = await repository()
  expect(await t.db.asTenant(member(5), read)).toStrictEqual({ status: 'ACTIVE' })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("UPDATE tenant SET status='SUSPENDED' WHERE id=$1", [tenant(5)])
  })
  await expect(t.db.asTenant(member(5), read)).rejects.toMatchObject(forbidden)
})

it('declines ordinary non-member entry types, including tenant-scoped program sessions', async () => {
  const { readMemberTenantState: read } = await repository()
  const tenantId = tenant(2)
  for (const actor of ['SYSTEM', 'BUYER'] as const) {
    await expect(t.db.asTenant({ tenantId, actor, readOnly: true }, read)).rejects.toMatchObject(forbidden)
  }
  await expect(t.db.asPublic({ tenantId }, read)).rejects.toMatchObject(forbidden)
  await expect(t.db.asAuth({ userId: user(1) }, read)).rejects.toMatchObject(forbidden)
  await expect(t.db.asSystem({ tenantId, workflowKey: 'a2.state', runId: 'fixture' }, read)).rejects.toMatchObject(forbidden)
})

it('keeps the existing MEMBER entry refusal before the reader runs for absent or suspended membership', async () => {
  for (const tn of [1, 2]) {
    let entered = false
    await expect(
      t.db.asTenant(member(tn, 2), async (tx) => {
        entered = true
        return (await repository()).readMemberTenantState(tx)
      }),
    ).rejects.toThrow('ACTIVE 成员')
    expect(entered).toBe(false)
  }
})
