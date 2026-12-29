import type { OpsFiveQueueKey } from '@/components/queues/queues-tickets-model'
import type { OpsSectionFigures } from '@/server/ops-section-figures'
// 运营台前后端共享的真库快照数据结构与同源 JSON 变更请求客户端（不加 'use client' 以严格满足 RSC 边界契约）。

import type { StaffRole } from '@platform/core'
import type {
  OpsAbuseReportRecord,
  OpsAuditLogRecord,
  OpsGovernanceOperation,
  OpsTenantDetailSnapshot,
  OpsTenantGovernanceMutationResult,
  OpsTenantRecord,
  OpsVerifiedStaff,
} from '../../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import type { OpsStaffDirectoryEntry } from '../../../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'

export type {
  OpsAbuseReportRecord,
  OpsAuditLogRecord,
  OpsGovernanceOperation,
  OpsStaffDirectoryEntry,
  OpsTenantDetailSnapshot,
  OpsTenantGovernanceMutationResult,
  OpsTenantRecord,
  OpsVerifiedStaff,
}

export type OpsLiveReadState = 'verified' | 'query_failed'

export type OpsOverviewQueueId = 'kyb' | 'trust-safety' | 'billing-dispute' | 'high-risk-payout' | 'compliance-dsar'

export interface OpsOverviewQueueRow {
  readonly id: string
  readonly ticketLabel: string
  readonly href?: string
  readonly subjectLabel: string
  readonly oldestIso: string
  readonly ownerLabel: string | null
  readonly jurisdiction?: string | null
  readonly statusCode?: string | null
  readonly dueIso?: string | null
  /** a KYB decision waits for a second staff member */
  readonly awaitingSecond?: boolean
}

export interface OpsQueuePagePayload {
  readonly queue: OpsOverviewQueueId
  readonly panelQueue: OpsFiveQueueKey
  readonly readState: OpsLiveReadState
  readonly totalCount: number
  readonly page: number
  readonly pageSize: number
  readonly totalPages: number
  readonly hasPrevious: boolean
  readonly hasMore: boolean
  readonly nextCursor: string | null
  readonly items: readonly OpsOverviewQueueRow[]
}

export interface OpsOverviewLiveMetrics {
  readonly activeTenantsCount: number
  readonly inquiriesTodayCount: number
  readonly modelCostTodayUsd: string
  readonly siteAvailabilityText: string
  readonly sreHealthy: boolean | null
  readonly kpiReadStates?: {
    readonly activeTenants: OpsLiveReadState
    readonly inquiriesToday: OpsLiveReadState
    readonly modelCostToday: OpsLiveReadState
    readonly siteAvailability: OpsLiveReadState | 'unmeasured'
  }
  readonly queueReadStates?: {
    readonly kyb: OpsLiveReadState
    readonly 'trust-safety': OpsLiveReadState
    readonly 'billing-dispute': OpsLiveReadState
    readonly 'high-risk-payout': OpsLiveReadState
    readonly 'compliance-dsar': OpsLiveReadState
  }
  readonly queueCounts: {
    readonly kyb: number
    readonly 'trust-safety': number
    readonly 'billing-dispute': number
    readonly 'high-risk-payout': number
    readonly 'compliance-dsar': number
  }
  readonly queueRows: {
    readonly kyb: readonly OpsOverviewQueueRow[]
    readonly 'trust-safety': readonly OpsOverviewQueueRow[]
    readonly 'billing-dispute': readonly OpsOverviewQueueRow[]
    readonly 'high-risk-payout': readonly OpsOverviewQueueRow[]
    readonly 'compliance-dsar': readonly OpsOverviewQueueRow[]
  }
  readonly queuePagination?: OpsQueuePagePayload
}

export interface OpsLiveSectionData {
  readonly connected: boolean
  readonly staff?: OpsVerifiedStaff
  readonly tenants?: readonly OpsTenantRecord[]
  readonly tenantWallets?: Readonly<Record<string, string>>
  /** bank transfer codes, so that a merchant can be found by the one they read out */
  readonly tenantPaymentCodes?: Readonly<Record<string, string>>
  readonly reports?: readonly OpsAbuseReportRecord[]
  readonly auditLogs?: readonly OpsAuditLogRecord[]
  readonly staffDirectory?: readonly OpsStaffDirectoryEntry[]
  readonly overviewMetrics?: OpsOverviewLiveMetrics
  readonly figures?: OpsSectionFigures
}

export interface OpsLiveTenantDetailData {
  readonly connected: boolean
  readonly staff?: OpsVerifiedStaff
  readonly detail?: OpsTenantDetailSnapshot
}

export interface OpsGovernanceClientPayload {
  readonly operation: OpsGovernanceOperation
  readonly reason: string
  readonly idempotencyKey?: string
  readonly freezeKind?: 'TENANT_FREEZE' | 'SITE_FREEZE'
  readonly staffActionId?: string
}

export interface OpsReportResolutionClientPayload {
  readonly nextStatus: 'IN_REVIEW' | 'ACTIONED' | 'DISMISSED'
  readonly reason: string
  readonly resolutionNote?: string
  readonly assignTenantId?: string
  readonly emergencyOfflineTenant?: boolean
}

export interface OpsStaffRoleUpdateClientPayload {
  readonly targetStaffId: string
  readonly nextRole: StaffRole
  readonly reason: string
  readonly totpCode: string
}

export class OpsClientApiError extends Error {
  readonly status: number
  readonly code: string
  readonly detailCode: string | undefined

  constructor(status: number, code: string, message?: string, detailCode?: string) {
    super(message ?? code)
    this.detailCode = detailCode
    this.name = 'OpsClientApiError'
    this.status = status
    this.code = code
  }
}

export function createClientIdempotencyKey(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
  return `${prefix}-${rand}`.slice(0, 120)
}

export async function fetchOpsQueuePageClientRequest(
  input: {
    readonly queue: string
    readonly page?: number
    readonly pageSize?: number
    readonly cursor?: string | null
  },
  fetcher: typeof fetch = fetch,
): Promise<OpsQueuePagePayload> {
  const qs = new URLSearchParams()
  qs.set('queue', input.queue)
  if (typeof input.page === 'number' && Number.isInteger(input.page) && input.page >= 1) {
    qs.set('page', String(input.page))
  }
  if (typeof input.pageSize === 'number' && Number.isInteger(input.pageSize) && input.pageSize >= 1) {
    qs.set('pageSize', String(input.pageSize))
  }
  if (typeof input.cursor === 'string' && input.cursor.trim() !== '') {
    qs.set('cursor', input.cursor.trim())
  }
  const res = await fetcher(`/api/ops/queues?${qs.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  })
  const json = (await res.json().catch(() => ({}))) as Partial<OpsQueuePagePayload> & { code?: string; error?: string }
  if (!res.ok || !json.queue || !Array.isArray(json.items)) {
    throw new OpsClientApiError(res.status, json.code ?? json.error ?? 'request_failed')
  }
  return json as OpsQueuePagePayload
}

export async function submitOpsGovernanceClientRequest(
  tenantId: string,
  payload: OpsGovernanceClientPayload,
  fetcher: typeof fetch = fetch,
): Promise<OpsTenantGovernanceMutationResult> {
  const res = await fetcher(`/api/ops/tenants/${encodeURIComponent(tenantId)}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const json = (await res.json().catch(() => ({}))) as Partial<OpsTenantGovernanceMutationResult> & { code?: string; error?: string }
  if (!res.ok || !json.tenant || !json.staffAction) {
    throw new OpsClientApiError(res.status, json.code ?? json.error ?? 'request_failed')
  }
  return {
    tenant: json.tenant,
    staffAction: json.staffAction,
  }
}

export async function submitOpsReportResolutionClientRequest(
  reportId: string,
  payload: OpsReportResolutionClientPayload,
  fetcher: typeof fetch = fetch,
): Promise<{ readonly report: OpsAbuseReportRecord }> {
  const res = await fetcher(`/api/ops/reports/${encodeURIComponent(reportId)}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const json = (await res.json().catch(() => ({}))) as { report?: OpsAbuseReportRecord; code?: string; error?: string }
  if (!res.ok || !json.report) {
    throw new OpsClientApiError(res.status, json.code ?? json.error ?? 'request_failed')
  }
  return { report: json.report }
}

export async function submitOpsStaffRoleUpdateClientRequest(
  payload: OpsStaffRoleUpdateClientPayload,
  fetcher: typeof fetch = fetch,
): Promise<{ readonly member: OpsStaffDirectoryEntry }> {
  const res = await fetcher('/api/ops/staff', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const json = (await res.json().catch(() => ({}))) as { member?: OpsStaffDirectoryEntry; code?: string; error?: string; detailCode?: string }
  if (!res.ok || !json.member) {
    throw new OpsClientApiError(res.status, json.code ?? json.error ?? 'request_failed', undefined, json.detailCode)
  }
  return { member: json.member }
}
