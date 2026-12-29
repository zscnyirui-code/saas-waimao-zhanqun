// G1-01/05/06：在独立 PGlite 中控制库时。用 edge 数据库入口写夹具，不模拟浏览器、Umami 或定时调度。
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { rollupStoredPageviewsForUtcDay } from '@platform/db-repositories/analytics-rollup'
import { expect, it, vi } from 'vitest'
import { GET as pageviews } from '@/app/api/analytics/pageviews/route'
import { GET as trafficSources } from '@/app/api/analytics/traffic-sources/route'
import { createDb } from '../../../packages/db/src/client.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

type Owner = { tenantId: string; userId: string }
type Total = { day: string; pageviews: string; partial?: boolean }
type Source = { channel: string; views: string }

async function reports(shop: Owner, items: Total[], sources: Source[]) {
  currentSession.mockResolvedValue(shop)
  const days = await pageviews()
  const channels = await trafficSources(new Request('https://merchant.example.test/api/analytics/traffic-sources'))
  for (const response of [days, channels]) {
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  }
  expect(await days.json()).toEqual({ items })
  expect(await channels.json()).toEqual({ sources })
}

it('separates unmeasured and zero days and expires leap-day visits from both merchant reports without rewriting history', async () => {
  const t = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No external traffic in this fixture'))
  try {
    const a = { tenantId: randomUUID(), userId: randomUUID() }
    const b = { tenantId: randomUUID(), userId: randomUUID() }
    vi.useFakeTimers({ toFake: ['Date'] })
    const at = (iso: string) => vi.setSystemTime(new Date(iso))
    at('2028-02-27T10:00:00Z')
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('SELECT analytics_event_ensure_partitions(1)')
      for (const { tenantId, userId } of [a, b]) {
        await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [userId, `${userId}@example.test`])
        await tx.query(
          "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,time_zone) VALUES ($1,$2,'Merchant','样例','MY','lighting','1.0','ACTIVE','Asia/Kuala_Lumpur')",
          [tenantId, `leap-${tenantId.slice(0, 12)}`],
        )
        await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
      }
    })

    const edge = createDb(t.appDriver, { entry: 'edge' })
    const worker = createDb(t.appDriver, { entry: 'worker' })
    const admin = createDb(t.appDriver, { entry: 'admin' })
    getDb.mockResolvedValue(admin)
    // 不传 occurred_at 或任何日汇总。两个跨 UTC 零点的访问在商户当地同一天。
    const record = ({ tenantId }: Owner, channel: string, type: 'PAGE_VIEW' | 'FORM_START' = 'PAGE_VIEW') =>
      edge.asPublic({ tenantId }, (tx) =>
        tx.query("INSERT INTO analytics_event(tenant_id,event_type,visitor_hash,channel,page_path) VALUES ($1,$2,repeat('c',64),$3,'/products/lamps')", [
          tenantId,
          type,
          channel,
        ]),
      )
    const rollup = async ({ tenantId }: Owner, { day, pageviews }: Total) => {
      expect(await rollupStoredPageviewsForUtcDay(worker, { tenantId, utcDay: day, runId: randomUUID() })).toEqual({ pageviews })
    }
    const history = (shop: Owner) =>
      admin.asTenant({ ...shop, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const totals = await tx.query(
          "SELECT id, day, value::text, xmin::text AS version FROM analytics_daily WHERE tenant_id=$1 AND metric='PAGEVIEWS' AND dimension='TOTAL' ORDER BY day",
          [shop.tenantId],
        )
        const events = await tx.query(
          "SELECT tableoid::regclass::text AS part, event_type, channel, (occurred_at AT TIME ZONE 'UTC')::date AS day FROM analytics_event WHERE tenant_id=$1 ORDER BY occurred_at",
          [shop.tenantId],
        )
        return { totals: totals.rows, events: events.rows }
      })

    const zero = { day: '2028-02-27', pageviews: '0' }
    const leap = { day: '2028-02-29', pageviews: '2' }
    const march = { day: '2028-03-01', pageviews: '1' }
    const control = { day: '2028-03-02', pageviews: '1' }
    const social = { channel: 'SOCIAL', views: '2' }
    const direct = { channel: 'DIRECT', views: '1' }
    const search = { channel: 'ORGANIC_SEARCH', views: '1' }

    await record(a, 'REFERRAL', 'FORM_START')
    at('2028-02-29T10:00:00Z')
    await reports(a, [], [])
    await rollup(a, zero)
    await record(a, 'SOCIAL')
    at('2028-03-01T07:59:59+08:00')
    await record(a, 'SOCIAL')
    // Owner-approved 2026-12-28 (B2): today's realtime PAGE_VIEW count shows
    // as a partial row ahead of closed-day history, like unique-visitors.
    await reports(a, [{ ...leap, partial: true }, zero], [])

    at('2028-03-01T08:00:01+08:00')
    await record(a, 'DIRECT')
    // 来源按已闭日明细计算，日表仅在显式汇总后补入；没有汇总的 2 月 28 日不补零。
    await reports(a, [{ ...march, partial: true }, zero], [social])
    await rollup(a, leap)
    // Leap summary landed while today (Mar 1) is still partial: no double count.
    await reports(a, [{ ...march, partial: true }, leap, zero], [social])
    at('2028-03-02T12:00:00Z')
    await record(b, 'ORGANIC_SEARCH')
    await rollup(a, march)
    await reports(a, [march, leap, zero], [social, direct])
    await reports(b, [{ ...control, partial: true }], [])
    at('2028-03-03T12:00:00Z')
    await rollup(b, control)
    await reports(b, [control], [search])

    const saved = await history(a)
    const other = await history(b)
    expect(saved.totals).toMatchObject([zero, leap, march].map(({ day, pageviews }) => ({ day, value: pageviews })))
    expect(saved.events).toEqual([
      { part: 'analytics_event_2028_02', event_type: 'FORM_START', channel: 'REFERRAL', day: zero.day },
      { part: 'analytics_event_2028_02', event_type: 'PAGE_VIEW', channel: 'SOCIAL', day: leap.day },
      { part: 'analytics_event_2028_02', event_type: 'PAGE_VIEW', channel: 'SOCIAL', day: leap.day },
      { part: 'analytics_event_2028_03', event_type: 'PAGE_VIEW', channel: 'DIRECT', day: march.day },
    ])

    at('2028-03-28T23:59:59Z')
    await reports(a, [march, leap, zero], [social, direct])
    at('2028-03-30T23:59:59Z')
    await reports(a, [march, leap], [social, direct])
    at('2028-03-31T00:00:01Z')
    await reports(a, [march], [direct])
    at('2028-04-01T00:00:01Z')
    await reports(a, [], [])
    await reports(b, [control], [search])
    expect(await history(a)).toEqual(saved)
    expect(await history(b)).toEqual(other)
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
    outbound.mockRestore()
    await t.close()
  }
}, 120_000)
