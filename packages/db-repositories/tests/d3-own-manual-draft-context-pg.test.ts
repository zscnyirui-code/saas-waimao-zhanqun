// D2-02/09, D3-01/04, A2-02/06: only the intersection of #864 and #861 for a selected pair.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { getOwnInquiryMessageInDb } from '@platform/db-repositories/own-inquiry-message'
import { saveOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft'
import { getOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft-read'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => 'd3042000-0000-4000-8000-' + String(n).padStart(12, '0')
const a = id(1),
  b = id(2),
  paused = id(3)
const sales = id(10),
  owner = id(11),
  viewer = id(12),
  inactive = id(13)
const main = id(100),
  other = id(101),
  moved = id(102),
  unassigned = id(103),
  trial = id(104),
  spam = id(105)
const limited = id(106),
  suspended = id(107),
  inB = id(108),
  frozen = id(109)
const original = '  合成詢盤 📦\nCo\u0302té bleu ?\n尺寸 15 × 30 cm  '
const literal = { language: 'zh-Hant-TW', subject: '  樣品 📦  ', body: '  請問您需要哪種樣品？\nThank you.  ' }
const plain = { language: 'en', subject: null, body: 'Other option' }
const emptySubject = { language: 'zh-CN', subject: '', body: 'Second shop' }
const key = (n: number) => 'context-fixture-key-' + n
let fixture: TestDb
let db: Db
let first: string,
  second: string,
  another: string,
  former: string,
  released: string,
  filtered: string,
  lost: string,
  blocked: string,
  elsewhere: string,
  unavailable: string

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
const change = (sql: string) => fixture.admin.execInTransaction('SET LOCAL ROLE app_platform; ' + sql)
async function context(inquiryId: string, draftId: string, userId = sales, tenantId = a, connection = db) {
  const entry = '@platform/db-repositories/own-manual-draft-context'
  const { getOwnManualDraftContextInDb } = await import(entry)
  const before = await snapshot()
  try {
    return await getOwnManualDraftContextInDb(connection, tenantId, userId, inquiryId, draftId)
  } finally {
    expect(await snapshot()).toStrictEqual(before)
  }
}
const save = async (n: number, inquiryId: string, fields: typeof plain | typeof literal = plain, user = sales, tenant = a) =>
  (await saveOwnManualDraftInDb(db, tenant, user, { inquiryId, ...fields, idempotencyKey: key(n) })).id

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'bridge', files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  const assignments = [
    [main, a, sales, original],
    [other, a, sales, 'Another inquiry'],
    [moved, a, sales, 'Transferred'],
    [unassigned, a, sales, 'Released'],
    [trial, a, sales, 'Test'],
    [spam, a, sales, 'Filtered'],
    [limited, a, viewer, 'Read only'],
    [suspended, a, inactive, 'Suspended'],
    [inB, b, sales, 'Shop B'],
    [frozen, paused, sales, 'Paused shop'],
  ] as const
  await change(`
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${a}','context-a','Synthetic A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${b}','context-b','Synthetic B','乙','CN','lighting','1.0','ONBOARDING',true),
      ('${paused}','context-c','Synthetic C','丙','CN','lighting','1.0','ACTIVE',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[sales, owner, viewer, inactive].map((u, n) => `('${u}','context${n}@example.test','Member ${n}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${sales}','SALES'),('${a}','${owner}','OWNER'),('${a}','${viewer}','SALES'),
      ('${a}','${inactive}','SALES'),('${b}','${sales}','SALES'),('${paused}','${sales}','SALES');
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,message,buyer_email,buyer_name,external_ref,is_test) VALUES
      ${assignments
        .map(
          ([q, t, u, message], n) =>
            `('${q}','${t}','${u}','WEB_FORM','${message}','contact-only@example.test','ContactOnly','SourceOnly-${n}',${q === trial})`,
        )
        .join(',')};
    UPDATE inquiry SET translations='{"en":{"message":"TranslationOnly","summary":"SummaryOnly"}}' WHERE id='${main}';`)
  first = await save(1, main, literal)
  second = await save(2, main)
  another = await save(3, other)
  former = await save(4, moved)
  released = await save(5, unassigned)
  filtered = await save(6, spam)
  lost = await save(7, limited, plain, viewer)
  blocked = await save(8, suspended, plain, inactive)
  elsewhere = await save(1, inB, emptySubject, sales, b)
  unavailable = await save(9, frozen, plain, sales, paused)
  // Historical fixture rows only: no approval, provider or live delivery.
  await change(`
    INSERT INTO reply_template(id,tenant_id,purpose,name,language,body) VALUES ('${id(400)}','${a}','OTHER','Sample','en','Sample');
    INSERT INTO reply_draft(id,tenant_id,inquiry_id,created_by,author_type,language,body,idempotency_key) VALUES
      ${[trial, ...Array<string>(7).fill(main)]
        .map((q, n) => `('${id(200 + n)}','${a}','${q}','${sales}','USER','en','Historical','${key(200 + n)}')`)
        .join(',')};
    UPDATE reply_draft SET status='SENT',sent_by='${sales}',sent_via='COPY' WHERE id='${id(201)}';
    UPDATE reply_draft SET status='DISCARDED' WHERE id='${id(202)}';
    UPDATE reply_draft SET tone='SHORT' WHERE id='${id(203)}';
    UPDATE reply_draft SET template_id='${id(400)}' WHERE id='${id(204)}';
    UPDATE reply_draft SET translation='样品',translation_locale='zh-CN' WHERE id='${id(205)}';
    UPDATE reply_draft SET pending_fields='[{"key":"sample","kind":"OTHER"}]' WHERE id='${id(206)}';
    UPDATE reply_draft SET attachments='[{"type":"ASSET","file_name":"sample.pdf"}]' WHERE id='${id(207)}';
    INSERT INTO reply_draft(id,tenant_id,inquiry_id,created_by,author_type,tone,language,body)
      VALUES ('${id(208)}','${a}','${main}','${sales}','AI','DETAILED','en','Historical');`)
  if (!fixture.breakConnections) throw Error('Expected the local protocol bridge')
  await fixture.breakConnections()
  db = createEntryDb(fixture.appDriver, 'admin')
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

it('control: #842 saves two drafts and #864 / #861 independently reopen the original question and both exact drafts after reconnect', async () => {
  expect(first).not.toBe(second)
  expect(await getOwnInquiryMessageInDb(db, a, sales, main)).toStrictEqual({ id: main, message: original })
  expect(await getOwnManualDraftInDb(db, a, sales, main, first)).toStrictEqual({ id: first, ...literal })
  expect(await getOwnManualDraftInDb(db, a, sales, main, second)).toStrictEqual({ id: second, ...plain })
  expect(await getOwnManualDraftInDb(db, a, sales, main, another)).toBeNull()
  expect(await getOwnInquiryMessageInDb(db, b, sales, inB)).toStrictEqual({ id: inB, message: 'Shop B' })
  expect(await getOwnManualDraftInDb(db, b, sales, inB, elsewhere)).toStrictEqual({ id: elsewhere, ...emptySubject })
  expect(await snapshot()).toMatchObject([{ messages: 0, events: 0, deliveries: 0 }])
})

it('control: the inquiry alone remains readable when #861 excludes a sent, discarded or enriched draft', async () => {
  expect(await getOwnInquiryMessageInDb(db, a, sales, main)).toStrictEqual({ id: main, message: original })
  for (let n = 201; n <= 208; n++) expect(await getOwnManualDraftInDb(db, a, sales, main, id(n))).toBeNull()
})

it('selects the specified pair in one read-only MEMBER statement, excluding extra contact, source, translation and key data', async () => {
  const scopes: TenantCtx[] = []
  const records: unknown[][] = []
  const observed: Db = {
    ...db,
    asTenant(ctx, fn) {
      scopes.push(ctx)
      return db.asTenant(ctx, (tx) =>
        fn({
          ...tx,
          async query<R>(sql: string, params?: readonly unknown[]) {
            const result = await tx.query<R>(sql, params)
            records.push(result.rows)
            return result
          },
        }),
      )
    },
  }
  expect(await context(main, first, sales, a, observed)).toStrictEqual({ inquiry: { id: main, message: original }, draft: { id: first, ...literal } })
  expect(scopes).toMatchObject([{ tenantId: a, userId: sales, actor: 'MEMBER', readOnly: true }])
  expect(records.map((rows) => rows.length)).toStrictEqual([1])
  expect(JSON.stringify(records)).not.toMatch(/contact-only|ContactOnly|SourceOnly|TranslationOnly|SummaryOnly|context-fixture-key/)
  expect(await context(main, second)).toStrictEqual({ inquiry: { id: main, message: original }, draft: { id: second, ...plain } })
})

it('requires the exact inquiry and draft in one selected shop even for a seller and creation key shared by both', async () => {
  expect(await context(inB, elsewhere, sales, b)).toStrictEqual({ inquiry: { id: inB, message: 'Shop B' }, draft: { id: elsewhere, ...emptySubject } })
  expect(await context(other, another)).toStrictEqual({ inquiry: { id: other, message: 'Another inquiry' }, draft: { id: another, ...plain } })
  for (const [q, d] of [
    [main, another],
    [other, first],
    [main, elsewhere],
    [inB, elsewhere],
    [id(900), first],
    [main, id(901)],
  ] as const)
    expect(await context(q, d)).toBeNull()
  expect(await context(inB, first, sales, b)).toBeNull()
})

it('returns no partial question when the selected draft is sent, discarded, toned, templated, translated, pending, attached or AI', async () => {
  for (let n = 201; n <= 208; n++) expect(await context(main, id(n))).toBeNull()
})

it('rechecks assignment after transfer; the new owner can read the message but cannot use the former author’s draft', async () => {
  expect(await context(moved, former)).toStrictEqual({ inquiry: { id: moved, message: 'Transferred' }, draft: { id: former, ...plain } })
  await change(`UPDATE inquiry SET assignee_id='${owner}' WHERE id='${moved}'`)
  expect(await getOwnInquiryMessageInDb(db, a, owner, moved)).toStrictEqual({ id: moved, message: 'Transferred' })
  expect(await context(moved, former)).toBeNull()
  expect(await context(moved, former, owner)).toBeNull()
  const own = await save(10, moved, literal, owner)
  expect(await context(moved, own, owner)).toStrictEqual({ inquiry: { id: moved, message: 'Transferred' }, draft: { id: own, ...literal } })
  expect(await context(moved, own)).toBeNull()
})

it('does not keep a partial draft for an unassigned, test or now-spam inquiry', async () => {
  expect(await context(unassigned, released)).not.toBeNull()
  expect(await context(spam, filtered)).not.toBeNull()
  await change(`UPDATE inquiry SET assignee_id=NULL WHERE id='${unassigned}'; UPDATE inquiry SET status='SPAM' WHERE id='${spam}';`)
  expect(await context(unassigned, released)).toBeNull()
  expect(await context(trial, id(200))).toBeNull()
  expect(await context(spam, filtered)).toBeNull()
})

it('rechecks current reply rights, active membership and tenant availability on previously valid pairs', async () => {
  const cases = [
    [limited, lost, viewer, a],
    [suspended, blocked, inactive, a],
    [frozen, unavailable, sales, paused],
  ] as const
  for (const [q, d, u, t] of cases) expect(await context(q, d, u, t)).not.toBeNull()
  await change(`UPDATE membership SET role='VIEWER' WHERE user_id='${viewer}';
    UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE user_id='${inactive}';
    UPDATE tenant SET status='SUSPENDED' WHERE id='${paused}';`)
  const rights = await db.asTenant({ tenantId: a, userId: viewer, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query(`SELECT app_member_can($1,'inquiry.view','read') AS view,app_member_can($1,'inquiry.reply','write') AS reply`, [a]),
  )
  expect(rights.rows).toStrictEqual([{ view: true, reply: false }])
  for (const [q, d, u, t] of cases) await expect(context(q, d, u, t)).rejects.toMatchObject({ code: 'forbidden' })
  await expect(context(inB, elsewhere, owner, b)).rejects.toMatchObject({ code: 'forbidden' })
})

it('validates all four identifiers before returning any content', async () => {
  for (const [q, d, u, t] of [
    ['bad', first, sales, a],
    [main, '', sales, a],
    [main, first, 'bad', a],
    [main, first, sales, 'bad'],
  ] as const)
    await expect(context(q, d, u, t)).rejects.toMatchObject({ code: 'invalid_input' })
})

it('stops returning a formerly matched pair when the selected draft becomes discarded, without substituting its sibling', async () => {
  const picked = await save(11, main, literal)
  expect(await context(main, picked)).toStrictEqual({ inquiry: { id: main, message: original }, draft: { id: picked, ...literal } })
  await change(`UPDATE reply_draft SET status='DISCARDED' WHERE id='${picked}'`)
  expect(await context(main, picked)).toBeNull()
  expect(await context(main, second)).toStrictEqual({ inquiry: { id: main, message: original }, draft: { id: second, ...plain } })
})
