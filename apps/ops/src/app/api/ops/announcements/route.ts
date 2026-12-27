// 运营台平台站内公告查询、发布与撤回接口 GET/POST /api/ops/announcements（直连 PostgreSQL announcement + staff_action）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff, requireOpsJsonMutation } from '@/server/ops-api-http'
import { mutateOpsAnnouncementInDb, readOpsAnnouncementsSnapshot } from '@/server/ops-notices'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取平台站内公告台账')
    if (auth instanceof Response) return auth

    const snapshot = await readOpsAnnouncementsSnapshot(auth.db, {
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
    const auth = await requireOpsJsonMutation(request, { reason: '运营台发布或撤回平台站内公告' })
    if (auth instanceof Response) return auth

    const result = await mutateOpsAnnouncementInDb(auth.db, {
      staff: auth.staff,
      body: auth.body,
    })
    return opsJsonOk({ ok: true, auditRef: result.auditRef, announcement: result.announcement }, result.statusCode)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
