// GET /api/ops/automation: tenants, pause receipts and delayed resumes, straight from the database.
import { toShortEntityRef } from '@/app/automation-control/automation-control-model'
import { industryCodeOf } from '@/server/automation-service'
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { OPS_WRITER_ROLES } from '@/server/ops-write'

export const dynamic = 'force-dynamic'

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取全平台与租户级自动化开关状态')
    if (auth instanceof Response) return auth

    const payload = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取自动化开关快照' }, async (tx) => {
      const tenantsRes = await tx.query<{
        tenant_id: string
        tenant_name: string
        slug: string
        industry_pack: string | null
        status: string
        site_status: string
        is_paused: boolean
      }>(
        `SELECT t.id::text AS tenant_id,
                COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name,
                t.slug,
                t.industry_pack,
                t.status,
                t.site_status,
                app_automation_paused_by(t.id, 'automation.all') IS NOT NULL AS is_paused
           FROM tenant t
          ORDER BY t.updated_at DESC`,
      )

      const actionsRes = await tx.query<{
        id: string
        action_type: string
        status: string
        scope: string | null
        target: string | null
        tenant_refs: string[] | null
        reason: string
        idempotency_key: string
        staff_id: string
        requested_at: Date | string
        effective_at: Date | string | null
        reviewed_by: string | null
        reviewed_at: Date | string | null
        review_note: string | null
        revoked_by: string | null
        revoked_at: Date | string | null
        revoke_reason: string | null
      }>(
        `SELECT id::text, action_type, status, params ->> 'scope' AS scope, params ->> 'targetIdentifier' AS target,
                params -> 'tenantRefs' AS tenant_refs, reason, idempotency_key, staff_id::text, requested_at, effective_at,
                reviewed_by::text, reviewed_at, review_note, revoked_by::text, revoked_at, revoke_reason
           FROM staff_action
          WHERE action_type IN ('AUTOMATION_PAUSE', 'AUTOMATION_RESUME') AND params ->> 'scope' IS NOT NULL
          ORDER BY requested_at DESC
          LIMIT 100`,
      )

      const pausedIds = new Set(tenantsRes.rows.filter((t) => t.is_paused).map((t) => t.tenant_id))
      const tenantIdByRef = new Map(tenantsRes.rows.map((t) => [toShortEntityRef(t.tenant_id, 'TNT'), t.tenant_id]))

      return {
        canWrite: OPS_WRITER_ROLES.has(auth.staff.staffRole) && !auth.qaTenantIds,
        tenants: tenantsRes.rows.map((t) => ({
          tenantId: t.tenant_id,
          tenantName: t.tenant_name,
          primaryDomain: `${t.slug}.residential-agent.com`,
          industryCode: industryCodeOf(t.industry_pack),
          accountStatus: t.status,
          siteStatus: t.site_status,
          automationPaused: t.is_paused,
          originalReceiptSlots: 0,
          cancelledByMerchantSlots: 0,
          historicalConsumedSlots: 0,
          remainingActiveSlots: 0,
        })),
        pauseReceipts: actionsRes.rows
          .filter((a) => a.action_type === 'AUTOMATION_PAUSE')
          .map((a) => ({
            actionId: a.id,
            idempotencyKey: a.idempotency_key,
            scope: a.scope,
            targetIdentifier: a.target,
            affectedTenantCount:
              a.scope === 'PLATFORM'
                ? tenantsRes.rows.length
                : a.scope === 'TENANT'
                  ? 1
                  : tenantsRes.rows.filter((t) => industryCodeOf(t.industry_pack) === a.target).length,
            initiatorStaffId: a.staff_id,
            pausedAt: toIso(a.requested_at),
          })),
        delayedResumes: actionsRes.rows
          .filter((a) => a.action_type === 'AUTOMATION_RESUME')
          .map((a) => ({
            actionId: a.id,
            idempotencyKey: a.idempotency_key,
            scope: a.scope,
            targetIdentifier: a.target,
            status:
              a.status === 'REVOKED'
                ? 'cancelled'
                : a.status === 'PENDING_REVIEW'
                  ? 'delayed_pending'
                  : a.reviewed_by
                    ? 'post_reviewed'
                    : 'executed_pending_post_review',
            eligibleTenantIds: (a.tenant_refs ?? []).flatMap((ref) => tenantIdByRef.get(ref) ?? []),
            stillPausedTenantIds:
              a.status === 'EFFECTIVE' ? (a.tenant_refs ?? []).flatMap((ref) => tenantIdByRef.get(ref) ?? []).filter((id) => pausedIds.has(id)) : [],
            reason: a.reason,
            initiatorStaffId: a.staff_id,
            createdAt: toIso(a.requested_at),
            ...(a.effective_at ? { effectiveAt: toIso(a.effective_at) } : {}),
            ...(a.status === 'EFFECTIVE' && a.effective_at ? { executedAt: toIso(a.effective_at) } : {}),
            cancelReason: a.revoke_reason,
            cancelledByStaffId: a.revoked_by,
            ...(a.revoked_at ? { cancelledAt: toIso(a.revoked_at) } : {}),
            postReviewNote: a.review_note,
            postReviewerStaffId: a.reviewed_by,
            ...(a.reviewed_at ? { postReviewedAt: toIso(a.reviewed_at) } : {}),
          })),
      }
    })

    return opsJsonOk(payload)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
