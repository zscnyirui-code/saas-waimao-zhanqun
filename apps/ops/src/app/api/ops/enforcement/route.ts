// 运营台合规处置与举报队列快照接口 GET /api/ops/enforcement（直连 tenant / abuse_report / enforcement_action）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff, requireOpsJsonMutation } from '@/server/ops-api-http'
import { mutateOpsEnforcementInDb } from '@/server/ops-enforcement'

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
          ORDER BY updated_at DESC
          LIMIT 100`,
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
      }>(
        `SELECT id::text AS action_id,
                tenant_id::text AS tenant_id,
                kind,
                policy_code,
                merchant_notice,
                status,
                decided_by::text AS decided_by,
                decided_at
           FROM enforcement_action
          WHERE status = 'ACTIVE'
          ORDER BY decided_at DESC
          LIMIT 100`,
      )

      return {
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
          sourceChannel: r.source,
          policyCategory: r.category,
          targetUrl: r.target_url,
          summary: r.description,
          triageStatus: r.status,
          receivedAt: toIso(r.received_at),
        })),
        activeActions: actionsRes.rows.map((a) => ({
          actionId: a.action_id,
          tenantId: a.tenant_id,
          actionKind: a.kind,
          policyCategory: a.policy_code,
          reasonSummary: a.merchant_notice,
          status: a.status,
          initiatedByStaffId: a.decided_by,
          effectiveAt: toIso(a.decided_at),
        })),
        pendingReviews: [],
      }
    })

    return opsJsonOk(payload)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台执行合规处置' })
    if (auth instanceof Response) return auth
    await mutateOpsEnforcementInDb(auth.db, auth.staff.staffId, auth.body)
    return opsJsonOk({ ok: true })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
