// POST /api/ops/tenant-offboard/:workflowId/purge：执行已关闭租户五子系统退场清理，强制法律保全互斥拦截、写入 deletion_record 与 audit_log。
import { mapOpsRouteError, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { executeOpsTenantOffboardMutation } from '@/server/ops-tenant-offboard'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, ctx: { params: Promise<{ workflowId: string }> }): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台执行停用租户退场数据清理' })
    if (auth instanceof Response) return auth
    const { workflowId } = await ctx.params
    const result = await executeOpsTenantOffboardMutation(auth.db, {
      staff: auth.staff,
      workflowLookup: decodeURIComponent(workflowId),
      expectedMode: 'INITIAL_PURGE',
      body: auth.body,
    })
    return opsJsonOk(result)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
