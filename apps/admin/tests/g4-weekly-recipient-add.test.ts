// G4-04: adding an additional recipient changes local configuration only. Exercise the real schema and tenant roles.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '../src/app/api/reports/weekly/recipients/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const origin = 'https://merchant.example.test'
const url = `${origin}/api/reports/weekly/recipients`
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

async function fixture() {
  const tenantId = randomUUID(),
    owner = randomUUID(),
    admin = randomUUID(),
    viewer = randomUUID(),
    suspended = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES($1,$2,'Merchant','商户','VN','lighting','1.0')",
      [tenantId, 'g4-' + tenantId.slice(0, 12)],
    )
    for (const [userId, role, inactive] of [
      [owner, 'OWNER', false],
      [admin, 'ADMIN', false],
      [viewer, 'VIEWER', false],
      [suspended, 'ADMIN', true],
    ] as const) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Member')", [userId, userId + '@example.test'])
      await tx.query(
        `INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES($1,$2,$3,CASE WHEN $4::boolean THEN 'SUSPENDED' ELSE 'ACTIVE' END,CASE WHEN $4 THEN now() END)`,
        [tenantId, userId, role, inactive],
      )
    }
  })
  const signIn = (userId: string = owner) => currentSession.mockResolvedValue({ tenantId, userId })
  const state = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const rows = (
        await tx.query<{ id: string; user_id: string; added_by: string; created_at: Date }>(
          'SELECT id,user_id,added_by,created_at FROM weekly_report_recipient WHERE tenant_id=$1 ORDER BY id',
          [tenantId],
        )
      ).rows
      const audits = (
        await tx.query('SELECT action, actor_id, actor_type,target_id FROM audit_log WHERE tenant_id=$1 AND action=$2 ORDER BY id', [
          tenantId,
          'weekly_report_recipient.add',
        ])
      ).rows
      const effects = (
        await tx.query(
          `SELECT (SELECT count(*) FROM weekly_report WHERE tenant_id=$1)::int AS reports,
      (SELECT count(*) FROM workflow_run WHERE tenant_id=$1)::int AS workflows,
      (SELECT count(*) FROM notification WHERE tenant_id=$1)::int AS notifications,
      (SELECT count(*) FROM notification_delivery WHERE tenant_id=$1)::int AS deliveries`,
          [tenantId],
        )
      ).rows
      return { rows, audits, effects }
    })
  return { tenantId, owner, admin, viewer, suspended, signIn, state }
}
const send = (raw: string, headers: HeadersInit = { origin, 'content-type': 'application/json' }, query = '') =>
  POST(new Request(url + query, { method: 'POST', headers, body: raw }))
const add = (userId: string) => send(JSON.stringify({ userId }))
const empty = { rows: [], audits: [], effects: [{ reports: 0, workflows: 0, notifications: 0, deliveries: 0 }] }

describe('G4-04 POST /api/reports/weekly/recipients', () => {
  it('adds exactly the requested member, under the session actor; even a replay by a second authorized actor preserves the first row and audit', async () => {
    const a = await fixture(),
      b = await fixture()
    // The same user is also eligible in B: the tenant must come from the session, not the target user.
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'SALES')", [b.tenantId, a.viewer])
    })
    a.signIn(a.admin)
    const r = await add(a.viewer)
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('private, no-store')
    expect(await r.json()).toEqual({ changed: true })
    const first = await a.state()
    expect(first.rows).toEqual([{ id: expect.any(String), user_id: a.viewer, added_by: a.admin, created_at: expect.any(Date) }])
    expect(first.audits).toEqual([{ action: 'weekly_report_recipient.add', actor_type: 'USER', actor_id: a.admin, target_id: first.rows[0]?.id }])
    expect(first.effects).toEqual(empty.effects)
    a.signIn()
    const replay = await add(a.viewer)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual({ changed: false })
    expect(await a.state()).toEqual(first)
    expect(await b.state()).toEqual(empty)
  })

  it('keeps the owner implicit, without writing an explicit recipient or emitting a second report', async () => {
    const a = await fixture()
    a.signIn(a.admin)
    const r = await add(a.owner)
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ changed: false })
    expect(await a.state()).toEqual(empty)
  })

  it('gives identical not-found responses for unknown, suspended and foreign-only target member', async () => {
    const a = await fixture(),
      b = await fixture()
    a.signIn()
    for (const userId of [randomUUID(), a.suspended, b.viewer]) {
      const r = await add(userId)
      expect(r.status).toBe(404)
      expect(await r.json()).toEqual({ code: 'not_found' })
    }
    expect(await a.state()).toEqual(empty)
    expect(await b.state()).toEqual(empty)
  })

  it('requires an active member-manager of the session tenant and a writable tenant', async () => {
    const a = await fixture(),
      b = await fixture()
    for (const actor of [a.viewer, a.suspended, b.owner]) {
      a.signIn(actor)
      expect((await add(a.admin)).status).toBe(403)
    }
    a.signIn()
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE tenant SET status='SUSPENDED' WHERE id=$1", [a.tenantId])
    })
    expect((await add(a.viewer)).status).toBe(403)
    expect(await a.state()).toEqual(empty)
  })

  it('rejects unauthenticated, cross-origin, untyped and malformed or over-posted requests before opening a database connection', async () => {
    const a = await fixture(),
      body = JSON.stringify({ userId: a.viewer })
    currentSession.mockResolvedValue(null)
    expect((await send(body)).status).toBe(401)
    a.signIn()
    expect((await send(body, { 'content-type': 'application/json' })).status).toBe(403)
    expect((await send(body, { origin: 'https://other.example.test', 'content-type': 'application/json' })).status).toBe(403)
    expect((await send(body, { origin, 'content-type': 'text/plain' })).status).toBe(415)
    expect((await send(body, undefined, '?tenantId=' + a.tenantId)).status).toBe(400)
    for (const bad of [
      '{',
      '{}',
      '[]',
      '{"userId":"invalid"}',
      JSON.stringify({ userId: a.viewer, tenantId: a.tenantId }),
      JSON.stringify({ userId: a.viewer, addedBy: a.admin }),
    ]) {
      expect((await send(bad)).status).toBe(400)
    }
    expect((await send(' '.repeat(131072) + body)).status).toBe(413)
    expect(getDb).not.toHaveBeenCalled()
    expect(await a.state()).toEqual(empty)
  })

  it('two simultaneous requests create one recipient and one audit', async () => {
    const a = await fixture()
    a.signIn()
    const rs = await Promise.all([add(a.viewer), add(a.viewer)])
    expect(rs.map((r) => r.status)).toEqual([200, 200])
    expect((await Promise.all(rs.map((r) => r.json()))).map((x) => x.changed).sort()).toEqual([false, true])
    const state = await a.state()
    expect(state.rows).toHaveLength(1)
    expect(state.audits).toHaveLength(1)
  })

  it('does not persist an unaudited recipient if the audit cannot be recorded', async () => {
    const a = await fixture()
    a.signIn()
    await t.admin.exec(
      `ALTER TABLE audit_log ADD CONSTRAINT test_g4_recipient_add_audit CHECK (tenant_id <> '${a.tenantId}'::uuid OR action <> 'weekly_report_recipient.add') NOT VALID`,
    )
    try {
      const r = await add(a.viewer)
      expect(r.status).toBe(503)
      expect(await r.json()).toEqual({ code: 'external_unavailable' })
      expect(await a.state()).toEqual(empty)
    } finally {
      await t.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT test_g4_recipient_add_audit')
    }
  })
})
