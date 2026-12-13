// Dot5 · D4-02 / A2-02 / A2-05. Exercise the actual reader and PUT handler against the same app-role database.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { listOwnDealEditBaselinesInDb, type OwnDealEditBaseline } from '@platform/db-repositories/own-deal-edit-baselines'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT } from '../src/app/api/crm/deals/[dealId]/follow-up/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

type Session = { tenantId: string; userId: string }
const forecast = { amountMinor: '9007199254740993', currency: 'EUR' }
const start = '2032-02-28'
const leapDay = '2032-02-29'
const empty = { items: [], nextCursor: null }
let fixture: TestDb
let db: Db

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

async function seed() {
  const tenantId = randomUUID()
  const otherTenant = randomUUID()
  const dealId = randomUUID()
  const sales = { tenantId, userId: randomUUID() }
  const next = { tenantId, userId: randomUUID() }
  const viewer = { tenantId, userId: randomUUID() }
  const switched = { tenantId: otherTenant, userId: sales.userId }
  const assigned = randomUUID()
  const successor = randomUUID()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const tenant of [tenantId, otherTenant]) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Vendor','Vendor','VN','lighting','1.0','ACTIVE')",
        [tenant, 'd4-edit-' + tenant.slice(0, 12)],
      )
    }
    for (const { userId } of [sales, next, viewer]) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Member')", [userId, userId + '@example.test'])
    }
    for (const [session, memberId, role] of [
      [sales, assigned, 'SALES'],
      [next, successor, 'SALES'],
      [viewer, randomUUID(), 'VIEWER'],
      [switched, randomUUID(), 'SALES'],
    ] as const) {
      await tx.query('INSERT INTO membership(id,tenant_id,user_id,role) VALUES($1,$2,$3,$4)', [memberId, session.tenantId, session.userId, role])
    }
    await tx.query(
      `INSERT INTO deal(id,tenant_id,title,stage,owner_membership_id,amount_minor,currency,next_follow_up_on)
       VALUES ($1,$2,'Sample','NEGOTIATING',$3,$4,$5,$6)`,
      [dealId, tenantId, assigned, forecast.amountMinor, forecast.currency, start],
    )
  })

  // Model a normal handoff between requests. Never use the fixture connection to edit or read back the date.
  async function reassign() {
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE deal SET owner_membership_id=$1 WHERE tenant_id=$2 AND id=$3', [successor, tenantId, dealId])
    })
  }

  async function auditedActors() {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const { rows } = await tx.query<{ actor_id: string }>(
        `SELECT actor_id FROM audit_log WHERE tenant_id=$1 AND target_type='deal' AND target_id=$2
         AND action='deal.follow_up.reschedule' AND actor_type='USER'`,
        [tenantId, dealId],
      )
      return rows.map((row) => row.actor_id).sort()
    })
  }

  async function baseline(session: Session, date: string | null) {
    const page = await read(session)
    expect(page).toStrictEqual({ items: [{ id: dealId, expectedNextFollowUpOn: date, expected: forecast }], nextCursor: null })
    const item = page.items[0]
    if (!item) throw new Error('missing assigned deal')
    return item
  }
  return { sales, next, viewer, switched, baseline, reassign, auditedActors }
}

function read({ tenantId, userId }: Session) {
  return listOwnDealEditBaselinesInDb(db, tenantId, userId)
}

async function edit(session: Session, baseline: OwnDealEditBaseline, nextFollowUpOn: string | null) {
  currentSession.mockResolvedValue(session)
  const origin = 'https://merchant.example.test'
  const request = new Request(origin + '/api/crm/deals/' + baseline.id + '/follow-up', {
    method: 'PUT',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ expectedNextFollowUpOn: baseline.expectedNextFollowUpOn, nextFollowUpOn }),
  })
  const response = await PUT(request, { params: Promise.resolve({ dealId: baseline.id }) })
  return { status: response.status, body: await response.json() }
}

it('round-trips a calendar date and exact bigint forecast, distinguishing a replay from a stale competing edit', async () => {
  const f = await seed()
  const original = await f.baseline(f.sales, start)
  expect(await edit(f.sales, original, leapDay)).toEqual({ status: 200, body: { nextFollowUpOn: leapDay, changed: true } })
  await f.baseline(f.sales, leapDay)
  expect(await edit(f.sales, original, leapDay)).toEqual({ status: 200, body: { nextFollowUpOn: leapDay, changed: false } })
  expect(await edit(f.sales, original, '2032-03-01')).toEqual({ status: 409, body: { code: 'conflict' } })
  await f.baseline(f.sales, leapDay)
  expect(await f.auditedActors()).toEqual([f.sales.userId])
})

it('reconciles both sides of a handoff: only the new assignee may use the new baseline and clear the day', async () => {
  const f = await seed()
  const original = await f.baseline(f.sales, start)
  expect(await read(f.next)).toStrictEqual(empty)
  expect(await edit(f.sales, original, leapDay)).toEqual({ status: 200, body: { nextFollowUpOn: leapDay, changed: true } })
  await f.reassign()
  const missing = { status: 404, body: { code: 'not_found' } }
  expect(await read(f.sales)).toStrictEqual(empty)
  expect(await edit(f.sales, original, leapDay)).toEqual(missing)
  const transferred = await f.baseline(f.next, leapDay)
  expect(await read(f.switched)).toStrictEqual(empty)
  expect(await edit(f.switched, transferred, null)).toEqual(missing)
  await expect(read(f.viewer)).rejects.toMatchObject({ code: 'forbidden' })
  expect(await edit(f.viewer, transferred, null)).toEqual({ status: 403, body: { code: 'forbidden' } })
  expect(await f.auditedActors()).toEqual([f.sales.userId])
  expect(await edit(f.next, transferred, null)).toEqual({ status: 200, body: { nextFollowUpOn: null, changed: true } })
  await f.baseline(f.next, null)
  expect(await f.auditedActors()).toEqual([f.sales.userId, f.next.userId].sort())
})
