// D4-02. The same deal is first by follow-up date and last by ID. Use the two HTTP read models
// to clear and restore its date; no fixture writes after the initial 51 deals.
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb } from '@platform/db/testing'
import type { OwnDealEditBaseline } from '@platform/db-repositories/own-deal-edit-baselines'
import type { OwnDueDealFollowUp } from '@platform/db-repositories/own-deal-followup-due'
import { afterEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT as reschedule } from '../src/app/api/crm/deals/[dealId]/follow-up/route'
import { GET as due } from '../src/app/api/crm/deals/due-followups/route'
import { GET as baselines } from '../src/app/api/crm/deals/edit-baselines/route'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))
afterEach(() => vi.unstubAllGlobals())

const origin = 'https://merchant.example.test'
const deals = origin + '/api/crm/deals/'
const id = (n: number) => 'd4025000-0000-4000-8000-' + String(n).padStart(12, '0')
const tenantId = id(101)
const userId = id(102)
const memberId = id(103)
const cutoff = '2032-03-01'
const earliest = { id: id(51), expectedNextFollowUpOn: '2032-02-29' }
const tied = Array.from({ length: 50 }, (_, index) => ({ id: id(index + 1), expectedNextFollowUpOn: cutoff }))
const original = [earliest, ...tied.slice(0, 49)]

async function checked(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return response.json()
}
async function windowAtCutoff(expected: OwnDueDealFollowUp[]) {
  const page: { items: OwnDueDealFollowUp[] } = await checked(await due(new Request(deals + 'due-followups?throughOn=' + cutoff)))
  expect(page).toStrictEqual({ items: expected })
  const top = page.items[0]
  if (!top) throw new Error('Expected a populated due list')
  return top
}
async function lastBaseline(day: string | null) {
  const read = async (query: string): Promise<{ items: OwnDealEditBaseline[]; nextCursor: string | null }> =>
    checked(await baselines(new Request(deals + 'edit-baselines' + query)))
  const first = await read('?limit=50')
  expect(first).toStrictEqual({ items: tied.map((row) => ({ ...row, expected: null })), nextCursor: id(50) })
  if (!first.nextCursor) throw new Error('Expected a second page')
  const second = await read('?limit=50&after=' + first.nextCursor)
  expect(second).toStrictEqual({ items: [{ id: earliest.id, expectedNextFollowUpOn: day, expected: null }], nextCursor: null })
  const last = second.items[0]
  if (!last) throw new Error('Expected the last deal')
  return last
}
function edit(row: Pick<OwnDealEditBaseline, 'id' | 'expectedNextFollowUpOn'>, nextFollowUpOn: string | null) {
  const body = JSON.stringify({ expectedNextFollowUpOn: row.expectedNextFollowUpOn, nextFollowUpOn })
  return async (changed: boolean) => {
    const request = new Request(deals + row.id + '/follow-up', {
      method: 'PUT',
      headers: { origin, 'content-type': 'application/json' },
      body,
    })
    const response = await reschedule(request, { params: Promise.resolve({ dealId: row.id }) })
    expect(await checked(response)).toStrictEqual({ nextFollowUpOn, changed })
  }
}

it('clearing the first due date admits the 51st deal, and restoring via its second-page baseline restores the exact window', async () => {
  const network = vi.fn(() => {
    throw new Error('No external requests in this fixture')
  })
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    vi.stubGlobal('fetch', network)
    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'due-window','Demo','示例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'sales@example.test','Sales')", [userId])
      await tx.query("INSERT INTO membership(id,tenant_id,user_id,role) VALUES($1,$2,$3,'SALES')", [memberId, tenantId, userId])
      for (const row of [earliest, ...[...tied].reverse()]) {
        await tx.query("INSERT INTO deal(id,tenant_id,title,stage,owner_membership_id,next_follow_up_on) VALUES($1,$2,'Fixture','NEGOTIATING',$3,$4)", [
          row.id,
          tenantId,
          memberId,
          row.expectedNextFollowUpOn,
        ])
      }
    })
    const session = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
    cookie.mockImplementation((key: string) => (key === 'admin_session' ? { value: session.tokenHash } : undefined))

    const snapshot = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        const rows = await tx.query(
          `SELECT id, stage, next_follow_up_on::text AS day, xmin::text AS revision
        FROM deal WHERE tenant_id=$1 ORDER BY id`,
          [tenantId],
        )
        const audit = await tx.query(
          `SELECT id, target_id, actor_id, action FROM audit_log
        WHERE tenant_id=$1 AND target_type='deal' ORDER BY id`,
          [tenantId],
        )
        return { others: rows.rows.slice(0, 50), target: rows.rows[50], count: rows.rows.length, audits: audit.rows }
      })
    const before = await snapshot()
    expect(before.count).toBe(51)
    expect(before.target).toMatchObject({ id: earliest.id, stage: 'NEGOTIATING', day: earliest.expectedNextFollowUpOn })
    expect(before.audits).toStrictEqual([])
    const receipt = { id: expect.any(String), target_id: earliest.id, actor_id: userId, action: 'deal.follow_up.reschedule' }
    async function verify(day: string | null, count: number) {
      const state = await snapshot()
      expect(state.count).toBe(51)
      expect(state.others).toStrictEqual(before.others)
      expect(state.target).toMatchObject({ id: earliest.id, stage: 'NEGOTIATING', day })
      expect(state.audits).toHaveLength(count)
      for (const event of state.audits) expect(event).toStrictEqual(receipt)
      return state
    }

    const firstDue = await windowAtCutoff(original)
    const clear = edit(firstDue, null)
    await clear(true)
    await windowAtCutoff(tied)
    const empty = await lastBaseline(null)
    const cleared = await verify(null, 1)
    await clear(false)
    await windowAtCutoff(tied)
    expect(await snapshot()).toStrictEqual(cleared)

    const restore = edit(empty, firstDue.expectedNextFollowUpOn)
    await restore(true)
    await windowAtCutoff(original)
    await lastBaseline(earliest.expectedNextFollowUpOn)
    const restored = await verify(earliest.expectedNextFollowUpOn, 2)
    expect(restored.audits).toContainEqual(cleared.audits[0])
    await restore(false)
    await windowAtCutoff(original)
    expect(await snapshot()).toStrictEqual(restored)
    expect(network).not.toHaveBeenCalled()
  } finally {
    await fixture.close()
  }
}, 120_000)
