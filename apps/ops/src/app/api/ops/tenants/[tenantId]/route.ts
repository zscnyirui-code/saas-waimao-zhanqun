import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { getOpsTenantDetailFromDb } from '../../../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, ctx: { params: Promise<{ tenantId: string }> }): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口读取租户360详情')
    if (auth instanceof Response) return auth

    const { tenantId } = await ctx.params
    const detail = await getOpsTenantDetailFromDb(auth.db, {
      staffId: auth.staff.staffId,
      tenantId: decodeURIComponent(tenantId),
    })

    return opsJsonOk({ detail })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
