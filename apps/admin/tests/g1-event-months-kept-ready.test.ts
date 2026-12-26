// G1-06：事件表按月分区。服务器每小时跑的任务要把当前月和下个月的分区建好，否则到了没有分区的月份，
// 买家站的浏览一条也记不下来。这里把分区删掉，模拟迁移预建的几个月已经用完。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { sendDueWeeklyReports } from '@/server/weekly-report-send'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('page view storage in later months', () => {
  let tdb: TestDb
  let tenantId = ''
  // 任务每小时都跑；周二没有周报要发
  const hourlyJob = () => sendDueWeeklyReports(createEntryDb(tdb.appDriver, 'worker'), new Date('2026-12-22T01:00:00Z'))
  const buyerVisit = () =>
    createEntryDb(tdb.appDriver, 'edge').asPublic({ tenantId }, (tx) =>
      tx.query<{ ok: boolean }>('SELECT edge_record_public_pageview($1::uuid, $2, $3) AS ok', [tenantId, '/products', '']),
    )
  const months = async () => {
    const { rows } = await tdb.admin.transaction((tx) =>
      tx.query<{ month: number }>(
        `SELECT m AS month FROM generate_series(0, 1) m
          WHERE to_regclass('public.analytics_event_' || to_char((now() AT TIME ZONE 'UTC') + make_interval(months => m), 'YYYY_MM')) IS NOT NULL
          ORDER BY 1`,
      ),
    )
    return rows.map((r) => Number(r.month))
  }

  beforeAll(async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    tdb = await createTestDb()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const t = await tx.query<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ('later', 'later', 'later', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      )
      tenantId = String(t.rows[0]?.id)
    })
    await tdb.admin.transaction(async (tx) => {
      await tx.query(`DO $$ DECLARE r record; BEGIN
        FOR r IN SELECT inhrelid::regclass AS part FROM pg_inherits WHERE inhparent = 'analytics_event'::regclass LOOP
          EXECUTE format('DROP TABLE %s', r.part);
        END LOOP; END $$`)
    })
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('records buyer visits again once the hourly job has run, and may run any number of times', async () => {
    expect(await months()).toEqual([])
    await expect(buyerVisit()).rejects.toThrow(/no partition/)

    await hourlyJob()
    expect(await months()).toEqual([0, 1])
    expect((await buyerVisit()).rows).toEqual([{ ok: true }])

    await hourlyJob()
    expect(await months()).toEqual([0, 1])
    const stored = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM analytics_event WHERE tenant_id = $1', [tenantId])).rows
    })
    expect(stored).toEqual([{ n: 1 }])
  })
})
