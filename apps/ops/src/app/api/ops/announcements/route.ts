// POST /api/ops/announcements：发布一条平台公告。

import { publishOpsAnnouncement } from '@/server/ops-announcements'
import { mapOpsRouteError, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台发布平台公告' })
    if (auth instanceof Response) return auth
    return opsJsonOk(await publishOpsAnnouncement(auth.db, auth.staff.staffId, auth.body))
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
