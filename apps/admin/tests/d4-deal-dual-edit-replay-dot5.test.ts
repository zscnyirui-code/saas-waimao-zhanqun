// D4-02：销售从同一页打开两个独立编辑项。按两种顺序保存及重试，不模拟并发连接。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { OwnDealEditBaseline } from '@platform/db-repositories/own-deal-edit-baselines'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT as reschedule } from '../src/app/api/crm/deals/[dealId]/follow-up/route'
import { PUT as correctForecast } from '../src/app/api/crm/deals/[dealId]/forecast/route'
import { GET } from '../src/app/api/crm/deals/edit-baselines/route'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))

const origin = 'https://merchant.example.invalid'
const initialDate = '2032-02-20'
const nextFollowUpOn = '2032-02-29'
const initialAmount = { amountMinor: '314500', currency: 'EUR' }
const forecast = { amountMinor: '338075', currency: 'USD' }
let fixture: TestDb
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

async function prepare() {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const member = randomUUID()
  const dealId = randomUUID()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Demo','商户','MY','lighting','1.0','ACTIVE')",
      [tenantId, 'edit-' + tenantId.slice(0, 12)],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Sales')", [userId, userId + '@example.test'])
    await tx.query("INSERT INTO membership(id,tenant_id,user_id,role) VALUES ($1,$2,$3,'SALES')", [member, tenantId, userId])
    await tx.query(
      "INSERT INTO deal(id,tenant_id,title,stage,owner_membership_id,next_follow_up_on,amount_minor,currency) VALUES ($1,$2,'Demo','NEGOTIATING',$3,$4,$5,$6)",
      [dealId, tenantId, member, initialDate, initialAmount.amountMinor, initialAmount.currency],
    )
  })
  const session = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
  cookie.mockImplementation((key: string) => (key === 'admin_session' ? { value: session.tokenHash } : undefined))

  // 绕开 HTTP 的展示结果，独立核对数据库提交值、行版本和两条写入审计的稳定 ID。
  const snapshot = () =>
    fixture.admin.transaction(async (tx) => {
      await tx.query('SET TRANSACTION READ ONLY')
      await tx.query('SET LOCAL ROLE app_platform')
      const params = [tenantId, dealId]
      const deal = await tx.query(
        'SELECT next_follow_up_on::text AS day,amount_minor::text AS amount,currency,xmin::text AS revision FROM deal WHERE tenant_id=$1 AND id=$2',
        params,
      )
      const audit = await tx.query(
        "SELECT id,actor_id,actor_type,action FROM audit_log WHERE tenant_id=$1 AND target_type='deal' AND target_id=$2 ORDER BY action,id",
        params,
      )
      return { rows: deal.rows, audits: audit.rows }
    })
  return { dealId, userId, snapshot }
}

async function checked(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return response.json()
}

async function read(expected: OwnDealEditBaseline) {
  const page: { items: OwnDealEditBaseline[] } = await checked(await GET(new Request(origin + '/api/crm/deals/edit-baselines')))
  expect(page).toStrictEqual({ items: [expected], nextCursor: null })
  const item = page.items[0]
  if (!item) throw new Error('expected one assigned deal')
  return item
}

it.each(['follow-up', 'forecast'] as const)('先保存 %s；另一个编辑沿用原基线，两项重放均不覆盖对方或新增审计', async (first) => {
  const { dealId, userId, snapshot } = await prepare()
  const base = await read({ id: dealId, expectedNextFollowUpOn: initialDate, expected: initialAmount })
  // 两个请求在第一次保存之前就已确定。之后的 GET 只用来核对，绝不替换期望值。
  const bodies = {
    'follow-up': JSON.stringify({ expectedNextFollowUpOn: base.expectedNextFollowUpOn, nextFollowUpOn }),
    forecast: JSON.stringify({ expected: base.expected, forecast }),
  }
  const save = async (field: keyof typeof bodies, replay = false) => {
    const put = field === 'follow-up' ? reschedule : correctForecast
    const request = new Request(origin + '/api/crm/deals/' + base.id + '/' + field, {
      method: 'PUT',
      headers: { origin, 'content-type': 'application/json' },
      body: bodies[field],
    })
    const output = await checked(await put(request, { params: Promise.resolve({ dealId: base.id }) }))
    expect(output).toStrictEqual(field === 'follow-up' ? { nextFollowUpOn, changed: !replay } : { forecast })
  }
  const second = first === 'forecast' ? 'follow-up' : 'forecast'
  const final = { id: dealId, expectedNextFollowUpOn: nextFollowUpOn, expected: forecast }
  await save(first)
  await read(first === 'follow-up' ? { ...base, expectedNextFollowUpOn: nextFollowUpOn } : { ...base, expected: forecast })
  await save(second)
  await read(final)
  const stored = await snapshot()
  expect(stored.rows).toMatchObject([{ day: nextFollowUpOn, amount: forecast.amountMinor, currency: forecast.currency }])
  const receipt = (action: string) => ({ id: expect.any(String), actor_id: userId, actor_type: 'USER', action })
  expect(stored.audits).toEqual([receipt('crm.deal_forecast_updated'), receipt('deal.follow_up.reschedule')])

  for (const field of [first, second] as const) {
    await save(field, true)
    await read(final)
    expect(await snapshot()).toStrictEqual(stored)
  }
})
