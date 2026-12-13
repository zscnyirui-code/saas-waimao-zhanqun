// D3-01 / A2-02 / A2-06: manual creation only. Synthetic full-schema PG semantics, no provider or approval.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d3010000-0000-4000-8000-${String(n).padStart(12, '0')}`
const a = id(1),
  b = id(2),
  sales = id(10),
  owner = id(11),
  viewer = id(12),
  inactive = id(13)
const body = '  SyntheticDraftOnly: 你好，\nWhich sample?  '
const subject = '  SyntheticSubjectOnly  '
const entry = '@platform/db-repositories/own-manual-draft'
type Input = { inquiryId: string; language: string; subject?: string | null; body: string; idempotencyKey: string }
const input = (n: number): Input => ({ inquiryId: id(100), language: 'zh-TW', subject, body, idempotencyKey: id(1000 + n) })
let fixture: TestDb
let db: Db

async function save(data: Input, user = sales, tenant = a, conn = db): Promise<{ id: string; status: 'DRAFT' }> {
  const { saveOwnManualDraftInDb } = await import(entry)
  return saveOwnManualDraftInDb(conn, tenant, user, data)
}
async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const drafts = (
      await tx.query(`SELECT id,xmin::text AS version,tenant_id,inquiry_id,created_by,author_type,status,language,subject,body,idempotency_key,
        template_id,tone,translation,translation_locale,attachments,pending_fields,sent_via,sent_by,sent_at FROM reply_draft ORDER BY id`)
    ).rows
    const side = (
      await tx.query(`SELECT
        (SELECT count(*)::int FROM outbound_message) AS messages,
        (SELECT count(*)::int FROM event_outbox) AS events,
        (SELECT count(*)::int FROM event_delivery) AS deliveries,
        (SELECT count(*)::int FROM inquiry_event WHERE type IN ('REPLY_SENT','RECEIPT_SENT')) AS sent,
        ARRAY(SELECT first_replied_at::text FROM inquiry ORDER BY id) AS firsts`)
    ).rows
    const logs = (
      await tx.query(`SELECT to_jsonb(a)::text AS item FROM audit_log a
        UNION ALL SELECT to_jsonb(e)::text FROM inquiry_event e ORDER BY item`)
    ).rows
    return { drafts, side, logs }
  })
}
const change = (sql: string) => fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform; ${sql}`)

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  await change(`
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${a}','manual-a','Synthetic A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${b}','manual-b','Synthetic B','乙','CN','lighting','1.0','ACTIVE',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[sales, owner, viewer, inactive].map((user, n) => `('${user}','draft${n}@example.test','Seller ${n}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${sales}','SALES'),('${a}','${owner}','OWNER'),('${a}','${viewer}','VIEWER'),
      ('${a}','${inactive}','SALES'),('${b}','${sales}','SALES');
    UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE user_id='${inactive}';
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,message,buyer_email,is_test) VALUES
      ${[sales, sales, owner, null, sales, sales, viewer, inactive, sales, sales]
        .map((user, n) => `('${id(100 + n)}','${n === 9 ? b : a}',${user ? `'${user}'` : 'NULL'},'WEB_FORM','Samples','buyer@example.test',${n === 4})`)
        .join(',')};
    UPDATE inquiry SET status='SPAM' WHERE id='${id(105)}';
    UPDATE inquiry SET first_replied_at=now() WHERE id='${id(101)}';`)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

it('control: the active viewer can read but not reply, and both empty and previous first replies exist', async () => {
  const checks = await db.asTenant({ tenantId: a, userId: viewer, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query(
      `SELECT app_member_can($1,'inquiry.view','read') AS can_read, app_member_can($1,'inquiry.reply','write') AS can_reply,
      count(*)::int AS total,count(first_replied_at)::int AS previous FROM inquiry WHERE tenant_id=$1`,
      [a],
    ),
  )
  expect(checks.rows).toStrictEqual([{ can_read: true, can_reply: false, total: 9, previous: 1 }])
  expect((await snapshot()).side).toMatchObject([{ messages: 0, events: 0, deliveries: 0, sent: 0 }])
})

it('saves literal text under one restricted MEMBER transaction; an independent read sees an unsent USER draft only', async () => {
  const scopes: TenantCtx[] = []
  const observed: Db = {
    ...db,
    asTenant(ctx, fn) {
      scopes.push(ctx)
      return db.asTenant(ctx, fn)
    },
  }
  const req = input(1)
  const before = await snapshot()
  const receipt = await save(req, sales, a, observed)
  expect(scopes).toMatchObject([{ tenantId: a, userId: sales, actor: 'MEMBER' }])
  expect(receipt).toStrictEqual({ id: expect.any(String), status: 'DRAFT' })
  const after = await snapshot()
  expect(after.drafts).toHaveLength(before.drafts.length + 1)
  expect(after.drafts).toContainEqual({
    id: receipt.id,
    version: expect.any(String),
    tenant_id: a,
    inquiry_id: req.inquiryId,
    created_by: sales,
    author_type: 'USER',
    status: 'DRAFT',
    language: req.language,
    subject,
    body,
    idempotency_key: req.idempotencyKey,
    template_id: null,
    tone: null,
    translation: null,
    translation_locale: null,
    attachments: [],
    pending_fields: [],
    sent_via: null,
    sent_by: null,
    sent_at: null,
  })
  expect(after.side).toStrictEqual(before.side)
  expect(JSON.stringify(after.logs)).not.toMatch(/SyntheticDraftOnly|SyntheticSubjectOnly/)
  expect(await save(req, sales, a, createEntryDb(fixture.appDriver, 'admin'))).toStrictEqual(receipt)
  expect(await snapshot()).toStrictEqual(after)
})

it('coalesces concurrent adapter calls without an update; the same key in a second tenant is independent', async () => {
  // PGlite serializes the requests. This is not proof of native multi-session contention.
  const req = { ...input(2), inquiryId: id(101), subject: undefined }
  const before = await snapshot()
  const [one, two] = await Promise.all([save(req), save({ ...req, subject: null })])
  expect(one).toStrictEqual(two)
  const other = await save({ ...req, inquiryId: id(109) }, sales, b)
  expect(other.id).not.toBe(one.id)
  const after = await snapshot()
  expect(after.drafts).toHaveLength(before.drafts.length + 2)
  for (const [tenant_id, receipt] of [
    [a, one],
    [b, other],
  ] as const)
    expect(after.drafts).toContainEqual(
      expect.objectContaining({ tenant_id, id: receipt.id, subject: null, idempotency_key: req.idempotencyKey, status: 'DRAFT' }),
    )
  expect(after.side).toStrictEqual(before.side)
})

it('requires the current assignee regardless of team visibility, tenant, or role; excludes test, spam, suspended and unassigned', async () => {
  const before = await snapshot()
  for (const [n, user, tenant] of [
    [100, owner, a],
    [102, sales, a],
    [103, sales, a],
    [104, sales, a],
    [105, sales, a],
    [106, viewer, a],
    [107, inactive, a],
    [109, sales, a],
    [100, sales, b],
    [109, owner, b],
    [999, sales, a],
  ] as const)
    await expect(save({ ...input(3), inquiryId: id(n) }, user, tenant)).rejects.toMatchObject({ code: 'forbidden' })
  expect(await snapshot()).toStrictEqual(before)
})

it('rejects a changed subject, body, language, or inquiry under the original key, with no upsert', async () => {
  const req = input(4)
  await save(req)
  const before = await snapshot()
  for (const patch of [{ subject: null }, { subject: subject.trim() }, { body: body.trim() }, { language: 'en' }, { inquiryId: id(101) }])
    await expect(save({ ...req, ...patch })).rejects.toMatchObject({ code: 'conflict' })
  expect(await snapshot()).toStrictEqual(before)
})

it('rechecks access after reassignment and never returns the former author’s draft to the new assignee', async () => {
  const req = { ...input(5), inquiryId: id(108) }
  const receipt = await save(req)
  await change(`UPDATE inquiry SET assignee_id='${owner}' WHERE id='${req.inquiryId}';`)
  const before = await snapshot()
  await expect(save(req)).rejects.toMatchObject({ code: 'forbidden' })
  const conflict = await save(req, owner).catch((err: unknown) => err)
  expect(conflict).toMatchObject({ code: 'conflict' })
  for (const secret of [sales, receipt.id, 'SyntheticDraftOnly', 'SyntheticSubjectOnly']) expect(JSON.stringify(conflict)).not.toContain(secret)
  expect(await snapshot()).toStrictEqual(before)
  expect((await save({ ...req, idempotencyKey: id(5000) }, owner)).id).not.toBe(receipt.id)
})

it('denies a formerly authorized retry when the author loses reply permission', async () => {
  const req = input(6)
  await save(req)
  await change(`UPDATE membership SET role='VIEWER' WHERE tenant_id='${a}' AND user_id='${sales}';`)
  try {
    const before = await snapshot()
    await expect(save(req)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await snapshot()).toStrictEqual(before)
  } finally {
    await change(`UPDATE membership SET role='SALES' WHERE tenant_id='${a}' AND user_id='${sales}';`)
  }
})

it('does not resurrect a finalized draft under the same key', async () => {
  const req = input(7)
  const receipt = await save(req)
  await change(`UPDATE reply_draft SET status='DISCARDED' WHERE id='${receipt.id}';`)
  const before = await snapshot()
  await expect(save(req)).rejects.toMatchObject({ code: 'conflict' })
  expect(await snapshot()).toStrictEqual(before)
})

it('checks SQL text limits as code points and rejects invalid input without creating partial drafts', async () => {
  const req = input(8)
  const before = await snapshot()
  for (const patch of [
    { inquiryId: '' },
    { subject: 'a'.repeat(501) },
    { body: '\n  ' },
    { body: 'x'.repeat(20001) },
    { language: 'english' },
    { idempotencyKey: 'short' },
  ])
    await expect(save({ ...req, ...patch })).rejects.toMatchObject({ code: 'invalid_input' })
  expect(await snapshot()).toStrictEqual(before)
  await expect(save({ ...req, subject: '📦'.repeat(500), body: '📦'.repeat(20000) })).resolves.toStrictEqual({ id: expect.any(String), status: 'DRAFT' })
})
