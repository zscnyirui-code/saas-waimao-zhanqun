// G2-01/02: reconcile two observed event types, not unique visitors or inferred conversions.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { rollupStoredPageviewsForUtcDay } from '@platform/db-repositories/analytics-rollup'
import { expect, it, vi } from 'vitest'
import { GET as topProducts } from '@/app/api/analytics/top-products/route'
import { GET as trafficSources } from '@/app/api/analytics/traffic-sources/route'
import { createDb } from '../../../packages/db/src/client.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

type Owner = { tenantId: string; userId: string }
type Daily = { day: string; value: string; id: string; updated_at: Date }

async function readReports(owner: Owner) {
  currentSession.mockResolvedValue(owner)
  const url = 'https://merchant.example.test/api/analytics'
  const traffic = await trafficSources(new Request(`${url}/traffic-sources`))
  const ranking = await topProducts(new Request(`${url}/top-products`))
  for (const response of [traffic, ranking]) {
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  }
  return { traffic: await traffic.json(), ranking: await ranking.json() }
}

function total(rows: Daily[], traffic: { sources: { views: string }[] }) {
  expect(rows.reduce((n, row) => n + BigInt(row.value), 0n)).toBe(traffic.sources.reduce((n, row) => n + BigInt(row.views), 0n))
}

it('keeps late page and product views distinct across merchant reports and reconciles only after the relevant UTC day is recomputed', async () => {
  const t = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No external traffic in this test'))
  try {
    const a = { tenantId: randomUUID(), userId: randomUUID() }
    const b = { tenantId: randomUUID(), userId: randomUUID() }
    const lamp = randomUUID()
    const bulb = randomUUID()
    const fan = randomUUID()
    // Keep the in-window events inside even if the clock crosses midnight during this test.
    const [days] = (
      await t.admin.query<{ old: string; first: string; recent: string; end: string }>(`
      SELECT cutoff-32 AS old, cutoff-30 AS first, cutoff-2 AS recent, cutoff AS "end"
      FROM (SELECT ((statement_timestamp() AT TIME ZONE 'UTC') + interval '2 minutes')::date AS cutoff) d`)
    ).rows
    if (!days) throw new Error('No fixture dates')
    const { old, first, recent, end } = days
    await t.admin.transaction(async (tx) => {
      for (const day of Object.values(days)) await tx.query('SELECT analytics_event_create_partition($1::date)', [day])
      await tx.query('SET LOCAL ROLE app_platform')
      for (const { tenantId, userId } of [a, b]) {
        await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [userId, `${userId}@example.test`])
        await tx.query(
          "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Merchant','商户','MY','lighting','1.0','ACTIVE')",
          [tenantId, `traffic-${tenantId.slice(0, 12)}`],
        )
        await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
      }
    })

    // Backfill synthetic stored events only; the reporting handlers and rollup are not mocked.
    const record = (owner: Owner, events: [day: string, kind: string, channel: string, productId: string][]) =>
      t.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        for (const [day, kind, channel, productId] of events) {
          await tx.query(
            `INSERT INTO analytics_event(tenant_id,occurred_at,event_type,channel,product_id,visitor_hash,page_path)
            VALUES ($1,$2::date::timestamp AT TIME ZONE 'UTC',$3,$4,$5,repeat('d',64),'/products')`,
            [owner.tenantId, day, kind, channel, productId],
          )
        }
      })
    await record(a, [
      [old, 'PAGE_VIEW', 'PAID', lamp],
      [old, 'PRODUCT_VIEW', 'PAID', lamp],
      [first, 'PAGE_VIEW', 'DIRECT', lamp],
      [first, 'PAGE_VIEW', 'SOCIAL', bulb],
      [first, 'PRODUCT_VIEW', 'SOCIAL', bulb],
      [recent, 'PAGE_VIEW', 'DIRECT', lamp],
      [recent, 'PRODUCT_VIEW', 'DIRECT', lamp],
      [recent, 'PRODUCT_VIEW', 'DIRECT', lamp],
      [recent, 'FORM_START', 'EMAIL', lamp],
      [end, 'PAGE_VIEW', 'PAID', bulb],
      [end, 'PRODUCT_VIEW', 'PAID', bulb],
    ])
    await record(b, [
      [first, 'PAGE_VIEW', 'REFERRAL', fan],
      [first, 'PRODUCT_VIEW', 'REFERRAL', fan],
    ])

    const admin = createDb(t.appDriver, { entry: 'admin' })
    const worker = createDb(t.appDriver, { entry: 'worker' })
    getDb.mockResolvedValue(admin)
    const recalculate = (owner: Owner, utcDay: string) => rollupStoredPageviewsForUtcDay(worker, { tenantId: owner.tenantId, utcDay, runId: randomUUID() })
    const daily = (owner: Owner) =>
      admin.asTenant(
        { ...owner, actor: 'MEMBER', readOnly: true },
        async (tx) =>
          (
            await tx.query<Daily>(
              `SELECT day, value::text, id, updated_at FROM analytics_daily
         WHERE tenant_id=$1 AND metric='PAGEVIEWS' AND dimension='TOTAL' ORDER BY day`,
              [owner.tenantId],
            )
          ).rows,
      )

    const control = await readReports(b)
    expect(control).toEqual({ traffic: { sources: [{ channel: 'REFERRAL', views: '1' }] }, ranking: { products: [{ productId: fan, views: '1' }] } })
    expect(await recalculate(b, first)).toEqual({ pageviews: '1' })
    const controlRows = await daily(b)
    expect(controlRows).toMatchObject([{ day: first, value: '1' }])
    total(controlRows, control.traffic)

    const initial = await readReports(a)
    expect(initial).toEqual({
      traffic: {
        sources: [
          { channel: 'DIRECT', views: '2' },
          { channel: 'SOCIAL', views: '1' },
        ],
      },
      ranking: {
        products: [
          { productId: lamp, views: '2' },
          { productId: bulb, views: '1' },
        ],
      },
    })
    expect(await daily(a)).toEqual([])
    expect(await recalculate(a, first)).toEqual({ pageviews: '2' })
    expect(await recalculate(a, recent)).toEqual({ pageviews: '1' })
    const baseline = await daily(a)
    expect(baseline).toMatchObject([
      { day: first, value: '2' },
      { day: recent, value: '1' },
    ])
    total(baseline, initial.traffic)

    await record(a, [[first, 'PAGE_VIEW', 'SOCIAL', bulb]])
    const afterPage = await readReports(a)
    expect(afterPage).toEqual({
      traffic: {
        sources: [
          { channel: 'DIRECT', views: '2' },
          { channel: 'SOCIAL', views: '2' },
        ],
      },
      ranking: initial.ranking,
    })
    expect(await daily(a)).toEqual(baseline)
    expect(await recalculate(a, first)).toEqual({ pageviews: '3' })
    const corrected = await daily(a)
    expect(corrected).toMatchObject([{ day: first, value: '3', id: baseline[0]?.id }, baseline[1]])
    total(corrected, afterPage.traffic)

    await record(a, [
      [first, 'PRODUCT_VIEW', 'SOCIAL', bulb],
      [first, 'PRODUCT_VIEW', 'SOCIAL', bulb],
    ])
    const afterProducts = await readReports(a)
    expect(afterProducts).toEqual({
      traffic: afterPage.traffic,
      ranking: {
        products: [
          { productId: bulb, views: '3' },
          { productId: lamp, views: '2' },
        ],
      },
    })
    expect(await recalculate(a, first)).toEqual({ pageviews: '3' })
    expect(await daily(a)).toEqual(corrected)
    total(corrected, afterProducts.traffic)
    expect(await readReports(b)).toEqual(control)
    expect(await daily(b)).toEqual(controlRows)
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    outbound.mockRestore()
    await t.close()
  }
}, 120_000)
