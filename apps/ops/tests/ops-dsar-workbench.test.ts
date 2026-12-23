import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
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

import { parseDsarWorkflowSnapshotPayload } from '@/app/dsar-workflow/dsar-workflow-model'
import { OpsConsoleWorkbench } from '@/components/ops-workbench'
import { loadOpsLiveSectionData, queryOpsDsarWorkflowCasesFromDb } from '@/server/ops-workbench-loader'

const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'

describe('Track 3 ops-workbench-loader uncapped DSAR total, honest queue states, and kyb_case IN_REVIEW/NEEDS_INFO (real PGlite)', () => {
  let tdb: TestDb
  let tenantId = ''
  let openIdsOrdered: string[] = []
  let kybInReviewId = ''
  let kybNeedsInfoId = ''

  beforeAll(async () => {
    tdb = await createTestDb()
    const seeded = await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'seed ops dsar uncapped and kyb test' }, async (tx) => {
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
            "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('ops-dsar-t1', 'Ops DSAR Manufacturing GmbH', '合规测试租户', 'DE', $1, $2, 'ACTIVE') RETURNING id::text AS id",
            [pack, ver],
          )
        ).rows[0]?.id ?? ''

      const handlerId =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO user_account (email, display_name) VALUES ('dsar-handler@ops.test', 'Ops Handler') RETURNING id::text AS id",
          )
        ).rows[0]?.id ?? ''

      const insDsar = async (
        reqType: 'ACCESS' | 'ERASURE' | 'RECTIFICATION' | 'PORTABILITY',
        status: 'RECEIVED' | 'IN_PROGRESS' | 'COMPLETED' | 'REJECTED',
        controller: 'MERCHANT' | 'PLATFORM',
        jurisdiction: string,
        email: string,
        offsetMinutes: number,
      ) => {
        const id =
          (
            await tx.query<{ id: string }>(
              `INSERT INTO data_subject_request (tenant_id, request_type, subject_kind, jurisdiction, requester_email, status, received_at, due_at)
               VALUES ($1::uuid, $2, $3, $4, $5, 'RECEIVED', now() - ($6::int * interval '1 minute'), now() + interval '30 days')
               RETURNING id::text AS id`,
              [tid, reqType, controller === 'MERCHANT' ? 'BUYER' : 'MERCHANT_USER', jurisdiction, email, offsetMinutes],
            )
          ).rows[0]?.id ?? ''
        if (status === 'IN_PROGRESS') {
          await tx.query("UPDATE data_subject_request SET status = 'IN_PROGRESS', identity_verified_at = now() WHERE id = $1::uuid", [id])
        } else if (status === 'COMPLETED' || status === 'REJECTED') {
          await tx.query("UPDATE data_subject_request SET status = 'IN_PROGRESS', identity_verified_at = now() WHERE id = $1::uuid", [id])
          await tx.query(
            "UPDATE data_subject_request SET status = $2, completed_at = now(), outcome_note = 'Handled in test', handled_by = $3::uuid WHERE id = $1::uuid",
            [id, status, handlerId],
          )
        }
        return id
      }

      // Seed 26 open DSAR requests (> LIMIT 20) + 2 terminal DSAR requests = 28 total
      const openIds: string[] = []
      const kinds = ['ERASURE', 'ACCESS', 'PORTABILITY', 'RECTIFICATION'] as const
      for (let i = 0; i < 26; i += 1) {
        const kind = kinds[i % kinds.length] ?? 'ACCESS'
        const st = i % 2 === 0 ? 'RECEIVED' : 'IN_PROGRESS'
        const ctrl = i % 3 === 0 ? 'PLATFORM' : 'MERCHANT'
        const jur = i % 4 === 0 ? 'MY' : 'DE'
        const id = await insDsar(kind, st, ctrl, jur, `buyer${i + 1}@dsar.test`, (300 - i) * 5)
        openIds.push(id)
      }
      await insDsar('PORTABILITY', 'COMPLETED', 'MERCHANT', 'DE', 'closed-done@dsar.test', 2)
      await insDsar('RECTIFICATION', 'REJECTED', 'PLATFORM', 'SG', 'closed-rej@dsar.test', 1)

      // Seed kyb_case statuses: IN_REVIEW, NEEDS_INFO (must be included) and NOT_SUBMITTED, APPROVED, REJECTED (must be excluded)
      const insertKyb = async (slugSuffix: string, targetStatus: 'NOT_SUBMITTED' | 'IN_REVIEW' | 'NEEDS_INFO' | 'APPROVED' | 'REJECTED') => {
        const kTenantId =
          (
            await tx.query<{ id: string }>(
              `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
               VALUES ($1, $2, 'KYB测试', 'MY', $3, $4, 'ACTIVE') RETURNING id::text AS id`,
              [`ops-kyb-${slugSuffix}`, `KYB Co ${slugSuffix}`, pack, ver],
            )
          ).rows[0]?.id ?? ''
        if (targetStatus === 'NOT_SUBMITTED') {
          return (
            (
              await tx.query<{ id: string }>(`INSERT INTO kyb_case (tenant_id, status) VALUES ($1::uuid, 'NOT_SUBMITTED') RETURNING id::text AS id`, [
                kTenantId,
              ])
            ).rows[0]?.id ?? ''
          )
        }
        const kid =
          (
            await tx.query<{ id: string }>(
              `INSERT INTO kyb_case (
                 tenant_id, legal_name, registration_country, registration_no, legal_representative, registered_address,
                 status, submitted_at
               )
               VALUES ($1::uuid, $2, 'MY', $3, 'Tan Ah Kow', 'No. 8 Jalan Ampang, Kuala Lumpur', 'IN_REVIEW', now() - interval '2 hours')
               RETURNING id::text AS id`,
              [kTenantId, `KYB Co ${slugSuffix}`, `REG-${slugSuffix.toUpperCase()}`],
            )
          ).rows[0]?.id ?? ''
        if (targetStatus === 'NEEDS_INFO') {
          await tx.query(
            "UPDATE kyb_case SET status = 'NEEDS_INFO', decided_by = $2::uuid, decision_reason = 'Need clearer SSM scan', decided_at = now() WHERE id = $1::uuid",
            [kid, handlerId],
          )
        } else if (targetStatus === 'APPROVED') {
          await tx.query(
            `INSERT INTO sanction_screening (tenant_id, case_id, review_round, subject_type, screened_name, provider, scope_version, idempotency_key, status, completed_at)
             VALUES ($1::uuid, $2::uuid, 1, 'COMPANY', $3, 'OFAC_LOCAL', 'v1', $4, 'CLEAR', now())`,
            [kTenantId, kid, `KYB Co ${slugSuffix}`, `sanction-test-${slugSuffix}-1001`],
          )
          await tx.query("UPDATE kyb_case SET status = 'APPROVED', decided_by = $2::uuid, approved_at = now(), decided_at = now() WHERE id = $1::uuid", [
            kid,
            handlerId,
          ])
        } else if (targetStatus === 'REJECTED') {
          await tx.query(
            "UPDATE kyb_case SET status = 'REJECTED', decided_by = $2::uuid, decision_reason = 'Mismatched registry record', decided_at = now() WHERE id = $1::uuid",
            [kid, handlerId],
          )
        }
        return kid
      }

      const inRev = await insertKyb('inrev', 'IN_REVIEW')
      const needsInf = await insertKyb('needsinfo', 'NEEDS_INFO')
      await insertKyb('notsub', 'NOT_SUBMITTED')
      await insertKyb('approved', 'APPROVED')
      await insertKyb('rejected', 'REJECTED')

      return { tid, openIds, inRev, needsInf }
    })

    tenantId = seeded.tid
    openIdsOrdered = seeded.openIds
    kybInReviewId = seeded.inRev
    kybNeedsInfoId = seeded.needsInf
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

  it('returns uncapped DSAR total (> 20) while previewing oldest 20 rows, and filters kyb_case strictly to IN_REVIEW / NEEDS_INFO', async () => {
    const data = await loadOpsLiveSectionData('overview')
    expect(data.connected).toBe(true)
    expect(data.overviewMetrics?.queueReadStates?.['compliance-dsar']).toBe('verified')
    expect(data.overviewMetrics?.queueCounts['compliance-dsar']).toBe(26)
    expect(data.overviewMetrics?.queueRows['compliance-dsar']).toHaveLength(20)
    expect(data.overviewMetrics?.queueRows['compliance-dsar'].map((r) => r.id)).toEqual(openIdsOrdered.slice(0, 20))

    expect(data.overviewMetrics?.queueReadStates?.kyb).toBe('verified')
    expect(data.overviewMetrics?.queueCounts.kyb).toBe(2)
    expect(new Set(data.overviewMetrics?.queueRows.kyb.map((r) => r.id))).toEqual(new Set([kybInReviewId, kybNeedsInfoId]))

    const ovHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'overview', locale: 'zh-CN', liveData: data }))
    expect(ovHtml).toContain('data-ops-queue-tab="compliance-dsar" data-ops-queue-state="verified"')
    expect(ovHtml).toContain('>26<')
    expect(ovHtml).toContain('data-five-queue-count="privacy_compliance"')

    const compHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'compliance', locale: 'zh-CN', liveData: data }))
    expect(compHtml).toContain('>26<')
    expect(compHtml).not.toContain('待接入')
  })

  it('never masks a failed DSAR query as an empty verified queue (renders — + 查询失败 / Query failed instead of Live DB + 0)', async () => {
    const brokenDb = {
      asPlatform: async <T>(
        ctx: { staffId: string; reason: string },
        fn: (tx: { query: (sql: string, params?: readonly unknown[]) => Promise<unknown> }) => Promise<T>,
      ) =>
        tdb.db.asPlatform(ctx, async (realTx) =>
          fn({
            query: async (sql: string, params?: readonly unknown[]) => {
              if (sql.includes('FROM data_subject_request')) {
                throw new Error('simulated_dsar_permission_or_timeout_failure')
              }
              return realTx.query(sql, params)
            },
          }),
        ),
    }
    mockGetOpsDb.mockResolvedValueOnce(brokenDb)

    const data = await loadOpsLiveSectionData('overview')
    expect(data.connected).toBe(true)
    expect(data.overviewMetrics?.queueReadStates?.['compliance-dsar']).toBe('query_failed')
    expect(data.overviewMetrics?.queueReadStates?.kyb).toBe('verified')

    const ovZh = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'overview', locale: 'zh-CN', liveData: data }))
    expect(ovZh).toContain('data-ops-queue-tab="compliance-dsar" data-ops-queue-state="query_failed"')
    expect(ovZh).toContain('查询失败')

    const compEn = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'compliance', locale: 'en', liveData: data }))
    expect(compEn).toContain('Query failed')
    expect(compEn).toContain('Live database query failed; unable to verify open DSAR requests.')
  })

  it('distinguishes a verified-zero DSAR queue from disconnected pending copy', () => {
    const verifiedZeroData = {
      connected: true,
      overviewMetrics: {
        activeTenantsCount: 3,
        inquiriesTodayCount: 0,
        modelCostTodayUsd: '$0.00',
        siteAvailabilityText: '100% (Edge OK)',
        sreHealthy: true,
        queueReadStates: {
          kyb: 'verified',
          'trust-safety': 'verified',
          'billing-dispute': 'verified',
          'high-risk-payout': 'verified',
          'compliance-dsar': 'verified',
        },
        queueCounts: {
          kyb: 0,
          'trust-safety': 0,
          'billing-dispute': 0,
          'high-risk-payout': 0,
          'compliance-dsar': 0,
        },
        queueRows: {
          kyb: [],
          'trust-safety': [],
          'billing-dispute': [],
          'high-risk-payout': [],
          'compliance-dsar': [],
        },
      },
    } as const

    const compZh = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'compliance', locale: 'zh-CN', liveData: verifiedZeroData }))
    expect(compZh).toContain('真库已连接')
    expect(compZh).toContain('当前数据库实时查询结果：0 条待处理数据主体请求。')
    expect(compZh).not.toContain('待接入')
  })

  it('queries DSAR workflow cases with uncapped totalCount/openCount and round-trips losslessly through parseDsarWorkflowSnapshotPayload', async () => {
    const res = await queryOpsDsarWorkflowCasesFromDb(tdb.db, {
      staffId: SYSTEM_STAFF,
      canWrite: true,
    })
    expect(res.totalCount).toBe(28)
    expect(res.openCount).toBe(26)
    expect(res.cases).toHaveLength(28)
    expect(res.cases.every((c) => c.tenantId === tenantId)).toBe(true)
    expect(res.cases[0]?.tenantName).toBe('Ops DSAR Manufacturing GmbH')

    const parsed = parseDsarWorkflowSnapshotPayload({ canWrite: res.canWrite, cases: res.cases }, { currentRole: 'OPS_RISK' })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.snapshot.cases).toHaveLength(28)
      expect(parsed.snapshot.cases.some((c) => c.responsibilityRole === 'PROCESSOR')).toBe(true)
      expect(parsed.snapshot.cases.some((c) => c.responsibilityRole === 'CONTROLLER')).toBe(true)
      expect(parsed.snapshot.cases.some((c) => c.requestKind === 'erasure')).toBe(true)
      expect(parsed.snapshot.cases.some((c) => c.regulation === 'PDPA')).toBe(true)
      expect(parsed.snapshot.cases.every((c) => c.tenantName === 'Ops DSAR Manufacturing GmbH')).toBe(true)
    }
  })
})
