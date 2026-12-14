// D4-02：真实 GET 编辑基线 → 条件改期 → 重放/过期编辑 → 按日读回。全部请求在进程内；
// 只在当前 MEMBER 事务内设置时区，不更改进程时区、SQL 日期、登录能力或仓储结果。
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT as reschedule } from '../src/app/api/crm/deals/[dealId]/follow-up/route'
import { GET as due } from '../src/app/api/crm/deals/due-followups/route'
import { GET as baselines } from '../src/app/api/crm/deals/edit-baselines/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const endpoint = origin + '/api/crm/deals/'
const utc = 'UTC'
const apia = 'Pacific/Apia'
type Zone = typeof utc | typeof apia
const previous = '2011-12-29'
const skipped = '2011-12-30'
const following = '2011-12-31'
const network = vi.fn(() => {
  throw new Error('Unexpected network call')
})

let fixture: TestDb
let member: Db
beforeAll(async () => {
  fixture = await createTestDb({ engine: process.env.TEST_DB === 'bridge' ? 'bridge' : 'pglite', files: loadMigrations(), cache: false })
  member = createEntryDb(fixture.appDriver, 'admin')
  vi.stubGlobal('fetch', network)
}, 120000)
afterAll(async () => {
  vi.unstubAllGlobals()
  await fixture?.close()
  expect(network).not.toHaveBeenCalled()
})

async function ownDeal(day: string) {
  const tenantId = randomUUID(),
    userId = randomUUID(),
    membership = randomUUID(),
    id = randomUUID()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Example','样例','CN','lighting','1.0','ACTIVE')",
      [tenantId, 'calendar-' + tenantId.slice(0, 8)],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Member')", [userId, userId + '@example.test'])
    await tx.query("INSERT INTO membership(id,tenant_id,user_id,role) VALUES($1,$2,$3,'SALES')", [membership, tenantId, userId])
    await tx.query("INSERT INTO deal(id,tenant_id,owner_membership_id,title,stage,next_follow_up_on) VALUES($1,$2,$3,'Date only','IN_PROGRESS',$4::date)", [
      id,
      tenantId,
      membership,
      day,
    ])
  })
  currentSession.mockResolvedValue({ tenantId, userId })

  async function inZone(zone: Zone, readOnly: boolean, invoke: () => Promise<Response>, status = 200) {
    const observed: unknown[] = []
    const entry: Db = {
      ...member,
      asTenant(ctx, fn) {
        return member.asTenant(ctx, async (tx) => {
          await tx.query("SELECT set_config('TimeZone',$1,true)", [zone])
          const result = await tx.query("SELECT current_setting('TimeZone') AS zone,current_setting('transaction_read_only') AS ro")
          observed.push({ ctx, ...result.rows[0] })
          return fn(tx)
        })
      },
    }
    getDb.mockResolvedValue(entry)
    const response = await invoke()
    expect(observed).toMatchObject([{ ctx: { tenantId, userId, actor: 'MEMBER' }, zone, ro: readOnly ? 'on' : 'off' }])
    expect(response.headers.get('cache-control')).toMatch(/\bprivate\b/i)
    expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
    const receipt = { status: response.status, body: await response.json() }
    expect(receipt.status, JSON.stringify(receipt)).toBe(status)
    return receipt.body
  }

  async function snapshot(zone: Zone, expectedNextFollowUpOn: string) {
    const page = await inZone(zone, true, () => baselines(new Request(endpoint + 'edit-baselines')))
    expect(page).toStrictEqual({ items: [{ id, expectedNextFollowUpOn, expected: null }], nextCursor: null })
    return page.items[0] as { id: string; expectedNextFollowUpOn: string }
  }
  async function windowAt(zone: Zone, throughOn: string, dayInWindow: string | null) {
    const list = await inZone(zone, true, () => due(new Request(endpoint + 'due-followups?throughOn=' + throughOn)))
    expect(list).toStrictEqual({ items: dayInWindow === null ? [] : [{ id, expectedNextFollowUpOn: dayInWindow }] })
  }
  function edit(zone: Zone, source: { id: string; expectedNextFollowUpOn: string }, nextFollowUpOn: string, status = 200) {
    const request = new Request(endpoint + source.id + '/follow-up', {
      method: 'PUT',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ expectedNextFollowUpOn: source.expectedNextFollowUpOn, nextFollowUpOn }),
    })
    return inZone(zone, false, () => reschedule(request, { params: Promise.resolve({ dealId: source.id }) }), status)
  }
  async function audits() {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const log = await tx.query(
        "SELECT actor_id FROM audit_log WHERE tenant_id=$1 AND target_type='deal' AND target_id=$2 AND action='deal.follow_up.reschedule' AND actor_type='USER'",
        [tenantId, id],
      )
      expect(log.rows).toStrictEqual([{ actor_id: userId }])
    })
  }
  return { snapshot, windowAt, edit, audits }
}

for (const [readZone, writeZone] of [
  [apia, utc],
  [utc, apia],
] as const) {
  it(readZone + ' 基线中的 30 日可作为 ' + writeZone + ' 的合法改期条件，重读应离开原窗口', async () => {
    const deal = await ownDeal(skipped)
    const before = await deal.snapshot(readZone, skipped)
    await deal.windowAt(readZone, skipped, skipped)
    // 先用另一事务核对实际日期，再决定是否可按原条件重放，不能仅凭响应推断写入。
    expect.soft(await deal.edit(writeZone, before, following)).toStrictEqual({ changed: true, nextFollowUpOn: following })
    await deal.snapshot(readZone, following)
    expect(await deal.edit(readZone, before, following)).toStrictEqual({ changed: false, nextFollowUpOn: following })
    expect(await deal.edit(writeZone, before, previous, 409)).toStrictEqual({ code: 'conflict' })
    await deal.snapshot(readZone, following)
    await deal.windowAt(writeZone, skipped, null)
    await deal.windowAt(readZone, following, following)
    await deal.audits()
  })
  it(writeZone + ' 改回 30 日，' + readZone + ' 重放相同目标无需重写，旧条件不能改成第三天', async () => {
    const deal = await ownDeal(previous)
    const before = await deal.snapshot(readZone, previous)
    expect(await deal.edit(writeZone, before, skipped)).toStrictEqual({ changed: true, nextFollowUpOn: skipped })
    await deal.snapshot(readZone, skipped)
    await deal.windowAt(readZone, previous, null)
    await deal.windowAt(readZone, skipped, skipped)
    expect(await deal.edit(readZone, before, skipped)).toStrictEqual({ changed: false, nextFollowUpOn: skipped })
    expect(await deal.edit(writeZone, before, '2012-02-29', 409)).toStrictEqual({ code: 'conflict' })
    await deal.snapshot(writeZone, skipped)
    await deal.windowAt(writeZone, skipped, skipped)
    await deal.audits()
  })
}
