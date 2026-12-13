// Dot3 S2 · D4-01 / D4-03 / D2-08. Synthetic history, fully migrated database, real MEMBER scope.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d4010000-0000-4000-8000-${String(n).padStart(12, '0')}`
const a = id(1),
  b = id(2)
const owner = id(10),
  rep = id(11),
  colleague = id(12),
  viewer = id(13),
  finance = id(14),
  editor = id(15),
  paused = id(16)
const contact = id(20),
  solo = id(21),
  many = id(22),
  other = id(23)
const latest = '2031-05-03T10:00:22.123Z',
  middle = '2031-05-02T10:00:00.000Z',
  early = '2031-05-01T10:00:00.000Z'
const summary = (n: number, status = 'NEW', channel = 'EMAIL', receivedAtIso = latest) => ({ id: id(n), status, channel, receivedAtIso })
const anchor = summary(101, 'IN_PROGRESS', 'WEB_FORM', middle)
const assigned = summary(102, 'QUOTED', 'WEB_CHAT')
const theirs = summary(103, 'NEGOTIATING')
const unassigned = summary(104, 'WON', 'MANUAL')
const older = summary(105, 'LOST', 'TRADE_SHOW', early)
const all = [unassigned, assigned, theirs, older]
let fixture: TestDb
let members: Db

async function history(tenantId: string, userId: string, inquiryId: string, db = members) {
  const { listContactInquiryHistoryInDb } = await import('@platform/db-repositories/contact-inquiry-history')
  return listContactInquiryHistoryInDb(db, tenantId, userId, inquiryId)
}

// Count statements after the DB's standard session setup without replacing any query result.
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
      ('${a}','history-a','Merchant A','甲','CN','lighting','1.0',true),
      ('${b}','history-b','Merchant B','乙','CN','lighting','1.0',false);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[owner, rep, colleague, viewer, finance, editor, paused].map((user, i) => `('${user}','history-${i}@example.test','Member ${i}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${owner}','OWNER'),('${a}','${rep}','SALES'),('${a}','${colleague}','SALES'),
      ('${a}','${viewer}','VIEWER'),('${a}','${finance}','FINANCE'),('${a}','${editor}','EDITOR'),
      ('${a}','${paused}','ADMIN'),('${b}','${owner}','OWNER'),('${b}','${rep}','SALES');
    UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE user_id='${paused}';
    INSERT INTO contact(id,tenant_id,name,email) VALUES
      ('${contact}','${a}','Buyer','orders@example.test'),('${solo}','${a}','Other buyer','other@example.test'),
      ('${many}','${a}','Busy desk',NULL),('${other}','${b}','Buyer','orders@example.test');
    INSERT INTO inquiry(id,tenant_id,contact_id,assignee_id,channel,status,is_test,received_at,created_at,message) VALUES
      ('${id(101)}','${a}','${contact}','${rep}','WEB_FORM','IN_PROGRESS',false,'${middle}','${middle}','Anchor'),
      ('${id(103)}','${a}','${contact}','${colleague}','EMAIL','NEGOTIATING',false,'${latest}','2031-05-03T10:02Z','Colleague'),
      ('${id(102)}','${a}','${contact}','${rep}','WEB_CHAT','QUOTED',false,'2031-05-03T18:00:22.123+08:00','2031-05-03T10:02Z','Newer'),
      ('${id(104)}','${a}','${contact}',NULL,'MANUAL','WON',false,'${latest}','2031-05-03T10:03Z','Unassigned'),
      ('${id(105)}','${a}','${contact}','${rep}','TRADE_SHOW','LOST',false,'${early}','2031-05-04T10:00Z','Earlier arrival'),
      ('${id(106)}','${a}','${contact}','${rep}','EMAIL','SPAM',false,'${latest}','${latest}','Filtered'),
      ('${id(107)}','${a}','${contact}','${rep}','WEB_FORM','NEW',true,'${latest}','${latest}','Probe'),
      ('${id(108)}','${a}',NULL,'${rep}','EMAIL','NEW',false,'${latest}','${latest}','Unlinked'),
      ('${id(109)}','${a}','${solo}','${rep}','EMAIL','NEW',false,'${latest}','${latest}','Only inquiry'),
      ('${id(110)}','${a}',NULL,'${rep}','EMAIL','NEW',false,'${latest}','${latest}','Also unlinked'),
      ('${id(201)}','${b}','${other}',NULL,'EMAIL','NEW',false,'${middle}','${middle}','Other tenant'),
      ('${id(202)}','${b}','${other}','${owner}','EMAIL','NEW',false,'${latest}','${latest}','Other history');
    UPDATE inquiry SET buyer_email='orders@example.test',buyer_name='Synthetic buyer',buyer_phone='+12025550123',
      subject='Private subject',summary_zh='合成摘要',tags=ARRAY['fixture'];
    UPDATE inquiry SET buyer_email='alternate@example.test' WHERE id='${assigned.id}';
    INSERT INTO inquiry(id,tenant_id,contact_id,assignee_id,channel,status,is_test,received_at,created_at,message)
      SELECT ('d4010000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${a}','${many}',
        CASE n WHEN 303 THEN '${colleague}'::uuid WHEN 304 THEN NULL ELSE '${rep}'::uuid END,
        'EMAIL',CASE WHEN n=301 THEN 'SPAM' ELSE 'NEW' END,n=302,'${latest}','${latest}','Bulk history'
      FROM generate_series(326,300,-1) n;
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

describe('D4: latest other inquiries linked by the same visible contact', () => {
  it('control: member scope contains seven linked rows including a spam row and a probe; VIEWER but not EDITOR may read', async () => {
    for (const [userId, allowed] of [
      [viewer, true],
      [editor, false],
    ] as const) {
      const trace = observe(members)
      const rows = await trace.db.asTenant(
        { tenantId: a, userId, actor: 'MEMBER', readOnly: true },
        async (tx) =>
          (
            await tx.query(
              `SELECT app_member_can($1::uuid,'inquiry.view','read') AS allowed,
          count(*)::int AS total,count(*) FILTER(WHERE status='SPAM')::int AS spam,count(*) FILTER(WHERE is_test)::int AS probes
          FROM inquiry WHERE contact_id=$2`,
              [a, contact],
            )
          ).rows,
      )
      expect(rows).toStrictEqual([{ allowed, total: 7, spam: 1, probes: 1 }])
      expect(trace.count()).toBe(1)
    }
  })

  it('uses one read-only member statement and projects only four fields for both newer and older matches', async () => {
    const trace = observe(members)
    expect(await history(a, owner, anchor.id, trace.db)).toStrictEqual(all)
    expect(trace.scopes).toMatchObject([{ tenantId: a, userId: owner, actor: 'MEMBER', readOnly: true }])
    expect(trace.count()).toBe(1)
  })

  it('keeps role-based readers, actual foreign keys and locale-independent UTC timestamps; never joins by mailbox', async () => {
    for (const user of [viewer, finance]) expect(await history(a, user, anchor.id)).toStrictEqual(all)
    expect(await history(b, rep, id(201))).toStrictEqual([summary(202)])
    expect(await history(a, owner, id(201))).toStrictEqual([])
    expect(await history(b, owner, anchor.id)).toStrictEqual([])
  })

  it('an authorized user gets the same empty list for absent, spam, test, unlinked and solitary anchors', async () => {
    for (const key of [999, 106, 107, 108, 109, 110]) expect(await history(a, owner, id(key))).toStrictEqual([])
  })

  it('checks assignment on the anchor and each candidate; disabling the restriction restores team history only', async () => {
    const restrict = (on: boolean) =>
      fixture.admin.exec(`SET ROLE app_platform;
      UPDATE tenant SET sales_sees_own_inquiries_only=${on} WHERE id='${a}'; RESET ROLE;`)
    expect(await history(a, rep, anchor.id)).toStrictEqual([assigned, older])
    expect(await history(a, rep, theirs.id)).toStrictEqual([])
    expect(await history(a, rep, unassigned.id)).toStrictEqual([])
    expect(await history(a, colleague, theirs.id)).toStrictEqual([])
    await restrict(false)
    try {
      expect(await history(a, rep, anchor.id)).toStrictEqual(all)
      expect(await history(a, rep, theirs.id)).toStrictEqual([unassigned, assigned, anchor, older])
      expect(await history(a, rep, id(107))).toStrictEqual([])
    } finally {
      await restrict(true)
    }
    expect(await history(a, rep, anchor.id)).toStrictEqual([assigned, older])
  })

  it('rereads the current assignee as the merchant hands an inquiry to a colleague', async () => {
    const handOver = (user: string) =>
      fixture.admin.exec(`SET ROLE app_platform;
      UPDATE inquiry SET assignee_id='${user}' WHERE id='${anchor.id}'; RESET ROLE;`)
    expect(await history(a, rep, anchor.id)).toStrictEqual([assigned, older])
    await handOver(colleague)
    try {
      expect(await history(a, rep, anchor.id)).toStrictEqual([])
      expect(await history(a, colleague, anchor.id)).toStrictEqual([theirs])
    } finally {
      await handOver(rep)
    }
  })

  it('removes the anchor and hidden records before taking 20, using ascending IDs on a full timestamp tie', async () => {
    const expected = Array.from({ length: 20 }, (_, i) => summary(i + 305))
    expect(await history(a, rep, id(300))).toStrictEqual(expected)
  })

  it('an unauthorized role, suspended member or missing membership is forbidden even on an empty result', async () => {
    for (const [tenant, user] of [
      [a, editor],
      [a, paused],
      [b, viewer],
    ] as const) {
      await expect(history(tenant, user, anchor.id)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(history(tenant, user, id(999))).rejects.toMatchObject({ code: 'forbidden' })
    }
  })

  it('rejects invalid identifiers', async () => {
    for (const [tenantId, userId, inquiryId] of [
      ['', owner, anchor.id],
      [a, '', anchor.id],
      [a, owner, ''],
    ] as const) {
      await expect(history(tenantId, userId, inquiryId)).rejects.toMatchObject({ code: 'invalid_input' })
    }
  })
})
