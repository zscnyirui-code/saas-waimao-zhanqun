// D3-01 / D3-06 / A2-02 / A2-06. Synthetic 0540 snapshots, never an approval, send or deletion.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { saveOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft'
import { getOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft-read'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => 'd3060000-0000-4000-8000-' + String(n).padStart(12, '0')
const a = id(1),
  b = id(2),
  paused = id(3)
const sales = id(10),
  owner = id(11),
  demoted = id(12),
  inactive = id(13)
const main = id(100),
  other = id(101),
  moved = id(102),
  viewerQuestion = id(103),
  suspendedQuestion = id(104)
const inB = id(105),
  inPaused = id(106),
  testQuestion = id(107),
  spam = id(108),
  retry = id(109)
type Text = { language: string; subject: string | null; body: string }
const text = { language: 'zh-Hant-TW', subject: '  SyntheticSubject 📦  ', body: '  SyntheticDraft\n需要樣品嗎？  ' }
const plain = { language: 'en', subject: null, body: 'Sample request' }
const action = 'reply_draft.discard'
let fixture: TestDb
let db: Db

function request(draftId: string, inquiryId = main, fields: Text = text) {
  return { draftId, inquiryId, expectedLanguage: fields.language, expectedSubject: fields.subject, expectedBody: fields.body }
}
async function save(n: number, inquiryId = main, user = sales, tenant = a, fields: Text = text) {
  const data = { inquiryId, ...fields, idempotencyKey: id(1000 + n) }
  const receipt = await saveOwnManualDraftInDb(db, tenant, user, data)
  expect(receipt).toStrictEqual({ id: expect.any(String), status: 'DRAFT' })
  return { data, input: request(receipt.id, inquiryId, fields) }
}
type Input = ReturnType<typeof request>
const reopen = (input: Input, user = sales, tenant = a) =>
  getOwnManualDraftInDb(createEntryDb(fixture.appDriver, 'admin'), tenant, user, input.inquiryId, input.draftId)
async function discard(input: unknown, user = sales, tenant = a, conn = db) {
  const entry = '@platform/db-repositories/own-manual-draft-discard'
  const { discardOwnManualDraftInDb } = await import(entry)
  return discardOwnManualDraftInDb(conn, tenant, user, input)
}
const receipt = (input: Input) => ({ id: input.draftId, status: 'DISCARDED' })

async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const drafts = (
      await tx.query<{ id: string; revision: string; changed: string; data: Record<string, unknown> }>(
        `SELECT id,xmin::text AS revision,updated_at::text AS changed,to_jsonb(d)-'updated_at' AS data FROM reply_draft d ORDER BY id`,
      )
    ).rows
    const logs = (await tx.query('SELECT tenant_id,actor_type,actor_id,action,target_type,target_id,metadata FROM audit_log ORDER BY id')).rows
    const side = (
      await tx.query(`SELECT
      ARRAY(SELECT (i.xmin::text,to_jsonb(i))::text FROM inquiry i ORDER BY id) AS inquiries,
      ARRAY(SELECT to_jsonb(e)::text FROM inquiry_event e ORDER BY id) AS history,
      (SELECT count(first_replied_at)::int FROM inquiry) AS firsts,
      (SELECT count(*)::int FROM outbound_message) AS messages,
      (SELECT count(*)::int FROM event_outbox) AS events,
      (SELECT count(*)::int FROM event_delivery) AS deliveries`)
    ).rows
    return { drafts, logs, side }
  })
}
async function expectDiscard(before: Awaited<ReturnType<typeof snapshot>>, input: Input, actor = sales, tenant = a) {
  const after = await snapshot()
  const old = before.drafts.find((d) => d.id === input.draftId)
  expect(old?.data).toMatchObject({
    tenant_id: tenant,
    inquiry_id: input.inquiryId,
    created_by: actor,
    status: 'DRAFT',
    author_type: 'USER',
    language: input.expectedLanguage,
    subject: input.expectedSubject,
    body: input.expectedBody,
    sent_at: null,
    sent_via: null,
    sent_by: null,
    idempotency_key: expect.any(String),
  })
  expect(after.drafts).toStrictEqual(
    before.drafts.map((d) =>
      d.id !== input.draftId
        ? d
        : {
            ...d,
            revision: expect.any(String),
            changed: expect.any(String),
            data: { ...d.data, status: 'DISCARDED' },
          },
    ),
  )
  expect(after.drafts.find((d) => d.id === input.draftId)?.revision).not.toBe(old?.revision)
  expect(after.logs).toHaveLength(before.logs.length + 1)
  expect(after.logs).toEqual(
    expect.arrayContaining([
      ...before.logs,
      {
        tenant_id: tenant,
        actor_type: 'USER',
        actor_id: actor,
        action,
        target_type: 'REPLY_DRAFT',
        target_id: input.draftId,
        metadata: {},
      },
    ]),
  )
  expect(after.side).toStrictEqual(before.side)
  return after
}
const change = (sql: string) => fixture.admin.execInTransaction('SET LOCAL ROLE app_platform; ' + sql)
let former: Input, lost: Input, frozen: Input, unavailable: Input
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  const assignments = [
    [main, a, sales],
    [other, a, sales],
    [moved, a, sales],
    [viewerQuestion, a, demoted],
    [suspendedQuestion, a, inactive],
    [inB, b, sales],
    [inPaused, paused, sales],
    [testQuestion, a, sales],
    [spam, a, sales],
    [retry, a, sales],
  ] as const
  await change(`
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${a}','discard-a','Synthetic A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${b}','discard-b','Synthetic B','乙','CN','lighting','1.0','ONBOARDING',true),
      ('${paused}','discard-c','Synthetic C','丙','CN','lighting','1.0','ACTIVE',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[sales, owner, demoted, inactive].map((u, n) => `('${u}','draft-discard${n}@example.test','Member ${n}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${sales}','SALES'),('${a}','${owner}','OWNER'),('${a}','${demoted}','SALES'),
      ('${a}','${inactive}','SALES'),('${b}','${sales}','SALES'),('${paused}','${sales}','SALES');
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,message,buyer_email,is_test) VALUES
      ${assignments.map(([q, t, u]) => `('${q}','${t}','${u}','WEB_FORM','Sample','buyer@example.test',${q === testQuestion})`).join(',')};
    UPDATE inquiry SET status='SPAM' WHERE id='${spam}';
    UPDATE inquiry SET first_replied_at=now() WHERE id='${other}';`)
  former = (await save(1, moved)).input
  lost = (await save(2, viewerQuestion, demoted)).input
  frozen = (await save(3, suspendedQuestion, inactive)).input
  unavailable = (await save(4, inPaused, sales, paused)).input
  // Historical COPY and enriched drafts are fixture rows only, not calls to a delivery channel.
  await change(`
    UPDATE inquiry SET assignee_id='${owner}' WHERE id='${moved}';
    UPDATE membership SET role='VIEWER' WHERE user_id='${demoted}';
    UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE user_id='${inactive}';
    UPDATE tenant SET status='SUSPENDED' WHERE id='${paused}';
    INSERT INTO reply_template(id,tenant_id,purpose,name,language,body) VALUES ('${id(400)}','${a}','OTHER','Sample','en','Sample request');
    INSERT INTO reply_draft(id,tenant_id,inquiry_id,created_by,author_type,language,body,idempotency_key) VALUES
      ${[testQuestion, spam, ...Array<string>(6).fill(main)]
        .map((q, n) => `('${id(200 + n)}','${a}','${q}','${sales}','USER','en','Sample request','${id(500 + n)}')`)
        .join(',')};
    UPDATE reply_draft SET status='SENT',sent_via='COPY',sent_by='${sales}' WHERE id='${id(202)}';
    UPDATE reply_draft SET tone='SHORT' WHERE id='${id(203)}';
    UPDATE reply_draft SET template_id='${id(400)}' WHERE id='${id(204)}';
    UPDATE reply_draft SET translation='样品',translation_locale='zh-CN' WHERE id='${id(205)}';
    UPDATE reply_draft SET pending_fields='[{"key":"sample","kind":"OTHER"}]' WHERE id='${id(206)}';
    UPDATE reply_draft SET attachments='[{"type":"ASSET","file_name":"sample.pdf"}]' WHERE id='${id(207)}';
    INSERT INTO reply_draft(id,tenant_id,inquiry_id,created_by,author_type,tone,language,body)
      VALUES ('${id(208)}','${a}','${main}','${sales}','AI','DETAILED','en','Sample request');`)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

it('control: #842 saves and #861 reopens an ordinary draft; a demoted member can still view but cannot reply', async () => {
  const { input, data } = await save(10)
  expect(await reopen(input)).toStrictEqual({ id: input.draftId, ...text })
  expect(await saveOwnManualDraftInDb(db, a, sales, data)).toStrictEqual({ id: input.draftId, status: 'DRAFT' })
  const rights = await db.asTenant({ tenantId: a, userId: demoted, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query(`SELECT app_member_can($1,'inquiry.view','read') AS view,app_member_can($1,'inquiry.reply','write') AS reply`, [a]),
  )
  expect(rights.rows).toStrictEqual([{ view: true, reply: false }])
  expect((await snapshot()).side).toMatchObject([{ firsts: 1, messages: 0, events: 0, deliveries: 0 }])
})

it('discards exactly the selected draft in one MEMBER transaction, keeps its key, and never resurrects it', async () => {
  const { input, data } = await save(11)
  const sibling = (await save(12)).input
  expect(await reopen(input)).toStrictEqual({ id: input.draftId, ...text })
  const scopes: TenantCtx[] = []
  const observed: Db = {
    ...db,
    asTenant(ctx, fn) {
      scopes.push(ctx)
      return db.asTenant(ctx, fn)
    },
  }
  const before = await snapshot()
  expect(await discard(input, sales, a, observed)).toStrictEqual(receipt(input))
  expect(scopes).toMatchObject([{ tenantId: a, userId: sales, actor: 'MEMBER' }])
  const after = await expectDiscard(before, input)
  expect(await reopen(input)).toBeNull()
  expect(await reopen(sibling)).toStrictEqual({ id: sibling.draftId, ...text })
  await expect(saveOwnManualDraftInDb(db, a, sales, data)).rejects.toMatchObject({ code: 'conflict' })
  expect(await discard(input, sales, a, createEntryDb(fixture.appDriver, 'admin'))).toStrictEqual(receipt(input))
  expect(await snapshot()).toStrictEqual(after)
})

it('compares each field literally, including locale case and spaces, before transition and on retry', async () => {
  const { input } = await save(13, other)
  const stale = [{ expectedLanguage: 'zh-hant-tw' }, { expectedSubject: text.subject.trim() }, { expectedBody: text.body.trim() }]
  const rejectStale = async () => {
    const before = await snapshot()
    for (const patch of stale) {
      const error = await discard({ ...input, ...patch }).catch((e: unknown) => e)
      expect(error).toMatchObject({ code: 'conflict' })
      expect(JSON.stringify(error)).not.toMatch(/SyntheticSubject|SyntheticDraft/)
    }
    expect(await snapshot()).toStrictEqual(before)
  }
  await rejectStale()
  const before = await snapshot()
  expect(await discard(input)).toStrictEqual(receipt(input))
  await expectDiscard(before, input)
  await rejectStale()
})

it('null is not an empty subject; matching edits work in both active A and onboarding B with the same tenant-local key', async () => {
  const left = (await save(14, main, sales, a, plain)).input
  const right = (await save(14, inB, sales, b, { ...plain, subject: '' })).input
  const before = await snapshot()
  await expect(discard({ ...left, expectedSubject: '' })).rejects.toMatchObject({ code: 'conflict' })
  await expect(discard({ ...right, expectedSubject: null }, sales, b)).rejects.toMatchObject({ code: 'conflict' })
  expect(await snapshot()).toStrictEqual(before)
  expect(await discard(right, sales, b)).toStrictEqual(receipt(right))
  const next = await expectDiscard(before, right, sales, b)
  expect(await reopen(left)).toStrictEqual({ id: left.draftId, ...plain })
  expect(await discard(left)).toStrictEqual(receipt(left))
  await expectDiscard(next, left)
})

it('binds both IDs and the tenant, and refuses test and spam inquiries without changing any row', async () => {
  const first = (await save(15)).input
  const second = (await save(15, inB, sales, b)).input
  const before = await snapshot()
  for (const input of [
    { ...first, inquiryId: other },
    { ...first, draftId: id(999) },
    { ...first, draftId: second.draftId },
    second,
    request(id(200), testQuestion, plain),
    request(id(201), spam, plain),
  ])
    await expect(discard(input)).rejects.toMatchObject({ code: 'forbidden' })
  await expect(discard({ ...second, draftId: first.draftId }, sales, b)).rejects.toMatchObject({ code: 'forbidden' })
  expect(await snapshot()).toStrictEqual(before)
})

it('requires both current assignment and authorship even for an owner; a new assignee can discard only their own draft', async () => {
  const current = (await save(16, moved, owner)).input
  const before = await snapshot()
  for (const user of [owner, sales]) await expect(discard(former, user)).rejects.toMatchObject({ code: 'forbidden' })
  expect(await snapshot()).toStrictEqual(before)
  expect(await discard(current, owner)).toStrictEqual(receipt(current))
  await expectDiscard(before, current, owner)
})

it('rechecks the current tenant, membership and reply permission; even exact retries require current assignment', async () => {
  const { input } = await save(17, retry)
  const before = await snapshot()
  for (const [draft, user, tenant] of [
    [lost, demoted, a],
    [frozen, inactive, a],
    [unavailable, sales, paused],
    [input, owner, b],
  ] as const)
    await expect(discard(draft, user, tenant)).rejects.toMatchObject({ code: 'forbidden' })
  expect(await snapshot()).toStrictEqual(before)
  expect(await discard(input)).toStrictEqual(receipt(input))
  await change(`UPDATE inquiry SET assignee_id='${owner}' WHERE id='${retry}'`)
  const movedState = await snapshot()
  for (const user of [owner, sales]) await expect(discard(input, user)).rejects.toMatchObject({ code: 'forbidden' })
  expect(await snapshot()).toStrictEqual(movedState)
})

it('excludes historical sent, toned, templated, translated, pending, attached and AI rows with otherwise matching text', async () => {
  const before = await snapshot()
  for (const n of [202, 203, 204, 205, 206, 207, 208]) {
    const input = request(id(n), main, plain)
    expect(await reopen(input)).toBeNull()
    await expect(discard(input)).rejects.toMatchObject({ code: 'forbidden' })
  }
  expect(await snapshot()).toStrictEqual(before)
})

it('rejects incomplete snapshots and malformed IDs; accepts the full creation limits in Unicode code points', async () => {
  const { input } = await save(18, main, sales, a, { language: 'eng-Latn-GB', subject: '📦'.repeat(500), body: '𠮷'.repeat(20000) })
  const before = await snapshot()
  for (const patch of [
    { draftId: '' },
    { inquiryId: '' },
    { expectedLanguage: undefined },
    { expectedLanguage: 'english' },
    { expectedSubject: undefined },
    { expectedSubject: 's'.repeat(501) },
    { expectedBody: undefined },
    { expectedBody: 'b'.repeat(20001) },
  ])
    await expect(discard({ ...input, ...patch })).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(discard(input, '')).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(discard(input, sales, '')).rejects.toMatchObject({ code: 'invalid_input' })
  expect(await snapshot()).toStrictEqual(before)
  expect(await discard(input)).toStrictEqual(receipt(input))
  await expectDiscard(before, input)
})

it('coalesces two adapter calls into one change and one audit (PGlite serializes, not native contention)', async () => {
  const { input } = await save(19)
  const before = await snapshot()
  expect(await Promise.all([discard(input), discard(input)])).toStrictEqual([receipt(input), receipt(input)])
  await expectDiscard(before, input)
})

it('rolls back an unavailable audit write, keeping the draft readable until a clean retry', async () => {
  const { input } = await save(20)
  const before = await snapshot()
  await fixture.admin.exec(`ALTER TABLE audit_log ADD CONSTRAINT d3_discard_fixture CHECK (target_id <> '${input.draftId}' OR action <> '${action}')`)
  try {
    await expect(discard(input)).rejects.toMatchObject({ code: 'internal' })
    expect(await reopen(input)).toStrictEqual({ id: input.draftId, ...text })
    expect(await snapshot()).toStrictEqual(before)
  } finally {
    await fixture.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT d3_discard_fixture')
  }
  expect(await discard(input)).toStrictEqual(receipt(input))
  await expectDiscard(before, input)
})
