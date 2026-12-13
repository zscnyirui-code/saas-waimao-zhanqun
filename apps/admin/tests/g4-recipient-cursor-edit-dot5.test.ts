// G4-04: each page reads the current registrations, not a snapshot of an earlier request.
// Only the local session and database bindings are substituted. No report or mail job runs.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { DELETE } from '@/app/api/reports/weekly/recipients/[userId]/route'
import { GET, POST } from '@/app/api/reports/weekly/recipients/route'
import { createDb } from '../../../packages/db/src/client.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

type Owner = { tenantId: string; userId: string }
type Registration = { id: string; user_id: string; added_by: string }
type Page = { items: { userId: string }[]; nextCursor: string | null }
const uid = (n: number) => '9fccad4d-977e-4e34-9b26-' + String(n).padStart(12, '0')
const origin = 'https://merchant.example.test'
const endpoint = origin + '/api/reports/weekly/recipients'
const page = (ids: string[], nextCursor: string | null = null): Page => ({ items: ids.map((userId) => ({ userId })), nextCursor })

async function list(owner: Owner, after: string | null = null): Promise<Page> {
  currentSession.mockResolvedValueOnce(owner)
  const res = await GET(new Request(after ? endpoint + '?after=' + after : endpoint))
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('private, no-store')
  return res.json()
}

async function add(owner: Owner, userId: string) {
  currentSession.mockResolvedValueOnce(owner)
  const res = await POST(new Request(endpoint, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ userId }) }))
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ changed: true })
}

async function remove(owner: Owner, userId: string) {
  currentSession.mockResolvedValueOnce(owner)
  const res = await DELETE(new Request(endpoint + '/' + userId, { method: 'DELETE', headers: { origin } }), { params: Promise.resolve({ userId }) })
  expect(res.status).toBe(204)
}

function registrationId(rows: Registration[], userId: string) {
  const item = rows.find((row) => row.user_id === userId)
  if (!item) throw new Error('Missing recipient registration')
  return item.id
}

it('周报收件人：删除边界行、跨页增删并重连后，按原游标续读；从头刷新与实际登记及审计相符', async () => {
  const t = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Local recipient configuration only'))
  try {
    const a = { tenantId: randomUUID(), userId: randomUUID() }
    const b = { tenantId: randomUUID(), userId: randomUUID() }
    const initial = Array.from({ length: 53 }, (_, i) => uid((i + 1) * 10))
    const cursor = uid(500),
      unread = uid(520),
      early = uid(495),
      late = uid(505)
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("INSERT INTO user_account(id,email,display_name) SELECT id,id::text||'@example.test','Fixture' FROM unnest($1::uuid[]) AS u(id)", [
        [a.userId, b.userId, ...initial, early, late],
      ])
      for (const { tenantId, userId } of [a, b]) {
        await tx.query(
          "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Fixture','灯具','MY','lighting','1.0','ACTIVE')",
          [tenantId, 'cursor-' + tenantId.slice(0, 12)],
        )
        await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
        await tx.query("INSERT INTO membership(tenant_id,user_id,role) SELECT $1,id,'VIEWER' FROM unnest($2::uuid[]) AS u(id)", [
          tenantId,
          tenantId === a.tenantId ? [...initial, early, late] : [cursor, unread],
        ])
      }
    })

    const admin = () => createDb(t.appDriver, { entry: 'admin' })
    getDb.mockImplementation(admin)
    const snapshot = (owner: Owner) =>
      admin().asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const rows = await tx.query<Registration>('SELECT id,user_id,added_by FROM weekly_report_recipient ORDER BY user_id')
        const audit = await tx.query("SELECT id,action,actor_id,target_id FROM audit_log WHERE target_type='weekly_report_recipient' ORDER BY id")
        return { rows: rows.rows, audit: audit.rows }
      })
    // Both owners register the same two members, but only A edits their list.
    for (const id of [cursor, unread]) await add(b, id)
    const control = await snapshot(b)
    expect(await list(b)).toEqual(page([cursor, unread]))
    for (const id of initial.toReversed()) await add(a, id)
    const before = await snapshot(a)
    expect(before.rows.map((r) => r.user_id)).toEqual(initial)
    expect(before.audit).toHaveLength(initial.length)
    const first = await list(a)
    expect(first).toEqual(page(initial.slice(0, 50), cursor))
    if (!first.nextCursor) throw new Error('Expected a full first page with more results')

    // A deleted cursor still denotes the original key, not an offset or a required database row.
    await remove(a, first.nextCursor)
    expect(await list(a, first.nextCursor)).toEqual(page([uid(510), unread, uid(530)]))
    await remove(a, unread)
    await add(a, early)
    await add(a, late)
    if (!t.breakConnections) throw new Error('Expected an in-memory pg bridge')
    await t.breakConnections()

    const after = await snapshot(a)
    const tail = page([late, uid(510), uid(530)])
    expect(await list(a, first.nextCursor)).toEqual(tail)
    const refreshed = await list(a)
    expect(refreshed).toEqual(page([...initial.slice(0, 49), early], early))
    const final = await list(a, refreshed.nextCursor)
    expect(final).toEqual(tail)
    const ids = [...refreshed.items, ...final.items].map((item) => item.userId)
    expect(ids).toEqual(after.rows.map((row) => row.user_id))
    expect(new Set(ids).size).toBe(53)
    const retained = before.rows.filter((row) => row.user_id !== cursor && row.user_id !== unread)
    expect(after.rows).toEqual(expect.arrayContaining(retained))
    const event = (op: 'add' | 'remove', target: string) => ({
      id: expect.any(String),
      actor_id: a.userId,
      action: 'weekly_report_recipient.' + op,
      target_id: target,
    })
    expect(after.audit).toHaveLength(before.audit.length + 4)
    expect(after.audit).toEqual(
      expect.arrayContaining([
        ...before.audit,
        event('remove', registrationId(before.rows, cursor)),
        event('remove', registrationId(before.rows, unread)),
        event('add', registrationId(after.rows, early)),
        event('add', registrationId(after.rows, late)),
      ]),
    )
    expect(await snapshot(a)).toEqual(after)
    expect(await list(b)).toEqual(page([cursor, unread]))
    expect(await snapshot(b)).toEqual(control)

    const effects = await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query(`SELECT (SELECT count(*)::int FROM weekly_report) AS reports,(SELECT count(*)::int FROM workflow_run) AS jobs,
       (SELECT count(*)::int FROM notification) AS notices,(SELECT count(*)::int FROM notification_delivery) AS deliveries`)
    })
    expect(effects.rows).toEqual([{ reports: 0, jobs: 0, notices: 0, deliveries: 0 }])
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    outbound.mockRestore()
    await t.close()
  }
}, 120_000)
