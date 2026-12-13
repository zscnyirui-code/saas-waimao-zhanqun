// Dot3 S2 · D4-02 / A2-02 / A2-05. Synthetic calendar dates, real migrations and MEMBER reads.
// Match the existing follow-up editor’s expectedNextFollowUpOn without returning forecast or contact fields.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { listOwnDealEditBaselinesInDb } from '@platform/db-repositories/own-deal-edit-baselines'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d4020000-0000-4000-8001-${String(n).padStart(12, '0')}`
const a = id(1),
  b = id(2),
  paused = id(3)
const owner = id(10),
  rep = id(11),
  admin = id(12),
  viewer = id(13),
  finance = id(14),
  editor = id(15),
  bulk = id(16)
const prior = '2032-02-28',
  cutoff = '2032-02-29',
  later = '2032-03-01'
const firstDay = '0001-01-01',
  lastDay = '9999-12-31'
const due = (n: number, expectedNextFollowUpOn: string) => ({ id: id(n), expectedNextFollowUpOn })
const scheduled = [due(107, prior), due(102, cutoff), due(105, cutoff)]
let fixture: TestDb
let members: Db

async function read(tenantId: string, userId: string, throughOn: string, db = members) {
  const { listOwnDueDealFollowUpsInDb } = await import('@platform/db-repositories/own-deal-followup-due')
  return listOwnDueDealFollowUpsInDb(db, tenantId, userId, throughOn)
}

// Count business statements separately from the DB's standard membership setup. All SQL actually runs.
function observe(connection: Db) {
  const scopes: TenantCtx[] = []
  let statements = 0
  const db: Db = {
    ...connection,
    asTenant(ctx, fn) {
      scopes.push(ctx)
      return connection.asTenant(ctx, (tx) =>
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
  return { db, scopes, count: () => statements }
}

beforeAll(async () => {
  fixture = await createTestDb({ files: loadMigrations() })
  members = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.exec(`
 SET ROLE app_platform;
 INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
 ('${a}','due-a','Vendor A','甲','CN','lighting','1.0','ACTIVE',false),
 ('${b}','due-b','Vendor B','乙','CN','lighting','1.0','ONBOARDING',true),
 ('${paused}','due-c','Vendor C','丙','CN','lighting','1.0','SUSPENDED',false);
 INSERT INTO user_account(id,email,display_name) VALUES
 ${[owner, rep, admin, viewer, finance, editor, bulk].map((user, i) => `('${user}','due-${i}@example.test','Member ${i}')`).join(',')};
 INSERT INTO membership(id,tenant_id,user_id,role) VALUES
 ('${id(20)}','${a}','${owner}','OWNER'),('${id(21)}','${a}','${rep}','SALES'),
 ('${id(22)}','${a}','${admin}','ADMIN'),('${id(23)}','${a}','${viewer}','VIEWER'),
 ('${id(24)}','${a}','${finance}','FINANCE'),('${id(25)}','${a}','${editor}','EDITOR'),
 ('${id(26)}','${a}','${bulk}','SALES'),('${id(27)}','${b}','${owner}','OWNER'),
 ('${id(28)}','${b}','${rep}','ADMIN'),('${id(29)}','${paused}','${owner}','OWNER');
 INSERT INTO contact(id,tenant_id,name,email) VALUES ('${id(30)}','${a}','Buyer','fixture@example.test');
 INSERT INTO deal(id,tenant_id,owner_membership_id,title,stage,next_follow_up_on) VALUES
 ('${id(101)}','${a}','${id(21)}','Later','NEW','${later}'),
 ('${id(105)}','${a}','${id(21)}','Second','IN_PROGRESS','${cutoff}'),
 ('${id(102)}','${a}','${id(21)}','First','QUOTED','${cutoff}'),
 ('${id(107)}','${a}','${id(21)}','Previous','NEGOTIATING','${prior}'),
 ('${id(103)}','${a}','${id(21)}','No date','NEW',NULL),
 ('${id(104)}','${a}','${id(21)}','Closed','WON','${prior}'),
 ('${id(106)}','${a}','${id(21)}','Closed','LOST','${prior}'),
 ('${id(108)}','${a}',NULL,'Unassigned','NEW','${prior}'),
 ('${id(109)}','${a}','${id(20)}','Far end','NEW','${lastDay}'),
 ('${id(110)}','${a}','${id(20)}','Near end','IN_PROGRESS','${firstDay}'),
 ('${id(111)}','${a}','${id(23)}','Viewer','NEW','${prior}'),
 ('${id(112)}','${paused}','${id(29)}','Paused','NEW','${prior}'),
 ('${id(113)}','${b}','${id(28)}','Other tenant','NEW','${cutoff}');
 UPDATE deal SET contact_id='${id(30)}',amount_minor=123456,currency='USD',created_by='${owner}' WHERE id='${id(102)}';
 INSERT INTO deal(id,tenant_id,owner_membership_id,title,next_follow_up_on)
 SELECT ('d4020000-0000-4000-8001-'||lpad(n::text,12,'0'))::uuid,'${a}','${id(26)}','Volume',
 CASE WHEN n>=251 THEN DATE '${prior}' ELSE DATE '${cutoff}' END FROM generate_series(252,201,-1) n;
 RESET ROLE;
 `)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

describe('D4: earliest open follow-ups editable by the current member', () => {
  it('control: the established edit reader supplies the same calendar-day precondition, including the leap day', async () => {
    const { items } = await listOwnDealEditBaselinesInDb(members, a, rep)
    expect(items).toHaveLength(5)
    expect(items.find((item) => item.id === id(102))).toStrictEqual({ ...due(102, cutoff), expected: { amountMinor: '123456', currency: 'USD' } })
    await expect(listOwnDealEditBaselinesInDb(members, a, viewer)).rejects.toMatchObject({ code: 'forbidden' })
  })
  it('projects only ID and exact due date in a single read-only MEMBER query, excluding closed, undated and unassigned deals', async () => {
    const scope = observe(members)
    expect(await read(a, rep, cutoff, scope.db)).toStrictEqual(scheduled)
    expect(scope.scopes).toStrictEqual([expect.objectContaining({ tenantId: a, userId: rep, actor: 'MEMBER', readOnly: true })])
    expect(scope.count()).toBe(1)
  })
  it('uses the supplied inclusive business day and preserves date text at both limits', async () => {
    expect(await read(a, rep, firstDay)).toStrictEqual([])
    expect(await read(a, rep, prior)).toStrictEqual([scheduled[0]])
    expect(await read(a, rep, later)).toStrictEqual([...scheduled, due(101, later)])
    expect(await read(a, owner, firstDay)).toStrictEqual([due(110, firstDay)])
    expect(await read(a, owner, lastDay)).toStrictEqual([due(110, firstDay), due(109, lastDay)])
  })
  it('honors the current membership in each tenant, not creator, account alone or privileged role', async () => {
    expect(await read(b, rep, cutoff)).toStrictEqual([due(113, cutoff)])
    expect(await read(b, owner, cutoff)).toStrictEqual([])
    expect(await read(a, admin, cutoff)).toStrictEqual([])
  })
  it('distinguishes an authorized empty result from missing write permission, membership or tenant availability', async () => {
    for (const [tenant, user] of [
      [a, viewer],
      [a, finance],
      [a, editor],
      [b, admin],
      [paused, owner],
    ] as const) {
      await expect(read(tenant, user, cutoff)).rejects.toMatchObject({ code: 'forbidden' })
    }
  })
  it('selects the earliest 50, including high-ID overdue rows ahead of the 48 lowest IDs on the due day', async () => {
    const earlier = [due(251, prior), due(252, prior)]
    expect(await read(a, bulk, prior)).toStrictEqual(earlier)
    expect(await read(a, bulk, cutoff)).toStrictEqual([...earlier, ...Array.from({ length: 48 }, (_, i) => due(201 + i, cutoff))])
  })
  it('reflects rescheduling, reassignment and closure on subsequent reads', async () => {
    const update = (fields: string) => fixture.admin.exec(`SET ROLE app_platform; UPDATE deal SET ${fields} WHERE id='${id(113)}'; RESET ROLE;`)
    try {
      await update(`next_follow_up_on='${later}'`)
      expect(await read(b, rep, cutoff)).toStrictEqual([])
      expect(await read(b, rep, later)).toStrictEqual([due(113, later)])
      await update(`owner_membership_id='${id(27)}'`)
      expect(await read(b, rep, later)).toStrictEqual([])
      expect(await read(b, owner, later)).toStrictEqual([due(113, later)])
      await update("stage='WON'")
      expect(await read(b, owner, later)).toStrictEqual([])
    } finally {
      await update(`stage='NEW',owner_membership_id='${id(28)}',next_follow_up_on='${cutoff}'`)
    }
  })
  it('rechecks an assigned membership after suspension and restoration independently of the other tenant', async () => {
    const suspend = (value: boolean) =>
      fixture.admin.exec(`SET ROLE app_platform;
 UPDATE membership SET status='${value ? 'SUSPENDED' : 'ACTIVE'}',suspended_at=${value ? 'now()' : 'NULL'} WHERE id='${id(21)}'; RESET ROLE;`)
    await suspend(true)
    try {
      await expect(read(a, rep, cutoff)).rejects.toMatchObject({ code: 'forbidden' })
      expect(await read(b, rep, cutoff)).toStrictEqual([due(113, cutoff)])
    } finally {
      await suspend(false)
    }
    expect(await read(a, rep, cutoff)).toStrictEqual(scheduled)
  })
  it('requires real nonzero-year calendar dates and well-formed session IDs', async () => {
    for (const day of ['', '0000-01-01', '2031-02-29', '2032-04-31', '2032-2-9', '2032-02-29T00:00:00Z', '10000-01-01']) {
      await expect(read(a, rep, day)).rejects.toMatchObject({ code: 'invalid_input' })
    }
    await expect(read('', rep, cutoff)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(read(a, '', cutoff)).rejects.toMatchObject({ code: 'invalid_input' })
  })
})
