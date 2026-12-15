// A7-MERCHANT-TICKET-CREATE-PG: independently verifies merchant ticket + opening message persistence in PostgreSQL.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '../src/app/api/support/tickets/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const endpoint = `${origin}/api/support/tickets`
const send = (value: unknown, headers: Record<string, string> = {}, url = endpoint) =>
  POST(new Request(url, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) }))

let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
})

interface FixtureOptions {
  role?: 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER'
  suspendedTenant?: boolean
  suspendedMember?: boolean
}

async function fixture({ role = 'OWNER', suspendedTenant = false, suspendedMember = false }: FixtureOptions = {}) {
  const tenantId = randomUUID()
  const userId = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Export Co','Export Co','CN','lighting','1.0',$3)",
      [tenantId, `ticket-${tenantId.slice(0, 12)}`, suspendedTenant ? 'SUSPENDED' : 'ACTIVE'],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Merchant User')", [userId, `${userId}@example.test`])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES($1,$2,$3,$4,CASE WHEN $4='SUSPENDED' THEN now() END)", [
      tenantId,
      userId,
      role,
      suspendedMember ? 'SUSPENDED' : 'ACTIVE',
    ])
  })

  const state = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const tickets = await tx.query<{
        id: string
        category: string
        priority: string
        status: string
        subject: string
        source: string
        opened_by: string | null
        external_ref: string | null
        first_responded_at: string | null
      }>(
        'SELECT id,category,priority,status,subject,source,opened_by,external_ref,first_responded_at::text AS first_responded_at FROM ticket WHERE tenant_id=$1 ORDER BY created_at,id',
        [tenantId],
      )
      const messages = await tx.query<{
        id: string
        ticket_id: string
        author_type: string
        author_id: string | null
        body: string
        attachments: unknown
        external_ref: string | null
      }>('SELECT id,ticket_id,author_type,author_id,body,attachments,external_ref FROM ticket_message WHERE tenant_id=$1 ORDER BY created_at,id', [tenantId])
      const audits = await tx.query<{
        actor_type: string
        actor_id: string | null
        action: string
        target_type: string
        target_id: string | null
        metadata: Record<string, unknown>
      }>('SELECT actor_type,actor_id,action,target_type,target_id,metadata FROM audit_log WHERE tenant_id=$1 ORDER BY created_at,id', [tenantId])
      return { tickets: tickets.rows, messages: messages.rows, audits: audits.rows }
    })

  return { session: { tenantId, userId }, state }
}

describe('A7-MERCHANT-TICKET-CREATE-PG POST /api/support/tickets', () => {
  it('creates one ADMIN OPEN ticket and one USER opening message in one transaction, returns only id and status, and omits subject/body from audit', async () => {
    const f = await fixture({ role: 'EDITOR' })
    currentSession.mockResolvedValue(f.session)

    const subject = 'Homepage banner spacing looks off'
    const body = 'On mobile viewports the hero CTA wraps onto two lines.'
    const res = await send({
      category: 'SITE',
      priority: 'HIGH',
      subject,
      body,
      idempotencyKey: 'site-spacing-001',
    })

    expect(res.status).toBe(201)
    expect(res.headers.get('cache-control')).toContain('no-store')
    const json = (await res.json()) as Record<string, unknown>
    expect(Object.keys(json).sort()).toEqual(['id', 'status'])
    expect(typeof json.id).toBe('string')
    expect(json.status).toBe('OPEN')

    const after = await f.state()
    expect(after.tickets).toHaveLength(1)
    expect(after.tickets[0]).toMatchObject({
      id: json.id,
      category: 'SITE',
      priority: 'HIGH',
      status: 'OPEN',
      subject,
      source: 'ADMIN',
      opened_by: f.session.userId,
      external_ref: null,
      first_responded_at: null,
    })
    expect(after.messages).toHaveLength(1)
    expect(after.messages[0]).toMatchObject({
      ticket_id: json.id,
      author_type: 'USER',
      author_id: f.session.userId,
      body,
      attachments: [],
      external_ref: null,
    })
    expect(after.audits).toHaveLength(1)
    expect(after.audits[0]).toMatchObject({
      actor_type: 'USER',
      actor_id: f.session.userId,
      action: 'support.ticket.create',
      target_type: 'ticket',
      target_id: json.id,
    })
    const serializedAudit = JSON.stringify(after.audits[0]?.metadata ?? {})
    expect(serializedAudit).not.toContain(subject)
    expect(serializedAudit).not.toContain(body)
    expect(serializedAudit).not.toContain('attachments')
  })

  it('replays idempotently across a new session, rejects conflicting payload without overwriting, and isolates another tenant using the same key', async () => {
    const tenantA = await fixture({ role: 'OWNER' })
    const tenantB = await fixture({ role: 'ADMIN' })
    const payload = {
      category: 'GENERAL',
      priority: 'NORMAL',
      subject: 'Need help verifying DNS records',
      body: 'Our TXT record has propagated for 2 hours.',
      idempotencyKey: 'shared-retry-key-42',
    }

    currentSession.mockResolvedValue({ ...tenantA.session })
    const first = await send(payload)
    expect(first.status).toBe(201)
    const firstBody = (await first.json()) as { id: string; status: string }
    const snapA = await tenantA.state()

    // Same member retries with a fresh session object and identical payload
    currentSession.mockResolvedValue({ tenantId: tenantA.session.tenantId, userId: tenantA.session.userId })
    const replay = await send(payload)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual(firstBody)
    expect(await tenantA.state()).toEqual(snapA)

    // Same key with conflicting content must return 409 without overwriting
    const conflict = await send({ ...payload, subject: 'Different subject on same key' })
    expect(conflict.status).toBe(409)
    expect(await conflict.json()).toEqual({ code: 'idempotency_conflict' })
    expect(await tenantA.state()).toEqual(snapA)

    // Second tenant using the exact same idempotencyKey gets its own isolated ticket
    currentSession.mockResolvedValue(tenantB.session)
    const secondTenantRes = await send(payload)
    expect(secondTenantRes.status).toBe(201)
    const secondBody = (await secondTenantRes.json()) as { id: string; status: string }
    expect(secondBody.id).not.toBe(firstBody.id)
    expect((await tenantB.state()).tickets).toHaveLength(1)
    expect((await tenantB.state()).tickets[0]?.external_ref).toBeNull()
    expect(await tenantA.state()).toEqual(snapA)
  })

  it('rolls back the ticket and audit if inserting the opening message fails, and allows clean retry afterward', async () => {
    const f = await fixture({ role: 'OWNER' })
    currentSession.mockResolvedValue(f.session)
    const payload = {
      category: 'GENERAL',
      priority: 'URGENT',
      subject: 'Checkout link inquiry',
      body: 'Please confirm how to verify our webhook endpoint.',
      idempotencyKey: 'rollback-check-001',
    }

    await t.admin.exec(`ALTER TABLE ticket_message ADD CONSTRAINT test_a7_msg_fail CHECK (tenant_id <> '${f.session.tenantId}'::uuid) NOT VALID`)
    try {
      const failed = await send(payload)
      expect(failed.status).toBe(503)
      expect(await failed.json()).toEqual({ code: 'external_unavailable' })
      expect(await f.state()).toEqual({ tickets: [], messages: [], audits: [] })
    } finally {
      await t.admin.exec('ALTER TABLE ticket_message DROP CONSTRAINT test_a7_msg_fail')
    }

    const retried = await send(payload)
    expect(retried.status).toBe(201)
    const after = await f.state()
    expect(after.tickets).toHaveLength(1)
    expect(after.messages).toHaveLength(1)
    expect(after.audits).toHaveLength(1)
  })

  it('rejects special categories, malformed payloads, unauthenticated, VIEWER, suspended, and cross-tenant callers without writing', async () => {
    currentSession.mockResolvedValue(null)
    expect((await send({ category: 'GENERAL', priority: 'NORMAL', subject: 'Hi', body: 'Help', idempotencyKey: 'k1' })).status).toBe(401)
    expect(getDb).not.toHaveBeenCalled()

    const source = await fixture({ role: 'OWNER' })
    for (const opts of [{ role: 'VIEWER' }, { role: 'ADMIN', suspendedMember: true }, { suspendedTenant: true }, {}] as const) {
      const f = await fixture(opts)
      const before = await f.state()
      currentSession.mockResolvedValue(Object.keys(opts).length ? f.session : { ...f.session, userId: source.session.userId })
      expect((await send({ category: 'GENERAL', priority: 'NORMAL', subject: 'Hi', body: 'Help', idempotencyKey: 'k-auth' })).status).toBe(403)
      expect(await f.state()).toEqual(before)
    }

    const valid = await fixture({ role: 'OWNER' })
    currentSession.mockResolvedValue(valid.session)
    const before = await valid.state()
    for (const invalid of [
      { category: 'BILLING_DISPUTE', priority: 'NORMAL', subject: 'Dispute', body: 'Charge', idempotencyKey: 'k2' },
      { category: 'ACCOUNT_RECOVERY', priority: 'NORMAL', subject: 'Recover', body: 'Lost', idempotencyKey: 'k3' },
      { category: 'DATA_SUBJECT_REQUEST', priority: 'NORMAL', subject: 'DSAR', body: 'Delete', idempotencyKey: 'k4' },
      { category: 'GENERAL', priority: 'NORMAL', subject: '   ', body: 'Help', idempotencyKey: 'k5' },
      { category: 'GENERAL', priority: 'NORMAL', subject: 'Hi', body: '   ', idempotencyKey: 'k6' },
      { category: 'GENERAL', priority: 'NORMAL', subject: 'Hi', body: 'Help', idempotencyKey: '' },
      { category: 'GENERAL', priority: 'NORMAL', subject: 'Hi', body: 'Help', idempotencyKey: 'k7', source: 'STAFF' },
      { category: 'GENERAL', priority: 'NORMAL', subject: 'Hi', body: 'Help', idempotencyKey: 'k8', tenantId: randomUUID() },
    ]) {
      expect((await send(invalid)).status).toBe(400)
    }
    expect(
      (await send({ category: 'GENERAL', priority: 'NORMAL', subject: 'Hi', body: 'Help', idempotencyKey: 'k9' }, { origin: 'https://evil.example.test' }))
        .status,
    ).toBe(403)
    expect(
      (await send({ category: 'GENERAL', priority: 'NORMAL', subject: 'Hi', body: 'Help', idempotencyKey: 'k10' }, { 'content-type': 'text/plain' })).status,
    ).toBe(415)
    expect(await valid.state()).toEqual(before)
  })
})
