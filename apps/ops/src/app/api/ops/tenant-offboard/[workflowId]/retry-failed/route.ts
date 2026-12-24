// POST /api/ops/tenant-offboard/:workflowId/retry-failed：针对失败子系统单独重试退场清理，强制法律保全互斥拦截并留痕。
import { mapOpsRouteError, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { executeOpsTenantOffboardMutation } from '@/server/ops-tenant-offboard'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, ctx: { params: Promise<{ workflowId: string }> }): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台重试停用租户失败子系统清理' })
    if (auth instanceof Response) return auth
    const { workflowId } = await ctx.params
    const result = await executeOpsTenantOffboardMutation(auth.db, {
      staff: auth.staff,
      workflowLookup: decodeURIComponent(workflowId),
      expectedMode: 'RETRY_FAILED_ONLY',
      body: auth.body,
    })
    return opsJsonOk(result)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
