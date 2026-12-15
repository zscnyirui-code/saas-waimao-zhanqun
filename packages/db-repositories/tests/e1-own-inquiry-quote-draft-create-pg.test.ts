// E1-01 / E1-04, D2-04 / D2-11. Internal drafts only; migration-backed synthetic data.
import { randomUUID } from 'node:crypto'
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { previewInquiryRetentionInDb } from '@platform/db-repositories/inquiry-retention-preview'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const entry = '@platform/db-repositories/own-inquiry-quote-draft'
type Input = { inquiryId: string; currency: string; idempotencyKey: string }
type Receipt = { id: string; status: 'DRAFT' }
let fixture: TestDb
const memberDb = () => createEntryDb(fixture.appDriver, 'admin')
const change = (sql: string) => fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform; ${sql}`)

beforeAll(async () => {
  fixture = await createTestDb({ files: loadMigrations() })
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

async function sample() {
  const a = randomUUID(),
    b = randomUUID(),
    rep = randomUUID(),
    owner = randomUUID(),
    contact = randomUUID()
  const inquiry = randomUUID(),
    sibling = randomUUID(),
    peer = randomUUID()
  await change(`
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${a}','${a}','Supplier A','甲','VN','lighting','1.0','ACTIVE',false),
      ('${b}','${b}','Supplier B','乙','VN','lighting','1.0','ACTIVE',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ('${rep}','${rep}@example.test','Sales'), ('${owner}','${owner}@example.test','Owner');
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${rep}','SALES'), ('${b}','${rep}','SALES'), ('${a}','${owner}','OWNER');
    INSERT INTO contact(id,tenant_id,email) VALUES ('${contact}','${a}','fixture-buyer@example.test');
    INSERT INTO inquiry(id,tenant_id,assignee_id,contact_id,channel,message,buyer_email) VALUES
      ('${inquiry}','${a}','${rep}','${contact}','WEB_FORM','Synthetic request','fixture-buyer@example.test'),
      ('${sibling}','${a}','${rep}','${contact}','WEB_FORM','Another request','fixture-buyer@example.test'),
      ('${peer}','${b}','${rep}',NULL,'WEB_FORM','Separate request','peer@example.test');`)
  const input: Input = { inquiryId: inquiry, currency: 'JPY', idempotencyKey: randomUUID() }
  const create = async (req = input, tenant = a, user = rep, conn = memberDb()): Promise<Receipt> => {
    const { createOwnInquiryQuoteDraftInDb } = await import(entry)
    return createOwnInquiryQuoteDraftInDb(conn, tenant, user, req)
  }
  const due = async (tenantId = a) => {
    const rows = await previewInquiryRetentionInDb(createEntryDb(fixture.appDriver, 'worker'), { tenantId, asOfDate: '2999-12-31' })
    return rows.map((row) => row.inquiryId).sort()
  }
  const state = () =>
    fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const scope = [a, b]
      const quotes = (
        await tx.query(
          `SELECT q.*, xmin::text AS row_version, total_minor::text AS total
      FROM quote q WHERE tenant_id IN ($1,$2) ORDER BY id`,
          scope,
        )
      ).rows
      const audits = (await tx.query('SELECT * FROM audit_log WHERE tenant_id IN ($1,$2) ORDER BY id', scope)).rows
      const side = (
        await tx.query(
          `SELECT
      (SELECT count(*)::int FROM quote_line WHERE tenant_id IN ($1,$2)) AS lines,
      (SELECT count(*)::int FROM quote_version WHERE tenant_id IN ($1,$2)) AS versions,
      (SELECT count(*)::int FROM outbound_message WHERE tenant_id IN ($1,$2)) AS messages,
      (SELECT count(*)::int FROM event_outbox WHERE tenant_id IN ($1,$2)) AS events,
      (SELECT count(*)::int FROM payment_request WHERE tenant_id IN ($1,$2)) AS requests,
      ARRAY(SELECT (i.id,i.status,i.assignee_id,i.contact_id,i.first_replied_at,i.pii_purge_after)::text
        FROM inquiry i WHERE tenant_id IN ($1,$2) ORDER BY i.id) AS source`,
          scope,
        )
      ).rows
      return { quotes, audits, side }
    })
  return { a, b, rep, owner, contact, inquiry, sibling, peer, input, create, due, state }
}

it('control: the member can create a quote but cannot send; two due inquiries share a single contact', async () => {
  const f = await sample()
  const actual = await memberDb().asTenant({ tenantId: f.a, userId: f.rep, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query(
      `SELECT app_member_can($1,'inquiry.view','read') AS view,app_member_can($1,'inquiry.reply','write') AS reply,
      app_member_can($1,'quote.create','write') AS can_create,app_member_can($1,'quote.send','write') AS can_send,
      count(*)::int AS own_inquiries FROM inquiry WHERE tenant_id=$1 AND assignee_id=$2 AND contact_id=$3`,
      [f.a, f.rep, f.contact],
    ),
  )
  expect(actual.rows).toStrictEqual([{ view: true, reply: true, can_create: true, can_send: false, own_inquiries: 2 }])
  expect(await f.due()).toStrictEqual([f.inquiry, f.sibling].sort())
  expect(await f.due(f.b)).toStrictEqual([f.peer])
  expect(await f.state()).toMatchObject({ quotes: [], audits: [], side: [{ lines: 0, versions: 0, messages: 0, events: 0, requests: 0 }] })
})

it('control: the existing member transaction can persist a linked draft and the retention preview excludes only that inquiry', async () => {
  const f = await sample()
  await memberDb().asTenant({ tenantId: f.a, userId: f.rep, actor: 'MEMBER' }, (tx) =>
    tx.query(
      `INSERT INTO quote(tenant_id,kind,created_by,currency,inquiry_id,contact_id)
      VALUES ($1,'QUOTE',$2,'JPY',$3,$4)`,
      [f.a, f.rep, f.inquiry, f.contact],
    ),
  )
  expect((await f.state()).quotes).toMatchObject([{ kind: 'QUOTE', status: 'DRAFT', number: null, public_token_hash: null, total: '0' }])
  expect(await f.due()).toStrictEqual([f.sibling])
  expect(await f.due(f.b)).toStrictEqual([f.peer])
})

it('returns only an internal receipt; a fresh transaction sees the assigned contact, no lines, no issuance and one attributable audit', async () => {
  const f = await sample()
  const before = await f.state()
  const scopes: TenantCtx[] = []
  const member = memberDb()
  const observed: Db = {
    ...member,
    asTenant(ctx, fn) {
      scopes.push(ctx)
      return member.asTenant(ctx, fn)
    },
  }
  const receipt = await f.create(f.input, f.a, f.rep, observed)
  expect(scopes).toMatchObject([{ tenantId: f.a, userId: f.rep, actor: 'MEMBER' }])
  expect(receipt).toStrictEqual({ id: expect.any(String), status: 'DRAFT' })
  const after = await f.state()
  expect(after.quotes).toMatchObject([
    {
      id: receipt.id,
      tenant_id: f.a,
      created_by: f.rep,
      inquiry_id: f.inquiry,
      contact_id: f.contact,
      currency: 'JPY',
      kind: 'QUOTE',
      status: 'DRAFT',
      revision: 1,
      revises_quote_id: null,
      number: null,
      number_year: null,
      number_seq: null,
      total: '0',
      payout_account_id: null,
      public_token_hash: null,
      approved_by: null,
      sent_at: null,
      accepted_at: null,
      first_viewed_at: null,
    },
  ])
  expect(after.audits).toMatchObject([{ tenant_id: f.a, actor_type: 'USER', actor_id: f.rep, target_id: receipt.id }])
  expect(JSON.stringify(after.audits)).not.toContain(f.input.idempotencyKey)
  expect(JSON.stringify(after.audits)).not.toContain('fixture-buyer@example.test')
  expect(after.side).toStrictEqual(before.side)
  expect(await f.due()).toStrictEqual([f.sibling])
  expect(await f.due(f.b)).toStrictEqual([f.peer])
})

it('coalesces identical operations across restricted entry instances without a second write; a new operation remains distinct', async () => {
  const f = await sample()
  // The memory drivers serialize these requests; this does not demonstrate native multiconnection contention.
  const [one, two] = await Promise.all([f.create(), f.create({ ...f.input })])
  expect(two).toStrictEqual(one)
  const saved = await f.state()
  expect(saved.quotes).toHaveLength(1)
  expect(saved.audits).toHaveLength(1)
  expect(await f.create()).toStrictEqual(one)
  expect(await f.state()).toStrictEqual(saved)
  const next = await f.create({ ...f.input, idempotencyKey: randomUUID() })
  expect(next.id).not.toBe(one.id)
  expect((await f.state()).quotes).toHaveLength(2)
})

it('never overwrites the stored currency on a mismatched replay, and the same explicit key is independent in another tenant', async () => {
  const f = await sample()
  const first = await f.create()
  const before = await f.state()
  await expect(f.create({ ...f.input, currency: 'EUR' })).rejects.toMatchObject({ code: 'conflict' })
  expect(await f.state()).toStrictEqual(before)
  const second = await f.create({ ...f.input, inquiryId: f.peer, currency: 'EUR' }, f.b)
  expect(second.id).not.toBe(first.id)
  expect((await f.state()).quotes).toContainEqual(
    expect.objectContaining({ id: second.id, tenant_id: f.b, inquiry_id: f.peer, created_by: f.rep, contact_id: null, currency: 'EUR' }),
  )
})

it('requires the current tenant assignment even for an owner, a dual-tenant member or an unassigned inquiry', async () => {
  const f = await sample()
  await change(`UPDATE inquiry SET assignee_id=NULL WHERE id='${f.sibling}'`)
  const before = await f.state()
  for (const [inquiryId, tenant, user] of [
    [f.inquiry, f.a, f.owner],
    [f.sibling, f.a, f.rep],
    [f.peer, f.a, f.rep],
    [f.inquiry, f.b, f.rep],
    [f.peer, f.b, f.owner],
    [randomUUID(), f.a, f.rep],
  ] as const) {
    await expect(f.create({ ...f.input, inquiryId }, tenant, user)).rejects.toMatchObject({ code: 'forbidden' })
  }
  expect(await f.state()).toStrictEqual(before)
})

it('does not create for test or spam inquiries', async () => {
  const f = await sample()
  const testId = randomUUID()
  await change(`UPDATE inquiry SET status='SPAM' WHERE id='${f.inquiry}';
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,message,buyer_email,is_test)
      VALUES ('${testId}','${f.a}','${f.rep}','WEB_FORM','Test request','fixture-buyer@example.test',true);`)
  const before = await f.state()
  for (const inquiryId of [f.inquiry, testId]) await expect(f.create({ ...f.input, inquiryId })).rejects.toMatchObject({ code: 'forbidden' })
  expect(await f.state()).toStrictEqual(before)
})

it('does not return an old receipt or create a new one for the previous assignee after reassignment', async () => {
  const f = await sample()
  await f.create()
  await change(`UPDATE inquiry SET assignee_id='${f.owner}' WHERE id='${f.inquiry}'`)
  const before = await f.state()
  await expect(f.create()).rejects.toMatchObject({ code: 'forbidden' })
  await expect(f.create({ ...f.input, idempotencyKey: randomUUID() })).rejects.toMatchObject({ code: 'forbidden' })
  expect(await f.state()).toStrictEqual(before)
})

it.each(['VIEWER', 'FINANCE', 'SUSPENDED'])('rechecks both current inquiry handling and quotation authority after a change to %s', async (role) => {
  const f = await sample()
  await f.create()
  const edit = role === 'SUSPENDED' ? "status='SUSPENDED', suspended_at=now()" : `role='${role}'`
  await change(`UPDATE membership SET ${edit} WHERE tenant_id='${f.a}' AND user_id='${f.rep}'`)
  const before = await f.state()
  await expect(f.create()).rejects.toMatchObject({ code: 'forbidden' })
  await expect(f.create({ ...f.input, idempotencyKey: randomUUID() })).rejects.toMatchObject({ code: 'forbidden' })
  expect(await f.state()).toStrictEqual(before)
})

it('rejects missing or malformed currencies and absent explicit operation keys without falling back to defaults', async () => {
  const f = await sample()
  const before = await f.state()
  for (const patch of [
    { currency: undefined },
    { currency: '' },
    { currency: ' usd ' },
    { currency: 'usd' },
    { currency: 'US' },
    { currency: 'US1' },
    { currency: 'USDX' },
    { idempotencyKey: '' },
    { idempotencyKey: undefined },
  ]) {
    await expect(f.create({ ...f.input, ...patch } as Input)).rejects.toMatchObject({ code: 'invalid_input' })
  }
  expect(await f.state()).toStrictEqual(before)
})

it('rolls back the actual draft, audit and retention effect together on a failure before commit; the same operation can then succeed', async () => {
  const f = await sample()
  const before = await f.state()
  const dueBefore = await f.due()
  const member = memberDb()
  let pending: unknown
  const interrupted: Db = {
    ...member,
    asTenant(ctx, fn) {
      return member.asTenant(ctx, async (tx) => {
        await fn(tx)
        pending = (
          await tx.query(
            `SELECT (SELECT count(*)::int FROM quote WHERE inquiry_id=$1) AS drafts,
          (SELECT count(*)::int FROM audit_log WHERE tenant_id=$2) AS audits`,
            [f.inquiry, f.a],
          )
        ).rows
        throw new Error('synthetic interruption before commit')
      })
    },
  }
  await expect(f.create(f.input, f.a, f.rep, interrupted)).rejects.toThrow()
  expect(pending).toStrictEqual([{ drafts: 1, audits: 1 }])
  expect(await f.state()).toStrictEqual(before)
  expect(await f.due()).toStrictEqual(dueBefore)
  await f.create()
  expect((await f.state()).quotes).toHaveLength(1)
  expect(await f.due()).toStrictEqual([f.sibling])
})
