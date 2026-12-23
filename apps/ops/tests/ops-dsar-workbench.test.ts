import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mockGetOpsDb = vi.fn()
const mockCurrentOpsCookieSession = vi.fn()

vi.mock('@/server/db', () => ({
  hasConfiguredOpsDatabase: () => true,
  getOpsDb: () => mockGetOpsDb(),
}))

vi.mock('@/server/ops-api-http', () => ({
  currentOpsCookieSession: () => mockCurrentOpsCookieSession(),
}))

import { loadOpsLiveSectionData } from '@/server/ops-workbench-loader'

const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'

describe('Track 3 ops-workbench-loader reads real data_subject_request table (real PGlite)', () => {
  let tdb: TestDb
  let openId1 = ''
  let openId2 = ''

  beforeAll(async () => {
    tdb = await createTestDb()
    const seeded = await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'seed ops dsar test' }, async (tx) => {
      const pv = (await tx.query<{ pack_code: string; version: string }>('SELECT pack_code, version FROM pack_version LIMIT 1')).rows[0]
      const pack = pv?.pack_code ?? 'lighting'
      const ver = pv?.version ?? '1.0.0'
      if (!pv) {
        await tx.query("INSERT INTO industry_pack (code, name_zh, name_en) VALUES ('lighting', '照明', 'Lighting') ON CONFLICT DO NOTHING")
        await tx.query("INSERT INTO pack_version (pack_code, version, spec) VALUES ('lighting', '1.0.0', '{}'::jsonb) ON CONFLICT DO NOTHING")
      }
      const tid =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('ops-dsar-t1', 'Ops DSAR T1', '合规测试租户', 'DE', $1, $2, 'ACTIVE') RETURNING id::text AS id",
            [pack, ver],
          )
        ).rows[0]?.id ?? ''

      const handlerId =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO user_account (email, display_name) VALUES ('dsar-handler@ops.test', 'Ops Handler') RETURNING id::text AS id",
          )
        ).rows[0]?.id ?? ''

      const ins = async (reqType: string, status: string, email: string, offsetHours: number) => {
        const id =
          (
            await tx.query<{ id: string }>(
              `INSERT INTO data_subject_request (tenant_id, request_type, subject_kind, requester_email, status, received_at, due_at)
               VALUES ($1::uuid, $2, 'BUYER', $3, 'RECEIVED', now() - ($4::int * interval '1 hour'), now() + interval '30 days')
               RETURNING id::text AS id`,
              [tid, reqType, email, offsetHours],
            )
          ).rows[0]?.id ?? ''
        if (status === 'IN_PROGRESS') {
          await tx.query("UPDATE data_subject_request SET status = 'IN_PROGRESS' WHERE id = $1::uuid", [id])
        } else if (status === 'COMPLETED' || status === 'REJECTED') {
          await tx.query("UPDATE data_subject_request SET status = 'IN_PROGRESS', identity_verified_at = now() WHERE id = $1::uuid", [id])
          await tx.query(
            "UPDATE data_subject_request SET status = $2, completed_at = now(), outcome_note = 'Handled in test', handled_by = $3::uuid WHERE id = $1::uuid",
            [id, status, handlerId],
          )
        }
        return id
      }

      const id1 = await ins('ERASURE', 'RECEIVED', 'buyer1@dsar.test', 4)
      const id2 = await ins('ACCESS', 'IN_PROGRESS', 'buyer2@dsar.test', 2)
      await ins('PORTABILITY', 'COMPLETED', 'buyer3@dsar.test', 1)
      await ins('RECTIFICATION', 'REJECTED', 'buyer4@dsar.test', 1)
      return { id1, id2 }
    })

    openId1 = seeded.id1
    openId2 = seeded.id2
  }, 60_000)

  afterAll(async () => {
    await tdb?.close()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetOpsDb.mockResolvedValue(tdb.db)
    process.env.OPS_OVERVIEW_PUBLIC_AGGREGATES = '1'
    mockCurrentOpsCookieSession.mockResolvedValue(null)
  })

  it('returns open data_subject_request rows ordered by received_at ASC and excludes COMPLETED/REJECTED', async () => {
    const data = await loadOpsLiveSectionData('overview')
    expect(data.connected).toBe(true)
    expect(data.overviewMetrics?.queueCounts['compliance-dsar']).toBe(2)
    expect(data.overviewMetrics?.queueRows['compliance-dsar'].map((r) => r.id)).toEqual([openId1, openId2])
    expect(data.overviewMetrics?.queueRows['compliance-dsar'][0]?.subjectLabel).toBe('ERASURE · RECEIVED')
    expect(data.overviewMetrics?.queueRows['compliance-dsar'][1]?.subjectLabel).toBe('ACCESS · IN_PROGRESS')
  })
})
