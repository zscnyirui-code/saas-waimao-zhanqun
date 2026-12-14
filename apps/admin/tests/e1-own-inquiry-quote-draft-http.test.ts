// E1-OWN-INQUIRY-QUOTE-DRAFT-HTTP: an internal merchant operation, never a buyer-facing quote.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createOwnInquiryQuoteDraftInDb } from '@platform/db-repositories/own-inquiry-quote-draft'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

let t: TestDb
const memberDb = () => createEntryDb(t.appDriver, 'admin')
const seed = (sql: string) => t.admin.execInTransaction(`SET LOCAL ROLE app_platform; ${sql}`)
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations() })
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockImplementation(async () => memberDb())
})

// Resolve the new route at call time so the real database controls run before the entry exists.
const entry = '../src/app/api/merchant/inquiries/[inquiryId]/quote-drafts/route'
const base = 'https://merchant.example.test'
async function post(inquiryId: string, body: unknown, origin = base, contentType = 'application/json'): Promise<Response> {
  const { POST } = await import(entry)
  const request = new Request(`${base}/api/merchant/inquiries/${inquiryId}/quote-drafts`, {
    method: 'POST',
    headers: { origin, 'content-type': contentType },
    body: JSON.stringify(body),
  })
  return POST(request, { params: Promise.resolve({ inquiryId }) })
}
async function result(response: Response, status: number, expected: unknown) {
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toContain('private')
  expect(response.headers.get('cache-control')).toContain('no-store')
  const json = await response.json()
  expect(json).toStrictEqual(expected)
  return json
}

async function sample() {
  const tenant = randomUUID(),
    other = randomUUID(),
    user = randomUUID(),
    colleague = randomUUID()
  const inquiry = randomUUID(),
    peer = randomUUID(),
    contact = randomUUID()
  await seed(`
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${tenant}','${tenant}','A','甲','VN','lighting','1.0','ACTIVE',false),
      ('${other}','${other}','B','乙','VN','lighting','1.0','ACTIVE',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ('${user}','${user}@example.test','Rep'), ('${colleague}','${colleague}@example.test','Colleague');
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${tenant}','${user}','SALES'), ('${other}','${user}','SALES'), ('${tenant}','${colleague}','SALES');
    INSERT INTO contact(id,tenant_id,email) VALUES ('${contact}','${tenant}','sample@example.test');
    INSERT INTO inquiry(id,tenant_id,assignee_id,contact_id,channel,message,buyer_email) VALUES
      ('${inquiry}','${tenant}','${user}','${contact}','WEB_FORM','Request A','sample@example.test'),
      ('${peer}','${other}','${user}',NULL,'WEB_FORM','Request B','other@example.test');`)
  currentSession.mockResolvedValue({ tenantId: tenant, userId: user })
  const body = { currency: 'JPY', idempotencyKey: randomUUID() }
  const state = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const scope = [tenant, other]
      const quotes = (
        await tx.query(
          `SELECT id,tenant_id,created_by,inquiry_id,contact_id,currency,kind,status,
      total_minor::text AS total,number,public_token_hash,sent_at FROM quote WHERE tenant_id IN ($1,$2)`,
          scope,
        )
      ).rows
      const audits = (
        await tx.query('SELECT tenant_id,actor_type,actor_id,action,target_type,target_id,metadata FROM audit_log WHERE tenant_id IN ($1,$2)', scope)
      ).rows
      const side = (
        await tx.query(
          `SELECT
      (SELECT count(*)::int FROM quote_line WHERE tenant_id IN ($1,$2)) AS lines,
      (SELECT count(*)::int FROM outbound_message WHERE tenant_id IN ($1,$2)) AS messages,
      (SELECT count(*)::int FROM event_outbox WHERE tenant_id IN ($1,$2)) AS events`,
          scope,
        )
      ).rows[0]
      return { quotes, audits, side }
    })
  const expected = (id: string) => ({
    quotes: [
      {
        id,
        tenant_id: tenant,
        created_by: user,
        inquiry_id: inquiry,
        contact_id: contact,
        currency: 'JPY',
        kind: 'QUOTE',
        status: 'DRAFT',
        total: '0',
        number: null,
        public_token_hash: null,
        sent_at: null,
      },
    ],
    audits: [{ tenant_id: tenant, actor_type: 'USER', actor_id: user, action: 'quote.created', target_type: 'quote', target_id: id, metadata: {} }],
    side: { lines: 0, messages: 0, events: 0 },
  })
  return { tenant, other, user, colleague, inquiry, peer, contact, body, state, expected }
}
const empty = { quotes: [], audits: [], side: { lines: 0, messages: 0, events: 0 } }
const receipt = { id: expect.any(String), status: 'DRAFT' }

it('control: the same sales member holds one qualifying assignment in each isolated tenant', async () => {
  const f = await sample()
  for (const [tenantId, id] of [
    [f.tenant, f.inquiry],
    [f.other, f.peer],
  ] as const) {
    const visible = await memberDb().asTenant({ tenantId, userId: f.user, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query(`SELECT id,app_member_can($1,'quote.create','write') AS allowed FROM inquiry WHERE tenant_id=$1 AND assignee_id=$2`, [tenantId, f.user]),
    )
    expect(visible.rows).toStrictEqual([{ id, allowed: true }])
  }
  expect(await f.state()).toStrictEqual(empty)
})

it('control: the existing restricted repository persists the draft and one audit across retries', async () => {
  const f = await sample()
  const create = () => createOwnInquiryQuoteDraftInDb(memberDb(), f.tenant, f.user, { inquiryId: f.inquiry, ...f.body })
  const first = await create()
  expect(first).toStrictEqual(receipt)
  expect(await create()).toStrictEqual(first)
  expect(await f.state()).toStrictEqual(f.expected(first.id))
})

it('POST creates only a linked blank draft, returning the same private receipt on a later request', async () => {
  const f = await sample()
  const first = await result(await post(f.inquiry, f.body), 200, receipt)
  expect(await f.state()).toStrictEqual(f.expected(first.id))
  await result(await post(f.inquiry, { ...f.body }), 200, first)
  expect(await f.state()).toStrictEqual(f.expected(first.id))
})

it('keeps the original draft when the same operation is submitted with a different currency', async () => {
  const f = await sample()
  const first = await result(await post(f.inquiry, f.body), 200, receipt)
  await result(await post(f.inquiry, { ...f.body, currency: 'USD' }), 409, { code: 'conflict' })
  expect(await f.state()).toStrictEqual(f.expected(first.id))
})

it('rechecks assignment before both a retry and a fresh operation after handoff', async () => {
  const f = await sample()
  const first = await result(await post(f.inquiry, f.body), 200, receipt)
  await seed(`UPDATE inquiry SET assignee_id='${f.colleague}' WHERE id='${f.inquiry}'`)
  for (const idempotencyKey of [f.body.idempotencyKey, randomUUID()]) {
    await result(await post(f.inquiry, { ...f.body, idempotencyKey }), 403, { code: 'forbidden' })
  }
  expect(await f.state()).toStrictEqual(f.expected(first.id))
})

it('does not act in the other tenant even when its inquiry is assigned to the same user', async () => {
  const f = await sample()
  await result(await post(f.peer, f.body), 403, { code: 'forbidden' })
  expect(await f.state()).toStrictEqual(empty)
})

it('does not treat assignment as permission to create quotes after a role change', async () => {
  const f = await sample()
  await seed(`UPDATE membership SET role='VIEWER' WHERE tenant_id='${f.tenant}' AND user_id='${f.user}'`)
  await result(await post(f.inquiry, f.body), 403, { code: 'forbidden' })
  expect(await f.state()).toStrictEqual(empty)
})

it('requires both an authenticated session and the exact same origin before DB access', async () => {
  const f = await sample()
  currentSession.mockResolvedValueOnce(null)
  await result(await post(f.inquiry, f.body), 401, { code: 'unauthenticated' })
  await result(await post(f.inquiry, f.body, 'https://other.example.test'), 403, { code: 'forbidden' })
  expect(getDb).not.toHaveBeenCalled()
  expect(await f.state()).toStrictEqual(empty)
})

it('rejects identity fields and noncanonical input before DB access', async () => {
  const f = await sample()
  for (const extra of [
    { tenantId: f.tenant },
    { userId: f.user },
    { inquiryId: f.inquiry },
    { contactId: f.contact },
    { assigneeId: f.user },
    { createdBy: f.user },
    { currency: 'jpy' },
    { idempotencyKey: 'short' },
  ]) {
    await result(await post(f.inquiry, { ...f.body, ...extra }), 400, { code: 'invalid_input' })
  }
  await result(await post(f.inquiry, { currency: 'JPY' }), 400, { code: 'invalid_input' })
  await result(await post(f.inquiry, { idempotencyKey: f.body.idempotencyKey }), 400, { code: 'invalid_input' })
  await result(await post('invalid', f.body), 400, { code: 'invalid_input' })
  expect(getDb).not.toHaveBeenCalled()
  expect(await f.state()).toStrictEqual(empty)
})

it('accepts only bounded JSON requests', async () => {
  const f = await sample()
  await result(await post(f.inquiry, f.body, base, 'text/plain'), 415, { code: 'invalid_input' })
  await result(await post(f.inquiry, { ...f.body, idempotencyKey: 'x'.repeat(4096) }), 413, { code: 'invalid_input' })
  expect(getDb).not.toHaveBeenCalled()
  expect(await f.state()).toStrictEqual(empty)
})

it('returns only a service failure when database acquisition fails', async () => {
  const f = await sample()
  getDb.mockRejectedValueOnce(new Error('synthetic unavailable'))
  await result(await post(f.inquiry, f.body), 503, { code: 'external_unavailable' })
  expect(await f.state()).toStrictEqual(empty)
})
