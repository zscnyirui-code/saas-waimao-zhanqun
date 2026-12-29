import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

import { GET as conversion } from '@/app/api/analytics/conversion-summary/route'
import { GET as home } from '@/app/api/merchant/home/summary/route'
import { HOME_STAT_DESCRIPTORS, resolveFallbackStatFromHttp, resolveSummaryFromHttp } from '@/app/dashboard-summary/home-summary-model'

const STAFF = '00000000-0000-4000-8000-000000000000'
const base = 'https://admin.example.test'
function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing fixture or descriptor')
  return value
}
const descriptor = required(HOME_STAT_DESCRIPTORS.find((d) => d.key === 'conversionRate'))
type Session = { tenantId: string; userId: string }
let tdb: TestDb
let A: Session
let B: Session

describe('Track 2 #024 actual dashboard conversion coverage', () => {
  beforeAll(async () => {
    tdb = await createTestDb()
    const sessions = await tdb.db.asPlatform({ staffId: STAFF, reason: 'isolated dashboard coverage fixture' }, async (tx) => {
      const pack = required((await tx.query<{ pack_code: string; version: string }>('SELECT pack_code, version FROM pack_version LIMIT 1')).rows[0])
      const made: Session[] = []
      for (const suffix of ['a', 'b']) {
        const tenantId = required(
          (
            await tx.query<{ id: string }>(
              "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ($1, 'Fixture', 'Fixture', 'SG', $2, $3, 'ACTIVE') RETURNING id::text AS id",
              ['t2-024-' + suffix, pack.pack_code, pack.version],
            )
          ).rows[0],
        ).id
        const userId = required(
          (
            await tx.query<{ id: string }>("INSERT INTO user_account (email, display_name) VALUES ($1, 'Fixture') RETURNING id::text AS id", [
              't2-024-' + suffix + '@example.test',
            ])
          ).rows[0],
        ).id
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1,$2,'OWNER','ACTIVE')", [tenantId, userId])
        made.push({ tenantId, userId })
      }
      return made
    })
    A = required(sessions[0])
    B = required(sessions[1])
    getDb.mockResolvedValue(tdb.db)
  }, 60_000)
  afterAll(async () => {
    await tdb?.close()
  })
  beforeEach(async () => {
    currentSession.mockResolvedValue(A)
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'isolated reset' }, (tx) =>
      tx.query('DELETE FROM analytics_daily WHERE tenant_id IN ($1,$2)', [A.tenantId, B.tenantId]),
    )
  })
  async function day(s: Session, offset: number, visits: number | null, inquiries: number | null) {
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'isolated aggregate fixture' }, async (tx) => {
      for (const [metric, amount] of [
        ['VISITORS', visits],
        ['INQUIRIES', inquiries],
      ] as const) {
        if (amount !== null)
          await tx.query(
            "INSERT INTO analytics_daily (tenant_id, day, metric, dimension, dimension_value, value) VALUES ($1,(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date-$2::int,$3,'TOTAL','',$4)",
            [s.tenantId, offset, metric, amount],
          )
      }
    })
  }
  async function check(expected: number | null, paired: number, status: string, s = A) {
    currentSession.mockResolvedValue(s)
    const res = await conversion(new Request(base + descriptor.fallbackEndpoint))
    expect(res.status).toBe(200)
    const body = await res.json()
    // Owner-approved 2026-12-28 (B3): home and conversion-summary share one
    // algorithm/default; coverage is disclosed, not hidden behind a null.
    expect(body).toMatchObject({ coverage: 'observed', windowDays: 7, pairedDaysCount: paired, seriesStatus: status, value: expected, rate: expected })
    expect(resolveFallbackStatFromHttp(descriptor, res.status, body).value).toBe(expected)
    const primary = await home(new Request(base + '/api/merchant/home/summary'))
    expect(primary.status).toBe(200)
    const payload = await primary.json()
    expect(payload.stats.conversionRate).toBe(expected)
    expect(payload.conversionCoverage).toMatchObject({ coverage: 'observed', pairedDaysCount: paired, windowDays: 7, seriesStatus: status })
    expect(resolveSummaryFromHttp(primary.status, payload).stats.conversionRate.value).toBe(expected)
  }
  it('one of seven recorded days shows the paired-day rate labeled PARTIAL_COVERAGE, identically on home and conversion-summary', async () => {
    await day(A, 1, 10, 2)
    await check(20, 1, 'PARTIAL_COVERAGE')
    // Explicit strict whole-window coverage still refuses a partial window.
    const strict = await conversion(new Request(base + '/api/analytics/conversion-summary?window=7d&coverage=complete'))
    expect(strict.status).toBe(200)
    expect(await strict.json()).toMatchObject({ coverage: 'complete', pairedDaysCount: 1, seriesStatus: 'PARTIAL_OVERLAP', rate: null, value: null })
  })
  it('all seven completed days with explicit zeros are genuinely zero, and foreign/incomplete days cannot count', async () => {
    for (let d = 1; d <= 7; d++) await day(A, d, 10, 0)
    await day(A, 0, 100, 100)
    await day(A, 8, 100, 100)
    await day(B, 1, 17, 4)
    await check(0, 7, 'COMPLETE')
    await check(23.53, 1, 'PARTIAL_COVERAGE', B)
    currentSession.mockResolvedValue(A)
    const spoof = await conversion(new Request(base + descriptor.fallbackEndpoint + '&tenantId=' + B.tenantId))
    expect(await spoof.json()).toMatchObject({ rate: 0, pairedDaysCount: 7 })
    const invalid = await conversion(new Request(base + descriptor.fallbackEndpoint + '&coverage=complete&coverage=observed'))
    expect(invalid.status).toBe(400)
    const persisted = await tdb.db.asPlatform({ staffId: STAFF, reason: 'verify read-only aggregate rows' }, (tx) =>
      tx.query<{ count: number }>('SELECT count(*)::int AS count FROM analytics_daily WHERE tenant_id=$1', [B.tenantId]),
    )
    expect(persisted.rows).toEqual([{ count: 2 }])
    currentSession.mockResolvedValue({ tenantId: B.tenantId, userId: A.userId })
    expect((await conversion(new Request(base + descriptor.fallbackEndpoint))).status).toBe(403)
  })
  it('full window with positive visits computes real rate; zero denominator remains null', async () => {
    for (let d = 1; d <= 7; d++) {
      await day(A, d, 10, 2)
      await day(B, d, 0, 0)
    }
    await check(20, 7, 'COMPLETE')
    await check(null, 7, 'ZERO_DENOMINATOR', B)
  })
  it('one unpaired and six paired days stay partial; missing series and anonymous requests fail closed', async () => {
    for (let d = 1; d <= 6; d++) await day(A, d, 10, 2)
    await day(A, 7, 10, null)
    await check(null, 6, 'PARTIAL_OVERLAP')
    await check(null, 0, 'INCOMPLETE_SERIES', B)
    currentSession.mockResolvedValue(null)
    expect((await conversion(new Request(base + descriptor.fallbackEndpoint))).status).toBe(401)
    expect((await home(new Request(base + '/api/merchant/home/summary'))).status).toBe(401)
  })
})
