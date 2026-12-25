// GET /api/ops/automation: tenants, pause receipts and uncapped delayed-resume queue, straight from the database.
import { toShortEntityRef } from '@/app/automation-control/automation-control-model'
import { AUTH_REVOKED_SQL, ENFORCEMENT_ACTIVE_SQL, industryCodeOf } from '@/server/automation-service'
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { OPS_WRITER_ROLES } from '@/server/ops-write'

export const dynamic = 'force-dynamic'

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

interface StaffActionRow {
  readonly id: string
  readonly action_type: string
  readonly status: string
  readonly scope: string | null
  readonly target: string | null
  readonly tenant_refs: string[] | null
  readonly reason: string
  readonly idempotency_key: string
  readonly staff_id: string
  readonly requested_at: Date | string
  readonly effective_at: Date | string | null
  readonly reviewed_by: string | null
  readonly reviewed_at: Date | string | null
  readonly review_note: string | null
  readonly revoked_by: string | null
  readonly revoked_at: Date | string | null
  readonly revoke_reason: string | null
}

const ACTION_SELECT_COLS = `id::text, action_type, status, params ->> 'scope' AS scope, params ->> 'targetIdentifier' AS target,
  params -> 'tenantRefs' AS tenant_refs, reason, idempotency_key, staff_id::text, requested_at, effective_at,
  reviewed_by::text, reviewed_at, review_note, revoked_by::text, revoked_at, revoke_reason`

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取全平台与租户级自动化开关状态')
    if (auth instanceof Response) return auth

    const qaScoped = Array.isArray(auth.qaTenantIds)
    const qaIdsParam = qaScoped ? auth.qaTenantIds : null

    const payload = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取自动化开关快照' }, async (tx) => {
      const tenantsRes = await tx.query<{
        tenant_id: string
        tenant_name: string
        slug: string
        primary_domain: string | null
        industry_pack: string | null
        status: string
        site_status: string
        is_paused: boolean
        enforcement_active: boolean
        auth_revoked: boolean
        total_slots: number
        remaining_active_slots: number
        cancelled_slots: number
        consumed_slots: number
      }>(
        `SELECT t.id::text AS tenant_id,
                COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name,
                t.slug,
                (
                  SELECT sd.hostname
                    FROM site_domain sd
                   WHERE sd.tenant_id = t.id AND sd.is_primary = true AND sd.status <> 'REMOVED'
                   LIMIT 1
                ) AS primary_domain,
                t.industry_pack,
                t.status,
                t.site_status,
                app_automation_paused_by(t.id, 'automation.all') IS NOT NULL AS is_paused,
                ${ENFORCEMENT_ACTIVE_SQL} AS enforcement_active,
                ${AUTH_REVOKED_SQL} AS auth_revoked,
                COALESCE(sp.total_slots, 0)::int AS total_slots,
                COALESCE(sp.remaining_active_slots, 0)::int AS remaining_active_slots,
                COALESCE(sp.cancelled_slots, 0)::int AS cancelled_slots,
                COALESCE(sp.consumed_slots, 0)::int AS consumed_slots
           FROM tenant t
           LEFT JOIN (
             SELECT tenant_id,
                    count(*)::int AS total_slots,
                    count(*) FILTER (WHERE status IN ('PLANNED', 'GENERATED', 'GATE_PASSED', 'SCHEDULED'))::int AS remaining_active_slots,
                    count(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled_slots,
                    count(*) FILTER (WHERE status IN ('PUBLISHED', 'BLOCKED', 'FAILED'))::int AS consumed_slots
               FROM social_post
              GROUP BY tenant_id
           ) sp ON sp.tenant_id = t.id
          WHERE ($1::uuid[] IS NULL OR t.id = ANY($1::uuid[]))
          ORDER BY t.updated_at DESC`,
        [qaIdsParam],
      )

      const pausesRes = await tx.query<StaffActionRow>(
        `SELECT ${ACTION_SELECT_COLS}
           FROM staff_action
          WHERE action_type = 'AUTOMATION_PAUSE'
            AND params ->> 'scope' IS NOT NULL
            AND ($1::uuid[] IS NULL OR tenant_id IS NULL OR tenant_id = ANY($1::uuid[]))
          ORDER BY requested_at DESC
          LIMIT 200`,
        [qaIdsParam],
      )

      // Delayed-resume & post-review queue is queried separately without a shared LIMIT 100 cap so pause bursts never evict active queue items.
      const resumesRes = await tx.query<StaffActionRow>(
        `SELECT ${ACTION_SELECT_COLS}
           FROM staff_action
          WHERE action_type = 'AUTOMATION_RESUME'
            AND params ->> 'scope' IS NOT NULL
            AND ($1::uuid[] IS NULL OR tenant_id IS NULL OR tenant_id = ANY($1::uuid[]))
          ORDER BY requested_at DESC`,
        [qaIdsParam],
      )

      const pausedIds = new Set(tenantsRes.rows.filter((t) => t.is_paused).map((t) => t.tenant_id))
      const tenantIdByRef = new Map(tenantsRes.rows.map((t) => [toShortEntityRef(t.tenant_id, 'TNT'), t.tenant_id]))
      const allowedShortRefs = new Set(tenantsRes.rows.map((t) => toShortEntityRef(t.tenant_id, 'TNT')))
      const allowedTenantIds = new Set(tenantsRes.rows.map((t) => t.tenant_id))
      const allowedIndustries = new Set<string>(tenantsRes.rows.map((t) => String(industryCodeOf(t.industry_pack) ?? '')))

      const matchPauseTenants = (scope: string | null, target: string | null) => {
        if (scope === 'PLATFORM') return tenantsRes.rows
        if (scope === 'TENANT') return tenantsRes.rows.filter((t) => toShortEntityRef(t.tenant_id, 'TNT') === target || t.tenant_id === target)
        return tenantsRes.rows.filter((t) => industryCodeOf(t.industry_pack) === target)
      }

      const isActionVisibleInScope = (a: StaffActionRow): boolean => {
        if (!qaScoped) return true
        if (a.scope === 'PLATFORM') return true
        if (a.scope === 'TENANT') {
          return Boolean(a.target && (allowedShortRefs.has(a.target) || allowedTenantIds.has(a.target)))
        }
        return Boolean(a.target && allowedIndustries.has(a.target))
      }

      return {
        canWrite: OPS_WRITER_ROLES.has(auth.staff.staffRole) && !auth.qaTenantIds,
        tenants: tenantsRes.rows.map((t) => ({
          tenantId: t.tenant_id,
          tenantName: t.tenant_name,
          primaryDomain: t.primary_domain ?? `${t.slug}.residential-agent.com`,
          industryCode: industryCodeOf(t.industry_pack),
          accountStatus: t.status,
          siteStatus: t.site_status,
          automationPaused: t.is_paused,
          enforcementActive: t.enforcement_active,
          authRevoked: t.auth_revoked,
          originalReceiptSlots: t.total_slots,
          cancelledByMerchantSlots: t.cancelled_slots,
          historicalConsumedSlots: t.consumed_slots,
          remainingActiveSlots: t.remaining_active_slots,
        })),
        pauseReceipts: pausesRes.rows.filter(isActionVisibleInScope).map((a) => {
          const matched = matchPauseTenants(a.scope, a.target)
          return {
            actionId: a.id,
            idempotencyKey: a.idempotency_key,
            scope: a.scope,
            targetIdentifier: a.target,
            affectedTenantCount: a.scope === 'TENANT' && matched.length === 0 ? 1 : matched.length,
            pausedRemainingSlots: matched.reduce((sum, t) => sum + t.remaining_active_slots, 0),
            excludedCancelledSlots: matched.reduce((sum, t) => sum + t.cancelled_slots, 0),
            initiatorStaffId: a.staff_id,
            pausedAt: toIso(a.requested_at),
          }
        }),
        delayedResumes: resumesRes.rows.filter(isActionVisibleInScope).map((a) => ({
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
