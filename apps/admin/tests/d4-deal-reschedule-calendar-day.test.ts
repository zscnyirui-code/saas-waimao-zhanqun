// D4-02: a DATE is still a valid follow-up day if the DB session skipped that civil day.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PUT } from '../src/app/api/crm/deals/[dealId]/follow-up/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const tenantId = randomUUID()
const userId = randomUUID()
const owner = randomUUID()
const colleague = randomUUID()
const skipped = '2011-12-30'
const following = '2011-12-31'
const apia = 'Pacific/Apia'
let testDb: TestDb

beforeAll(async () => {
  testDb = await createTestDb()
  await testDb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
       VALUES ($1,$2,'Date fixture','Date fixture','VN','lighting','1.0','ACTIVE')`,
      [tenantId, 'follow-' + tenantId.slice(0, 8)],
    )
    for (const [member, user] of [
      [owner, userId],
      [colleague, randomUUID()],
    ] as const) {
      await tx.query("INSERT INTO user_account (id,email,display_name) VALUES ($1,$2,'Sales')", [user, user + '@example.test'])
      await tx.query("INSERT INTO membership (id,tenant_id,user_id,role) VALUES ($1,$2,$3,'SALES')", [member, tenantId, user])
    }
  })
  currentSession.mockResolvedValue({ tenantId, userId })
}, 120_000)

afterAll(async () => {
  await testDb?.close()
})

async function openDeal(day: string | null) {
  const id = randomUUID()
  await testDb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO deal (id,tenant_id,title,owner_membership_id,stage,next_follow_up_on)
       VALUES ($1,$2,'Calendar fixture',$3,'QUOTED',$4::date)`,
      [id, tenantId, owner, day],
    )
  })
  return id
}

// Use the real member transaction. Change only its local date presentation and zone.
async function edit(dealId: string, expectedNextFollowUpOn: string | null, nextFollowUpOn: string | null, zone = apia) {
  const asTenant: Db['asTenant'] = (context, run) =>
    testDb.db.asTenant(context, async (tx) => {
      await tx.query("SET LOCAL DateStyle = 'SQL, DMY'")
      await tx.query("SELECT set_config('TimeZone', $1, true)", [zone])
      return run(tx)
    })
  getDb.mockResolvedValue({ ...testDb.db, asTenant })
  const origin = 'https://sales.example.test'
  const response = await PUT(
    new Request(origin + '/api/crm/deals/' + dealId + '/follow-up', {
      method: 'PUT',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ expectedNextFollowUpOn, nextFollowUpOn }),
    }),
    { params: Promise.resolve({ dealId }) },
  )
  return { status: response.status, body: await response.json() }
}

// Independent committed-state read. xmin also detects a redundant UPDATE that kept the same date.
async function snapshot(id: string) {
  return testDb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("SET LOCAL DateStyle = 'ISO, YMD'")
    await tx.query("SET LOCAL TIME ZONE 'UTC'")
    const deal = await tx.query('SELECT next_follow_up_on::text AS day,xmin::text AS version FROM deal WHERE id=$1 AND tenant_id=$2', [id, tenantId])
    const audits = await tx.query("SELECT actor_id,action,metadata FROM audit_log WHERE target_id=$1 AND tenant_id=$2 AND target_type='deal'", [id, tenantId])
    return { ...deal.rows[0], audits: audits.rows }
  })
}

const receipt = (nextFollowUpOn: string | null, changed: boolean) => ({ status: 200, body: { nextFollowUpOn, changed } })
const conflict = { status: 409, body: { code: 'conflict' } }
const audit = { actor_id: userId, action: 'deal.follow_up.reschedule', metadata: { field: 'next_follow_up_on' } }

describe('D4-02 follow-up write contract across calendar discontinuities', () => {
  it.each(['UTC', apia])('persists an adjacent-day move once in %s, then accepts the original request again', async (zone) => {
    const id = await openDeal(skipped)
    expect(await edit(id, skipped, following, zone)).toEqual(receipt(following, true))
    const saved = await snapshot(id)
    expect(saved).toMatchObject({ day: following, audits: [audit] })
    expect(await edit(id, skipped, following, zone)).toEqual(receipt(following, false))
    expect(await snapshot(id)).toEqual(saved)
  })

  it('recognizes a retry after another session saved the skipped day from a null baseline', async () => {
    const id = await openDeal(null)
    expect(await edit(id, null, skipped, 'UTC')).toEqual(receipt(skipped, true))
    const saved = await snapshot(id)
    expect(saved).toMatchObject({ day: skipped, audits: [audit] })
    expect(await edit(id, null, skipped)).toEqual(receipt(skipped, false))
    expect(await snapshot(id)).toEqual(saved)
  })

  it('does not accept the following day as an expected value to clear a different stored day', async () => {
    const id = await openDeal(skipped)
    const before = await snapshot(id)
    expect(await edit(id, following, null)).toEqual(conflict)
    expect(await snapshot(id)).toEqual(before)
  })

  it.each(['reassigned', 'closed'])('checks the current owner and stage even when a %s deal already has the target', async (state) => {
    const id = await openDeal(following)
    expect(await edit(id, following, skipped)).toEqual(receipt(skipped, true))
    await testDb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      if (state === 'closed') await tx.query("UPDATE deal SET stage='WON' WHERE id=$1", [id])
      else await tx.query('UPDATE deal SET owner_membership_id=$2 WHERE id=$1', [id, colleague])
    })
    const before = await snapshot(id)
    expect(before).toMatchObject({ day: skipped, audits: [audit] })
    expect(await edit(id, following, skipped)).toEqual(state === 'closed' ? conflict : { status: 404, body: { code: 'not_found' } })
    expect(await snapshot(id)).toEqual(before)
  })
})
