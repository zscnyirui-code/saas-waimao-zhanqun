// Dot3 S2 · D2-02 / A2-06. Synthetic inquiry events, full migrations, restricted MEMBER reads.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { autoAssignInquiryInDb, createExtendedPgRepositories } from '../src/index.ts'

const id = (n: number) => `d2020000-0000-4000-8000-${String(n).padStart(12, '0')}`
const a = id(1),
  b = id(2)
const owner = id(10),
  rep = id(11),
  other = id(12),
  viewer = id(13),
  finance = id(14),
  editor = id(15)
const generated = id(101),
  shared = id(102),
  unassigned = id(103),
  busy = id(104)
const stamp = '2031-05-02T00:15:23.123Z'
const note = (n: number) => ({ id: id(n), type: 'NOTE', createdAtIso: stamp })
let fixture: TestDb
let members: Db
let persisted: { id: string; type: string; createdAtIso: string }[]

async function timeline(tenantId: string, userId: string, inquiryId: string, db = members) {
  const { listMemberInquiryTimelineInDb } = await import('@platform/db-repositories/inquiry-member-timeline')
  return listMemberInquiryTimelineInDb(db, tenantId, userId, inquiryId)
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
 INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,sales_sees_own_inquiries_only) VALUES
 ('${a}','timeline-a','Vendor A','甲','CN','lighting','1.0',true),
 ('${b}','timeline-b','Vendor B','乙','CN','lighting','1.0',false);
 INSERT INTO user_account(id,email,display_name) VALUES
 ${[owner, rep, other, viewer, finance, editor].map((user, i) => `('${user}','timeline-${i}@example.test','Member ${i}')`).join(',')};
 INSERT INTO membership(id,tenant_id,user_id,role) VALUES
 ('${id(20)}','${a}','${owner}','OWNER'),('${id(21)}','${a}','${rep}','SALES'),
 ('${id(22)}','${a}','${other}','SALES'),('${id(23)}','${a}','${viewer}','VIEWER'),
 ('${id(24)}','${a}','${finance}','FINANCE'),('${id(25)}','${a}','${editor}','EDITOR'),
 ('${id(26)}','${b}','${owner}','OWNER'),('${id(27)}','${b}','${rep}','SALES');
 INSERT INTO inquiry_setting(tenant_id,assignment_mode) VALUES ('${a}','ROUND_ROBIN');
 INSERT INTO inquiry_assignment_rule(tenant_id,position,membership_id,enabled) VALUES ('${a}',1,'${id(21)}',true);
 INSERT INTO inquiry(id,tenant_id,assignee_id,channel,status,is_test,message) VALUES
 ('${generated}','${a}',NULL,'WEB_FORM','NEW',false,'Sample request'),
 ('${shared}','${a}','${other}','EMAIL','IN_PROGRESS',false,'Sample transfer'),
 ('${unassigned}','${a}',NULL,'MANUAL','NEW',false,'Sample desk'),
 ('${busy}','${a}','${rep}','WEB_CHAT','QUOTED',false,'Sample volume'),
 ('${id(105)}','${a}','${rep}','EMAIL','SPAM',false,'Sample filtered'),
 ('${id(106)}','${a}','${rep}','WEB_FORM','NEW',true,'Sample daily probe'),
 ('${id(107)}','${a}','${rep}','EMAIL','NEW',false,'No events'),
 ('${id(108)}','${b}',NULL,'EMAIL','NEW',false,'Other tenant');
 UPDATE inquiry SET buyer_email='fixture@example.test',buyer_name='Sample' WHERE id='${generated}';
 INSERT INTO inquiry_event(id,tenant_id,inquiry_id,type,actor_type,payload,created_at)
 SELECT ('d2020000-0000-4000-8000-'||lpad((n+100)::text,12,'0'))::uuid,tenant_id,id,'NOTE','SYSTEM',
 '{"note":"Synthetic detail"}','2031-05-02T08:15:23.123+08:00'
 FROM generate_series(102,108) n JOIN inquiry ON id=('d2020000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
 WHERE n IN (102,103,105,106,108);
 INSERT INTO inquiry_event(id,tenant_id,inquiry_id,type,actor_type,created_at)
 SELECT ('d2020000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${a}','${busy}','NOTE','SYSTEM',
 TIMESTAMPTZ '2031-05-02T00:15:23.123100Z' + CASE WHEN n>=322 THEN interval '1 microsecond' ELSE interval '0' END
 FROM generate_series(323,301,-1) n;
 RESET ROLE;
 `)
  // Existing production repositories create the two events in this isolated test database.
  expect(await autoAssignInquiryInDb(fixture.db, a, generated)).toBe(rep)
  const appended = await createExtendedPgRepositories(fixture.db).appendInquiryEventInDb({
    tenantId: a,
    inquiryId: generated,
    type: 'NOTE',
    actorType: 'USER',
    actorId: owner,
    payload: { note: 'Synthetic follow-up' },
  })
  const rows = await members.asTenant(
    { tenantId: a, userId: owner, actor: 'MEMBER', readOnly: true },
    async (tx) =>
      (
        await tx.query<{ id: string; type: string; created_at: Date | string }>(
          'SELECT id,type,created_at FROM inquiry_event WHERE inquiry_id=$1 ORDER BY created_at DESC,id ASC',
          [generated],
        )
      ).rows,
  )
  persisted = rows.map((row) => ({ id: row.id, type: row.type, createdAtIso: new Date(row.created_at).toISOString() }))
  expect(persisted[0]?.id).toBe(appended.id)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

describe('D2: current member inquiry timeline, newest events only', () => {
  it('control: assignment and the later PKG-34 note were persisted on the same inquiry', async () => {
    expect(persisted.map((row) => row.type)).toStrictEqual(['NOTE', 'ASSIGN'])
    const events = await createExtendedPgRepositories(fixture.db).listInquiryEventsFromDb(a, generated)
    expect(events).toMatchObject([
      { type: 'ASSIGN', payload: { to: rep } },
      { type: 'NOTE', payload: { note: 'Synthetic follow-up' } },
    ])
  })
  it('reads a single inquiry in one read-only member statement, exposing neither actor nor payload', async () => {
    const observation = observe(members)
    expect(await timeline(a, rep, generated, observation.db)).toStrictEqual(persisted)
    expect(observation.scopes).toMatchObject([{ tenantId: a, userId: rep, actor: 'MEMBER', readOnly: true }])
    expect(observation.count()).toBe(1)
  })
  it('allows inquiry readers regardless of authorship, keeps tenants separate and reports UTC milliseconds', async () => {
    for (const user of [owner, viewer, finance]) expect(await timeline(a, user, shared)).toStrictEqual([note(202)])
    expect(await timeline(b, rep, id(108))).toStrictEqual([note(208)])
    expect(await timeline(a, owner, id(108))).toStrictEqual([])
    expect(await timeline(b, owner, generated)).toStrictEqual([])
  })
  it('gives the same empty result for a missing inquiry, spam, a probe or an ordinary inquiry with no events', async () => {
    for (const n of [999, 105, 106, 107]) expect(await timeline(a, owner, id(n))).toStrictEqual([])
  })
  it('rechecks the current assignment even for events recorded before reassignment', async () => {
    const assign = (user: string) => fixture.admin.exec(`SET ROLE app_platform; UPDATE inquiry SET assignee_id='${user}' WHERE id='${shared}'; RESET ROLE;`)
    expect(await timeline(a, rep, shared)).toStrictEqual([])
    expect(await timeline(a, other, shared)).toStrictEqual([note(202)])
    try {
      await assign(rep)
      expect(await timeline(a, rep, shared)).toStrictEqual([note(202)])
      expect(await timeline(a, other, shared)).toStrictEqual([])
    } finally {
      await assign(other)
    }
  })
  it('honors team visibility for unassigned and colleague inquiries, without exposing test records', async () => {
    const restrict = (on: boolean) =>
      fixture.admin.exec(`SET ROLE app_platform; UPDATE tenant SET sales_sees_own_inquiries_only=${on} WHERE id='${a}'; RESET ROLE;`)
    expect(await timeline(a, rep, unassigned)).toStrictEqual([])
    try {
      await restrict(false)
      expect(await timeline(a, rep, unassigned)).toStrictEqual([note(203)])
      expect(await timeline(a, rep, shared)).toStrictEqual([note(202)])
      expect(await timeline(a, rep, id(106))).toStrictEqual([])
    } finally {
      await restrict(true)
    }
  })
  it('orders raw microseconds before UUID ties and limits to 20 before timestamps are rendered as milliseconds', async () => {
    const expected = [note(322), note(323), ...Array.from({ length: 18 }, (_, i) => note(301 + i))]
    expect(await timeline(a, rep, busy)).toStrictEqual(expected)
  })
  it('denies a nonreader, missing membership and a suspended reader, then reflects restored access', async () => {
    await expect(timeline(a, editor, generated)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(timeline(b, viewer, id(999))).rejects.toMatchObject({ code: 'forbidden' })
    const suspend = (value: boolean) =>
      fixture.admin.exec(`SET ROLE app_platform;
 UPDATE membership SET status='${value ? 'SUSPENDED' : 'ACTIVE'}',suspended_at=${value ? 'now()' : 'NULL'} WHERE id='${id(23)}'; RESET ROLE;`)
    try {
      await suspend(true)
      await expect(timeline(a, viewer, generated)).rejects.toMatchObject({ code: 'forbidden' })
    } finally {
      await suspend(false)
    }
    expect(await timeline(a, viewer, generated)).toStrictEqual(persisted)
  })
  it('reports malformed session or inquiry UUIDs as invalid input', async () => {
    for (const [tenant, user, inquiry] of [
      ['', owner, generated],
      [a, '', generated],
      [a, owner, ''],
    ] as const) {
      await expect(timeline(tenant, user, inquiry)).rejects.toMatchObject({ code: 'invalid_input' })
    }
  })
})
