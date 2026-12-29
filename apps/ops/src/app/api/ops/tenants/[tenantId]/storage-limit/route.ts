// POST /api/ops/tenants/:tenantId/storage-limit：改一个商户的存储上限（A5-15、R-061），要写理由。
import { mapOpsRouteError, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { setOpsTenantStorageLimit } from '@/server/ops-tenant-limits'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { readonly params: Promise<{ readonly tenantId: string }> }): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台调整商户存储上限' })
    if (auth instanceof Response) return auth
    const { tenantId } = await context.params
    return opsJsonOk({ ok: true, ...(await setOpsTenantStorageLimit(auth.db, auth.staff.staffId, tenantId.toLowerCase(), auth.body)) })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
