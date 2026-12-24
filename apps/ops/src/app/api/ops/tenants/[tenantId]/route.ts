import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { resolveOpsTenantDetailIdInDb } from '@/server/ops-workbench-loader'
import { getOpsTenantDetailFromDb } from '../../../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, ctx: { params: Promise<{ tenantId: string }> }): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口读取租户360详情')
    if (auth instanceof Response) return auth

    const { tenantId } = await ctx.params
    const resolvedTenantId = await resolveOpsTenantDetailIdInDb(auth.db, {
      staffId: auth.staff.staffId,
      rawTenantParam: decodeURIComponent(tenantId),
      reason: '运营台接口解析租户详情短码',
      qaTenantIds: auth.qaTenantIds,
    })
    if (!resolvedTenantId) return opsJsonFailure('not_found')

    const detail = await getOpsTenantDetailFromDb(auth.db, {
      staffId: auth.staff.staffId,
      tenantId: resolvedTenantId,
    })

    return opsJsonOk({ detail })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
