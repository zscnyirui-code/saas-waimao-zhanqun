// D4-02. Stage changes are synthetic MEMBER transactions, not a stage-write API.
// Exercise the assigned salesperson's real stage lookup, calendars, edit baselines and follow-up PUT.
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb } from '@platform/db/testing'
import type { OwnDealEditBaseline } from '@platform/db-repositories/own-deal-edit-baselines'
import type { OwnDueDealFollowUp } from '@platform/db-repositories/own-deal-followup-due'
import { getOwnDealStageInDb, type OwnDealStage } from '@platform/db-repositories/own-deal-stage'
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
const id = (n: number) => 'd4025001-0000-4000-8000-' + String(n).padStart(12, '0')
const tenantId = id(1)
const userId = id(2)
const memberId = id(3)
// IDs run counter to the original due order. Reopening must restore each item's own date and forecast.
const desk = { id: id(12), expectedNextFollowUpOn: '2032-02-29', expected: { amountMinor: '72500', currency: 'EUR' } }
const rail = { id: id(11), expectedNextFollowUpOn: '2032-03-01', expected: { amountMinor: '12990', currency: 'USD' } }
const newDay = '2032-03-02'

async function checked(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return response.json()
}
async function checkDue(day: string, expected: OwnDealEditBaseline[]) {
  const page: { items: OwnDueDealFollowUp[] } = await checked(await due(new Request(deals + 'due-followups?throughOn=' + day)))
  expect(page).toStrictEqual({ items: expected.map(({ id, expectedNextFollowUpOn }) => ({ id, expectedNextFollowUpOn })) })
  return page.items
}
async function checkBaselines(items: OwnDealEditBaseline[]) {
  expect(await checked(await baselines(new Request(deals + 'edit-baselines')))).toStrictEqual({ items, nextCursor: null })
}

it('retires won and lost deals from both open lists, recovers their original dates, then moves just one once', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const network = vi.fn(() => {
      throw new Error('No external requests in this fixture')
    })
    vi.stubGlobal('fetch', network)
    const db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'reopen-due','Demo','示例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'sales@example.test','Sales')", [userId])
      await tx.query("INSERT INTO membership(id,tenant_id,user_id,role) VALUES($1,$2,$3,'SALES')", [memberId, tenantId, userId])
      for (const [row, stage, title] of [
        [desk, 'NEGOTIATING', 'Desk lamps'],
        [rail, 'IN_PROGRESS', 'Rail lamps'],
      ] as const) {
        await tx.query(
          'INSERT INTO deal(id,tenant_id,title,stage,owner_membership_id,next_follow_up_on,amount_minor,currency) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
          [row.id, tenantId, title, stage, memberId, row.expectedNextFollowUpOn, row.expected.amountMinor, row.expected.currency],
        )
      }
    })
    const session = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
    cookie.mockImplementation((key: string) => (key === 'admin_session' ? { value: session.tokenHash } : undefined))

    const stageOf = (dealId: string) => getOwnDealStageInDb(db, tenantId, userId, dealId)
    async function setStage(row: typeof desk, stage: OwnDealStage['stage']) {
      const closed = stage === 'WON' || stage === 'LOST'
      // The 0550 trigger stamps closure and clears that timestamp and reason on reopen.
      await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
        const { rows } = await tx.query(
          `UPDATE deal SET stage=$2,close_reason=CASE WHEN $2 IN ('WON','LOST') THEN 'Decision' ELSE close_reason END
          WHERE id=$1 AND tenant_id=$3 AND owner_membership_id=$4
          RETURNING closed_at IS NOT NULL AS closed,close_reason IS NOT NULL AS explained,next_follow_up_on::text AS day`,
          [row.id, stage, tenantId, memberId],
        )
        expect(rows).toStrictEqual([{ closed, explained: closed, day: row.expectedNextFollowUpOn }])
      })
      expect(await stageOf(row.id)).toStrictEqual({ id: row.id, stage })
    }
    const audit = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        return (
          await tx.query("SELECT id,target_id,actor_id FROM audit_log WHERE tenant_id=$1 AND target_type='deal' AND action='deal.follow_up.reschedule'", [
            tenantId,
          ])
        ).rows
      })

    const cutoff = rail.expectedNextFollowUpOn
    await checkDue(cutoff, [desk, rail])
    await checkBaselines([rail, desk])
    await setStage(desk, 'WON')
    await checkDue(cutoff, [rail])
    await checkBaselines([rail])
    await setStage(rail, 'LOST')
    await checkDue(cutoff, [])
    await checkBaselines([])
    expect(await stageOf(desk.id)).toStrictEqual({ id: desk.id, stage: 'WON' })

    await setStage(rail, 'IN_PROGRESS')
    await checkDue(cutoff, [rail])
    await checkBaselines([rail])
    await setStage(desk, 'NEGOTIATING')
    await checkBaselines([rail, desk])
    await checkDue(cutoff, [desk, rail])
    const [first] = await checkDue(desk.expectedNextFollowUpOn, [desk])
    if (!first) throw new Error('Expected reopened desk deal on its original day')
    expect(await audit()).toStrictEqual([])

    const body = JSON.stringify({ expectedNextFollowUpOn: first.expectedNextFollowUpOn, nextFollowUpOn: newDay })
    const put = async () =>
      checked(
        await reschedule(new Request(deals + first.id + '/follow-up', { method: 'PUT', headers: { origin, 'content-type': 'application/json' }, body }), {
          params: Promise.resolve({ dealId: first.id }),
        }),
      )
    expect(await put()).toStrictEqual({ nextFollowUpOn: newDay, changed: true })
    const receipt = await audit()
    expect(receipt).toStrictEqual([{ id: expect.any(String), target_id: desk.id, actor_id: userId }])
    expect(await put()).toStrictEqual({ nextFollowUpOn: newDay, changed: false })
    const moved = { ...desk, expectedNextFollowUpOn: newDay }
    await checkDue(cutoff, [rail])
    await checkDue(newDay, [rail, moved])
    await checkBaselines([rail, moved])
    expect(await stageOf(desk.id)).toStrictEqual({ id: desk.id, stage: 'NEGOTIATING' })
    expect(await stageOf(rail.id)).toStrictEqual({ id: rail.id, stage: 'IN_PROGRESS' })
    expect(await audit()).toStrictEqual(receipt)
    expect(network).not.toHaveBeenCalled()
  } finally {
    await fixture.close()
  }
}, 120_000)
