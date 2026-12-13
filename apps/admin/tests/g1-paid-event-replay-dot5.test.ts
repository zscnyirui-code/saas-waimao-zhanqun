// G1-01/05/06: stored promotion observations only. The synthetic transactions below
// are not an Umami importer; exercise the real partition key, owner GET and worker.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { rollupStoredPageviewsForUtcDay } from '@platform/db-repositories/analytics-rollup'
import { expect, it, vi } from 'vitest'
import { GET } from '@/app/api/analytics/traffic-sources/route'
import { createDb } from '../../../packages/db/src/client.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

type Owner = { tenantId: string; userId: string }
type Observation = { key: string; at: string; channel: string }
type Source = { channel: string; views: string }

it('does not inflate paid views after an offset-equivalent replay, but counts distinct keys, instants and merchants', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Stored observations only'))
  try {
    const a = { tenantId: randomUUID(), userId: randomUUID() }
    const b = { tenantId: randomUUID(), userId: randomUUID() }
    const [dates] = (
      await t.admin.query<{ day: string; tomorrow: string }>(`
      SELECT (d - 4)::text AS day, (d - 3)::text AS tomorrow
      FROM (SELECT (now() AT TIME ZONE 'UTC')::date AS d) clock`)
    ).rows
    if (!dates) throw new Error('Missing UTC fixture dates')
    const { day, tomorrow } = dates
    await t.admin.transaction(async (tx) => {
      await tx.query('SELECT analytics_event_create_partition($1::date)', [day])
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

    const admin = createDb(t.appDriver, { entry: 'admin' })
    const worker = createDb(t.appDriver, { entry: 'worker' })
    getDb.mockResolvedValue(admin)
    const store = (owner: Owner, ...events: Observation[]) =>
      t.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        for (const event of events) {
          const result = await tx.query(
            `
          INSERT INTO analytics_event(tenant_id, event_type, event_key, occurred_at, channel, visitor_hash, page_path)
          VALUES ($1,'PAGE_VIEW',$2,$3::timestamptz,$4,repeat('a',64),'/catalog')`,
            [owner.tenantId, event.key, event.at, event.channel],
          )
          expect(result.rowCount).toBe(1)
        }
      })
    async function check(owner: Owner, sources: Source[]) {
      const views = sources.reduce((sum, source) => sum + Number(source.views), 0)
      currentSession.mockResolvedValueOnce(owner)
      const response = await GET(new Request('https://merchant.example.test/api/analytics/traffic-sources'))
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      expect(await response.json()).toEqual({ sources })
      expect(await rollupStoredPageviewsForUtcDay(worker, { tenantId: owner.tenantId, utcDay: day, runId: randomUUID() })).toEqual({ pageviews: String(views) })
      return admin.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const events = await tx.query(`SELECT id,event_key,occurred_at,channel FROM analytics_event WHERE tenant_id=$1 ORDER BY occurred_at,event_key`, [
          owner.tenantId,
        ])
        const daily = await tx.query(
          `SELECT id,day,value::text,updated_at FROM analytics_daily
          WHERE tenant_id=$1 AND metric='PAGEVIEWS' AND dimension='TOTAL'`,
          [owner.tenantId],
        )
        expect(events.rows).toHaveLength(views)
        expect(daily.rows).toMatchObject([{ day, value: String(views) }])
        return { events: events.rows, daily: daily.rows }
      })
    }

    const initial = { key: 'campaign:original', at: `${day}T20:30:00.123Z`, channel: 'PAID' }
    const replay = { ...initial, at: `${tomorrow}T04:30:00.123+08:00` }
    const distinctKey = { ...initial, key: 'campaign:second' }
    const distinctTime = { ...initial, at: `${day}T20:30:00.124Z` }
    const one = [{ channel: 'PAID', views: '1' }]
    const other = [{ channel: 'ORGANIC_SEARCH', views: '1' }, ...one]
    await store(a, initial)
    await store(b, initial, { ...initial, key: 'search:other', channel: 'ORGANIC_SEARCH' })
    const baseline = await check(a, one)
    const control = await check(b, other)

    // The first insert succeeds in this transaction. The second represents
    // exactly the original instant, despite the next calendar date at UTC+8.
    await expect(store(a, distinctKey, replay)).rejects.toMatchObject({ code: '23505' })
    expect(await check(a, one)).toEqual(baseline)

    // The rolled-back key can now be recorded. Reusing the original key
    // one millisecond later is also a different observation under 0800.
    await store(a, distinctKey)
    await check(a, [{ channel: 'PAID', views: '2' }])
    await store(a, distinctTime)
    const final = await check(a, [{ channel: 'PAID', views: '3' }])
    expect(final.events).toContainEqual(baseline.events[0])
    expect(await check(b, other)).toEqual(control)
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    outbound.mockRestore()
    await t.close()
  }
}, 120_000)
