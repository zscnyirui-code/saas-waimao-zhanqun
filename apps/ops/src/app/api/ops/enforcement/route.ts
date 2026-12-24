// 运营台合规处置与举报队列快照与动作接口 GET/POST /api/ops/enforcement（直连 tenant / abuse_report / enforcement_action / staff_action）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff, requireOpsJsonMutation } from '@/server/ops-api-http'
import { mutateOpsEnforcementInDb } from '@/server/ops-enforcement'
import { readOpsEnforcementSnapshotPayload } from '@/server/ops-enforcement-api'

export const dynamic = 'force-dynamic'

export async function GET(request?: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取内容举报与站点处置队列快照')
    if (auth instanceof Response) return auth

    const url = request ? new URL(request.url) : null
    const payload = await readOpsEnforcementSnapshotPayload(auth.db, {
      staff: auth.staff,
      qaTenantIds: auth.qaTenantIds,
      category: url?.searchParams.get('category'),
      keyword: url?.searchParams.get('keyword'),
    })

    return opsJsonOk(payload)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台执行合规处置' })
    if (auth instanceof Response) return auth
    await mutateOpsEnforcementInDb(auth.db, auth.staff.staffId, auth.body)
    return opsJsonOk({ ok: true })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
