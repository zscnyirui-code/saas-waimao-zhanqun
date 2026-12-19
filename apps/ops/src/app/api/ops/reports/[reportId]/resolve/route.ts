import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { resolveOpsAbuseReportInDb } from '../../../../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, ctx: { params: Promise<{ reportId: string }> }): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台接口处置页脚举报与信任安全工单' })
    if (auth instanceof Response) return auth

    const { reportId } = await ctx.params
    const nextStatus = auth.body.nextStatus
    if (nextStatus !== 'IN_REVIEW' && nextStatus !== 'ACTIONED' && nextStatus !== 'DISMISSED') {
      return opsJsonFailure('invalid_input')
    }
    const reason = typeof auth.body.reason === 'string' ? auth.body.reason : ''
    const resolutionNote = typeof auth.body.resolutionNote === 'string' ? auth.body.resolutionNote : null
    const assignTenantId = typeof auth.body.assignTenantId === 'string' ? auth.body.assignTenantId : null
    const emergencyOfflineTenant = auth.body.emergencyOfflineTenant === true

    const report = await resolveOpsAbuseReportInDb(auth.db, {
      staffId: auth.staff.staffId,
      reportId: decodeURIComponent(reportId),
      nextStatus,
      reason,
      resolutionNote,
      assignTenantId,
      emergencyOfflineTenant,
    })

    return opsJsonOk({ report })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
