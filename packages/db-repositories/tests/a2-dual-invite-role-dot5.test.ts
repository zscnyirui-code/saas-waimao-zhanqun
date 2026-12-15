// A2-01/03/05/09. Two legitimate teams invite the same collaborator before either invitation is accepted.
// Production repository calls on a local database, not an invite email, signup or member-list UI.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { issueMemberInviteInDb } from '@platform/db-repositories'
import { readMemberTenantState } from '@platform/db-repositories/member-tenant-state'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const coordinator = randomUUID()
const opening = { tenantId: randomUUID(), status: 'ONBOARDING', owner: coordinator, admin: randomUUID(), role: 'EDITOR' } as const
const trading = { tenantId: randomUUID(), status: 'ACTIVE', owner: randomUUID(), admin: coordinator, role: 'SALES' } as const
type Shop = typeof opening | typeof trading
const email = 'collaborator@example.test'

async function seed(fixture: TestDb) {
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const id of [coordinator, opening.admin, trading.owner]) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [id, id + '@example.test'])
    }
    for (const { tenantId, status, owner, admin } of [opening, trading]) {
      const active = status === 'ACTIVE'
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
         VALUES ($1,$2,'Fixture','示例','VN',$3,$4,$5)`,
        [tenantId, active ? 'trading-team' : 'opening-team', active ? 'lighting' : null, active ? '1.0' : null, status],
      )
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER'),($1,$3,'ADMIN')", [tenantId, owner, admin])
    }
  })
}

async function invite(db: Db, shop: Shop, userId: string) {
  const member = { tenantId: shop.tenantId, userId }
  expect(await db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, readMemberTenantState)).toStrictEqual({ status: shop.status })
  // Project just the ordinary receipt, both on first issue and when another manager repeats it.
  const { created, invite: receipt } = await issueMemberInviteInDb(db, member, { email, role: shop.role })
  return { created, receipt }
}

async function readAsOwner(db: Db, { tenantId, owner }: Shop) {
  return db.asTenant({ tenantId, userId: owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const members = await tx.query('SELECT user_id,role,status,xmin::text AS revision FROM membership WHERE tenant_id=$1 ORDER BY role::text', [tenantId])
    const pending = await tx.query('SELECT id,role,invited_by,status,xmin::text AS revision FROM member_invite WHERE tenant_id=$1 AND email=$2', [
      tenantId,
      email,
    ])
    const events = await tx.query(
      "SELECT id,actor_id,target_id,metadata FROM audit_log WHERE tenant_id=$1 AND action='member.invited' AND target_type='member_invite'",
      [tenantId],
    )
    return { members: members.rows, pending: pending.rows, events: events.rows }
  })
}

it('同一协作者分别受邀做编辑和业务，两店换人重发仍保留各自的原岗位、邀请人和期限', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    await seed(fixture)
    const db = createEntryDb(fixture.appDriver, 'admin')
    const openingBefore = await readAsOwner(db, opening)
    const tradingBefore = await readAsOwner(db, trading)

    const first = await invite(db, opening, coordinator)
    const second = await invite(db, trading, coordinator)
    expect(first.receipt.id).not.toBe(second.receipt.id)

    // Return in reverse order: the second shop's owner, then the first shop's administrator.
    for (const [shop, original, before, peer] of [
      [trading, second, tradingBefore, trading.owner],
      [opening, first, openingBefore, opening.admin],
    ] as const) {
      const { receipt } = original
      expect(original.created).toBe(true)
      expect(receipt).toMatchObject({ tenantId: shop.tenantId, email, role: shop.role, status: 'PENDING', invitedByUserId: coordinator })
      expect(Date.parse(receipt.expiresAtIso) - Date.parse(receipt.createdAtIso)).toBe(7 * 24 * 60 * 60 * 1000)
      expect(before.members).toEqual([
        { user_id: shop.admin, role: 'ADMIN', status: 'ACTIVE', revision: expect.any(String) },
        { user_id: shop.owner, role: 'OWNER', status: 'ACTIVE', revision: expect.any(String) },
      ])
      expect(before.pending).toEqual([])
      expect(before.events).toEqual([])
      const issued = await readAsOwner(db, shop)
      expect(issued.members).toStrictEqual(before.members)
      expect(issued.pending).toEqual([{ id: receipt.id, role: shop.role, invited_by: coordinator, status: 'PENDING', revision: expect.any(String) }])
      expect(issued.events).toEqual([{ id: expect.any(String), actor_id: coordinator, target_id: receipt.id, metadata: { role: shop.role } }])
      expect(await invite(db, shop, peer)).toStrictEqual({ created: false, receipt })
      expect(await readAsOwner(db, shop)).toStrictEqual(issued)
    }
  } finally {
    await fixture.close()
  }
}, 120_000)
