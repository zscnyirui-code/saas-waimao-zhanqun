import { publicUrl } from '@platform/access-gate'
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { parseOpsQueueQueryInput, queryOpsQueuePageFromDb } from '@/server/ops-queues-pagination'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台查询五队列分页列表')
    if (auth instanceof Response) return auth

    const url = publicUrl(request)
    const parsed = parseOpsQueueQueryInput({
      queue: url.searchParams.get('queue'),
      page: url.searchParams.get('page'),
      pageSize: url.searchParams.get('pageSize'),
      limit: url.searchParams.get('limit'),
      cursor: url.searchParams.get('cursor'),
    })
    if (!parsed.ok) {
      return opsJsonFailure('invalid_input')
    }

    const result = await queryOpsQueuePageFromDb(auth.db, {
      staffId: auth.staff.staffId,
      queue: parsed.value.queue,
      page: parsed.value.page,
      pageSize: parsed.value.pageSize,
      cursor: parsed.value.cursor,
      qaTenantIds: auth.qaTenantIds,
    })
    return opsJsonOk(result)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
