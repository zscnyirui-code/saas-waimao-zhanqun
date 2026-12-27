// 运营台商户申诉列表与独立复核裁决接口 GET/POST /api/ops/appeals（直连 PostgreSQL enforcement_action + staff_action）。
import { isAppError } from '@platform/core'
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff, requireOpsJsonMutation } from '@/server/ops-api-http'
import { decideOpsAppealInDb, readOpsAppealsSnapshot } from '@/server/ops-appeals'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取商户申诉与裁决台账')
    if (auth instanceof Response) return auth

    const snapshot = await readOpsAppealsSnapshot(auth.db, {
      staff: auth.staff,
      qaTenantIds: auth.qaTenantIds,
    })
    return opsJsonOk(snapshot)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台执行商户申诉独立复核裁决' })
    if (auth instanceof Response) return auth

    const result = await decideOpsAppealInDb(auth.db, {
      staff: auth.staff,
      body: auth.body,
    })
    return opsJsonOk(result)
  } catch (error) {
    if (isAppError(error) && error.code === 'conflict' && (error.message === 'independent_reviewer_required' || error.message === 'appeal_already_decided')) {
      return opsJsonFailure('conflict', 409, { detail: error.message })
    }
    return mapOpsRouteError(error)
  }
}
