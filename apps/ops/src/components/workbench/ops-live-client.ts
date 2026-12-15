// 运营台前后端共享的真库快照数据结构与同源 JSON 变更请求客户端（不加 'use client' 以严格满足 RSC 边界契约）。

import type {
  OpsAbuseReportRecord,
  OpsAuditLogRecord,
  OpsGovernanceOperation,
  OpsTenantDetailSnapshot,
  OpsTenantGovernanceMutationResult,
  OpsTenantRecord,
  OpsVerifiedStaff,
} from '../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export type {
  OpsAbuseReportRecord,
  OpsAuditLogRecord,
  OpsGovernanceOperation,
  OpsTenantDetailSnapshot,
  OpsTenantGovernanceMutationResult,
  OpsTenantRecord,
  OpsVerifiedStaff,
}

export interface OpsLiveSectionData {
  readonly connected: boolean
  readonly staff?: OpsVerifiedStaff
  readonly tenants?: readonly OpsTenantRecord[]
  readonly reports?: readonly OpsAbuseReportRecord[]
  readonly auditLogs?: readonly OpsAuditLogRecord[]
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

export class OpsClientApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message?: string) {
    super(message ?? code)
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
