// D2-01/02/09 → E1-01/04: two requests from one contact are two jobs, not one draft.
// Server actions and POST are called in process. No assumption that the UI wires them together.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST } from '../src/app/api/merchant/inquiries/[inquiryId]/quote-drafts/route'
import { readAssignedAction } from '../src/app/inquiries/assigned-action'
import { readMessageAction } from '../src/app/inquiries/message-action'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const outbound = vi.fn(() => {
  throw new Error('No network expected')
})
let db: TestDb
beforeAll(async () => {
  db = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getDb.mockImplementation(async () => createEntryDb(db.appDriver, 'admin'))
  vi.stubGlobal('fetch', outbound)
}, 120_000)
afterAll(async () => {
  vi.unstubAllGlobals()
  await db?.close()
})

const tenantId = randomUUID()
const contactId = randomUUID()
function assignment(message: string, currency: string, receivedAtIso: string) {
  return { userId: randomUUID(), inquiryId: randomUUID(), message, receivedAtIso, body: { currency, idempotencyKey: randomUUID() } }
}
type Assignment = ReturnType<typeof assignment>

// Only the initial assigned inboxes are seeded. Drafts and audits must come from the real route.
async function seed(jobs: Assignment[]) {
  await db.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only)
      VALUES ($1,$2,'Fixture Lighting','灯具样例','VN','lighting','1.0','ACTIVE',true)`,
      [tenantId, tenantId],
    )
    await tx.query("INSERT INTO contact(id,tenant_id,email) VALUES ($1,$2,'buyer@example.test')", [contactId, tenantId])
    for (const job of jobs) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Sales')", [job.userId, job.userId + '@example.test'])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'SALES')", [tenantId, job.userId])
      await tx.query(
        `INSERT INTO inquiry(id,tenant_id,assignee_id,contact_id,channel,message,buyer_email,received_at)
        VALUES ($1,$2,$3,$4,'WEB_FORM',$5,'buyer@example.test',$6)`,
        [job.inquiryId, tenantId, job.userId, contactId, job.message, job.receivedAtIso],
      )
    }
  })
}

async function openOwn(job: Assignment) {
  currentSession.mockResolvedValue({ tenantId, userId: job.userId })
  const page = await readAssignedAction()
  expect(page).toStrictEqual({
    kind: 'page',
    items: [{ id: job.inquiryId, channel: 'WEB_FORM', status: 'NEW', receivedAtIso: job.receivedAtIso }],
    nextCursor: null,
  })
  if (page.kind !== 'page' || !page.items[0]) throw new Error('Missing assigned inquiry')
  const { id } = page.items[0]
  expect(await readMessageAction(id)).toStrictEqual({ kind: 'ready', text: job.message })
  return id
}

async function startDraft(job: Assignment) {
  const inquiryId = await openOwn(job)
  const origin = 'https://merchant.example.test'
  const request = new Request(`${origin}/api/merchant/inquiries/${inquiryId}/quote-drafts`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(job.body),
  })
  const response = await POST(request, { params: Promise.resolve({ inquiryId }) })
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  const receipt: { id: string; status: string } = await response.json()
  expect(receipt).toStrictEqual({ id: expect.any(String), status: 'DRAFT' })
  return receipt.id
}

// A fresh observer checks both committed writes. Replaying a receipt alone would miss a duplicate.
function inspect() {
  const worker = createEntryDb(db.appDriver, 'worker')
  return worker.asTenant({ tenantId, actor: 'SYSTEM', readOnly: true }, async (tx) => {
    const inquiries = await tx.query(
      `SELECT id,assignee_id,contact_id,message,status,first_replied_at,xmin::text AS version
      FROM inquiry WHERE tenant_id=$1 ORDER BY received_at`,
      [tenantId],
    )
    const drafts = await tx.query(
      `SELECT id,created_by,inquiry_id,contact_id,currency,kind,status,total_minor::text AS total,
      number,approved_by,public_token_hash,sent_at,xmin::text AS version FROM quote WHERE tenant_id=$1 ORDER BY id`,
      [tenantId],
    )
    const audits = await tx.query(
      `SELECT actor_type,actor_id,action,target_type,target_id,xmin::text AS version
      FROM audit_log WHERE tenant_id=$1 ORDER BY target_id`,
      [tenantId],
    )
    const effects = await tx.query(
      `SELECT
      (SELECT count(*)::int FROM quote_line WHERE tenant_id=$1) AS lines,
      (SELECT count(*)::int FROM quote_version WHERE tenant_id=$1) AS versions,
      (SELECT count(*)::int FROM outbound_message WHERE tenant_id=$1) AS messages,
      (SELECT count(*)::int FROM event_outbox WHERE tenant_id=$1) AS events,
      (SELECT count(*)::int FROM payment_request WHERE tenant_id=$1) AS payments`,
      [tenantId],
    )
    return { inquiries: inquiries.rows, drafts: drafts.rows, audits: audits.rows, effects: effects.rows[0] }
  })
}

it('同一联系人两张分单：销售各从本人原文开内部草稿，逆序重试只取回各自原回执', async () => {
  const a = assignment('Desk lamp A, 120 sets.\nPlease quote in USD.', 'USD', '2026-12-01T08:00:00.000Z')
  const b = assignment('Pendant B, 24 sets.\nPlease quote in JPY.', 'JPY', '2026-12-02T09:00:00.000Z')
  expect(a.body.idempotencyKey).not.toBe(b.body.idempotencyKey)
  await seed([a, b])
  const initial = await inspect()
  expect(initial).toStrictEqual({
    inquiries: [a, b].map((job) => ({
      id: job.inquiryId,
      assignee_id: job.userId,
      contact_id: contactId,
      message: job.message,
      status: 'NEW',
      first_replied_at: null,
      version: expect.any(String),
    })),
    drafts: [],
    audits: [],
    effects: { lines: 0, versions: 0, messages: 0, events: 0, payments: 0 },
  })

  const first = await startDraft(a)
  const second = await startDraft(b)
  expect(first).not.toBe(second)
  const saved = await inspect()
  expect(saved.inquiries).toStrictEqual(initial.inquiries)
  expect(saved.effects).toStrictEqual(initial.effects)
  expect(saved.drafts).toHaveLength(2)
  expect(saved.audits).toHaveLength(2)
  for (const [job, id] of [
    [a, first],
    [b, second],
  ] as const) {
    expect(saved.drafts).toContainEqual({
      id,
      created_by: job.userId,
      inquiry_id: job.inquiryId,
      contact_id: contactId,
      currency: job.body.currency,
      kind: 'QUOTE',
      status: 'DRAFT',
      total: '0',
      number: null,
      approved_by: null,
      public_token_hash: null,
      sent_at: null,
      version: expect.any(String),
    })
    expect(saved.audits).toContainEqual({
      actor_type: 'USER',
      actor_id: job.userId,
      action: 'quote.created',
      target_type: 'quote',
      target_id: id,
      version: expect.any(String),
    })
  }

  expect(await startDraft(b)).toBe(second)
  expect(await startDraft(a)).toBe(first)
  expect(await inspect()).toStrictEqual(saved)
  expect(outbound).not.toHaveBeenCalled()
})
