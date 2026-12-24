import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ db: null as unknown, session: null as unknown, webhook: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: async () => state.db }))
vi.mock('@/server/session', () => ({ currentSession: async () => state.session, requireSession: async () => state.session }))
vi.mock('@/server/tenant-webhooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/tenant-webhooks')>()),
  fireAndForgetTenantWebhookEvent: state.webhook,
}))

import { POST as agencyAction } from '@/app/api/agency/route'
import { GET as statement } from '@/app/api/agency/statement/route'
import { POST as grantAgency } from '@/app/api/r4/partners/route'
import { POST as featureDebit } from '@/app/api/wallet/sandbox-charges/route'
import { POST as confirm } from '@/app/api/wallet/sandbox-payments/[paymentId]/confirm/route'
import { GET as summary } from '@/app/api/wallet/summary/route'
import { POST as topup } from '@/app/api/wallet/topups/route'
import { POST as ordinaryDebit } from '@/app/api/wallet/usage/charge/route'

const ORIGIN = 'https://admin.example.test'
const A = { tenantId: randomUUID(), userId: randomUUID() }
const B = { tenantId: randomUUID(), userId: randomUUID() }
const viewer = { tenantId: A.tenantId, userId: randomUUID() }
const staff = randomUUID()
const list = randomUUID()
const item = randomUUID()
const key = randomUUID()
const feature = { requestId: key, feature: 'weekly_analytics_report' }
const post = (path: string, body: unknown) =>
  new Request(ORIGIN + path, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const form = (path: string, fields: Record<string, string>) =>
  new Request(ORIGIN + path, { method: 'POST', headers: { origin: ORIGIN }, body: new URLSearchParams(fields) })
const execute = (body: unknown = feature) => featureDebit(post('/api/wallet/sandbox-charges', body))
const wallet = async () => (await summary(new Request(ORIGIN + '/api/wallet/summary'))).json()
const csv = async () => (await statement(new Request(ORIGIN + '/api/agency/statement'))).text()

describe('I8-01 genuine sandbox weekly analytics report', () => {
  let db: TestDb
  const platform = <T>(fn: (tx: Pick<import('@platform/db').Tx, 'query'>) => Promise<T>) =>
    db.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return fn(tx)
    })
  beforeAll(async () => {
    db = await createTestDb()
    state.db = createEntryDb(db.appDriver, 'admin')
    await platform(async (tx) => {
      for (const [who, slug] of [
        [A, 'qa-i8-a'],
        [B, 'qa-i8-b'],
      ] as const) {
        await tx.query(
          "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) SELECT $1,$2,$2,$2,'SG',pack_code,version,'ACTIVE' FROM pack_version LIMIT 1",
          [who.tenantId, slug],
        )
        await tx.query('INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,$2)', [who.userId, slug + '@example.test'])
        await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE')", [who.tenantId, who.userId])
      }
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'viewer@example.test','View')", [viewer.userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'VIEWER','ACTIVE')", [A.tenantId, viewer.userId])
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'staff@example.test','Fixture')", [staff])
      await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'PLATFORM_ADMIN')", [staff])
      await tx.query('INSERT INTO price_list(id,version,effective_from) VALUES ($1,99,now())', [list])
      await tx.query(
        "INSERT INTO price_item(id,price_list_id,markup_bps,kind,code,unit,fee_type,unit_cost_micros,unit_price_micros) VALUES ($1,$2,3000,'THIRD_PARTY','aggregator_post_i8','COUNT','AGGREGATOR_POST',1000000,1300000)",
        [item, list],
      )
      await tx.query("UPDATE price_list SET status='PUBLISHED',effective_from=now(),published_by=$1 WHERE id=$2", [staff, list])
      await tx.query(
        `INSERT INTO analytics_daily(tenant_id,day,metric,dimension,value) VALUES
        ($1,(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date-1,'PAGEVIEWS','TOTAL',73),
        ($1,(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date-6,'PAGEVIEWS','TOTAL',11),
        ($1,(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date-1,'VALID_INQUIRIES','TOTAL',4),
        ($1,(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date,'PAGEVIEWS','TOTAL',900),
        ($2,(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date-1,'PAGEVIEWS','TOTAL',12345)`,
        [A.tenantId, B.tenantId],
      )
    })
  }, 90_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await db?.close()
  })

  it('produces actual archived analytics, debit and receipt atomically, preserving paid and agency balances', async () => {
    state.session = A
    vi.stubEnv('DATABASE_URL', 'postgres://fixture.invalid/unused')
    vi.stubEnv('PAYMENT_SANDBOX_ENABLED', '0')
    vi.stubEnv('PAYMENT_SANDBOX_WORKSPACES', 'qa-i8-a')
    expect((await execute()).status).toBe(503)
    vi.stubEnv('PAYMENT_SANDBOX_ENABLED', '1')
    state.session = B
    expect((await execute()).status).toBe(503)
    state.session = viewer
    expect((await execute()).status).toBe(403)
    state.session = A
    expect((await execute()).status).toBe(422)

    expect(
      (
        await grantAgency(
          form('/api/r4/partners', {
            action: 'authorize_partner',
            agencyName: 'QA agency',
            agencyContactEmail: 'qa-i8-b@example.test',
            accessScope: 'CONTENT_ONLY',
            revenueSharePct: '10',
          }),
        )
      ).status,
    ).toBe(303)
    const link = (await platform((tx) => tx.query<{ id: string }>('SELECT id FROM partner_agency_link WHERE tenant_id=$1', [A.tenantId]))).rows[0]!
    state.session = B
    expect((await agencyAction(form('/api/agency', { action: 'accept', id: link.id }))).status).toBe(303)
    const beforeCsv = await csv()
    expect(beforeCsv.trim().split('\r\n')).toHaveLength(1)

    state.session = A
    const created = await topup(post('/api/wallet/topups', { method: 'online_qr', currency: 'USD', amountMinor: '1000' }))
    expect(created.status).toBe(201)
    const order = (await created.json()) as { confirmUrl: string }
    const paymentId = order.confirmUrl.split('/').at(-2)!
    for (let i = 0; i < 2; i++) expect((await confirm(post(order.confirmUrl, {}), { params: Promise.resolve({ paymentId }) })).status).toBe(200)
    expect(state.webhook).not.toHaveBeenCalled()
    expect(await wallet()).toMatchObject({ availableMicros: '10000000', refundableMicros: '0' })
    const normal = { taskKey: 'social.aggregator_publish', idempotencyKey: 'ordinary-control', units: 1 }
    expect((await ordinaryDebit(post('/api/wallet/usage/charge', normal))).status).toBe(402)

    // Paid balance is a database fixture, not a real payment.
    await platform(async (tx) => {
      const t = (
        await tx.query<{ id: string }>(
          "INSERT INTO topup(tenant_id,currency,method,amount_minor,slip_storage_key,created_by) VALUES ($1,'USD','MANUAL',500,'fixture.pdf',$2) RETURNING id",
          [A.tenantId, A.userId],
        )
      ).rows[0]!
      await tx.query("UPDATE topup SET status='CREDITED',bank_reference='FIXTURE',credited_by=$1 WHERE id=$2", [staff, t.id])
    })
    const before = await wallet()
    expect(before).toMatchObject({ availableMicros: '15000000', refundableMicros: '5000000' })
    const responses = await Promise.all([execute(), execute()])
    expect(responses.map((r) => r.status).sort()).toEqual([200, 201])
    const results = await Promise.all(responses.map((r) => r.json()))
    const receipt = results[0].feature
    expect(receipt).toMatchObject({
      kind: 'weekly_analytics_report',
      pageviews: { observedDays: 2, total: '84' },
      validInquiries: { observedDays: 1, total: '4' },
    })
    expect(results[1].feature).toEqual(receipt)
    expect(results.every((r) => r.chargedMicros === '1300000' && r.sandbox === true)).toBe(true)
    expect(await wallet()).toMatchObject({ availableMicros: '13700000', refundableMicros: '5000000' })
    // A later archive refresh must not mutate the original immutable result.
    await platform((tx) =>
      tx.query("UPDATE analytics_daily SET value=99 WHERE tenant_id=$1 AND day=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date-1 AND metric='PAGEVIEWS'", [
        A.tenantId,
      ]),
    )
    expect((await (await execute()).json()).feature).toEqual(receipt)
    expect((await execute({ requestId: key })).status).toBe(409)
    state.session = B
    expect((await execute()).status).toBe(503)
    expect(await csv()).toEqual(beforeCsv)
    state.session = A
    const paid = await ordinaryDebit(post('/api/wallet/usage/charge', normal))
    expect(paid.status).toBe(201)
    expect((await ordinaryDebit(post('/api/wallet/usage/charge', normal))).status).toBe(200)
    state.session = B
    expect(await csv()).toContain('USD,1.30,10,0.13')
    const rows = await platform((tx) =>
      tx.query<{ task_key: string; amount: string }>('SELECT task_key,amount_micros::text AS amount FROM usage_charge WHERE tenant_id=$1 ORDER BY task_key', [
        A.tenantId,
      ]),
    )
    expect(rows.rows).toEqual([
      { task_key: 'sandbox.test_charge', amount: '1300000' },
      { task_key: 'social.aggregator_publish', amount: '1300000' },
    ])
    expect(
      (await platform((tx) => tx.query('SELECT id FROM audit_log WHERE tenant_id=$1 AND action=$2', [A.tenantId, 'wallet.sandbox_weekly_report']))).rows,
    ).toHaveLength(1)
  })
})
