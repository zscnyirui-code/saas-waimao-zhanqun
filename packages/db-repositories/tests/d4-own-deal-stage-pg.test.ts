// Dot3 S2 · D4-02, R-115. Synthetic deals and real 0550 closure triggers.
// Read only the current assignee's stage, including deals retired from the edit list.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { listOwnDealEditBaselinesInDb } from '@platform/db-repositories/own-deal-edit-baselines'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d4020000-0000-4000-8003-${String(n).padStart(12, '0')}`
const active = id(1),
  onboarding = id(2),
  paused = id(3)
const owner = id(10),
  rep = id(11),
  admin = id(12),
  viewer = id(13),
  finance = id(14),
  editor = id(15)
const quote = id(101),
  pipeline = id(102),
  handoff = id(103),
  another = id(104)
let fixture: TestDb
let members: Db

async function read(tenantId: string, userId: string, dealId: string, db = members) {
  const { getOwnDealStageInDb } = await import('@platform/db-repositories/own-deal-stage')
  return getOwnDealStageInDb(db, tenantId, userId, dealId)
}

beforeAll(async () => {
  fixture = await createTestDb({ files: loadMigrations() })
  members = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${active}','stage-a','A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${onboarding}','stage-b','B','乙','CN','lighting','1.0','ONBOARDING',true),
      ('${paused}','stage-c','C','丙','CN','lighting','1.0','SUSPENDED',false);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[owner, rep, admin, viewer, finance, editor].map((user, i) => `('${user}','stage-${i}@example.test','Member ${i}')`).join(',')};
    INSERT INTO membership(id,tenant_id,user_id,role) VALUES
      ('${id(20)}','${active}','${owner}','OWNER'), ('${id(21)}','${active}','${rep}','SALES'),
      ('${id(22)}','${active}','${admin}','ADMIN'), ('${id(23)}','${active}','${viewer}','VIEWER'),
      ('${id(24)}','${active}','${finance}','FINANCE'), ('${id(25)}','${active}','${editor}','EDITOR'),
      ('${id(26)}','${onboarding}','${owner}','OWNER'), ('${id(27)}','${onboarding}','${rep}','ADMIN'),
      ('${id(28)}','${paused}','${owner}','OWNER');
    INSERT INTO contact(id,tenant_id,name,email) VALUES ('${id(30)}','${active}','Buyer','sample@example.test');
    INSERT INTO deal(id,tenant_id,owner_membership_id,title,stage) VALUES
      ('${quote}','${active}','${id(21)}','Sample quote','QUOTED'),
      ('${pipeline}','${active}','${id(21)}','Stage progression','NEW'),
      ('${handoff}','${active}','${id(22)}','Handoff','IN_PROGRESS'),
      ('${another}','${onboarding}','${id(27)}','Second team','NEGOTIATING'),
      ('${id(105)}','${paused}','${id(28)}','Paused team','NEW'),
      ('${id(106)}','${active}','${id(23)}','Previous assignment','NEW');
    UPDATE deal SET created_by='${owner}', contact_id='${id(30)}', amount_minor=8750, currency='EUR',
      next_follow_up_on='2032-02-29' WHERE id='${quote}';
    RESET ROLE;
  `)
}, 120_000)

afterAll(async () => {
  await fixture?.close()
})

describe('D4 – current stage of one assigned deal', () => {
  it('control: the existing editor sees a forecast and follow-up date for this same migrated deal', async () => {
    const { items } = await listOwnDealEditBaselinesInDb(members, active, rep)
    expect(items.find((item) => item.id === quote)).toStrictEqual({
      id: quote,
      expected: { amountMinor: '8750', currency: 'EUR' },
      expectedNextFollowUpOn: '2032-02-29',
    })
  })

  it('returns exactly ID and stage from one read-only MEMBER statement, not the edit or contact data', async () => {
    const scopes: TenantCtx[] = []
    let statements = 0
    const observed: Db = {
      ...members,
      asTenant(ctx, fn) {
        scopes.push(ctx)
        return members.asTenant(ctx, (tx) =>
          fn({
            ...tx,
            query<R>(sql: string, params?: readonly unknown[]) {
              statements++
              return tx.query<R>(sql, params)
            },
          }),
        )
      },
    }
    expect(await read(active, rep, quote, observed)).toStrictEqual({ id: quote, stage: 'QUOTED' })
    expect(scopes).toStrictEqual([expect.objectContaining({ tenantId: active, userId: rep, actor: 'MEMBER', readOnly: true })])
    expect(statements).toBe(1)
  })

  it('follows all six persisted stages, including both closures and their different reopening targets', async () => {
    expect(await read(active, rep, pipeline)).toStrictEqual({ id: pipeline, stage: 'NEW' })
    for (const stage of ['IN_PROGRESS', 'QUOTED', 'NEGOTIATING', 'WON', 'NEGOTIATING', 'LOST', 'IN_PROGRESS']) {
      const closed = stage === 'WON' || stage === 'LOST'
      const result = await members.asTenant({ tenantId: active, userId: rep, actor: 'MEMBER' }, (tx) =>
        tx.query(
          `UPDATE deal SET stage=$2, close_reason=CASE WHEN $2 IN ('WON','LOST') THEN 'Decision' ELSE close_reason END
          WHERE id=$1 RETURNING closed_at IS NOT NULL AS closed, close_reason IS NOT NULL AS explained`,
          [pipeline, stage],
        ),
      )
      expect(result.rows).toStrictEqual([{ closed, explained: closed }])
      expect(await read(active, rep, pipeline)).toStrictEqual({ id: pipeline, stage })
    }
  })

  it('scopes each account to the current tenant and actual assignment, even for creators and managers', async () => {
    expect(await read(onboarding, rep, another)).toStrictEqual({ id: another, stage: 'NEGOTIATING' })
    expect(await read(active, rep, another)).toBeNull()
    expect(await read(onboarding, rep, quote)).toBeNull()
    expect(await read(active, owner, quote)).toBeNull()
    expect(await read(active, admin, quote)).toBeNull()
    expect(await read(active, rep, id(999))).toBeNull()
  })

  it('reflects an assignment being cleared and then transferred, without changing the stage', async () => {
    const assign = (membership: string | null) =>
      members.asTenant({ tenantId: active, userId: owner, actor: 'MEMBER' }, (tx) =>
        tx.query('UPDATE deal SET owner_membership_id=$2 WHERE id=$1', [handoff, membership]),
      )
    const expected = { id: handoff, stage: 'IN_PROGRESS' }
    expect(await read(active, admin, handoff)).toStrictEqual(expected)
    await assign(null)
    expect(await read(active, admin, handoff)).toBeNull()
    await assign(id(20))
    expect(await read(active, owner, handoff)).toStrictEqual(expected)
    expect(await read(active, admin, handoff)).toBeNull()
  })

  it('distinguishes no reply permission, membership or operational tenant from an allowed empty result', async () => {
    for (const user of [viewer, finance, editor]) {
      await expect(read(active, user, id(106))).rejects.toMatchObject({ code: 'forbidden' })
    }
    await expect(read(onboarding, admin, another)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(read(paused, owner, id(105))).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('rechecks the assigned membership after suspension and restoration independent of a second team', async () => {
    await fixture.admin.exec(`SET ROLE app_platform; UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE id='${id(21)}'; RESET ROLE;`)
    try {
      await expect(read(active, rep, quote)).rejects.toMatchObject({ code: 'forbidden' })
      expect(await read(onboarding, rep, another)).toStrictEqual({ id: another, stage: 'NEGOTIATING' })
    } finally {
      await fixture.admin.exec(`SET ROLE app_platform; UPDATE membership SET status='ACTIVE',suspended_at=NULL WHERE id='${id(21)}'; RESET ROLE;`)
    }
    expect(await read(active, rep, quote)).toStrictEqual({ id: quote, stage: 'QUOTED' })
  })

  it('classifies a malformed tenant, user or deal UUID as invalid input', async () => {
    await expect(read('', rep, quote)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(read(active, 'not-a-user', quote)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(read(active, rep, 'not-a-deal')).rejects.toMatchObject({ code: 'invalid_input' })
  })
})
