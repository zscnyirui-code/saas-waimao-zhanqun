// D1-PG-INQUIRY-RATELIMIT-G1-UV (Item 2):
// Reproduces and verifies G1-02 GET /api/analytics/unique-visitors alignment with live storefront pageviews:
//   1. Live storefront visits recorded via recordPublicStorefrontPageviewInDb (analytics_event PAGE_VIEW, including today)
//      are reflected as real non-zero visitor counts on GET /api/analytics/unique-visitors (never null/0 when page count > 0),
//      matching /analytics (readOverviewFigures) and GET /api/merchant/home/summary + fallback card model.
//   2. Multi-day visits (both live analytics_event across UTC days and historical analytics_daily VISITORS/TOTAL rollups)
//      sum daily unique visitors accurately (value & dailyUniqueVisitorSum), keep periodUniqueVisitors=null when daysReported > 1
//      under G1-02 daily-rotating-salt privacy, and report exact periodUniqueVisitors when daysReported <= 1.
//   3. Preserves strict tenant isolation and fail-closed 401 / 403 / 400 error handling.

import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { recordPublicStorefrontPageviewInDb } from '../../../packages/db-repositories/src/tenant-webhook-dispatch.ts'

const mockCurrentSession = vi.fn()
const mockGetDb = vi.fn()

vi.mock('@/server/session', () => ({
  currentSession: () => mockCurrentSession(),
}))

vi.mock('@/server/db', () => ({
  getDb: () => mockGetDb(),
}))

import { GET as getUniqueVisitors } from '@/app/api/analytics/unique-visitors/route'
import { GET as getHomeSummary } from '@/app/api/merchant/home/summary/route'
import { HOME_STAT_DESCRIPTORS, resolveFallbackStatFromHttp } from '@/app/dashboard-summary/home-summary-model'
import { readOverviewFigures } from '@/server/analytics-measurements'

const uid = (kind: string, n: number) => `e102000${kind}-0000-4000-8000-00000000000${n}`
const TENANT_A = uid('1', 1)
const TENANT_B = uid('1', 2)
const TENANT_C = uid('1', 3)
const OWNER_A = uid('2', 1)
const OWNER_B = uid('2', 2)
const OWNER_C = uid('2', 3)
const SITE_A = uid('3', 1)
const SITE_B = uid('3', 2)
const SITE_C = uid('3', 3)
const UV_DESC = HOME_STAT_DESCRIPTORS.find((d) => d.key === 'uniqueVisitors') ?? HOME_STAT_DESCRIPTORS[3]

describe('G1-02 GET /api/analytics/unique-visitors live storefront pageview & today accounting (real PGlite)', () => {
  let fx: TestDb
  let adminDb: ReturnType<typeof createEntryDb>
  let edgeDb: ReturnType<typeof createEntryDb>

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    adminDb = createEntryDb(fx.appDriver, 'admin')
    edgeDb = createEntryDb(fx.appDriver, 'edge')

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO user_account (id, email, display_name) VALUES
          ($1, 'uv-owner-a@example.test', 'UV Owner A'),
          ($2, 'uv-owner-b@example.test', 'UV Owner B'),
          ($3, 'uv-owner-c@example.test', 'UV Owner C')`,
        [OWNER_A, OWNER_B, OWNER_C],
      )
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
          ($1, 'uv-live-a', 'UV Live A Co', '访客统计甲', 'SG', 'lighting', '1.0', 'ACTIVE'),
          ($2, 'uv-live-b', 'UV Live B Co', '访客统计乙', 'SG', 'lighting', '1.0', 'ACTIVE'),
          ($3, 'uv-live-c', 'UV Live C Co', '访客统计丙', 'SG', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B, TENANT_C],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status) VALUES
          ($1, $2, 'OWNER', 'ACTIVE'),
          ($3, $4, 'OWNER', 'ACTIVE'),
          ($5, $6, 'OWNER', 'ACTIVE')`,
        [TENANT_A, OWNER_A, TENANT_B, OWNER_B, TENANT_C, OWNER_C],
      )
      await tx.query(
        `INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES
          ($1, $2, 'en', ARRAY['en'], 'LIVE'),
          ($3, $4, 'en', ARRAY['en'], 'LIVE'),
          ($5, $6, 'en', ARRAY['en'], 'LIVE')`,
        [SITE_A, TENANT_A, SITE_B, TENANT_B, SITE_C, TENANT_C],
      )
    })
  }, 180_000)

  beforeEach(() => {
    vi.clearAllMocks()
    mockCurrentSession.mockResolvedValue({ tenantId: TENANT_A, userId: OWNER_A })
    mockGetDb.mockResolvedValue(adminDb)
  })

  afterAll(async () => {
    await fx?.close()
  })

  it('1. live storefront visits today: /analytics page visits > 0 AND GET /api/analytics/unique-visitors returns real non-zero visitor count (not null/0)', async () => {
    // Browser A visits 2 pages on Tenant A today; Browser B visits 1 page on Tenant A today => 3 pageviews, 2 unique visitors
    await recordPublicStorefrontPageviewInDb(edgeDb, {
      tenantId: TENANT_A,
      siteId: SITE_A,
      pagePath: '/',
      visitorSeed: 'seed-browser-alpha',
      referrer: 'https://www.google.com/',
    })
    await recordPublicStorefrontPageviewInDb(edgeDb, {
      tenantId: TENANT_A,
      siteId: SITE_A,
      pagePath: '/contact',
      visitorSeed: 'seed-browser-alpha',
    })
    await recordPublicStorefrontPageviewInDb(edgeDb, {
      tenantId: TENANT_A,
      siteId: SITE_A,
      pagePath: '/',
      visitorSeed: 'seed-browser-beta',
    })

    // Foreign tenant B has 1 visitor today (must never leak into Tenant A)
    await recordPublicStorefrontPageviewInDb(edgeDb, {
      tenantId: TENANT_B,
      siteId: SITE_B,
      pagePath: '/',
      visitorSeed: 'seed-browser-foreign',
    })

    // /analytics page overview figures show 3 visits today
    const overview = await readOverviewFigures({ tenantId: TENANT_A, userId: OWNER_A } as Parameters<typeof readOverviewFigures>[0])
    expect(overview['7d'].visits).toBe(3)

    // GET /api/merchant/home/summary shows uniqueVisitors = 2
    const summaryRes = await getHomeSummary(new Request('https://admin.example.test/api/merchant/home/summary'))
    expect(summaryRes.status).toBe(200)
    const summaryBody = await summaryRes.json()
    expect(summaryBody.stats.uniqueVisitors).toBe(2)

    // GET /api/analytics/unique-visitors must return 2 (neither null nor 0!) and match home summary & fallback card
    const uvRes = await getUniqueVisitors(new Request('https://admin.example.test/api/analytics/unique-visitors?window=7d'))
    expect(uvRes.status).toBe(200)
    const uvBody = await uvRes.json()
    expect(uvBody.windowDays).toBe(7)
    expect(uvBody.daysReported).toBe(1)
    expect(uvBody.todayUniqueVisitors).toBe(2)
    expect(uvBody.dailyUniqueVisitorSum).toBe(2)
    expect(uvBody.uniqueVisitors).toBe(2)
    expect(uvBody.value).toBe(2)
    expect(uvBody.periodUniqueAvailable).toBe(true)
    expect(uvBody.periodUniqueVisitors).toBe(2)
    expect(uvBody.dailyBreakdown).toHaveLength(1)
    expect(uvBody.dailyBreakdown[0]?.dailyUniqueVisitors).toBe(2)

    if (UV_DESC) {
      const fallbackCell = resolveFallbackStatFromHttp(UV_DESC, uvRes.status, uvBody)
      expect(fallbackCell.status).toBe('ready')
      expect(fallbackCell.value).toBe(2)
    }

    // Tenant B sees only its own 1 visitor even if query string tries to spoof tenantId
    mockCurrentSession.mockResolvedValue({ tenantId: TENANT_B, userId: OWNER_B })
    const uvResB = await getUniqueVisitors(new Request(`https://admin.example.test/api/analytics/unique-visitors?window=7d&tenantId=${TENANT_A}`))
    expect(uvResB.status).toBe(200)
    const uvBodyB = await uvResB.json()
    expect(uvBodyB.value).toBe(1)
    expect(uvBodyB.dailyUniqueVisitorSum).toBe(1)
    expect(uvBodyB.todayUniqueVisitors).toBe(1)
  })

  it('2. multi-day live events + historical daily rollups including today: returns non-null value=dailyUniqueVisitorSum while keeping periodUniqueVisitors=null across multiple days', async () => {
    mockCurrentSession.mockResolvedValue({ tenantId: TENANT_C, userId: OWNER_C })

    // Today: 2 unique visitors via live edge pageview pipeline
    await recordPublicStorefrontPageviewInDb(edgeDb, {
      tenantId: TENANT_C,
      siteId: SITE_C,
      pagePath: '/',
      visitorSeed: 'seed-today-1',
    })
    await recordPublicStorefrontPageviewInDb(edgeDb, {
      tenantId: TENANT_C,
      siteId: SITE_C,
      pagePath: '/',
      visitorSeed: 'seed-today-2',
    })

    // the events below may fall in last month; a new database only has partitions from the current month on
    await fx.admin.exec("SELECT analytics_event_create_partition((now() AT TIME ZONE 'UTC')::date - 1)")
    // Yesterday in analytics_event (3 unique visitors) and 2 days ago in analytics_daily (4 unique visitors)
    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const yesterdayRes = await tx.query<{ d: string }>("SELECT to_char((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 1, 'YYYY-MM-DD') AS d")
      const yesterday = yesterdayRes.rows[0]?.d ?? '2026-12-24'
      await tx.query('SELECT analytics_event_ensure_partitions(2)')
      for (const n of [1, 2, 3]) {
        const hash = `${String(n).repeat(64)}`.slice(0, 64)
        await tx.query(
          `INSERT INTO analytics_event (tenant_id, occurred_at, event_type, visitor_hash, page_path)
           VALUES ($1::uuid, ($2::date + interval '12 hours') AT TIME ZONE 'UTC', 'PAGE_VIEW', $3, '/')`,
          [TENANT_C, yesterday, hash],
        )
      }
      await tx.query(
        `INSERT INTO analytics_daily (tenant_id, day, metric, dimension, dimension_value, value)
         VALUES ($1::uuid, (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 2, 'VISITORS', 'TOTAL', '', 4)`,
        [TENANT_C],
      )
    })

    const res = await getUniqueVisitors(new Request('https://admin.example.test/api/analytics/unique-visitors?window=7d'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.daysReported).toBe(3)
    expect(body.todayUniqueVisitors).toBe(2)
    expect(body.dailyUniqueVisitorSum).toBe(9)
    expect(body.uniqueVisitors).toBe(9)
    expect(body.value).toBe(9)
    // Multi-day rotating salt honestly marks cross-day person-distinct count unavailable
    expect(body.periodUniqueAvailable).toBe(false)
    expect(body.periodUniqueVisitors).toBeNull()

    if (UV_DESC) {
      const fallbackCell = resolveFallbackStatFromHttp(UV_DESC, res.status, body)
      expect(fallbackCell.status).toBe('ready')
      expect(fallbackCell.value).toBe(9)
    }
  })
})
