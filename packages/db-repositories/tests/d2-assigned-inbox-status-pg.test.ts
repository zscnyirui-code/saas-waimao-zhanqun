// D2-01 / A2-06: status narrows the existing member queue, never the session or the projection.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { listAssignedMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-assigned-inbox'
import type { MemberInquirySummary } from '@platform/db-repositories/inquiry-member-inbox'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

type Status = MemberInquirySummary['status']
// Keep the shared optional "after" property so this test also exercises the pre-filter API at first red.
type Options = { after?: string | null; status?: Status }
const id = (n: number) => `d2018900-0000-4000-8000-${String(n).padStart(12, '0')}`
const a = id(1),
  b = id(2),
  rep = id(10),
  other = id(11),
  owner = id(12),
  viewer = id(13),
  editor = id(14)
const status = 'NEGOTIATING'
const received = '2026-12-02T03:04:05.123456Z'
const created = '2026-12-02T03:05:05.100002Z'
const newer = '2026-12-02T03:04:05.123457Z'
const item = (n: number, state: Status = status, channel = 'WEB_FORM') => ({ id: id(n), status: state, channel, receivedAtIso: '2026-12-02T03:04:05.123Z' })
const range = (n: number, length: number, state: Status) => Array.from({ length }, (_, i) => item(n + i, state))
const newest = range(501, 23, 'NEW')
// The first 22 matches tie exactly. The next two have smaller ids but must follow both ties:
// one is 1µs older by creation time, the other 1µs older by receipt despite later creation.
const matches = [...range(251, 22, status), item(180), item(179)]
const quoted = range(301, 20, 'QUOTED')
const empty = { items: [], nextCursor: null }
const v1 = (time: string, n: number) => Buffer.from(`v1|${time}|${created}|${id(n)}`).toString('base64url')
let fixture: TestDb
let db: Db

const read = (options: Options, tenant = a, user = rep, conn = db) => listAssignedMemberInquiryInboxInDb(conn, tenant, user, options)
const change = (sql: string) => fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform; ${sql}`)
function observe() {
  const counts: number[] = []
  const scopes: TenantCtx[] = []
  const entry: Db = {
    ...db,
    asTenant(ctx, fn) {
      scopes.push(ctx)
      return db.asTenant(ctx, (tx) =>
        fn({
          ...tx,
          async query<R>(sql: string, params?: readonly unknown[]) {
            const result = await tx.query<R>(sql, params)
            counts.push(result.rows.length)
            return result
          },
        }),
      )
    },
  }
  return { entry, counts, scopes }
}

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  await change(`
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${a}','filter-a','Synthetic A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${b}','filter-b','Synthetic B','乙','CN','lighting','1.0','ACTIVE',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[rep, other, owner, viewer, editor].map((u, n) => `('${u}','status-${n}@example.test','Member ${n}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${rep}','SALES'),('${a}','${other}','SALES'),('${a}','${owner}','OWNER'),('${a}','${viewer}','VIEWER'),('${a}','${editor}','EDITOR'),
      ('${b}','${rep}','SALES');
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,status,message,buyer_email,received_at,created_at)
      SELECT ('d2018900-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${a}','${rep}','WEB_FORM',
        CASE WHEN n>=501 THEN 'NEW' WHEN n>=301 THEN 'QUOTED' ELSE 'NEGOTIATING' END,
        'Synthetic sample','buyer@example.test',
        CASE WHEN n>=501 THEN '${newer}' WHEN n=179 THEN '2026-12-02T03:04:05.123455Z'
          WHEN n>=301 THEN '2026-12-02T03:04:05.123454Z' ELSE '${received}' END::timestamptz,
        CASE WHEN n=180 THEN '2026-12-02T03:05:05.100001Z' WHEN n=179 THEN '2026-12-02T03:05:05.100003Z' ELSE '${created}' END::timestamptz
      FROM generate_series(523,179,-1) n
      WHERE n>=501 OR n BETWEEN 301 AND 320 OR n BETWEEN 251 AND 272 OR n IN (179,180);
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,status,received_at,message,is_test) VALUES
      ('${id(31)}','${a}','${rep}','EMAIL','IN_PROGRESS','2026-12-02T03:04:05.123453Z','Synthetic',false),
      ('${id(32)}','${a}','${rep}','WEB_CHAT','WON','2026-12-02T03:04:05.123452Z','Synthetic',false),
      ('${id(33)}','${a}','${rep}','MANUAL','LOST','2026-12-02T03:04:05.123451Z','Synthetic',false),
      ('${id(34)}','${a}','${other}','EMAIL','NEGOTIATING','${newer}','Synthetic',false),
      ('${id(35)}','${a}','${owner}','WEB_CHAT','NEGOTIATING','${newer}','Synthetic',false),
      ('${id(36)}','${a}','${viewer}','MANUAL','NEGOTIATING','${newer}','Synthetic',false),
      ('${id(37)}','${b}','${rep}','EMAIL','NEGOTIATING','${newer}','Synthetic',false),
      ('${id(38)}','${a}',NULL,'EMAIL','NEGOTIATING','${newer}','Unassigned',false),
      ('${id(39)}','${a}','${rep}','EMAIL','NEGOTIATING','${newer}','Test',true),
      ('${id(40)}','${a}','${rep}','EMAIL','SPAM','${newer}','Spam',false);`)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

it('control: #869 after-only calls and omitted or undefined status preserve exact v1 bytes, items and continuation', async () => {
  const first = { items: newest.slice(0, 20), nextCursor: v1(newer, 520) }
  const second = { items: [...newest.slice(20), ...matches.slice(0, 17)], nextCursor: v1(received, 267) }
  expect(await listAssignedMemberInquiryInboxInDb(db, a, rep)).toStrictEqual(first)
  expect(await read({ after: undefined })).toStrictEqual(first)
  expect(await read({ status: undefined, after: null })).toStrictEqual(first)
  expect(await read({ after: first.nextCursor })).toStrictEqual(second)
  expect(await read({ after: first.nextCursor, status: undefined })).toStrictEqual(second)
})

it('filters before a bounded SQL page despite 23 newer nonmatches and resumes at exact microseconds, then UUID', async () => {
  const { entry, scopes, counts } = observe()
  const first = await read({ status }, a, rep, entry)
  expect(first.items[0]?.id).toBe(id(251))
  expect(first).toStrictEqual({ items: matches.slice(0, 20), nextCursor: expect.stringMatching(/^[A-Za-z0-9_-]{1,160}$/) })
  const second = await read({ status, after: first.nextCursor }, a, rep, entry)
  expect(second).toStrictEqual({ items: matches.slice(20), nextCursor: null })
  expect(counts).toStrictEqual([21, 4])
  const scope = { tenantId: a, userId: rep, actor: 'MEMBER', readOnly: true }
  expect(scopes).toMatchObject([scope, scope])
})

it('supports all six status values with exact terminal pages for three, twenty and one match', async () => {
  const first = await read({ status: 'NEW', after: null })
  expect(first.items).toStrictEqual(newest.slice(0, 20))
  const second = await read({ status: 'NEW', after: first.nextCursor })
  expect(second.items).toHaveLength(3)
  expect(second).toStrictEqual({ items: newest.slice(20), nextCursor: null })
  expect(await read({ status: 'QUOTED' })).toStrictEqual({ items: quoted, nextCursor: null })
  for (const [s, n, channel] of [
    ['IN_PROGRESS', 31, 'EMAIL'],
    ['WON', 32, 'WEB_CHAT'],
    ['LOST', 33, 'MANUAL'],
  ] as const)
    expect(await read({ status: s })).toStrictEqual({ items: [item(n, s, channel)], nextCursor: null })
  expect((await read({ status })).items).toStrictEqual(matches.slice(0, 20))
})

it('a filtered cursor is bound to its status, including when the first page exactly matches v1', async () => {
  const filtered = await read({ status: 'NEW' })
  expect(filtered.nextCursor).toMatch(/^[A-Za-z0-9_-]{1,160}$/)
  for (const options of [{ after: filtered.nextCursor }, { after: filtered.nextCursor, status: undefined }, { after: filtered.nextCursor, status }] as const)
    await expect(read(options)).rejects.toMatchObject({ code: 'invalid_input' })
})

it('does not reuse an unfiltered v1 cursor for a selected status', async () => {
  const cursor = (await read({})).nextCursor
  await expect(read({ status: 'NEW', after: cursor })).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(read({ status, after: cursor })).rejects.toMatchObject({ code: 'invalid_input' })
})

it('rejects null, spam, invalid case, whitespace, unknown and nonscalar status values', async () => {
  for (const value of [null, 'SPAM', 'new', 'NEW ', '', 'ARCHIVED', ['WON'], 1, false, {}])
    await expect(read({ status: value as Status })).rejects.toMatchObject({ code: 'invalid_input' })
})

it('uses only current assignments and read rights, including authorized empty results, team visibility and separate tenants', async () => {
  for (const [tenant, user, n, channel] of [
    [a, other, 34, 'EMAIL'],
    [a, owner, 35, 'WEB_CHAT'],
    [a, viewer, 36, 'MANUAL'],
    [b, rep, 37, 'EMAIL'],
  ] as const) {
    expect(await read({ status }, tenant, user)).toStrictEqual({ items: [item(n, status, channel)], nextCursor: null })
    expect(await read({ status: 'WON' }, tenant, user)).toStrictEqual(empty)
  }
  await expect(read({ status }, a, editor)).rejects.toMatchObject({ code: 'forbidden' })
  await expect(read({ status }, b, other)).rejects.toMatchObject({ code: 'forbidden' })
})

it('rechecks membership before continuing, and follows current status and assignee even when the cursor row left the queue', async () => {
  const { nextCursor: after } = await read({ status })
  const member = `WHERE tenant_id='${a}' AND user_id='${rep}'`
  await change(`UPDATE membership SET status='SUSPENDED',suspended_at=now() ${member}`)
  try {
    await expect(read({ status, after })).rejects.toMatchObject({ code: 'forbidden' })
  } finally {
    await change(`UPDATE membership SET status='ACTIVE',suspended_at=NULL ${member}`)
  }
  await change(`UPDATE inquiry SET status='LOST' WHERE id IN ('${id(270)}','${id(271)}');
    UPDATE inquiry SET assignee_id='${other}' WHERE id='${id(272)}'`)
  try {
    const page = await read({ status, after })
    expect(page.items).toHaveLength(2)
    expect(page).toStrictEqual({ items: [item(180), item(179)], nextCursor: null })
  } finally {
    await change(`UPDATE inquiry SET status='NEGOTIATING' WHERE id IN ('${id(270)}','${id(271)}');
      UPDATE inquiry SET assignee_id='${rep}' WHERE id='${id(272)}'`)
  }
})
