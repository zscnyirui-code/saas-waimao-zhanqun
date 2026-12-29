import { money, toMajorString } from '@platform/core'
import { ticketReference } from '@platform/core/ticket-reference'
import { toMerchantRef } from '@/app/merchant-ref'
import { formatWalletMinorBalance, parseMinorUnitsBigInt, toShortEntityRef as toTenantShortRef } from '@/app/tenant-directory/tenant-directory-model'
import { OPEN_DSAR_SQL } from './open-dsar-sql'

const SYSTEM_STAFF_ID = '00000000-0000-4000-8000-000000000000'
type OpsDb = Awaited<ReturnType<typeof getOpsDb>>
type OpsTx = { query: <R = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => Promise<{ rows: readonly R[] }> }

import { type DsarWorkflowSnapshot, parseDsarWorkflowSnapshotPayload } from '@/app/dsar-workflow/dsar-workflow-model'
import type { OpsSectionSlug } from '@/components/ops-nav'
import { formatMicrosAmount } from '@/components/workbench/money'
import type {
  OpsLiveReadState,
  OpsLiveSectionData,
  OpsLiveTenantDetailData,
  OpsOverviewLiveMetrics,
  OpsOverviewQueueRow,
} from '@/components/workbench/ops-live-client'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { kybAwaitingSecondSql } from '@/server/ops-kyb-waiting'
import { readOpsSectionFigures } from '@/server/ops-section-figures'
import { readOpsTenantDetail } from '@/server/ops-tenant-detail'
import { loadOpsTenantRemittanceCodes, loadOpsTenantWallets } from '@/server/ops-tenant-wallets'
import {
  isValidOpsUuid,
  listOpsAbuseReportsFromDb,
  listOpsAuditLogsFromDb,
  listOpsTenantsFromDb,
  verifyOpsPlatformStaffInDb,
} from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { listOpsStaffDirectoryInDb } from '../../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'

interface TrackedQueryResult<T> {
  readonly state: OpsLiveReadState
  readonly value: T
}

let opsSp = 0
async function runTrackedPlatformQuery<T>(
  tx: OpsTx,
  sql: string,
  params: readonly unknown[],
  fallback: T,
  mapper: (rows: readonly Record<string, unknown>[]) => T,
): Promise<TrackedQueryResult<T>> {
  const sp = `sp_ops_ov_${++opsSp}`
  await tx.query(`SAVEPOINT ${sp}`)
  try {
    const res = await tx.query<Record<string, unknown>>(sql, params)
    await tx.query(`RELEASE SAVEPOINT ${sp}`)
    return {
      state: 'verified',
      value: mapper(res.rows),
    }
  } catch {
    await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`)
    return {
      state: 'query_failed',
      value: fallback,
    }
  }
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString()
  return typeof val === 'string' && val ? val : new Date().toISOString()
}

function toNullableIso(val: unknown): string | null {
  if (val === null || val === undefined || val === '') return null
  if (val instanceof Date) return val.toISOString()
  if (typeof val === 'string') {
    const ms = Date.parse(val)
    return Number.isFinite(ms) ? new Date(ms).toISOString() : val
  }
  return null
}

function maskEmailForOps(rawEmail: unknown): string {
  const trimmed = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : ''
  const atIdx = trimmed.indexOf('@')
  if (atIdx <= 0) return 'subject***@redacted.invalid'
  const local = trimmed.slice(0, atIdx)
  const domain = trimmed.slice(atIdx + 1)
  const prefix = local.slice(0, Math.min(3, local.length))
  return `${prefix}***@${domain}`
}

interface UncappedQueueResult {
  readonly totalCount: number
  readonly rows: readonly OpsOverviewQueueRow[]
}

const EMPTY_UNCAPPED_QUEUE: UncappedQueueResult = {
  totalCount: 0,
  rows: [],
}

function extractUncappedQueue(
  sqlRows: readonly Record<string, unknown>[],
  rowMapper: (row: Record<string, unknown>) => OpsOverviewQueueRow,
): UncappedQueueResult {
  const totalCount = Number(sqlRows[0]?.total_count ?? 0)
  const mapped: OpsOverviewQueueRow[] = []
  for (const r of sqlRows) {
    if (r.id !== null && r.id !== undefined) {
      mapped.push(rowMapper(r))
    }
  }
  return {
    totalCount: Number.isFinite(totalCount) && totalCount >= 0 ? totalCount : mapped.length,
    rows: mapped,
  }
}

// 首页“今日”按页面标注的吉隆坡时间起算
const KL_DAY_START = "date_trunc('day', now() AT TIME ZONE 'Asia/Kuala_Lumpur') AT TIME ZONE 'Asia/Kuala_Lumpur'"

export async function queryOpsOverviewMetricsFromDb(db: OpsDb, actorStaffId: string, tenantIds?: readonly string[]): Promise<OpsOverviewLiveMetrics> {
  return db.asPlatform({ staffId: actorStaffId, reason: '运营台首页全局指标与五队列无截断聚合查询' }, async (tx) => {
    // 受限测试会话只看自己的商户；null 表示不限
    const scope = [tenantIds ?? null]
    const activeTenants = await runTrackedPlatformQuery(
      tx,
      "SELECT count(*)::int AS c FROM tenant WHERE status = 'ACTIVE' AND ($1::uuid[] IS NULL OR id = ANY($1::uuid[]))",
      scope,
      0,
      (r) => Number(r[0]?.c ?? 0),
    )

    const inquiriesToday = await runTrackedPlatformQuery(
      tx,
      `SELECT count(*)::int AS c FROM inquiry WHERE created_at >= ${KL_DAY_START} AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))`,
      scope,
      0,
      (r) => Number(r[0]?.c ?? 0),
    )

    const costMicros = await runTrackedPlatformQuery(
      tx,
      `SELECT coalesce(sum(cost_micros), 0)::bigint AS s FROM usage_charge WHERE created_at >= ${KL_DAY_START} AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))`,
      scope,
      0,
      (r) => Number(r[0]?.s ?? 0),
    )
    const modelCostTodayUsd = `$${formatMicrosAmount(costMicros.value)}`

    // A release pointer and a database connection are not external availability
    // probes. There is no measured availability/P0 signal in this query.
    const siteAvailabilityText = 'Unknown'

    const kybQueue = await runTrackedPlatformQuery<UncappedQueueResult>(
      tx,
      `WITH matched AS (
         SELECT id, coalesce(legal_name, registration_no, 'KYB Case') AS subj, status, coalesce(submitted_at, created_at) AS ts,
                ${kybAwaitingSecondSql('kyb_case')} AS waiting
           FROM kyb_case
          WHERE status IN ('IN_REVIEW', 'NEEDS_INFO') AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))
       )
       SELECT (SELECT count(*)::int FROM matched) AS total_count,
              p.id, p.subj, p.status, p.ts, p.waiting
         FROM (SELECT 1) AS anchor
         LEFT JOIN LATERAL (
           SELECT id, subj, status, ts, waiting FROM matched ORDER BY ts ASC LIMIT 20
         ) p ON true`,
      scope,
      EMPTY_UNCAPPED_QUEUE,
      (rows) =>
        extractUncappedQueue(rows, (r) => ({
          id: String(r.id),
          ticketLabel: toMerchantRef(String(r.id), 'KYB'),
          href: `/kyb/${String(r.id)}`,
          subjectLabel: `${String(r.subj)} · ${String(r.status)}`,
          oldestIso: toIso(r.ts),
          ownerLabel: null,
          statusCode: String(r.status ?? ''),
          awaitingSecond: r.waiting === true,
        })),
    )

    const trustQueue = await runTrackedPlatformQuery<UncappedQueueResult>(
      tx,
      `WITH matched AS (
         SELECT id, source, category, target_url, assignee_id, received_at, status
           FROM abuse_report
          WHERE status IN ('NEW', 'IN_REVIEW') AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))
       )
       SELECT (SELECT count(*)::int FROM matched) AS total_count,
              p.id, p.source, p.category, p.target_url, p.assignee_id, p.received_at, p.status
         FROM (SELECT 1) AS anchor
         LEFT JOIN LATERAL (
           SELECT id, source, category, target_url, assignee_id, received_at, status FROM matched ORDER BY received_at ASC LIMIT 20
         ) p ON true`,
      scope,
      EMPTY_UNCAPPED_QUEUE,
      (rows) =>
        extractUncappedQueue(rows, (r) => ({
          id: String(r.id),
          ticketLabel: `${String(r.id).slice(0, 8)} · ${String(r.source ?? 'REPORT')}`,
          href: '/enforcement',
          subjectLabel: `${String(r.category ?? 'OTHER')} · ${String(r.target_url ?? '')}`,
          oldestIso: toIso(r.received_at),
          ownerLabel: typeof r.assignee_id === 'string' ? r.assignee_id.slice(0, 8) : null,
          statusCode: String(r.status ?? ''),
        })),
    )

    const ticketQueue = await runTrackedPlatformQuery<UncappedQueueResult>(
      tx,
      `WITH matched AS (
         SELECT id, tenant_id, category, subject, assignee_id, created_at, status
           FROM ticket
          WHERE status NOT IN ('RESOLVED', 'CLOSED') AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))
       )
       SELECT (SELECT count(*)::int FROM matched) AS total_count,
              p.id, p.tenant_id, p.category, p.subject, p.assignee_id, p.created_at, p.status
         FROM (SELECT 1) AS anchor
         LEFT JOIN LATERAL (
           SELECT id, tenant_id, category, subject, assignee_id, created_at, status FROM matched ORDER BY created_at ASC LIMIT 20
         ) p ON true`,
      scope,
      EMPTY_UNCAPPED_QUEUE,
      (rows) =>
        extractUncappedQueue(rows, (r) => ({
          id: String(r.id),
          ticketLabel: ticketReference(String(r.id)),
          href: `/tickets/${String(r.id)}?tenantId=${String(r.tenant_id)}`,
          subjectLabel: `${String(r.category ?? 'SUPPORT')} · ${String(r.subject ?? '')}`,
          oldestIso: toIso(r.created_at),
          ownerLabel: typeof r.assignee_id === 'string' ? r.assignee_id.slice(0, 8) : null,
          statusCode: String(r.status ?? ''),
        })),
    )

    const disputeQueue = await runTrackedPlatformQuery<UncappedQueueResult>(
      tx,
      `WITH matched AS (
         SELECT id, provider, currency, amount_minor, reason_code, opened_at
           FROM dispute
          WHERE closed_at IS NULL AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))
       )
       SELECT (SELECT count(*)::int FROM matched) AS total_count,
              p.id, p.provider, p.currency, p.amount_minor, p.reason_code, p.opened_at
         FROM (SELECT 1) AS anchor
         LEFT JOIN LATERAL (
           SELECT id, provider, currency, amount_minor, reason_code, opened_at FROM matched ORDER BY opened_at ASC LIMIT 20
         ) p ON true`,
      scope,
      EMPTY_UNCAPPED_QUEUE,
      (rows) =>
        extractUncappedQueue(rows, (r) => ({
          id: String(r.id),
          ticketLabel: `DSP-${String(r.id).slice(0, 8)}`,
          href: '/chargeback-cases',
          subjectLabel: `${String(r.provider ?? 'PSP')} · ${String(r.currency ?? 'USD')} ${toMajorString(money(String(r.amount_minor ?? 0), String(r.currency ?? 'USD')))} (${String(r.reason_code ?? 'DISPUTE')})`,
          oldestIso: toIso(r.opened_at),
          ownerLabel: null,
        })),
    )

    const dsarQueue = await runTrackedPlatformQuery<UncappedQueueResult>(
      tx,
      `WITH matched AS (
         SELECT id, request_type, jurisdiction, status, received_at, due_at
           FROM (${OPEN_DSAR_SQL}) open_dsar
          WHERE ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))
       )
       SELECT (SELECT count(*)::int FROM matched) AS total_count,
              p.id, p.request_type, p.jurisdiction, p.status, p.received_at, p.due_at
         FROM (SELECT 1) AS anchor
         LEFT JOIN LATERAL (
           SELECT id, request_type, jurisdiction, status, received_at, due_at FROM matched ORDER BY received_at ASC LIMIT 20
         ) p ON true`,
      scope,
      EMPTY_UNCAPPED_QUEUE,
      (rows) =>
        extractUncappedQueue(rows, (r) => ({
          id: String(r.id),
          ticketLabel: `DSAR-${String(r.id).slice(0, 8)}`,
          href: '/dsar-workflow',
          subjectLabel: `${String(r.request_type ?? 'PRIVACY')} · ${String(r.status ?? 'RECEIVED')}`,
          oldestIso: toIso(r.received_at),
          ownerLabel: null,
          jurisdiction: typeof r.jurisdiction === 'string' && r.jurisdiction.trim() ? r.jurisdiction.trim().toUpperCase() : null,
          statusCode: String(r.status ?? 'RECEIVED'),
          dueIso: toNullableIso(r.due_at),
        })),
    )

    return {
      activeTenantsCount: activeTenants.value,
      inquiriesTodayCount: inquiriesToday.value,
      modelCostTodayUsd,
      siteAvailabilityText,
      sreHealthy: null,
      kpiReadStates: {
        activeTenants: activeTenants.state,
        inquiriesToday: inquiriesToday.state,
        modelCostToday: costMicros.state,
        siteAvailability: 'unmeasured',
      },
      queueReadStates: {
        kyb: kybQueue.state,
        'trust-safety': trustQueue.state,
        'billing-dispute': ticketQueue.state,
        'high-risk-payout': disputeQueue.state,
        'compliance-dsar': dsarQueue.state,
      },
      queueCounts: {
        kyb: kybQueue.value.totalCount,
        'trust-safety': trustQueue.value.totalCount,
        'billing-dispute': ticketQueue.value.totalCount,
        'high-risk-payout': disputeQueue.value.totalCount,
        'compliance-dsar': dsarQueue.value.totalCount,
      },
      queueRows: {
        kyb: kybQueue.value.rows,
        'trust-safety': trustQueue.value.rows,
        'billing-dispute': ticketQueue.value.rows,
        'high-risk-payout': disputeQueue.value.rows,
        'compliance-dsar': dsarQueue.value.rows,
      },
    }
  })
}

export interface OpsDsarApiCasePayload {
  readonly caseId: string
  readonly tenantId: string
  readonly tenantName: string
  readonly primaryDomain: string
  readonly responsibilityRole: 'CONTROLLER' | 'PROCESSOR'
  readonly requestKind: 'access' | 'portability' | 'rectification' | 'erasure'
  readonly regulation: 'GDPR' | 'CCPA' | 'PDPA'
  readonly subjectMaskedIdentifier: string
  readonly status: 'pending_verification' | 'verified_ready' | 'completed'
  readonly dbStatus: string
  readonly submittedAt: string
  readonly receivedAt: string
  readonly statutoryDeadlineAt: string | null
  readonly dueAt: string | null
  readonly completedAt: string | null
  readonly legalHoldActive: boolean
  readonly verification: {
    readonly identityVerified: boolean
    readonly identityProofRef: string | null
    readonly tenantScopeVerified: boolean
    readonly lockedTenantId: string
    readonly verified: boolean
    readonly verifiedAt: string | null
  }
  readonly subsystems: readonly never[]
}

export interface OpsDsarCasesQueryResult {
  readonly canWrite: boolean
  readonly totalCount: number
  readonly openCount: number
  readonly cases: readonly OpsDsarApiCasePayload[]
}

function mapDbDsarRequestKind(raw: string): 'access' | 'portability' | 'rectification' | 'erasure' {
  const lower = raw.trim().toLowerCase()
  if (lower === 'portability' || lower === 'rectification' || lower === 'erasure') return lower
  return 'access'
}

function mapDbDsarRegulation(jurisdiction: string | null): 'GDPR' | 'CCPA' | 'PDPA' {
  const upper = (jurisdiction ?? '').trim().toUpperCase()
  if (upper === 'MY' || upper === 'SG') return 'PDPA'
  if (upper === 'US') return 'CCPA'
  return 'GDPR'
}

function mapDbDsarWorkflowStatus(dbStatus: string, identityVerified: boolean): 'pending_verification' | 'verified_ready' | 'completed' {
  const upper = dbStatus.trim().toUpperCase()
  if (upper === 'COMPLETED' || upper === 'REJECTED') return 'completed'
  return identityVerified ? 'verified_ready' : 'pending_verification'
}

export async function queryOpsDsarWorkflowCasesFromDb(
  db: OpsDb,
  params: {
    readonly staffId: string
    readonly canWrite: boolean
    readonly roleFilter?: string | null
    readonly kindFilter?: string | null
    readonly keyword?: string | null
  },
): Promise<OpsDsarCasesQueryResult> {
  return db.asPlatform({ staffId: params.staffId, reason: '运营台读取 DSAR 请求台账与无截断总数' }, async (tx) => {
    const clauses: string[] = []
    const values: unknown[] = []

    const roleUpper = (params.roleFilter ?? '').trim().toUpperCase()
    if (roleUpper === 'CONTROLLER') {
      clauses.push(`d.controller = 'PLATFORM'`)
    } else if (roleUpper === 'PROCESSOR') {
      clauses.push(`d.controller = 'MERCHANT'`)
    }

    const kindUpper = (params.kindFilter ?? '').trim().toUpperCase()
    if (kindUpper === 'ACCESS' || kindUpper === 'PORTABILITY' || kindUpper === 'RECTIFICATION' || kindUpper === 'ERASURE') {
      values.push(kindUpper)
      clauses.push(`d.request_type = $${values.length}`)
    }

    const needle = (params.keyword ?? '').trim()
    if (needle) {
      values.push(`%${needle}%`)
      clauses.push(`(t.legal_name ILIKE $${values.length} OR t.slug ILIKE $${values.length} OR d.requester_email ILIKE $${values.length})`)
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''

    const res = await tx.query<{
      total_count: number
      open_count: number
      id: string | null
      tenant_id: string | null
      tenant_name: string | null
      tenant_slug: string | null
      primary_domain: string | null
      request_type: string | null
      controller: string | null
      jurisdiction: string | null
      requester_email: string | null
      status: string | null
      received_at: Date | string | null
      identity_verified_at: Date | string | null
      due_at: Date | string | null
      completed_at: Date | string | null
    }>(
      `WITH matched AS (
         SELECT d.id::text AS id,
                d.tenant_id::text AS tenant_id,
                t.legal_name AS tenant_name,
                t.slug AS tenant_slug,
                (
                  SELECT sd.hostname
                    FROM site_domain sd
                   WHERE sd.tenant_id = d.tenant_id AND sd.is_primary = true AND sd.status <> 'REMOVED'
                   LIMIT 1
                ) AS primary_domain,
                d.request_type,
                d.controller,
                d.jurisdiction,
                d.requester_email,
                d.status,
                d.received_at,
                d.identity_verified_at,
                d.due_at,
                d.completed_at
           FROM data_subject_request d
           LEFT JOIN tenant t ON t.id = d.tenant_id
           ${whereSql}
       )
       SELECT (SELECT count(*)::int FROM matched) AS total_count,
              (SELECT count(*) FILTER (WHERE status NOT IN ('COMPLETED', 'REJECTED'))::int FROM matched) AS open_count,
              p.id,
              p.tenant_id,
              p.tenant_name,
              p.tenant_slug,
              p.primary_domain,
              p.request_type,
              p.controller,
              p.jurisdiction,
              p.requester_email,
              p.status,
              p.received_at,
              p.identity_verified_at,
              p.due_at,
              p.completed_at
         FROM (SELECT 1) AS anchor
         LEFT JOIN LATERAL (
           SELECT * FROM matched ORDER BY received_at DESC LIMIT 100
         ) p ON true`,
      values,
    )

    const totalCount = Number(res.rows[0]?.total_count ?? 0)
    const openCount = Number(res.rows[0]?.open_count ?? 0)
    const cases: OpsDsarApiCasePayload[] = []

    for (const r of res.rows) {
      if (!r.id || !r.tenant_id) continue
      const identityVerified = r.identity_verified_at !== null
      const verifiedAtIso = toNullableIso(r.identity_verified_at)
      const submittedIso = toIso(r.received_at)
      const dueIso = toNullableIso(r.due_at)
      const completedIso = toNullableIso(r.completed_at)
      const slugFallback = r.tenant_slug ? `${r.tenant_slug}.residential-agent.com` : 'storefront.residential-agent.com'

      cases.push({
        caseId: r.id,
        tenantId: r.tenant_id,
        tenantName: r.tenant_name ?? r.tenant_slug ?? 'Workspace',
        primaryDomain: r.primary_domain ?? slugFallback,
        responsibilityRole: r.controller === 'MERCHANT' ? 'PROCESSOR' : 'CONTROLLER',
        requestKind: mapDbDsarRequestKind(r.request_type ?? 'ACCESS'),
        regulation: mapDbDsarRegulation(r.jurisdiction),
        subjectMaskedIdentifier: maskEmailForOps(r.requester_email),
        status: mapDbDsarWorkflowStatus(r.status ?? 'RECEIVED', identityVerified),
        dbStatus: r.status ?? 'RECEIVED',
        submittedAt: submittedIso,
        receivedAt: submittedIso,
        statutoryDeadlineAt: dueIso,
        dueAt: dueIso,
        completedAt: completedIso,
        legalHoldActive: false,
        verification: {
          identityVerified,
          identityProofRef: identityVerified ? 'PRF-DB-VERIFIED' : null,
          tenantScopeVerified: identityVerified,
          lockedTenantId: r.tenant_id,
          verified: identityVerified,
          verifiedAt: verifiedAtIso,
        },
        subsystems: [],
      })
    }

    return {
      canWrite: params.canWrite,
      totalCount,
      openCount,
      cases,
    }
  })
}

export async function loadOpsLiveDsarWorkflowSnapshot(params: {
  readonly staffId: string
  readonly email: string
  readonly role: string
}): Promise<
  | { readonly mode: 'unconfigured' }
  | { readonly mode: 'ready'; readonly snapshot: DsarWorkflowSnapshot; readonly totalCount: number; readonly openCount: number }
  | { readonly mode: 'error' }
> {
  if (!hasConfiguredOpsDatabase()) {
    return { mode: 'unconfigured' }
  }
  if (!isValidOpsUuid(params.staffId)) {
    return { mode: 'error' }
  }
  try {
    const db = await getOpsDb()
    const staff = await verifyOpsPlatformStaffInDb(db, {
      staffId: params.staffId,
      email: params.email,
      reason: '运营台 /dsar-workflow 专页加载真实 DSAR 台账',
    })
    const canWrite = staff.opsRole === 'OPS_RISK' || staff.opsRole === 'OPS_SUPER_ADMIN'
    const rawResult = await queryOpsDsarWorkflowCasesFromDb(db, {
      staffId: staff.staffId,
      canWrite,
    })
    const parsed = parseDsarWorkflowSnapshotPayload({ canWrite: rawResult.canWrite, cases: rawResult.cases }, { currentRole: params.role })
    if (!parsed.ok) {
      return { mode: 'error' }
    }
    return {
      mode: 'ready',
      snapshot: parsed.snapshot,
      totalCount: rawResult.totalCount,
      openCount: rawResult.openCount,
    }
  } catch {
    return { mode: 'error' }
  }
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
    if (cookieSession.qaTenantIds && staff.staffRole !== 'REVIEWER' && staff.staffRole !== 'SUPPORT') {
      return { connected: false }
    }

    if (section === 'overview') {
      const [tenants, reports, overviewMetrics] = await Promise.all([
        listOpsTenantsFromDb(db, { staffId: staff.staffId, limit: 50, tenantIds: cookieSession.qaTenantIds }),
        cookieSession.qaTenantIds ? Promise.resolve([]) : listOpsAbuseReportsFromDb(db, { staffId: staff.staffId, limit: 25 }),
        queryOpsOverviewMetricsFromDb(db, staff.staffId, cookieSession.qaTenantIds),
      ])
      return { connected: true, staff, tenants, reports, overviewMetrics }
    }

    if (section === 'tenants') {
      const tenants = await listOpsTenantsFromDb(db, {
        staffId: staff.staffId,
        limit: 100,
        tenantIds: cookieSession.qaTenantIds,
      })
      const walletsMap =
        tenants.length > 0
          ? await db.asPlatform({ staffId: staff.staffId, reason: '运营台租户列表读取钱包余额' }, (tx) =>
              loadOpsTenantWallets(
                tx,
                tenants.map((t) => t.tenantId),
              ),
            )
          : new Map()
      const tenantWallets: Record<string, string> = {}
      for (const [tenantId, wallet] of walletsMap.entries()) {
        const minor = parseMinorUnitsBigInt(wallet.balanceMinor)
        if (minor !== null) {
          tenantWallets[tenantId] = wallet.balanceMicros
            ? `${wallet.currency} ${formatMicrosAmount(wallet.balanceMicros)}`
            : formatWalletMinorBalance(minor, wallet.currency)
        }
      }
      const tenantPaymentCodes = await db.asPlatform({ staffId: staff.staffId, reason: '运营台租户列表读取汇款附言码' }, (tx) =>
        loadOpsTenantRemittanceCodes(
          tx,
          tenants.map((t) => t.tenantId),
        ),
      )
      return { connected: true, staff, tenants, tenantWallets, tenantPaymentCodes }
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

    const overviewMetrics = await queryOpsOverviewMetricsFromDb(db, staff.staffId, cookieSession.qaTenantIds)
    const figures = await readOpsSectionFigures(db, staff.staffId, section)
    return { connected: true, staff, overviewMetrics, figures }
  } catch {
    return { connected: false }
  }
}

export async function resolveOpsTenantDetailIdInDb(
  db: OpsDb,
  input: {
    readonly staffId: string
    readonly rawTenantParam: string
    readonly reason: string
    readonly qaTenantIds?: readonly string[]
  },
): Promise<string | null> {
  const trimmed = input.rawTenantParam.trim()
  if (!trimmed) return null
  if (isValidOpsUuid(trimmed)) {
    const lower = trimmed.toLowerCase()
    if (input.qaTenantIds && !input.qaTenantIds.includes(lower)) return null
    return lower
  }
  const rawStr = String(trimmed)
  const lower = rawStr.toLowerCase()
  const upper = rawStr.toUpperCase()
  return db.asPlatform({ staffId: input.staffId, reason: input.reason }, async (tx) => {
    const res = await tx.query<{ id: string; slug: string }>(`SELECT id::text AS id, slug FROM tenant WHERE ($1::uuid[] IS NULL OR id = ANY($1::uuid[]))`, [
      input.qaTenantIds ?? null,
    ])
    const found = res.rows.filter((r) => r.slug.toLowerCase() === lower || toTenantShortRef(r.id.toLowerCase(), 'TNT').toUpperCase() === upper)
    // 两个商户短码相同时不猜：这个结果也用于冻结等状态变更
    return found.length === 1 ? (found[0]?.id.toLowerCase() ?? null) : null
  })
}

export async function loadOpsLiveTenantDetailData(tenantId: string): Promise<OpsLiveTenantDetailData> {
  if (!hasConfiguredOpsDatabase() || !tenantId.trim()) {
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
    const resolvedTenantId = await resolveOpsTenantDetailIdInDb(db, {
      staffId: staff.staffId,
      rawTenantParam: tenantId,
      reason: '运营台解析租户详情短码或标识',
      qaTenantIds: cookieSession.qaTenantIds,
    })
    if (!resolvedTenantId) {
      return { connected: false }
    }
    const detail = await readOpsTenantDetail(db, {
      staffId: staff.staffId,
      tenantId: resolvedTenantId,
      reason: '运营台页面读取租户360脱敏概览',
    })

    return { connected: true, staff, detail }
  } catch {
    return { connected: false }
  }
}
