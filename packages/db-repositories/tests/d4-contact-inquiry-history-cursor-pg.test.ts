// D4-01/03, D2-08, A2-06. Full migrations and synthetic contacts only; the cursor is a position, not a grant.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { type ContactInquirySummary, listContactInquiryHistoryInDb } from '@platform/db-repositories/contact-inquiry-history'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createPgDatabaseRepositories } from '../src/index.ts'

const id = (n: number) => `d4030897-0000-4000-8000-${String(n).padStart(12, '0')}`
const a = id(1),
  b = id(2),
  rep = id(10),
  colleague = id(11),
  owner = id(12),
  viewer = id(13),
  editor = id(14)
const fixedContact = id(20),
  anchor = id(90),
  empty = { items: [], nextCursor: null }
const buyer = 'history-buyer@example.test',
  name = 'SyntheticHistoryBuyer',
  message = 'SyntheticHistorySample'
const stamp = '2031-04-01T09:02:03.123Z'
const item = (n: number, status = 'NEW', channel = 'EMAIL') => ({ id: id(n), status, channel, receivedAtIso: stamp })
// Entries 20/21 tie on both timestamps. Entry 22 was created 1µs earlier and has a lower ID.
// Entry 41 arrived 1µs earlier despite later creation. All public timestamps are identical.
const visible = [...Array.from({ length: 21 }, (_, i) => item(201 + i)), ...Array.from({ length: 19 }, (_, i) => item(101 + i)), item(99, 'LOST', 'TRADE_SHOW')]
const broad = [item(91, 'WON', 'MANUAL'), item(92, 'QUOTED', 'WEB_CHAT'), ...visible]
type Page = { readonly items: readonly ContactInquirySummary[]; readonly nextCursor: string | null }
let fixture: TestDb
let db: Db
let admitted: string, unrelated: string, inB: string
let linked: ContactInquirySummary[], second: ContactInquirySummary[]
let realContact: string

async function page(inquiry = anchor, after?: string | null, user = rep, tenant = a, entry = db): Promise<Page> {
  const path = '@platform/db-repositories/contact-inquiry-history'
  const { listContactInquiryHistoryPageInDb } = await import(path)
  return after === undefined
    ? listContactInquiryHistoryPageInDb(entry, tenant, user, inquiry)
    : listContactInquiryHistoryPageInDb(entry, tenant, user, inquiry, { after })
}
const change = (sql: string) => fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform; ${sql}`)
function observe() {
  const counts: number[] = [],
    scopes: TenantCtx[] = []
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

async function batch(tenantId: string, count: number) {
  const writer = createPgDatabaseRepositories(createEntryDb(fixture.appDriver, 'worker'))
  const admit = (n: number, email = buyer) =>
    writer.insertInquiryInDb({
      tenantId,
      channel: n % 2 ? 'EMAIL' : 'WEB_FORM',
      externalRef: `history-${n}`,
      buyerName: name,
      buyerEmail: email,
      buyerCountry: 'MY',
      message,
    })
  const first = (await admit(0)).inquiry.id
  for (let n = 1; n <= count; n++) expect((await admit(n, n % 2 ? buyer : buyer.toUpperCase())).deduplicated).toBe(false)
  expect(await admit(0)).toMatchObject({ deduplicated: true, inquiry: { id: first } })
  const separate = (await admit(count + 1, 'solo@example.test')).inquiry.id
  await change(`UPDATE inquiry SET assignee_id='${rep}' WHERE tenant_id='${tenantId}';`)
  // Derive the reference order from committed SQL timestamps, not from JS wall time or insert order.
  const rows = await db.asTenant(
    { tenantId, userId: rep, actor: 'MEMBER', readOnly: true },
    async (tx) =>
      (
        await tx.query<{
          id: string
          contact_id: string
          channel: string
          received_at: Date | string
        }>(
          `SELECT id,contact_id,channel,received_at FROM inquiry WHERE tenant_id=$1
      ORDER BY received_at DESC,created_at DESC,id ASC`,
          [tenantId],
        )
      ).rows,
  )
  const contact = rows.find((r) => r.id === first)?.contact_id
  if (!contact) throw new Error('missing contact from inquiry admission')
  expect(rows.find((r) => r.id === separate)?.contact_id).not.toBe(contact)
  const items = rows
    .filter((r) => r.contact_id === contact && r.id !== first)
    .map((r) => ({ id: r.id, channel: r.channel, status: 'NEW' as const, receivedAtIso: new Date(r.received_at).toISOString() }))
  expect(items).toHaveLength(count)
  return { first, separate, contact, items }
}

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  await change(`
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${a}','contact-page-a','Synthetic A','甲','CN','lighting','1.0','ACTIVE',true),
      ('${b}','contact-page-b','Synthetic B','乙','CN','lighting','1.0','ACTIVE',false);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[rep, colleague, owner, viewer, editor].map((u, n) => `('${u}','reader${n}@example.test','Member ${n}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${rep}','SALES'),('${a}','${colleague}','SALES'),('${a}','${owner}','OWNER'),
      ('${a}','${viewer}','VIEWER'),('${a}','${editor}','EDITOR'),('${b}','${rep}','SALES');`)
  const left = await batch(a, 23)
  const right = await batch(b, 2)
  expect(left.contact).not.toBe(right.contact)
  admitted = left.first
  unrelated = left.separate
  linked = left.items
  realContact = left.contact
  inB = right.first
  second = right.items

  // A separate timeline allows exact PG microsecond ties without touching immutable admission timestamps.
  await change(`
    INSERT INTO contact(id,tenant_id,name,email) VALUES ('${fixedContact}','${a}','${name}','fixed@example.test');
    INSERT INTO inquiry(id,tenant_id,contact_id,assignee_id,channel,status,is_test,received_at,created_at,message,buyer_email)
      SELECT ('d4030897-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${a}',
        CASE WHEN n IN (95,96) THEN NULL ELSE '${fixedContact}'::uuid END,
        CASE WHEN n=91 THEN '${colleague}'::uuid WHEN n=92 THEN NULL ELSE '${rep}'::uuid END,
        CASE n WHEN 91 THEN 'MANUAL' WHEN 92 THEN 'WEB_CHAT' WHEN 99 THEN 'TRADE_SHOW' ELSE 'EMAIL' END,
        CASE n WHEN 91 THEN 'WON' WHEN 92 THEN 'QUOTED' WHEN 93 THEN 'SPAM' WHEN 99 THEN 'LOST' ELSE 'NEW' END,n=94,
        CASE WHEN n<99 THEN '2031-04-01T09:02:03.123457Z' WHEN n=99 THEN '2031-04-01T09:02:03.123455Z'
          ELSE '2031-04-01T09:02:03.123456Z' END::timestamptz,
        CASE WHEN n=99 THEN '2031-04-01T09:03:00.100003Z' WHEN n BETWEEN 101 AND 119 THEN '2031-04-01T09:03:00.100001Z'
          ELSE '2031-04-01T09:03:00.100002Z' END::timestamptz,
        '${message}',CASE WHEN n=221 THEN 'alternate@example.test' ELSE '${buyer}' END
      FROM generate_series(221,90,-1) n WHERE n>=201 OR n BETWEEN 101 AND 119 OR n=99 OR n<=96;`)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

it('control: #285 linked the same buyer separately in two tenants and #387 remains a plain first-20 list', async () => {
  expect(await listContactInquiryHistoryInDb(db, a, rep, admitted)).toStrictEqual(linked.slice(0, 20))
  expect(await listContactInquiryHistoryInDb(db, b, rep, inB)).toStrictEqual(second)
  expect(await listContactInquiryHistoryInDb(db, a, rep, anchor)).toStrictEqual(visible.slice(0, 20))
  expect(await listContactInquiryHistoryInDb(db, a, viewer, anchor)).toStrictEqual(broad.slice(0, 20))
})

it('continues repository-created history with only four fields; no buyer or contact data in the position', async () => {
  const first = await page(admitted)
  expect(first).toStrictEqual({ items: linked.slice(0, 20), nextCursor: expect.any(String) })
  const token = first.nextCursor
  if (!token) throw new Error('missing continuation')
  const position = token + ' ' + Buffer.from(token, 'base64url').toString('utf8')
  for (const secret of [buyer, name, message, realContact, 'contact_id', 'contactId', 'history-0', 'solo@example.test']) expect(position).not.toContain(secret)
  expect(await page(admitted, token, rep, a, createEntryDb(fixture.appDriver, 'admin'))).toStrictEqual({ items: linked.slice(20), nextCursor: null })
  expect(await page(inB, undefined, rep, b)).toStrictEqual({ items: second, nextCursor: null })
  expect(await page(inB)).toStrictEqual(empty)
  expect(await page(admitted, null, rep, b)).toStrictEqual(empty)
  expect(await page(unrelated)).toStrictEqual(empty)
})

it('uses one read-only MEMBER query per 20+1 page, preserving both microseconds and UUID order', async () => {
  const { entry, counts, scopes } = observe()
  let after: string | null = null
  for (const offset of [0, 20, 40]) {
    const result = await page(anchor, after, rep, a, entry)
    expect(result).toStrictEqual({ items: visible.slice(offset, offset + 20), nextCursor: offset === 40 ? null : expect.any(String) })
    after = result.nextCursor
  }
  expect(counts).toStrictEqual([21, 21, 1])
  const scope = { tenantId: a, userId: rep, actor: 'MEMBER', readOnly: true }
  expect(scopes).toMatchObject([scope, scope, scope])
})

it('never suggests another page when exactly twenty visible matches remain', async () => {
  const { nextCursor } = await page()
  await change(`UPDATE inquiry SET status='SPAM' WHERE id='${id(99)}'`)
  try {
    expect(await page(anchor, nextCursor)).toStrictEqual({ items: visible.slice(20, 40), nextCursor: null })
  } finally {
    await change(`UPDATE inquiry SET status='LOST' WHERE id='${id(99)}'`)
  }
})

it('checks both sides for current sales visibility, while retaining team readers and excluding unlinked, spam and test anchors', async () => {
  for (const n of [91, 92, 93, 94, 95, 96, 999]) expect(await page(id(n))).toStrictEqual(empty)
  for (const u of [owner, viewer]) {
    expect((await page(anchor, null, u)).items).toStrictEqual(broad.slice(0, 20))
    for (const n of [93, 94, 95, 96]) expect(await page(id(n), null, u)).toStrictEqual(empty)
  }
  await change(`UPDATE tenant SET sales_sees_own_inquiries_only=false WHERE id='${a}'`)
  try {
    expect((await page()).items).toStrictEqual(broad.slice(0, 20))
    expect((await page(id(91))).items).toStrictEqual([item(90), ...broad.slice(1, 20)])
  } finally {
    await change(`UPDATE tenant SET sales_sees_own_inquiries_only=true WHERE id='${a}'`)
  }
})

it('rechecks the anchor after handoff or spam classification, never deriving visibility from the cursor', async () => {
  const { nextCursor } = await page()
  await change(`UPDATE inquiry SET assignee_id='${colleague}' WHERE id='${anchor}'`)
  try {
    expect(await page(anchor, nextCursor)).toStrictEqual(empty)
    expect(await page(anchor, null, colleague)).toStrictEqual({ items: [item(91, 'WON', 'MANUAL')], nextCursor: null })
    await change(`UPDATE inquiry SET assignee_id='${rep}',status='SPAM' WHERE id='${anchor}'`)
    expect(await page(anchor, nextCursor)).toStrictEqual(empty)
  } finally {
    await change(`UPDATE inquiry SET assignee_id='${rep}',status='NEW' WHERE id='${anchor}'`)
  }
  expect((await page(anchor, nextCursor)).items).toStrictEqual(visible.slice(20, 40))
})

it('continues past a reassigned boundary row and drops newly hidden candidates before limiting', async () => {
  const { nextCursor } = await page()
  await change(`UPDATE inquiry SET assignee_id='${colleague}' WHERE id IN ('${id(220)}','${id(221)}');
    UPDATE inquiry SET status='SPAM' WHERE id='${id(101)}'`)
  try {
    expect(await page(anchor, nextCursor)).toStrictEqual({ items: visible.slice(22), nextCursor: null })
  } finally {
    await change(`UPDATE inquiry SET assignee_id='${rep}' WHERE id IN ('${id(220)}','${id(221)}');
    UPDATE inquiry SET status='NEW' WHERE id='${id(101)}'`)
  }
})

it('distinguishes denied membership or inquiry.view from an authorized empty page, including on continuation', async () => {
  const { nextCursor } = await page()
  await expect(page(anchor, null, editor)).rejects.toMatchObject({ code: 'forbidden' })
  await expect(page(id(999), null, viewer, b)).rejects.toMatchObject({ code: 'forbidden' })
  const member = `WHERE tenant_id='${a}' AND user_id='${rep}'`
  await change(`UPDATE membership SET status='SUSPENDED',suspended_at=now() ${member}`)
  try {
    await expect(page(anchor, nextCursor)).rejects.toMatchObject({ code: 'forbidden' })
  } finally {
    await change(`UPDATE membership SET status='ACTIVE',suspended_at=NULL ${member}`)
  }
})

it('rejects malformed positions, a different anchor on the same contact, and missing identifiers', async () => {
  const { nextCursor } = await page()
  await expect(page(id(201), nextCursor)).rejects.toMatchObject({ code: 'invalid_input' })
  for (const after of ['', ' ', 'not-a-page', id(220)]) await expect(page(anchor, after)).rejects.toMatchObject({ code: 'invalid_input' })
  for (const [key, user, tenant] of [
    ['', rep, a],
    [anchor, '', a],
    [anchor, rep, ''],
  ] as const)
    await expect(page(key, null, user, tenant)).rejects.toMatchObject({ code: 'invalid_input' })
})
