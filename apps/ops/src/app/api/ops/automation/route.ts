// 运营台自动化紧急熔断与恢复总控快照接口 GET /api/ops/automation（直连 tenant / automation_switch / platform_automation_switch）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'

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
                EXISTS (
                  SELECT 1 FROM automation_switch s
                   WHERE s.tenant_id = t.id AND s.resumed_at IS NULL
                ) AS is_paused
           FROM tenant t
          ORDER BY t.updated_at DESC
          LIMIT 100`,
      )

      const platformPausesRes = await tx.query<{
        id: string
        scope_type: string
        scope_key: string
        reason: string
        paused_at: Date | string
        paused_by: string | null
      }>(
        `SELECT id::text AS id, scope_type, scope_key, reason, paused_at, paused_by::text AS paused_by
           FROM platform_automation_switch
          WHERE resumed_at IS NULL
          ORDER BY paused_at DESC
          LIMIT 50`,
      )

      return {
        tenants: tenantsRes.rows.map((t) => ({
          tenantId: t.tenant_id,
          tenantName: t.tenant_name,
          primaryDomain: `${t.slug}.storefront.residential-agent.com`,
          industryCode: t.industry_pack === 'appliances' ? 'appliances' : 'lighting',
          accountStatus: t.status,
          siteStatus: t.site_status,
          automationPaused: t.is_paused,
          originalReceiptSlots: 0,
          cancelledByMerchantSlots: 0,
          historicalConsumedSlots: 0,
          remainingActiveSlots: 0,
        })),
        pauseReceipts: platformPausesRes.rows.map((p) => ({
          actionId: p.id,
          scope: p.scope_type === 'INDUSTRY' ? 'INDUSTRY' : p.scope_type === 'FEATURE' ? 'CAPABILITY' : 'PLATFORM',
          targetKey: p.scope_key,
          reason: p.reason,
          pausedAt: toIso(p.paused_at),
          operatorStaffId: p.paused_by ?? auth.staff.staffId,
        })),
      }
    })

    return opsJsonOk(payload)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
