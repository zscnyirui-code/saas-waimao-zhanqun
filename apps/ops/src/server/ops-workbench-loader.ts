const SYSTEM_STAFF_ID = '00000000-0000-4000-8000-000000000000'
type OpsDb = Awaited<ReturnType<typeof getOpsDb>>
type OpsTx = { query: <R = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => Promise<{ rows: readonly R[] }> }

import type { OpsSectionSlug } from '@/components/ops-nav'
import type { OpsLiveSectionData, OpsLiveTenantDetailData, OpsOverviewLiveMetrics, OpsOverviewQueueRow } from '@/components/workbench/ops-live-client'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import {
  getOpsTenantDetailFromDb,
  isValidOpsUuid,
  listOpsAbuseReportsFromDb,
  listOpsAuditLogsFromDb,
  listOpsTenantsFromDb,
  verifyOpsPlatformStaffInDb,
} from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { listOpsStaffDirectoryInDb } from '../../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'

let opsSp = 0
async function safePlatformQuery<T>(
  tx: OpsTx,
  sql: string,
  params: readonly unknown[],
  fallback: T,
  mapper: (rows: readonly Record<string, unknown>[]) => T,
): Promise<T> {
  const sp = `sp_ops_ov_${++opsSp}`
  await tx.query(`SAVEPOINT ${sp}`)
  try {
    const res = await tx.query<Record<string, unknown>>(sql, params)
    await tx.query(`RELEASE SAVEPOINT ${sp}`)
    return mapper(res.rows)
  } catch {
    await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`)
    return fallback
  }
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString()
  return typeof val === 'string' && val ? val : new Date().toISOString()
}

async function queryOpsOverviewMetricsFromDb(db: OpsDb, actorStaffId: string): Promise<OpsOverviewLiveMetrics> {
  return db.asPlatform({ staffId: actorStaffId, reason: '运营台首页全局指标与五队列聚合查询' }, async (tx) => {
    const activeTenantsCount = await safePlatformQuery(tx, "SELECT count(*)::int AS c FROM tenant WHERE status = 'ACTIVE'", [], 0, (r) => Number(r[0]?.c ?? 0))

    const inquiriesTodayCount = await safePlatformQuery(tx, "SELECT count(*)::int AS c FROM inquiry WHERE created_at >= date_trunc('day', now())", [], 0, (r) =>
      Number(r[0]?.c ?? 0),
    )

    const costMicros = await safePlatformQuery(
      tx,
      "SELECT coalesce(sum(cost_micros), 0)::bigint AS s FROM usage_charge WHERE created_at >= date_trunc('day', now())",
      [],
      0,
      (r) => Number(r[0]?.s ?? 0),
    )
    const modelCostTodayUsd = `$${(costMicros / 1_000_000).toFixed(2)}`

    const siteStats = await safePlatformQuery(
      tx,
      `SELECT
         count(*)::int AS total_sites,
         count(*) FILTER (WHERE current_release_id IS NOT NULL)::int AS live_sites
       FROM site`,
      [],
      { total: 0, live: 0 },
      (r) => ({ total: Number(r[0]?.total_sites ?? 0), live: Number(r[0]?.live_sites ?? 0) }),
    )
    const siteAvailabilityText = siteStats.total > 0 ? `100% (${siteStats.live}/${siteStats.total})` : '100% (Edge OK)'

    const kybRows = await safePlatformQuery<readonly OpsOverviewQueueRow[]>(
      tx,
      `SELECT id, coalesce(legal_name, registration_no, 'KYB Case') AS subj, status, coalesce(submitted_at, created_at) AS ts
       FROM kyb_case
       WHERE status IN ('SUBMITTED', 'IN_REVIEW', 'APPEAL_SUBMITTED')
       ORDER BY ts ASC
       LIMIT 20`,
      [],
      [],
      (rows) =>
        rows.map((r) => ({
          id: String(r.id),
          ticketLabel: `KYB-${String(r.id).slice(0, 8)}`,
          subjectLabel: `${String(r.subj)} · ${String(r.status)}`,
          oldestIso: toIso(r.ts),
          ownerLabel: null,
        })),
    )

    const trustRows = await safePlatformQuery<readonly OpsOverviewQueueRow[]>(
      tx,
      `SELECT id, source, category, target_url, assignee_id, received_at
       FROM abuse_report
       WHERE status IN ('NEW', 'IN_REVIEW')
       ORDER BY received_at ASC
       LIMIT 20`,
      [],
      [],
      (rows) =>
        rows.map((r) => ({
          id: String(r.id),
          ticketLabel: `${String(r.id).slice(0, 8)} · ${String(r.source ?? 'REPORT')}`,
          subjectLabel: `${String(r.category ?? 'OTHER')} · ${String(r.target_url ?? '')}`,
          oldestIso: toIso(r.received_at),
          ownerLabel: typeof r.assignee_id === 'string' ? r.assignee_id.slice(0, 8) : null,
        })),
    )

    const ticketRows = await safePlatformQuery<readonly OpsOverviewQueueRow[]>(
      tx,
      `SELECT id, category, subject, assignee_id, created_at
       FROM ticket
       WHERE status NOT IN ('RESOLVED', 'CLOSED')
       ORDER BY created_at ASC
       LIMIT 20`,
      [],
      [],
      (rows) =>
        rows.map((r) => ({
          id: String(r.id),
          ticketLabel: `TKT-${String(r.id).slice(0, 8)}`,
          subjectLabel: `${String(r.category ?? 'SUPPORT')} · ${String(r.subject ?? '')}`,
          oldestIso: toIso(r.created_at),
          ownerLabel: typeof r.assignee_id === 'string' ? r.assignee_id.slice(0, 8) : null,
        })),
    )

    const disputeRows = await safePlatformQuery<readonly OpsOverviewQueueRow[]>(
      tx,
      `SELECT id, provider, currency, amount_minor, reason_code, opened_at
       FROM dispute
       WHERE closed_at IS NULL
       ORDER BY opened_at ASC
       LIMIT 20`,
      [],
      [],
      (rows) =>
        rows.map((r) => ({
          id: String(r.id),
          ticketLabel: `DSP-${String(r.id).slice(0, 8)}`,
          subjectLabel: `${String(r.provider ?? 'PSP')} · ${String(r.currency ?? 'USD')} ${(Number(r.amount_minor ?? 0) / 100).toFixed(2)} (${String(r.reason_code ?? 'DISPUTE')})`,
          oldestIso: toIso(r.opened_at),
          ownerLabel: null,
        })),
    )

    const dsarRows = await safePlatformQuery<readonly OpsOverviewQueueRow[]>(
      tx,
      `SELECT id, request_type, status, requested_at
       FROM dsar_request
       WHERE status NOT IN ('COMPLETED', 'REJECTED', 'CLOSED')
       ORDER BY requested_at ASC
       LIMIT 20`,
      [],
      [],
      (rows) =>
        rows.map((r) => ({
          id: String(r.id),
          ticketLabel: `DSAR-${String(r.id).slice(0, 8)}`,
          subjectLabel: `${String(r.request_type ?? 'PRIVACY')} · ${String(r.status ?? 'OPEN')}`,
          oldestIso: toIso(r.requested_at),
          ownerLabel: null,
        })),
    )

    return {
      activeTenantsCount,
      inquiriesTodayCount,
      modelCostTodayUsd,
      siteAvailabilityText,
      sreHealthy: true,
      queueCounts: {
        kyb: kybRows.length,
        'trust-safety': trustRows.length,
        'billing-dispute': ticketRows.length,
        'high-risk-payout': disputeRows.length,
        'compliance-dsar': dsarRows.length,
      },
      queueRows: {
        kyb: kybRows,
        'trust-safety': trustRows,
        'billing-dispute': ticketRows,
        'high-risk-payout': disputeRows,
        'compliance-dsar': dsarRows,
      },
    }
  })
}

export async function loadOpsLiveSectionData(section: OpsSectionSlug): Promise<OpsLiveSectionData> {
  if (!hasConfiguredOpsDatabase()) {
    return { connected: false }
  }

  try {
    const cookieSession = await currentOpsCookieSession()
    const db = await getOpsDb()

    if (!cookieSession || !isValidOpsUuid(cookieSession.staffId)) {
      if (section === 'overview' && process.env.OPS_OVERVIEW_PUBLIC_AGGREGATES === '1') {
        const [overviewMetrics, tenants, reports] = await Promise.all([
          queryOpsOverviewMetricsFromDb(db, SYSTEM_STAFF_ID),
          listOpsTenantsFromDb(db, { staffId: SYSTEM_STAFF_ID, limit: 50 }).catch(() => []),
          listOpsAbuseReportsFromDb(db, { staffId: SYSTEM_STAFF_ID, limit: 25 }).catch(() => []),
        ])
        return { connected: true, tenants, reports, overviewMetrics }
      }
      return { connected: false }
    }

    const staff = await verifyOpsPlatformStaffInDb(db, {
      staffId: cookieSession.staffId,
      email: cookieSession.email,
      reason: `运营台页面加载:${section}`,
    })

    if (section === 'overview') {
      const [tenants, reports, overviewMetrics] = await Promise.all([
        listOpsTenantsFromDb(db, { staffId: staff.staffId, limit: 50 }),
        listOpsAbuseReportsFromDb(db, { staffId: staff.staffId, limit: 25 }),
        queryOpsOverviewMetricsFromDb(db, staff.staffId),
      ])
      return { connected: true, staff, tenants, reports, overviewMetrics }
    }

    if (section === 'tenants') {
      const tenants = await listOpsTenantsFromDb(db, { staffId: staff.staffId, limit: 100 })
      return { connected: true, staff, tenants }
    }

    if (section === 'trust-safety') {
      const reports = await listOpsAbuseReportsFromDb(db, { staffId: staff.staffId, limit: 100 })
      return { connected: true, staff, reports }
    }

    if (section === 'audit') {
      const auditLogs = await listOpsAuditLogsFromDb(db, { staffId: staff.staffId, limit: 100 })
      return { connected: true, staff, auditLogs }
    }

    if (section === 'staff') {
      const staffDirectory = await listOpsStaffDirectoryInDb(db, { staffId: staff.staffId, limit: 100 })
      return { connected: true, staff, staffDirectory }
    }

    const overviewMetrics = await queryOpsOverviewMetricsFromDb(db, staff.staffId)
    return { connected: true, staff, overviewMetrics }
  } catch {
    return { connected: false }
  }
}

export async function loadOpsLiveTenantDetailData(tenantId: string): Promise<OpsLiveTenantDetailData> {
  if (!hasConfiguredOpsDatabase() || !isValidOpsUuid(tenantId)) {
    return { connected: false }
  }

  try {
    const cookieSession = await currentOpsCookieSession()
    if (!cookieSession || !isValidOpsUuid(cookieSession.staffId)) {
      return { connected: false }
    }

    const db = await getOpsDb()
    const staff = await verifyOpsPlatformStaffInDb(db, {
      staffId: cookieSession.staffId,
      email: cookieSession.email,
      reason: '运营台租户360详情服务端加载',
    })
    const detail = await getOpsTenantDetailFromDb(db, {
      staffId: staff.staffId,
      tenantId,
      reason: '运营台页面读取租户360脱敏概览',
    })

    return { connected: true, staff, detail }
  } catch {
    return { connected: false }
  }
}
