// 运营台合规处置与举报队列快照接口 GET /api/ops/enforcement（直连 tenant / abuse_report / enforcement_action）。
import { toShortEntityRef } from '@/app/enforcement/enforcement-model'
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { OPS_WRITER_ROLES } from '@/server/ops-write'

export const dynamic = 'force-dynamic'

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取内容举报与站点处置队列快照')
    if (auth instanceof Response) return auth

    const payload = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取合规处置工作台快照' }, async (tx) => {
      const tenantsRes = await tx.query<{
        tenant_id: string
        tenant_name: string
        slug: string
        site_status: string
      }>(
        `SELECT id::text AS tenant_id,
                COALESCE(NULLIF(btrim(display_name_zh), ''), legal_name) AS tenant_name,
                slug,
                site_status
           FROM tenant
          ORDER BY updated_at DESC`,
      )

      const reportsRes = await tx.query<{
        report_id: string
        tenant_id: string | null
        source: string
        category: string
        target_url: string
        description: string
        status: string
        received_at: Date | string
      }>(
        `SELECT id::text AS report_id,
                tenant_id::text AS tenant_id,
                source,
                category,
                target_url,
                description,
                status,
                received_at
           FROM abuse_report
          ORDER BY received_at DESC
          LIMIT 100`,
      )

      const actionsRes = await tx.query<{
        action_id: string
        tenant_id: string
        kind: string
        policy_code: string
        merchant_notice: string
        status: string
        decided_by: string
        decided_at: Date | string
        abuse_report_id: string | null
        internal_reason: string
        reviewed_by: string | null
      }>(
        `SELECT e.id::text AS action_id,
                e.tenant_id::text AS tenant_id,
                e.kind,
                e.policy_code,
                e.merchant_notice,
                e.status,
                e.decided_by::text AS decided_by,
                e.decided_at,
                e.abuse_report_id::text AS abuse_report_id,
                s.reason AS internal_reason,
                s.reviewed_by::text AS reviewed_by
           FROM enforcement_action e
           JOIN staff_action s ON s.id = e.staff_action_id
          WHERE e.status = 'ACTIVE'
          ORDER BY e.decided_at DESC
          LIMIT 100`,
      )

      const pendingRes = await tx.query<{
        id: string
        tenant_id: string
        staff_id: string
        reason: string
        kind: string
        policy_code: string
        merchant_notice: string
        requested_at: Date | string
      }>(
        `SELECT id::text AS id, tenant_id::text AS tenant_id, staff_id::text AS staff_id, reason, params ->> 'kind' AS kind,
                params ->> 'policyCode' AS policy_code, params ->> 'merchantNotice' AS merchant_notice, requested_at
           FROM staff_action
          WHERE status = 'PENDING_REVIEW' AND review_mode = 'SECOND_PERSON' AND params ->> 'enforcement' = 'true'
          ORDER BY requested_at DESC
          LIMIT 100`,
      )

      const linkedAction = new Map(actionsRes.rows.flatMap((a) => (a.abuse_report_id ? [[a.abuse_report_id, a.action_id] as const] : [])))
      const queueStatus = (status: string, reportId: string) => {
        if (status === 'ACTIONED' || status === 'DISMISSED') return 'CLOSED'
        if (linkedAction.has(reportId)) return 'ACTIONED'
        return status === 'IN_REVIEW' ? 'TRIAGED' : 'NEW'
      }

      return {
        canWrite: OPS_WRITER_ROLES.has(auth.staff.staffRole) && !auth.qaTenantIds,
        tenants: tenantsRes.rows.map((t) => ({
          tenantId: t.tenant_id,
          tenantName: t.tenant_name,
          primaryDomain: `${t.slug}.residential-agent.com`,
          siteStatus: t.site_status,
        })),
        queueItems: reportsRes.rows.map((r) => ({
          queueItemId: r.report_id,
          reportId: r.report_id,
          tenantId: r.tenant_id,
          source: r.source,
          category: r.category,
          targetUrl: r.target_url,
          description: r.description,
          status: queueStatus(r.status, r.report_id),
          linkedEnforcementId: linkedAction.get(r.report_id) ?? null,
          receivedAt: toIso(r.received_at),
        })),
        activeActions: actionsRes.rows.map((a) => ({
          actionId: a.action_id,
          tenantId: a.tenant_id,
          kind: a.kind,
          policyCode: a.policy_code,
          merchantNotice: a.merchant_notice,
          internalReason: a.internal_reason,
          status: a.status,
          linkedQueueItemId: a.abuse_report_id,
          initiatorStaffId: a.decided_by,
          reviewerStaffId: a.reviewed_by,
          effectiveAt: toIso(a.decided_at),
        })),
        pendingReviews: pendingRes.rows.map((p) => ({
          reviewId: toShortEntityRef(p.id, 'REV'),
          auditRef: toShortEntityRef(p.id, 'AUD'),
          tenantId: p.tenant_id,
          kind: p.kind,
          policyCode: p.policy_code,
          merchantNotice: p.merchant_notice,
          internalReason: p.reason,
          reviewMode: 'SECOND_PERSON',
          initiatorStaffId: p.staff_id,
          requestedAt: toIso(p.requested_at),
        })),
      }
    })

    return opsJsonOk(payload)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
