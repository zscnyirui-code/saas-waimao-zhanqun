// Dot3 S2 · D2-06, A2-02/06, I3-06. Synthetic PGlite only: real migrations, restricted merchant entry, no provider.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { listMemberInquiryTimelineInDb } from '@platform/db-repositories/inquiry-member-timeline'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d2060000-0000-4000-8000-${String(n).padStart(12, '0')}`
const a = id(1),
  b = id(2),
  sales = id(10),
  owner = id(11),
  viewer = id(12),
  inactive = id(13)
const entry = '@platform/db-repositories/own-inquiry-tags'
const literal = ['  SyntheticInternal📦  ', '分类,二', '分类,二', ' ', 'a"b', 'left\\right']
let fixture: TestDb
let db: Db

async function get(inquiryId: string, user = sales, tenant = a, conn = db) {
  const { getOwnInquiryTagsInDb } = await import(entry)
  return getOwnInquiryTagsInDb(conn, tenant, user, inquiryId)
}
async function set(inquiryId: string, expectedTags: unknown, tags: unknown, user = sales, tenant = a, conn = db) {
  const { setOwnInquiryTagsInDb } = await import(entry)
  return setOwnInquiryTagsInDb(conn, tenant, user, { inquiryId, expectedTags, tags })
}
const change = (sql: string) => fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform; ${sql}`)
async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const side = (
      await tx.query(`SELECT
      ARRAY(SELECT (to_jsonb(i)-'tags'-'updated_at')::text FROM inquiry i ORDER BY id) AS details,
      (SELECT count(*)::int FROM reply_draft) AS drafts, (SELECT count(*)::int FROM outbound_message) AS messages,
      (SELECT count(*)::int FROM event_outbox) AS events, (SELECT count(*)::int FROM event_delivery) AS deliveries`)
    ).rows
    const rows = (await tx.query(`SELECT id,xmin::text AS revision,to_jsonb(tags) AS tags FROM inquiry ORDER BY id`)).rows
    const history = (await tx.query(`SELECT id,tenant_id,inquiry_id,type,actor_type,actor_id,payload FROM inquiry_event ORDER BY id`)).rows
    const audits = (await tx.query(`SELECT tenant_id,action,target_type,target_id,actor_type,actor_id,metadata FROM audit_log ORDER BY id`)).rows
    return { side, rows, history, audits }
  })
}

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  const assigned = [sales, sales, sales, sales, sales, sales, sales, sales, sales, sales, owner, null, viewer, inactive, sales, sales, sales]
  await change(`
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${a}','tag-a','Synthetic A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${b}','tag-b','Synthetic B','乙','CN','lighting','1.0','ONBOARDING',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[sales, owner, viewer, inactive].map((user, i) => `('${user}','tag${i}@example.test','Member ${i}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${sales}','SALES'),('${a}','${owner}','OWNER'),('${a}','${viewer}','VIEWER'),
      ('${a}','${inactive}','SALES'),('${b}','${sales}','SALES');
    UPDATE membership SET status='SUSPENDED', suspended_at=now() WHERE user_id='${inactive}';
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,message,buyer_email,is_test) VALUES
      ${assigned.map((user, n) => `('${id(100 + n)}','${n === 16 ? b : a}',${user ? `'${user}'` : 'NULL'},'WEB_FORM','Samples','buyer@example.test',${n === 14})`).join(',')};
    UPDATE inquiry SET status='SPAM' WHERE id='${id(115)}';
    UPDATE inquiry SET status='IN_PROGRESS',first_replied_at=now() WHERE id='${id(101)}';`)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

it('control: active viewer can view but not reply; full fixture has empty tags and a previous reply', async () => {
  const checks = await db.asTenant({ tenantId: a, userId: viewer, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query(
      `SELECT app_member_can($1,'inquiry.view','read') AS can_read,app_member_can($1,'inquiry.reply','write') AS can_reply,
      count(*) FILTER (WHERE id=$2 AND tags='{}'::text[])::int AS empty,count(first_replied_at)::int AS replies FROM inquiry WHERE tenant_id=$1`,
      [a, id(103)],
    ),
  )
  expect(checks.rows).toStrictEqual([{ can_read: true, can_reply: false, empty: 1, replies: 1 }])
  expect((await snapshot()).side).toMatchObject([{ drafts: 0, messages: 0, events: 0, deliveries: 0 }])
})

it('reads and edits only the tags in one MEMBER scope per call; #448 sees a text-free USER change', async () => {
  const inquiry = id(100)
  const scopes: TenantCtx[] = []
  const observed: Db = {
    ...db,
    asTenant(ctx, fn) {
      scopes.push(ctx)
      return db.asTenant(ctx, fn)
    },
  }
  const before = await snapshot()
  expect(await get(inquiry, sales, a, observed)).toStrictEqual({ id: inquiry, tags: [] })
  expect(await snapshot()).toStrictEqual(before)
  expect(await set(inquiry, [], literal, sales, a, observed)).toStrictEqual({ id: inquiry, tags: literal })
  expect(scopes).toMatchObject([
    { tenantId: a, userId: sales, actor: 'MEMBER', readOnly: true },
    { tenantId: a, userId: sales, actor: 'MEMBER' },
  ])
  const after = await snapshot()
  expect(after.side).toStrictEqual(before.side)
  expect(after.rows.filter((r) => r.id !== inquiry)).toStrictEqual(before.rows.filter((r) => r.id !== inquiry))
  expect(after.rows.find((r) => r.id === inquiry)?.tags).toStrictEqual(literal)
  expect(after.history).toHaveLength(before.history.length + 1)
  expect(after.audits).toHaveLength(before.audits.length + 1)
  const who = { tenant_id: a, actor_type: 'USER', actor_id: sales }
  const event = after.history.find((r) => r.inquiry_id === inquiry)
  expect(event).toStrictEqual({ ...who, id: expect.any(String), inquiry_id: inquiry, type: 'TAGS_CHANGED', payload: {} })
  expect(after.audits).toContainEqual({ ...who, action: 'inquiry.tags_changed', target_type: 'INQUIRY', target_id: inquiry, metadata: {} })
  const fresh = createEntryDb(fixture.appDriver, 'admin')
  expect(await get(inquiry, sales, a, fresh)).toStrictEqual({ id: inquiry, tags: literal })
  expect(await listMemberInquiryTimelineInDb(fresh, a, sales, inquiry)).toStrictEqual([
    { id: event?.id, type: 'TAGS_CHANGED', createdAtIso: expect.any(String) },
  ])
  expect(await snapshot()).toStrictEqual(after)
})

it('compares ordered literal tags before no-op, leaves xmin/history untouched, and clears without changing an existing reply', async () => {
  const inquiry = id(101)
  const initial = await snapshot()
  const tags = ['a,b', 'c']
  await set(inquiry, [], tags)
  const before = await snapshot()
  expect(await set(inquiry, tags, tags)).toStrictEqual({ id: inquiry, tags })
  for (const expected of [[], ['a', 'b,c'], ['c', 'a,b'], [' a,b', 'c']]) {
    await expect(set(inquiry, expected, tags)).rejects.toMatchObject({ code: 'conflict' })
    await expect(set(inquiry, expected, ['replacement'])).rejects.toMatchObject({ code: 'conflict' })
  }
  expect(await snapshot()).toStrictEqual(before)
  expect(await set(inquiry, tags, [])).toStrictEqual({ id: inquiry, tags: [] })
  expect(await get(inquiry)).toStrictEqual({ id: inquiry, tags: [] })
  const after = await snapshot()
  expect(after.side).toStrictEqual(initial.side)
  expect(after.history).toHaveLength(initial.history.length + 2)
  expect(after.audits).toHaveLength(initial.audits.length + 2)
})

it('hands the stored tags to the new assignee; the former assignee loses both operations', async () => {
  const inquiry = id(102)
  await set(inquiry, [], literal)
  await change(`UPDATE inquiry SET assignee_id='${owner}' WHERE id='${inquiry}'`)
  const before = await snapshot()
  await expect(get(inquiry)).rejects.toMatchObject({ code: 'forbidden' })
  await expect(set(inquiry, [], ['former'])).rejects.toMatchObject({ code: 'forbidden' })
  expect(await get(inquiry, owner)).toStrictEqual({ id: inquiry, tags: literal })
  expect(await snapshot()).toStrictEqual(before)
  expect(await set(inquiry, literal, [], owner)).toStrictEqual({ id: inquiry, tags: [] })
  const after = await snapshot()
  expect(after.history).toContainEqual({
    id: expect.any(String),
    tenant_id: a,
    actor_type: 'USER',
    actor_id: owner,
    inquiry_id: inquiry,
    type: 'TAGS_CHANGED',
    payload: {},
  })
  expect(after.audits).toContainEqual({
    tenant_id: a,
    actor_type: 'USER',
    actor_id: owner,
    action: 'inquiry.tags_changed',
    target_type: 'INQUIRY',
    target_id: inquiry,
    metadata: {},
  })
})

it('requires assignment and reply permission even with team visibility; excludes suspended, unassigned, spam, test and other tenants', async () => {
  const before = await snapshot()
  for (const [n, user, tenant] of [
    [103, owner, a],
    [110, sales, a],
    [111, sales, a],
    [112, viewer, a],
    [113, inactive, a],
    [114, sales, a],
    [115, sales, a],
    [116, sales, a],
    [103, sales, b],
    [116, owner, b],
    [999, sales, a],
  ] as const) {
    await expect(get(id(n), user, tenant)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(set(id(n), [], ['denied'], user, tenant)).rejects.toMatchObject({ code: 'forbidden' })
  }
  expect(await snapshot()).toStrictEqual(before)
})

it('keeps the second tenant independent and rechecks its status after onboarding', async () => {
  const second = id(116)
  expect(await set(second, [], ['independent'], sales, b)).toStrictEqual({ id: second, tags: ['independent'] })
  expect(await get(second, sales, b)).toStrictEqual({ id: second, tags: ['independent'] })
  expect(await get(id(103))).toStrictEqual({ id: id(103), tags: [] })
  await change(`UPDATE tenant SET status='SUSPENDED' WHERE id='${b}'`)
  try {
    const before = await snapshot()
    await expect(get(second, sales, b)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(set(second, ['independent'], [], sales, b)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await snapshot()).toStrictEqual(before)
  } finally {
    await change(`UPDATE tenant SET status='ONBOARDING' WHERE id='${b}'`)
  }
})

it('matches SQL limits: 20 elements, 800 Unicode code points including commas; no coercion of either array', async () => {
  const inquiry = id(104)
  const edge = ['📦'.repeat(762), ...Array<string>(19).fill('x')]
  expect([...edge.join(',')]).toHaveLength(800)
  const before = await snapshot()
  for (const bad of [null, undefined, 'word', [null], [1], [''], ['a\0b'], ['\ud800'], Array<string>(21).fill('x'), ['📦'.repeat(799), 'x']]) {
    await expect(set(inquiry, [], bad)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(set(inquiry, bad, [])).rejects.toMatchObject({ code: 'invalid_input' })
  }
  await expect(get('bad-id')).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(set('bad-id', [], [])).rejects.toMatchObject({ code: 'invalid_input' })
  expect(await snapshot()).toStrictEqual(before)
  expect(await set(inquiry, [], edge)).toStrictEqual({ id: inquiry, tags: edge })
  expect(await get(inquiry)).toStrictEqual({ id: inquiry, tags: edge })
  expect(await set(inquiry, edge, [])).toStrictEqual({ id: inquiry, tags: [] })
})

it('two edits based on the same snapshot yield one winner and one conflict (serialized PGlite, not native PG contention)', async () => {
  const inquiry = id(105)
  expect(await get(inquiry)).toStrictEqual({ id: inquiry, tags: [] })
  const before = await snapshot()
  const results = await Promise.allSettled([set(inquiry, [], ['one']), set(inquiry, [], ['two'])])
  expect(results.filter((r) => r.status === 'rejected')).toMatchObject([{ reason: { code: 'conflict' } }])
  const winner = results[0]?.status === 'fulfilled' ? 'one' : 'two'
  expect(await get(inquiry)).toStrictEqual({ id: inquiry, tags: [winner] })
  const after = await snapshot()
  expect(after.history).toHaveLength(before.history.length + 1)
  expect(after.audits).toHaveLength(before.audits.length + 1)
})

it('a controlled abort before commit rolls back the tags, timeline and audit together; retry commits once', async () => {
  const inquiry = id(106)
  expect(await get(inquiry)).toStrictEqual({ id: inquiry, tags: [] })
  const before = await snapshot()
  let staged: unknown
  const aborting: Db = {
    ...db,
    asTenant(ctx, fn) {
      return db.asTenant(ctx, async (tx) => {
        await fn(tx)
        staged = (
          await tx.query(
            `SELECT tags=ARRAY['pending'] AS changed,
        (SELECT count(*)::int FROM inquiry_event WHERE inquiry_id=$1 AND type='TAGS_CHANGED') AS history,
        (SELECT count(*)::int FROM audit_log WHERE target_id=$1 AND action='inquiry.tags_changed') AS audits
        FROM inquiry WHERE id=$1`,
            [inquiry],
          )
        ).rows
        throw new Error('Synthetic transaction cancelled before commit')
      })
    },
  }
  await expect(set(inquiry, [], ['pending'], sales, a, aborting)).rejects.toThrow()
  expect(staged).toStrictEqual([{ changed: true, history: 1, audits: 1 }])
  expect(await snapshot()).toStrictEqual(before)
  expect(await set(inquiry, [], ['pending'])).toStrictEqual({ id: inquiry, tags: ['pending'] })
  const after = await snapshot()
  expect(after.history).toHaveLength(before.history.length + 1)
  expect(after.audits).toHaveLength(before.audits.length + 1)
  expect(after.side).toStrictEqual(before.side)
})
