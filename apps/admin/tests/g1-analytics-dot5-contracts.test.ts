import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mockCurrentSession = vi.fn()
const mockGetDb = vi.fn()

vi.mock('@/server/session', () => ({
  currentSession: () => mockCurrentSession(),
}))

vi.mock('@/server/db', () => ({
  getDb: () => mockGetDb(),
}))

import { GET as getConversionSummary } from '@/app/api/analytics/conversion-summary/route'
import { GET as getUniqueVisitors } from '@/app/api/analytics/unique-visitors/route'
import { HOME_STAT_DESCRIPTORS, resolveFallbackStatFromHttp, resolveSummaryFromHttp } from '@/app/dashboard-summary/home-summary-model'

const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'
const UV_DESC = HOME_STAT_DESCRIPTORS.find((d) => d.key === 'uniqueVisitors') ?? HOME_STAT_DESCRIPTORS[3]
const CONV_DESC = HOME_STAT_DESCRIPTORS.find((d) => d.key === 'conversionRate') ?? HOME_STAT_DESCRIPTORS[1]

describe('Dot5 #1862 G1 analytics API & dashboard summary card contracts (real PGlite)', () => {
  let tdb: TestDb
  let tenantId = ''
  let userId = ''

  beforeAll(async () => {
    tdb = await createTestDb()
    const seeded = await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'seed g1 analytics dot5 test' }, async (tx) => {
      const pv = (await tx.query<{ pack_code: string; version: string }>('SELECT pack_code, version FROM pack_version LIMIT 1')).rows[0]
      let pack = pv?.pack_code ?? 'lighting'
      let ver = pv?.version ?? '1.0.0'
      if (!pv) {
        await tx.query("INSERT INTO industry_pack (code, name_zh, name_en) VALUES ('lighting', '照明', 'Lighting') ON CONFLICT DO NOTHING")
        await tx.query("INSERT INTO pack_version (pack_code, version, spec) VALUES ('lighting', '1.0.0', '{}'::jsonb) ON CONFLICT DO NOTHING")
      } else {
        pack = pv.pack_code
        ver = pv.version
      }
      const tRes = await tx.query<{ id: string }>(
        "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('g1-dot5-tenant', 'G1 Dot5 Co', '统计测试商户', 'SG', $1, $2, 'ACTIVE') RETURNING id::text AS id",
        [pack, ver],
      )
      const uRes = await tx.query<{ id: string }>(
        "INSERT INTO user_account (email, display_name) VALUES ('g1-owner@example.com', 'G1 Owner') RETURNING id::text AS id",
      )
      const t = tRes.rows[0]?.id ?? ''
      const u = uRes.rows[0]?.id ?? ''
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [t, u])
      return { t, u }
    })
    tenantId = seeded.t
    userId = seeded.u
  }, 60_000)

  afterAll(async () => {
    await tdb.close()
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    mockCurrentSession.mockResolvedValue({ tenantId, userId })
    mockGetDb.mockResolvedValue(tdb.db)
    await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'reset analytics_daily between cases' }, async (tx) => {
      await tx.query('DELETE FROM analytics_daily WHERE tenant_id = $1::uuid', [tenantId])
    })
  })

  async function seedDailyOffset(daysAgo: number, metric: 'VISITORS' | 'INQUIRIES' | 'VALID_INQUIRIES', value: number) {
    await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'seed analytics_daily row' }, async (tx) => {
      await tx.query(
        `INSERT INTO analytics_daily (tenant_id, day, metric, dimension, dimension_value, value)
         VALUES ($1::uuid, (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - $2::int, $3, 'TOTAL', '', $4)`,
        [tenantId, daysAgo, metric, value],
      )
    })
  }

  it('two days [1, 1]: reports dailyUniqueVisitorSum=2, keeps multi-day periodUniqueVisitors=null, and aligns value=2 with home summary daily-visitors-added contract', async () => {
    await seedDailyOffset(1, 'VISITORS', 1)
    await seedDailyOffset(2, 'VISITORS', 1)

    const res = await getUniqueVisitors(new Request('https://admin.example.test/api/analytics/unique-visitors?window=7d'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.dailyUniqueVisitorSum).toBe(2)
    expect(body.daysReported).toBe(2)
    expect(body.periodUniqueAvailable).toBe(false)
    expect(body.periodUniqueVisitors).toBeNull()
    expect(body.uniqueVisitors).toBe(2)
    expect(body.value).toBe(2)

    if (UV_DESC) {
      const fallbackCell = resolveFallbackStatFromHttp(UV_DESC, res.status, body)
      expect(fallbackCell.value).toBe(2)
      expect(fallbackCell.status).toBe('ready')
    }
    const vm = resolveSummaryFromHttp(200, { stats: { uniqueVisitors: body } })
    expect(vm.stats.uniqueVisitors.value).toBe(2)
    expect(vm.stats.uniqueVisitors.status).toBe('ready')
  })

  it('distinguishes 10 visitors + missing inquiry row (INCOMPLETE_SERIES, null) vs measured zero (PARTIAL_COVERAGE 1/7 days, 0%) on API & card', async () => {
    await seedDailyOffset(1, 'VISITORS', 10)

    const missingRes = await getConversionSummary(new Request('https://admin.example.test/api/analytics/conversion-summary?window=7d'))
    expect(missingRes.status).toBe(200)
    const missingBody = await missingRes.json()
    expect(missingBody.seriesStatus).toBe('INCOMPLETE_SERIES')
    expect(missingBody.visitors).toBe(10)
    expect(missingBody.inquiries).toBeNull()
    expect(missingBody.rate).toBeNull()
    expect(missingBody.value).toBeNull()

    if (CONV_DESC) {
      const missingFallback = resolveFallbackStatFromHttp(CONV_DESC, missingRes.status, missingBody)
      expect(missingFallback.value).toBeNull()
      expect(missingFallback.status).toBe('unconnected')
    }
    const missingVm = resolveSummaryFromHttp(200, { stats: { conversionRate: missingBody } })
    expect(missingVm.stats.conversionRate.value).toBeNull()
    expect(missingVm.stats.conversionRate.status).toBe('unconnected')

    await seedDailyOffset(1, 'INQUIRIES', 0)
    const zeroRes = await getConversionSummary(new Request('https://admin.example.test/api/analytics/conversion-summary?window=7d'))
    expect(zeroRes.status).toBe(200)
    const zeroBody = await zeroRes.json()
    expect(zeroBody.seriesStatus).toBe('PARTIAL_COVERAGE')
    expect(zeroBody.visitors).toBe(10)
    expect(zeroBody.inquiries).toBe(0)
    expect(zeroBody.conversionRateBps).toBe(0)
    expect(zeroBody.rate).toBe(0)
    expect(zeroBody.value).toBe(0)

    if (CONV_DESC) {
      const zeroFallback = resolveFallbackStatFromHttp(CONV_DESC, zeroRes.status, zeroBody)
      expect(zeroFallback.status).toBe('ready')
      expect(zeroFallback.value).toBe(0)
    }
    const zeroVm = resolveSummaryFromHttp(200, { stats: { conversionRate: zeroBody } })
    expect(zeroVm.stats.conversionRate.status).toBe('ready')
    expect(zeroVm.stats.conversionRate.value).toBe(0)
  })

  it('refuses whole-window ratio on partially overlapping series (PARTIAL_OVERLAP -> null)', async () => {
    await seedDailyOffset(1, 'VISITORS', 10)
    await seedDailyOffset(1, 'INQUIRIES', 2)
    await seedDailyOffset(2, 'INQUIRIES', 3)

    const res = await getConversionSummary(new Request('https://admin.example.test/api/analytics/conversion-summary?window=7d'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.seriesStatus).toBe('PARTIAL_OVERLAP')
    expect(body.pairedDaysCount).toBe(1)
    expect(body.visitorDaysCount).toBe(1)
    expect(body.inquiryDaysCount).toBe(2)
    expect(body.conversionRateBps).toBeNull()
    expect(body.rate).toBeNull()
    expect(body.value).toBeNull()

    if (CONV_DESC) {
      expect(resolveFallbackStatFromHttp(CONV_DESC, res.status, body).value).toBeNull()
    }
    const vm = resolveSummaryFromHttp(200, { stats: { conversionRate: body } })
    expect(vm.stats.conversionRate.value).toBeNull()
  })

  it('returns null on explicit zero denominator (0 visitors, 0 inquiries)', async () => {
    await seedDailyOffset(1, 'VISITORS', 0)
    await seedDailyOffset(1, 'INQUIRIES', 0)

    const res = await getConversionSummary(new Request('https://admin.example.test/api/analytics/conversion-summary?window=7d'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.seriesStatus).toBe('ZERO_DENOMINATOR')
    expect(body.visitors).toBe(0)
    expect(body.inquiries).toBe(0)
    expect(body.rate).toBeNull()
    expect(body.value).toBeNull()
  })

  it('enforces exact 7d, 14d, and 30d completed UTC day boundaries and rejects invalid window values with 400', async () => {
    for (const d of [0, 7, 8, 14, 15, 30, 31]) {
      await seedDailyOffset(d, 'VISITORS', 10)
      await seedDailyOffset(d, 'INQUIRIES', 1)
    }

    const r7 = await (await getConversionSummary(new Request('https://admin.example.test/api/analytics/conversion-summary?window=7d'))).json()
    expect(r7.windowDays).toBe(7)
    expect(r7.pairedDaysCount).toBe(1)
    expect(r7.visitors).toBe(10)
    expect(r7.rate).toBe(10)

    const r14 = await (await getConversionSummary(new Request('https://admin.example.test/api/analytics/conversion-summary?window=14d'))).json()
    expect(r14.windowDays).toBe(14)
    expect(r14.pairedDaysCount).toBe(3)
    expect(r14.visitors).toBe(30)

    const r30 = await (await getConversionSummary(new Request('https://admin.example.test/api/analytics/conversion-summary?window=30d'))).json()
    expect(r30.windowDays).toBe(30)
    expect(r30.pairedDaysCount).toBe(5)
    expect(r30.visitors).toBe(50)

    const bad = await getUniqueVisitors(new Request('https://admin.example.test/api/analytics/unique-visitors?window=99d'))
    expect(bad.status).toBe(400)
  })
})
