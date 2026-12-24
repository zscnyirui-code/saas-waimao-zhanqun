// GET /api/ops/tenants/:tenantId/360?reason=...：租户 360 五维只读巡检。理由写入审计日志；不返回联系人、询盘正文或认证原件。
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { loadOpsTenantWallets } from '@/server/ops-tenant-wallets'
import { getOpsTenantDetailFromDb } from '../../../../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

const VERIFICATION: Readonly<Record<string, string>> = { APPROVED: 'VERIFIED', IN_REVIEW: 'PENDING', NEEDS_INFO: 'PENDING', REJECTED: 'RESTRICTED' }

export async function GET(request: Request, ctx: { params: Promise<{ tenantId: string }> }): Promise<Response> {
  try {
    const reason = new URL(request.url).searchParams.get('reason')?.trim() ?? ''
    if (reason.length < 4) return opsJsonFailure('invalid_input')
    const auth = await requireOpsApiStaff(reason)
    if (auth instanceof Response) return auth
    const tenantId = decodeURIComponent((await ctx.params).tenantId).toLowerCase()
    if (auth.qaTenantIds && !auth.qaTenantIds.includes(tenantId)) return opsJsonFailure('not_found')

    const { tenant, recentAuditLogs } = await getOpsTenantDetailFromDb(auth.db, { staffId: auth.staff.staffId, tenantId, reason })
    const extra = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason, tenantId }, async (tx) => ({
      wallet: (await loadOpsTenantWallets(tx, [tenantId])).get(tenantId),
      kyb: (await tx.query<{ status: string }>('SELECT status FROM kyb_case WHERE tenant_id = $1::uuid', [tenantId])).rows[0]?.status,
      failures: (
        await tx.query<{ id: string; workflow_key: string; started_at: Date | string; total: number }>(
          `SELECT id, workflow_key, started_at, count(*) OVER ()::int AS total FROM workflow_run
            WHERE tenant_id = $1::uuid AND status = 'FAILED' AND started_at >= now() - interval '24 hours'
            ORDER BY started_at DESC LIMIT 5`,
          [tenantId],
        )
      ).rows,
    }))

    return opsJsonOk({
      tenantId: tenant.tenantId,
      merchantName: tenant.legalName,
      primaryDomain: tenant.primaryDomain ?? '',
      auditReceiptRef: recentAuditLogs[0]?.id,
      accountStatusCard: { accountStatus: tenant.status, siteStatus: tenant.siteStatus, countryCode: tenant.country, updatedAt: tenant.updatedAt },
      walletBalanceCard: { walletConnected: Boolean(extra.wallet), wallets: extra.wallet ? [extra.wallet] : [] },
      trustTierCard: {
        trustTier: tenant.trustLevel,
        verificationStatus: VERIFICATION[extra.kyb ?? ''] ?? 'NOT_CONNECTED',
        openAbuseReports: tenant.openAbuseReportCount,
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
