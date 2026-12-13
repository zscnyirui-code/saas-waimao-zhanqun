// D3-01/04, A2-02/06. A fresh member connection knows the inquiry ID, not a cached draft ID.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { saveOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft'
import { getOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft-read'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => 'd3041000-0000-4000-8000-' + String(n).padStart(12, '0')
const a = id(1),
  b = id(2),
  paused = id(3)
const sales = id(10),
  owner = id(11),
  demoted = id(12),
  suspended = id(13)
const inbox = id(100),
  tie = id(101),
  moved = id(102),
  released = id(103),
  empty = id(104),
  inB = id(105)
const viewerQuestion = id(106),
  inactiveQuestion = id(107),
  frozen = id(108),
  testQuestion = id(109),
  spam = id(110)
const onlyFinal = id(111),
  newOwner = id(112)
const enrichment = ['sent', 'discarded', 'tone', 'template', 'translation', 'pending', 'attachment', 'AI', 'colleague'] as const
const plain = { language: 'en', subject: null, body: 'First text' }
const literal = { language: 'zh-Hant-TW', subject: '  樣品 📦  ', body: '  請問您需要哪種樣品？\nThank you.  ' }
const secondShop = { language: 'zh-CN', subject: '', body: 'Second shop only' }
let fixture: TestDb
let db: Db
let first: string, second: string, elsewhere: string, former: string, reassigned: string
let baseline: Awaited<ReturnType<typeof snapshot>>

async function latest(inquiryId: string, userId = sales, tenantId = a, connection = db) {
  const entry = '@platform/db-repositories/own-manual-draft-read'
  const { getLatestOwnManualDraftInDb } = await import(entry)
  return getLatestOwnManualDraftInDb(connection, tenantId, userId, inquiryId)
}

const change = (sql: string) => fixture.admin.execInTransaction('SET LOCAL ROLE app_platform; ' + sql)
async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
      ARRAY(SELECT (d.xmin::text,to_jsonb(d))::text FROM reply_draft d ORDER BY id) AS drafts,
      ARRAY(SELECT (i.xmin::text,to_jsonb(i))::text FROM inquiry i ORDER BY id) AS inquiries,
      ARRAY(SELECT to_jsonb(l)::text FROM audit_log l ORDER BY id) AS logs,
      ARRAY(SELECT to_jsonb(e)::text FROM inquiry_event e ORDER BY id) AS history,
      (SELECT count(*)::int FROM outbound_message) AS messages,
      (SELECT count(*)::int FROM event_outbox) AS events,
      (SELECT count(*)::int FROM event_delivery) AS deliveries`)
    ).rows
  })
}

beforeAll(async () => {
  // An in-memory PostgreSQL protocol bridge over PGlite, not an external server.
  fixture = await createTestDb({ engine: 'bridge', files: loadMigrations() })
  const writer = createEntryDb(fixture.appDriver, 'admin')
  const assignments = [
    [inbox, a, sales],
    [tie, a, sales],
    [moved, a, sales],
    [released, a, sales],
    [empty, a, sales],
    [inB, b, sales],
    [viewerQuestion, a, demoted],
    [inactiveQuestion, a, suspended],
    [frozen, paused, sales],
    [testQuestion, a, sales],
    [spam, a, sales],
    [onlyFinal, a, sales],
    [newOwner, a, sales],
    ...enrichment.map((_, i) => [id(120 + i), a, sales] as const),
  ] as const
  await change(`
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${a}','resume-a','Synthetic A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${b}','resume-b','Synthetic B','乙','CN','lighting','1.0','ONBOARDING',true),
      ('${paused}','resume-c','Synthetic C','丙','CN','lighting','1.0','ACTIVE',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[sales, owner, demoted, suspended].map((u, n) => `('${u}','resume${n}@example.test','Member ${n}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${sales}','SALES'),('${a}','${owner}','OWNER'),('${a}','${demoted}','SALES'),
      ('${a}','${suspended}','SALES'),('${b}','${sales}','SALES'),('${paused}','${sales}','SALES');
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,message,buyer_email,is_test) VALUES
      ${assignments.map(([q, t, u]) => `('${q}','${t}','${u}','WEB_FORM','Samples','buyer@example.test',${q === testQuestion})`).join(',')};
    UPDATE inquiry SET status='SPAM' WHERE id='${spam}';`)
  const save = async (n: number, inquiryId: string, fields: typeof plain | typeof literal = plain, user = sales, tenant = a) =>
    (await saveOwnManualDraftInDb(writer, tenant, user, { inquiryId, ...fields, idempotencyKey: id(1000 + n) })).id
  first = await save(1, inbox)
  elsewhere = await save(1, inB, secondShop, sales, b)
  former = await save(2, moved)
  await save(3, released)
  await save(4, viewerQuestion, plain, demoted)
  await save(5, inactiveQuestion, plain, suspended)
  await save(6, frozen, plain, sales, paused)
  await save(7, newOwner)
  second = await save(8, inbox, literal)
  await change(`
    UPDATE inquiry SET assignee_id='${owner}' WHERE id IN ('${moved}','${newOwner}');
    UPDATE inquiry SET assignee_id=NULL WHERE id='${released}';
    UPDATE membership SET role='VIEWER' WHERE user_id='${demoted}';
    UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE user_id='${suspended}';
    UPDATE tenant SET status='SUSPENDED' WHERE id='${paused}';`)
  reassigned = await save(9, newOwner, literal, owner)

  // Historical and enriched rows are fixture data only. Never call a sending or approval workflow.
  await change(`
    INSERT INTO reply_template(id,tenant_id,purpose,name,language,body) VALUES ('${id(400)}','${a}','OTHER','Sample','en','Source');
    INSERT INTO reply_draft(id,tenant_id,inquiry_id,created_by,author_type,language,body,created_at,updated_at) VALUES
      ('${id(300)}','${a}','${tie}','${sales}','USER','en','Older','2026-01-01T00:00:00.123100Z','2026-02-01'),
      ('${id(303)}','${a}','${tie}','${sales}','USER','en','Tied larger id','2026-01-01T00:00:00.123101Z','2026-01-03'),
      ('${id(302)}','${a}','${tie}','${sales}','USER','en','Tied smaller id','2026-01-01T00:00:00.123101Z','2026-01-02');
    INSERT INTO reply_draft(id,tenant_id,inquiry_id,created_by,author_type,language,body,idempotency_key,created_at) VALUES
      ${[testQuestion, spam, onlyFinal].map((q, i) => `('${id(310 + i)}','${a}','${q}','${sales}','USER','en','Hidden','${id(500 + i)}','2026-01-01')`).join(',')};
    UPDATE reply_draft SET status='DISCARDED' WHERE id='${id(312)}';
    INSERT INTO reply_draft(id,tenant_id,inquiry_id,created_by,author_type,tone,language,body,idempotency_key,created_at) VALUES
      ${enrichment
        .flatMap((kind, i) => [
          `('${id(200 + i)}','${a}','${id(120 + i)}','${sales}','USER',NULL,'en','Earlier ${i}','${id(600 + i)}','2026-01-01')`,
          `('${id(220 + i)}','${a}','${id(120 + i)}','${kind === 'colleague' ? owner : sales}',${kind === 'AI' ? "'AI','DETAILED'" : "'USER',NULL"},'en','Newer ${i}','${id(700 + i)}','2026-01-02')`,
        ])
        .join(',')};
    UPDATE reply_draft SET status='SENT',sent_by='${sales}',sent_via='COPY' WHERE id='${id(220)}';
    UPDATE reply_draft SET status='DISCARDED' WHERE id='${id(221)}';
    UPDATE reply_draft SET tone='SHORT' WHERE id='${id(222)}';
    UPDATE reply_draft SET template_id='${id(400)}' WHERE id='${id(223)}';
    UPDATE reply_draft SET translation='樣品',translation_locale='zh-CN' WHERE id='${id(224)}';
    UPDATE reply_draft SET pending_fields='[{"key":"sample","kind":"OTHER"}]' WHERE id='${id(225)}';
    UPDATE reply_draft SET attachments='[{"type":"ASSET","file_name":"sample.pdf"}]' WHERE id='${id(226)}';`)
  if (!fixture.breakConnections) throw Error('Expected the local bridge')
  await fixture.breakConnections()
  db = createEntryDb(fixture.appDriver, 'admin')
  baseline = await snapshot()
}, 120_000)
afterEach(async () => {
  expect(await snapshot()).toStrictEqual(baseline)
})
afterAll(async () => {
  await fixture?.close()
})

it('control: #842 saved two distinct drafts; #861 still reopens either by both IDs after a bridge reconnect', async () => {
  expect(first).not.toBe(second)
  expect(await getOwnManualDraftInDb(db, a, sales, inbox, first)).toStrictEqual({ id: first, ...plain })
  expect(await getOwnManualDraftInDb(db, a, sales, inbox, second)).toStrictEqual({ id: second, ...literal })
  expect(await getOwnManualDraftInDb(db, a, sales, empty, second)).toBeNull()
  expect(await getOwnManualDraftInDb(db, a, sales, moved, former)).toBeNull()
  expect(baseline).toMatchObject([{ messages: 0, events: 0, deliveries: 0 }])
})

it('control: the older eligible rows are genuine and the newer enriched or historical rows are unavailable by exact ID', async () => {
  for (const i of enrichment.keys()) {
    expect(await getOwnManualDraftInDb(db, a, sales, id(120 + i), id(200 + i))).toStrictEqual({
      id: id(200 + i),
      language: 'en',
      subject: null,
      body: 'Earlier ' + i,
    })
    expect(await getOwnManualDraftInDb(db, a, sales, id(120 + i), id(220 + i))).toBeNull()
  }
  const rights = await db.asTenant({ tenantId: a, userId: demoted, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query(`SELECT app_member_can($1,'inquiry.view','read') AS view,app_member_can($1,'inquiry.reply','write') AS reply`, [a]),
  )
  expect(rights.rows).toStrictEqual([{ view: true, reply: false }])
})

it('resumes only the four literal fields in a single bounded read-only MEMBER snapshot; exact lookup stays independent', async () => {
  const scopes: TenantCtx[] = []
  const counts: number[] = []
  const observed: Db = {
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
  expect(await latest(inbox, sales, a, observed)).toStrictEqual({ id: second, ...literal })
  expect(scopes).toMatchObject([{ tenantId: a, userId: sales, actor: 'MEMBER', readOnly: true }])
  expect(counts).toStrictEqual([1])
  expect(await getOwnManualDraftInDb(db, a, sales, inbox, first)).toStrictEqual({ id: first, ...plain })
})

it('orders by raw creation microseconds, then UUID ascending, not updated_at or insertion order', async () => {
  expect(await latest(tie)).toStrictEqual({ id: id(302), language: 'en', subject: null, body: 'Tied smaller id' })
})

it.each(enrichment)('filters a newer %s row before choosing the latest eligible draft', async (kind) => {
  const i = enrichment.indexOf(kind)
  expect(await latest(id(120 + i))).toStrictEqual({ id: id(200 + i), language: 'en', subject: null, body: 'Earlier ' + i })
})

it('separates tenant and inquiry even when the same seller reuses a creation key in onboarding B', async () => {
  expect(await latest(inB, sales, b)).toStrictEqual({ id: elsewhere, ...secondShop })
  expect(await latest(inB)).toBeNull()
  expect(await latest(inbox, sales, b)).toBeNull()
  for (const key of [empty, id(999), testQuestion, spam, onlyFinal, released]) expect(await latest(key)).toBeNull()
})

it('requires both current assignment and authorship even with team visibility and owner access', async () => {
  expect(await latest(moved)).toBeNull()
  expect(await latest(moved, owner)).toBeNull()
  expect(await latest(inbox, owner)).toBeNull()
  expect(await latest(newOwner)).toBeNull()
  expect(await latest(newOwner, owner)).toStrictEqual({ id: reassigned, ...literal })
})

it('preserves forbidden for absent or suspended memberships, a demoted author and a suspended tenant', async () => {
  for (const [q, u, t] of [
    [viewerQuestion, demoted, a],
    [inactiveQuestion, suspended, a],
    [frozen, sales, paused],
    [inB, owner, b],
  ] as const)
    await expect(latest(q, u, t)).rejects.toMatchObject({ code: 'forbidden' })
})

it('validates each UUID with the same invalid_input contract as exact-pair lookup', async () => {
  for (const [q, u, t] of [
    ['', sales, a],
    [inbox, 'bad', a],
    [inbox, sales, 'bad'],
  ] as const)
    await expect(latest(q, u, t)).rejects.toMatchObject({ code: 'invalid_input' })
})
