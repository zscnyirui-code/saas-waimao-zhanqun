// Dot3 S2 · D2-01 / A2-06: own assignments, not the shop-wide list. Synthetic data only.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { listMemberInquiryInboxInDb, type MemberInquirySummary } from '@platform/db-repositories/inquiry-member-inbox'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d2792000-0000-4000-8000-${String(n).padStart(12, '0')}`
const a = id(1),
  b = id(2)
const rep = id(10),
  colleague = id(11),
  owner = id(12),
  viewer = id(13),
  editor = id(14),
  waiting = id(15)
const receivedAtIso = '2026-12-01T08:00:00.123Z'
const summary = (n: number) => ({ id: id(n), channel: 'WEB_FORM', status: 'NEW', receivedAtIso })
const range = (first: number, count: number) => Array.from({ length: count }, (_, i) => summary(first + i))
// The leading 40 rows tie on both timestamps. At 40/41 and 60/61, IDs sort the
// wrong way unless the cursor preserves the original received and created microseconds.
const mine = [...range(201, 40), ...range(141, 20), summary(99)]
const theirs = range(301, 20)
const empty = { items: [], nextCursor: null }
let fixture: TestDb
let db: Db

async function read(
  tenantId: string,
  userId: string,
  after?: string | null,
  entry = db,
): Promise<{ readonly items: readonly MemberInquirySummary[]; readonly nextCursor: string | null }> {
  const { listAssignedMemberInquiryInboxInDb } = await import('@platform/db-repositories/inquiry-member-assigned-inbox')
  return listAssignedMemberInquiryInboxInDb(entry, tenantId, userId, after === undefined ? undefined : { after })
}

beforeAll(async () => {
  // Explicit full migration set, independent of the package's baseline-only test range.
  fixture = await createTestDb({ files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${a}','inbox-page-a','Synthetic A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${b}','inbox-page-b','Synthetic B','乙','CN','lighting','1.0','ACTIVE',true);
    INSERT INTO user_account (id,email,display_name) VALUES
      ${[rep, colleague, owner, viewer, editor, waiting].map((user, n) => `('${user}','page-${n}@example.test','Member ${n}')`).join(',')};
    INSERT INTO membership (tenant_id,user_id,role) VALUES
      ('${a}','${rep}','SALES'), ('${a}','${colleague}','SALES'), ('${a}','${owner}','OWNER'),
      ('${a}','${viewer}','VIEWER'), ('${a}','${editor}','EDITOR'), ('${a}','${waiting}','SALES'),
      ('${b}','${rep}','SALES'), ('${b}','${owner}','OWNER');
    INSERT INTO inquiry (id,tenant_id,assignee_id,channel,message,buyer_email,received_at,created_at)
      SELECT ('d2792000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
             '${a}', CASE WHEN n >= 301 THEN '${colleague}'::uuid ELSE '${rep}'::uuid END,
             'WEB_FORM','Synthetic private request','buyer@example.test',
             CASE WHEN n >= 201 THEN '2026-12-01T08:00:00.123400Z' ELSE '2026-12-01T08:00:00.123399Z' END::timestamptz,
             CASE WHEN n BETWEEN 141 AND 160 THEN '2026-12-01T08:01:00.100002Z' ELSE '2026-12-01T08:01:00.100001Z' END::timestamptz
      FROM generate_series(320,99,-1) n
      WHERE n BETWEEN 301 AND 320 OR n BETWEEN 201 AND 240 OR n BETWEEN 141 AND 160 OR n=99;
    INSERT INTO inquiry (id,tenant_id,assignee_id,channel,status,received_at,message,is_test) VALUES
      ('${id(30)}','${a}','${owner}','EMAIL','IN_PROGRESS','2026-12-02T12:00:00+08:00','Owner',false),
      ('${id(31)}','${a}','${viewer}','MANUAL','WON','2026-12-02T04:00Z','Viewer',false),
      ('${id(32)}','${b}','${rep}','WEB_CHAT','QUOTED','2026-12-02T04:00Z','Tenant B',false),
      ('${id(33)}','${a}',NULL,'WEB_FORM','NEW','2026-12-03T04:00Z','Not assigned',false),
      ('${id(34)}','${a}','${rep}','WEB_FORM','NEW','2026-12-03T04:00Z','Probe',true),
      ('${id(35)}','${a}','${rep}','WEB_FORM','SPAM','2026-12-03T04:00Z','Spam',false);
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

describe('D2 assigned inbox cursor: persisted MEMBER reads', () => {
  it('control: the existing shop-wide reader still returns all 84 valid rows when sales scope is open', async () => {
    const all = await listMemberInquiryInboxInDb(db, a, rep)
    expect(all).toHaveLength(84)
    expect(all).toEqual(expect.arrayContaining([...mine, ...theirs]))
  })

  it('returns only summaries, with 20+1 fetched in one read-only member query per page and no missing or repeated rows', async () => {
    const counts: number[] = []
    const observed: Db = {
      ...db,
      asTenant(ctx, fn) {
        expect(ctx).toMatchObject({ actor: 'MEMBER', readOnly: true, tenantId: a, userId: rep })
        return db.asTenant(ctx, (tx) =>
          fn({
            ...tx,
            async query<R>(text: string, params?: readonly unknown[]) {
              const result = await tx.query<R>(text, params)
              counts.push(result.rows.length)
              return result
            },
          }),
        )
      },
    }
    let after: string | null = null
    for (const start of [0, 20, 40, 60]) {
      const page = await read(a, rep, after, observed)
      expect(page).toStrictEqual({ items: mine.slice(start, start + 20), nextCursor: start === 60 ? null : expect.any(String) })
      if (start !== 60) expect(page.nextCursor).toBeTruthy()
      after = page.nextCursor
    }
    expect(counts).toEqual([21, 21, 21, 1])
  })

  it('does not announce a next page when exactly twenty assigned inquiries exist', async () => {
    expect(await read(a, colleague)).toStrictEqual({ items: theirs, nextCursor: null })
  })

  it('scopes even broad roles to their own records and separates the same sales user across tenants', async () => {
    const time = '2026-12-02T04:00:00.000Z'
    for (const [tenant, user, n, channel, status] of [
      [a, owner, 30, 'EMAIL', 'IN_PROGRESS'],
      [a, viewer, 31, 'MANUAL', 'WON'],
      [b, rep, 32, 'WEB_CHAT', 'QUOTED'],
    ] as const) {
      expect(await read(tenant, user)).toStrictEqual({ items: [{ id: id(n), channel, status, receivedAtIso: time }], nextCursor: null })
    }
    expect(await read(b, owner)).toStrictEqual(empty)
  })

  it('distinguishes authorized empty results from denied roles, absent membership and a suspended user continuing a page', async () => {
    expect(await read(a, waiting)).toStrictEqual(empty)
    await expect(read(a, editor)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(read(b, colleague)).rejects.toMatchObject({ code: 'forbidden' })
    const first = await read(a, rep)
    const suspend = (paused: boolean) =>
      fixture.admin.exec(`SET ROLE app_platform;
      UPDATE membership SET status='${paused ? 'SUSPENDED' : 'ACTIVE'}', suspended_at=${paused ? 'now()' : 'NULL'}
      WHERE tenant_id='${a}' AND user_id='${rep}'; RESET ROLE;`)
    await suspend(true)
    try {
      await expect(read(a, rep, first.nextCursor)).rejects.toMatchObject({ code: 'forbidden' })
    } finally {
      await suspend(false)
    }
  })

  it('reflects reassignment immediately, including changes beyond the saved page boundary', async () => {
    const first = await read(a, rep)
    const assign = (user: string) =>
      fixture.admin.exec(`SET ROLE app_platform;
      UPDATE inquiry SET assignee_id='${user}' WHERE tenant_id='${a}' AND id IN ('${id(201)}','${id(221)}'); RESET ROLE;`)
    await assign(colleague)
    try {
      expect((await read(a, rep)).items).toStrictEqual([...range(202, 19), summary(222)])
      expect((await read(a, rep, first.nextCursor)).items).toStrictEqual([...range(222, 19), summary(141)])
      expect((await read(a, colleague)).items).toStrictEqual([summary(201), summary(221), ...theirs.slice(0, 18)])
    } finally {
      await assign(rep)
    }
  })

  it('rejects malformed cursors and missing session identifiers instead of replaying the first page', async () => {
    for (const after of ['', ' ', 'not-a-page', id(220)]) await expect(read(a, rep, after)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(read('', rep)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(read(a, '')).rejects.toMatchObject({ code: 'invalid_input' })
  })
})
