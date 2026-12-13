// D2-01 / A2-06: country narrows an assigned queue, never the member scope or the four-field receipt.
import { isCountryCode } from '@platform/core'
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { autoAssignInquiryInDb, createPgDatabaseRepositories } from '@platform/db-repositories'
import { listAssignedMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-assigned-inbox'
import type { MemberInquirySummary } from '@platform/db-repositories/inquiry-member-inbox'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

type Status = MemberInquirySummary['status']
type Options = { after?: string | null; status?: Status; buyerCountry?: string }
const id = (n: number) => 'd2019020-0000-4000-8000-' + String(n).padStart(12, '0')
const a = id(1),
  b = id(2),
  rep = id(10),
  colleague = id(11),
  owner = id(12),
  viewer = id(13),
  editor = id(14)
const status = 'NEGOTIATING'
const newer = '2026-12-03T12:00:00.123457Z'
const received = '2026-12-03T12:00:00.123456Z'
const created = '2026-12-03T12:00:01.100002Z'
const item = (n: number, state: Status = status) => ({ id: id(n), channel: 'WEB_FORM', status: state, receivedAtIso: '2026-12-03T12:00:00.123Z' })
const range = (start: number, count: number) => Array.from({ length: count }, (_, i) => item(start + i))
const newest = range(501, 23)
// The smaller IDs are one microsecond older by creation or receipt. All summaries display the same millisecond.
const both = [...range(251, 22), item(180), item(179)]
const country = [item(97, 'LOST'), ...both]
const empty = { items: [], nextCursor: null }
const cursorShape = /^[A-Za-z0-9_-]{1,160}$/
const legacy = (scope: string, time: string, n: number) => Buffer.from([scope, time, created, id(n)].join('|')).toString('base64url')
const filter = { buyerCountry: 'VN', status } as const
let fixture: TestDb
let db: Db
const intake = new Map<string | null, string>()
const change = (sql: string) => fixture.admin.execInTransaction('SET LOCAL ROLE app_platform; ' + sql)
const read = (options: Options, tenant = a, user = rep, conn = db) => listAssignedMemberInquiryInboxInDb(conn, tenant, user, options)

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
  return { counts, scopes, entry }
}

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'bridge', files: loadMigrations() })
  await change(`
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${a}','country-a','Synthetic A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${b}','country-b','Synthetic B','乙','CN','lighting','1.0','ACTIVE',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[rep, colleague, owner, viewer, editor].map((u, n) => `('${u}','country${n}@example.test','Member ${n}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${rep}','SALES'),('${a}','${colleague}','SALES'),('${a}','${owner}','OWNER'),
      ('${a}','${viewer}','VIEWER'),('${a}','${editor}','EDITOR');
    INSERT INTO membership(id,tenant_id,user_id,role) VALUES ('${id(30)}','${b}','${rep}','SALES');
    INSERT INTO inquiry_setting(tenant_id,assignment_mode) VALUES ('${b}','ROUND_ROBIN');
    INSERT INTO inquiry_assignment_rule(tenant_id,position,membership_id) VALUES ('${b}',1,'${id(30)}');
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,status,buyer_country,message,received_at,created_at)
      SELECT ('d2019020-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${a}','${rep}','WEB_FORM',
        CASE WHEN n=97 THEN 'LOST' ELSE 'NEGOTIATING' END,
        CASE WHEN n=501 THEN NULL WHEN n>501 THEN 'MY' WHEN n>=301 THEN 'JP' ELSE 'VN' END,'Synthetic sample',
        CASE WHEN n>=501 THEN '${newer}' WHEN n=179 THEN '2026-12-03T12:00:00.123455Z'
          WHEN n>=301 THEN '2026-12-03T12:00:00.123454Z' ELSE '${received}' END::timestamptz,
        CASE WHEN n=180 THEN '2026-12-03T12:00:01.100001Z' WHEN n=179 THEN '2026-12-03T12:00:01.100003Z'
          ELSE '${created}' END::timestamptz
      FROM generate_series(523,97,-1) n
      WHERE n>=501 OR n BETWEEN 301 AND 320 OR n BETWEEN 251 AND 272 OR n IN (97,179,180);
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,status,buyer_country,message,received_at,is_test) VALUES
      ('${id(41)}','${a}','${colleague}','WEB_FORM','NEGOTIATING','VN','Colleague','${newer}',false),
      ('${id(42)}','${a}','${owner}','WEB_FORM','NEGOTIATING','VN','Owner','${newer}',false),
      ('${id(43)}','${a}','${viewer}','WEB_FORM','NEGOTIATING','VN','Viewer','${newer}',false),
      ('${id(44)}','${a}',NULL,'WEB_FORM','NEGOTIATING','VN','Unassigned','${newer}',false),
      ('${id(45)}','${a}','${rep}','WEB_FORM','NEGOTIATING','VN','Test','${newer}',true),
      ('${id(46)}','${a}','${rep}','WEB_FORM','SPAM','VN','Spam','${newer}',false);`)

  // In B the country comes through the public repository contract, not a derived contact field.
  const worker = createEntryDb(fixture.appDriver, 'worker')
  const store = createPgDatabaseRepositories(worker)
  for (const buyerCountry of ['VN', 'DE', null]) {
    const { inquiry, deduplicated } = await store.insertInquiryInDb({
      tenantId: b,
      channel: 'WEB_FORM',
      externalRef: 'reference-' + buyerCountry,
      buyerName: 'Sample',
      buyerEmail: 'sample-' + (buyerCountry ?? 'unknown').toLowerCase() + '@example.test',
      buyerCountry,
      message: 'Synthetic original',
    })
    expect(deduplicated).toBe(false)
    expect(inquiry.buyerCountry).toBe(buyerCountry)
    expect(await autoAssignInquiryInDb(worker, b, inquiry.id)).toBe(rep)
    intake.set(buyerCountry, inquiry.id)
  }
  if (!fixture.breakConnections) throw Error('Expected the local protocol bridge')
  await fixture.breakConnections()
  db = createEntryDb(fixture.appDriver, 'admin')
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

it('control: #841 and #869 after-only calls keep v1 bytes, with or without explicit undefined country', async () => {
  const first = { items: newest.slice(0, 20), nextCursor: legacy('v1', newer, 520) }
  const second = { items: [...newest.slice(20), ...country.slice(0, 17)], nextCursor: legacy('v1', received, 266) }
  expect(await listAssignedMemberInquiryInboxInDb(db, a, rep)).toStrictEqual(first)
  expect(await read({ buyerCountry: undefined, after: null })).toStrictEqual(first)
  expect(await read({ after: first.nextCursor })).toStrictEqual(second)
  expect(await read({ after: first.nextCursor, buyerCountry: undefined })).toStrictEqual(second)
})

it('control: #890 status-only v2 bytes and continuation retain unknown countries but exclude the other status', async () => {
  const first = { items: newest.slice(0, 20), nextCursor: legacy('v2:' + status, newer, 520) }
  const second = { items: [...newest.slice(20), ...both.slice(0, 17)], nextCursor: legacy('v2:' + status, received, 267) }
  expect(await read({ status })).toStrictEqual(first)
  expect(await read({ status, buyerCountry: undefined })).toStrictEqual(first)
  expect(await read({ status, after: first.nextCursor })).toStrictEqual(second)
  expect(await read({ status, after: first.nextCursor, buyerCountry: undefined })).toStrictEqual(second)
})

it('control: genuine intake and assignment survive reconnect in B; NEW includes all three including null', async () => {
  const all = await read({}, b)
  expect(all.nextCursor).toBeNull()
  expect(all.items.map((row) => row.id).sort()).toStrictEqual([...intake.values()].sort())
  expect(await read({ status: 'NEW' }, b)).toStrictEqual(all)
  expect(await read({ status }, b)).toStrictEqual(empty)
})

it('reads only matching persisted buyer countries; null never matches and country is not a fifth field', async () => {
  const all = await read({}, b)
  for (const buyerCountry of ['VN', 'DE']) {
    const row = all.items.find((i) => i.id === intake.get(buyerCountry))
    expect(row).toStrictEqual({ id: intake.get(buyerCountry), status: 'NEW', channel: 'WEB_FORM', receivedAtIso: expect.any(String) })
    expect(await read({ buyerCountry }, b)).toStrictEqual({ items: [row], nextCursor: null })
    expect(await read({ buyerCountry, status: 'NEW' }, b)).toStrictEqual({ items: [row], nextCursor: null })
  }
  expect(await read({ buyerCountry: 'ZZ' }, b)).toStrictEqual(empty)
})

it.each([
  ['country only', { buyerCountry: 'VN' }, country],
  ['country with status', filter, both],
] as const)('filters %s before 20+1 in one member statement per page, retaining both microseconds and ID order', async (_label, options, rows) => {
  const { entry, counts, scopes } = observe()
  const first = await read(options, a, rep, entry)
  expect(first.items[0]?.id).toBe(rows[0]?.id)
  expect(first).toStrictEqual({ items: rows.slice(0, 20), nextCursor: expect.stringMatching(cursorShape) })
  expect(await read({ ...options, after: first.nextCursor }, a, rep, entry)).toStrictEqual({ items: rows.slice(20), nextCursor: null })
  expect(counts).toStrictEqual([21, rows.length - 20])
  const ctx = { tenantId: a, userId: rep, actor: 'MEMBER', readOnly: true }
  expect(scopes).toMatchObject([ctx, ctx])
})

it('handles exactly twenty, one and no matches, without manufacturing a next page', async () => {
  expect(await read({ buyerCountry: 'JP', status })).toStrictEqual({ items: range(301, 20), nextCursor: null })
  expect(await read({ buyerCountry: 'VN', status: 'LOST' })).toStrictEqual({ items: [item(97, 'LOST')], nextCursor: null })
  expect(await read({ buyerCountry: 'MY', status: 'LOST' })).toStrictEqual(empty)
})

it('binds valid continuations to the exact country and status combination, never to v1 or status-only v2', async () => {
  const scopes: Options[] = [{}, { status }, { buyerCountry: 'VN' }, filter, { buyerCountry: 'MY' }, { buyerCountry: 'MY', status }]
  for (const source of scopes) {
    const { nextCursor: after } = await read(source)
    expect(after).toMatch(cursorShape)
    for (const target of scopes) if (target !== source) await expect(read({ ...target, after })).rejects.toMatchObject({ code: 'invalid_input' })
    if (source.buyerCountry) await expect(read({ ...source, status: 'LOST', after })).rejects.toMatchObject({ code: 'invalid_input' })
  }
})

it('uses the public two uppercase letter contract and keeps malformed status and cursor rejection', async () => {
  for (const value of [null, '', 'vN', 'vn', 'VN ', ' VN', 'V', 'VNM', 'V1', '越南', ['VN'], 1, false, {}]) {
    expect(isCountryCode(value)).toBe(false)
    await expect(read({ buyerCountry: value as string })).rejects.toMatchObject({ code: 'invalid_input' })
  }
  expect(isCountryCode('ZZ')).toBe(true)
  for (const after of ['', ' ', id(270), 'a'.repeat(161)]) await expect(read({ ...filter, after })).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(read({ ...filter, status: 'SPAM' as Status })).rejects.toMatchObject({ code: 'invalid_input' })
})

it('retains current assignments even for broad roles and distinguishes authorized empty from missing read permission', async () => {
  for (const [user, n] of [
    [owner, 42],
    [viewer, 43],
    [colleague, 41],
  ] as const) {
    expect(await read(filter, a, user)).toStrictEqual({ items: [item(n)], nextCursor: null })
    expect(await read({ buyerCountry: 'MY' }, a, user)).toStrictEqual(empty)
  }
  await expect(read(filter, a, editor)).rejects.toMatchObject({ code: 'forbidden' })
  await expect(read(filter, b, colleague)).rejects.toMatchObject({ code: 'forbidden' })
})

it('rechecks active membership, assignment and current status even when the saved boundary row leaves the queue', async () => {
  const { nextCursor: after } = await read(filter)
  expect(after).toMatch(cursorShape)
  const member = `WHERE tenant_id='${a}' AND user_id='${rep}'`
  await change(`UPDATE membership SET status='SUSPENDED',suspended_at=now() ${member}`)
  try {
    await expect(read({ ...filter, after })).rejects.toMatchObject({ code: 'forbidden' })
  } finally {
    await change(`UPDATE membership SET status='ACTIVE',suspended_at=NULL ${member}`)
  }
  await change(`UPDATE inquiry SET assignee_id='${colleague}' WHERE id IN ('${id(270)}','${id(271)}');
    UPDATE inquiry SET status='LOST' WHERE id='${id(272)}'`)
  try {
    expect(await read({ ...filter, after })).toStrictEqual({ items: [item(180), item(179)], nextCursor: null })
  } finally {
    await change(`UPDATE inquiry SET assignee_id='${rep}' WHERE id IN ('${id(270)}','${id(271)}');
      UPDATE inquiry SET status='NEGOTIATING' WHERE id='${id(272)}'`)
  }
})
