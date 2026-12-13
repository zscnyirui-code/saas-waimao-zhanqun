// D3-01/04, A2-02/06: reopen a known, unsent manual reply in a synthetic member session.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { saveOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d3040000-0000-4000-8000-${String(n).padStart(12, '0')}`
const a = id(1),
  b = id(2),
  paused = id(3)
const sales = id(10),
  owner = id(11),
  viewer = id(12),
  suspended = id(13)
const inquiry = id(100),
  other = id(101),
  transferred = id(102)
const assignedToViewer = id(103),
  assignedToSuspended = id(104),
  inSecond = id(105),
  inPaused = id(106),
  testInquiry = id(107),
  spam = id(108)
const text = { language: 'zh-TW', subject: '  樣品 📦  ', body: '  請問您需要哪種樣品？\nThank you.  ' }
const plain = { language: 'en', subject: null, body: 'Which sample?' }
let fixture: TestDb
let db: Db
let first: string, second: string, inB: string, former: string, current: string, demoted: string, inactive: string, frozen: string
let baseline: Awaited<ReturnType<typeof snapshot>>

async function read(draftId: string, inquiryId = inquiry, userId = sales, tenantId = a, conn = db) {
  const entry = '@platform/db-repositories/own-manual-draft-read'
  const { getOwnManualDraftInDb } = await import(entry)
  return getOwnManualDraftInDb(conn, tenantId, userId, inquiryId, draftId)
}

async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
      ARRAY(SELECT (d.xmin::text, to_jsonb(d))::text FROM reply_draft d ORDER BY id) AS drafts,
      ARRAY(SELECT (i.xmin::text, to_jsonb(i))::text FROM inquiry i ORDER BY id) AS inquiries,
      ARRAY(SELECT to_jsonb(l)::text FROM audit_log l ORDER BY id) AS logs,
      ARRAY(SELECT to_jsonb(e)::text FROM inquiry_event e ORDER BY id) AS history,
      (SELECT count(*)::int FROM outbound_message) AS messages,
      (SELECT count(*)::int FROM event_outbox) AS events,
      (SELECT count(*)::int FROM event_delivery) AS deliveries`)
    ).rows
  })
}

const change = (sql: string) => fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform; ${sql}`)

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  const writer = createEntryDb(fixture.appDriver, 'admin')
  const assignments = [
    [inquiry, a, sales],
    [other, a, sales],
    [transferred, a, sales],
    [assignedToViewer, a, viewer],
    [assignedToSuspended, a, suspended],
    [inSecond, b, sales],
    [inPaused, paused, sales],
    [testInquiry, a, sales],
    [spam, a, sales],
  ] as const
  await change(`
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${a}','read-a','Synthetic A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${b}','read-b','Synthetic B','乙','CN','lighting','1.0','ONBOARDING',true),
      ('${paused}','read-c','Synthetic C','丙','CN','lighting','1.0','ACTIVE',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[sales, owner, viewer, suspended].map((user, n) => `('${user}','reader${n}@example.test','Reader ${n}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${sales}','SALES'),('${a}','${owner}','OWNER'),('${a}','${viewer}','SALES'),('${a}','${suspended}','SALES'),
      ('${b}','${sales}','SALES'),('${paused}','${sales}','SALES');
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,message,buyer_email,is_test) VALUES
      ${assignments
        .map(([question, tenant, user]) => `('${question}','${tenant}','${user}','WEB_FORM','Samples','buyer@example.test',${question === testInquiry})`)
        .join(',')};
    UPDATE inquiry SET status='SPAM' WHERE id='${spam}';`)

  const save = async (n: number, inquiryId: string, user = sales, tenant = a, content: typeof text | typeof plain = text) =>
    (await saveOwnManualDraftInDb(writer, tenant, user, { inquiryId, ...content, idempotencyKey: id(n) })).id
  first = await save(301, inquiry)
  second = await save(302, inquiry, sales, a, plain)
  inB = await save(301, inSecond, sales, b, plain)
  former = await save(303, transferred)
  demoted = await save(304, assignedToViewer, viewer)
  inactive = await save(305, assignedToSuspended, suspended)
  frozen = await save(306, inPaused, sales, paused)
  await change(`
    UPDATE inquiry SET assignee_id='${owner}' WHERE id='${transferred}';
    UPDATE membership SET role='VIEWER' WHERE user_id='${viewer}';
    UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE user_id='${suspended}';
    UPDATE tenant SET status='SUSPENDED' WHERE id='${paused}';`)
  current = await save(307, transferred, owner, a, plain)

  // Historical and enriched synthetic rows are fixtures only: no approval, workflow or provider call.
  await change(`
    INSERT INTO reply_template(id,tenant_id,purpose,name,language,body) VALUES ('${id(400)}','${a}','OTHER','Sample','en','Sample');
    INSERT INTO reply_draft(id,tenant_id,inquiry_id,created_by,author_type,language,body,idempotency_key) VALUES
      ${[testInquiry, spam, ...Array<string>(7).fill(inquiry)]
        .map((question, i) => `('${id(200 + i)}','${a}','${question}','${sales}','USER','en','Sample','${id(500 + i)}')`)
        .join(',')};
    UPDATE reply_draft SET status='DISCARDED' WHERE id='${id(202)}';
    UPDATE reply_draft SET status='SENT',sent_by='${sales}',sent_via='COPY' WHERE id='${id(203)}';
    UPDATE reply_draft SET tone='SHORT' WHERE id='${id(204)}';
    UPDATE reply_draft SET template_id='${id(400)}' WHERE id='${id(205)}';
    UPDATE reply_draft SET translation='樣品',translation_locale='zh-CN' WHERE id='${id(206)}';
    UPDATE reply_draft SET pending_fields='[{"key":"sample","kind":"OTHER"}]' WHERE id='${id(207)}';
    UPDATE reply_draft SET attachments='[{"type":"ASSET","file_name":"sample.pdf"}]' WHERE id='${id(208)}';
    INSERT INTO reply_draft(id,tenant_id,inquiry_id,created_by,author_type,tone,language,body)
      VALUES ('${id(209)}','${a}','${inquiry}','${sales}','AI','DETAILED','en','Sample');`)
  db = createEntryDb(fixture.appDriver, 'admin')
  baseline = await snapshot()
}, 120_000)

afterEach(async () => {
  expect(await snapshot()).toStrictEqual(baseline)
})
afterAll(async () => {
  await fixture?.close()
})

it('control: distinct saved drafts, no outbound work and a demoted author who can still view but not reply', async () => {
  expect(new Set([first, second, inB, former, current, demoted, inactive, frozen]).size).toBe(8)
  expect(baseline).toMatchObject([{ messages: 0, events: 0, deliveries: 0 }])
  const rights = await db.asTenant({ tenantId: a, userId: viewer, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query(`SELECT app_member_can($1,'inquiry.view','read') AS view, app_member_can($1,'inquiry.reply','write') AS reply`, [a]),
  )
  expect(rights.rows).toStrictEqual([{ view: true, reply: false }])
})

it('reopens the specific saved draft with literal text and only four fields in a read-only member transaction', async () => {
  const scopes: TenantCtx[] = []
  const observed: Db = {
    ...db,
    asTenant(ctx, fn) {
      scopes.push(ctx)
      return db.asTenant(ctx, fn)
    },
  }
  expect(await read(first, inquiry, sales, a, observed)).toStrictEqual({ id: first, ...text })
  expect(scopes).toMatchObject([{ tenantId: a, userId: sales, actor: 'MEMBER', readOnly: true }])
  expect(await read(second)).toStrictEqual({ id: second, ...plain })
  expect(await read(inB, inSecond, sales, b)).toStrictEqual({ id: inB, ...plain })
})

it('binds both identifiers to the selected tenant and excludes test and spam inquiries', async () => {
  expect(await read(first, other)).toBeNull()
  expect(await read(first, inSecond, sales, b)).toBeNull()
  expect(await read(first, inquiry, sales, b)).toBeNull()
  expect(await read(inB)).toBeNull()
  expect(await read(id(999))).toBeNull()
  expect(await read(id(200), testInquiry)).toBeNull()
  expect(await read(id(201), spam)).toBeNull()
})

it('requires both current assignment and authorship even with team visibility or an owner role', async () => {
  expect(await read(former, transferred)).toBeNull()
  expect(await read(former, transferred, owner)).toBeNull()
  expect(await read(current, transferred, owner)).toStrictEqual({ id: current, ...plain })
  expect(await read(first, inquiry, owner)).toBeNull()
})

it('rechecks current reply permission, active membership and tenant status after saving', async () => {
  for (const [draft, question, user, tenant] of [
    [demoted, assignedToViewer, viewer, a],
    [inactive, assignedToSuspended, suspended, a],
    [frozen, inPaused, sales, paused],
    [inB, inSecond, owner, b],
  ] as const)
    await expect(read(draft, question, user, tenant)).rejects.toMatchObject({ code: 'forbidden' })
})

it('excludes discarded, sent, toned, templated, translated, pending, attached and AI drafts', async () => {
  for (const n of [202, 203, 204, 205, 206, 207, 208, 209]) expect(await read(id(n))).toBeNull()
})

it('rejects invalid UUIDs for each input', async () => {
  for (const [draft, question, user, tenant] of [
    ['bad', inquiry, sales, a],
    [first, 'bad', sales, a],
    [first, inquiry, 'bad', a],
    [first, inquiry, sales, 'bad'],
  ] as const)
    await expect(read(draft, question, user, tenant)).rejects.toMatchObject({ code: 'invalid_input' })
})
