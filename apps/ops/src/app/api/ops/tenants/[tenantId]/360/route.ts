// GET /api/ops/tenants/:tenantId/360?reason=...：租户 360 五维只读巡检（支持 UUID / TNT- 短码 / slug）。理由写入审计日志；不返回联系人、询盘正文或认证原件。
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { resolveOpsTenantIdentifierInDb } from '@/server/ops-tenant-short-ref'
import { loadOpsTenantWallets } from '@/server/ops-tenant-wallets'
import { getOpsTenantDetailFromDb } from '../../../../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

const VERIFICATION: Readonly<Record<string, string>> = {
  APPROVED: 'VERIFIED',
  IN_REVIEW: 'PENDING',
  NEEDS_INFO: 'PENDING',
  REJECTED: 'RESTRICTED',
}

export async function GET(request: Request, ctx: { params: Promise<{ tenantId: string }> }): Promise<Response> {
  try {
    const reason = new URL(request.url).searchParams.get('reason')?.trim() ?? ''
    if (reason.length < 4) return opsJsonFailure('invalid_input')
    const auth = await requireOpsApiStaff(reason)
    if (auth instanceof Response) return auth

    const rawParam = decodeURIComponent((await ctx.params).tenantId)
    const tenantId = await resolveOpsTenantIdentifierInDb(auth.db, {
      staffId: auth.staff.staffId,
      rawIdentifier: rawParam,
      reason,
      qaTenantIds: auth.qaTenantIds,
    })

    const { tenant, recentAuditLogs } = await getOpsTenantDetailFromDb(auth.db, { staffId: auth.staff.staffId, tenantId, reason })
    const extra = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason, tenantId }, async (tx) => {
      const [walletMap, kybRes, failuresRes, callsTodayRes, endpointsRes] = await Promise.all([
        loadOpsTenantWallets(tx, [tenantId]),
        tx.query<{ status: string }>('SELECT status FROM kyb_case WHERE tenant_id = $1::uuid ORDER BY updated_at DESC LIMIT 1', [tenantId]),
        tx.query<{ id: string; workflow_key: string; started_at: Date | string; total: number }>(
          `SELECT id, workflow_key, started_at, count(*) OVER ()::int AS total FROM workflow_run
            WHERE tenant_id = $1::uuid AND status = 'FAILED' AND started_at >= now() - interval '24 hours'
            ORDER BY started_at DESC LIMIT 5`,
          [tenantId],
        ),
        tx.query<{ calls: number }>(
          `SELECT count(*)::int AS calls
             FROM model_call
            WHERE tenant_id = $1::uuid
              AND created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Kuala_Lumpur') AT TIME ZONE 'Asia/Kuala_Lumpur'`,
          [tenantId],
        ),
        tx.query<{ enabled_count: number }>('SELECT count(*)::int AS enabled_count FROM model_endpoint WHERE enabled = true'),
      ])
      return {
        wallet: walletMap.get(tenantId),
        kyb: kybRes.rows[0]?.status,
        failures: failuresRes.rows,
        callsToday: Number(callsTodayRes.rows[0]?.calls ?? 0),
        enabledEndpoints: Number(endpointsRes.rows[0]?.enabled_count ?? 0),
      }
    })

    const eligibilityStatus =
      tenant.status === 'SUSPENDED' || tenant.status === 'CLOSED'
        ? 'SUSPENDED'
        : tenant.siteStatus === 'FROZEN' || extra.kyb === 'REJECTED'
          ? 'RESTRICTED'
          : 'ELIGIBLE'

    return opsJsonOk({
      tenantId: tenant.tenantId,
      merchantName: tenant.legalName,
      primaryDomain: tenant.primaryDomain ?? '',
      auditReceiptRef: recentAuditLogs[0]?.id,
      accountStatusCard: { accountStatus: tenant.status, siteStatus: tenant.siteStatus, countryCode: tenant.country, updatedAt: tenant.updatedAt },
      walletBalanceCard: { walletConnected: Boolean(extra.wallet), wallets: extra.wallet ? [extra.wallet] : [] },
      trustTierCard: {
        trustTier: tenant.trustLevel,
        verificationStatus: extra.kyb ? (VERIFICATION[extra.kyb] ?? 'PENDING') : 'PENDING',
        openAbuseReports: tenant.openAbuseReportCount,
      },
      modelEligibilityCard: {
        eligibilityStatus,
        profileCode: extra.enabledEndpoints > 0 ? 'B2B_MULTILINGUAL_STANDARD' : 'PLATFORM_DEFAULT',
        dailyQuotaUsedUnits: String(extra.callsToday),
        dailyQuotaCapUnits: null,
      },
      recentWorkflowFailuresCard: {
        failedCount24h: extra.failures[0]?.total ?? 0,
        recentFailures: extra.failures.map((r) => ({
          workflowRunId: r.id,
          workflowCode: r.workflow_key,
          failedAt: new Date(r.started_at).toISOString(),
        })),
      },
    })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
