// POST /api/ops/enforcement/mail-sending：员工解除一个商户的代发暂停（D3-10），要写理由。
import { mapOpsRouteError, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { resumeMailSendingInDb } from '@/server/ops-mail-sending'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台解除商户代发暂停' })
    if (auth instanceof Response) return auth
    return opsJsonOk({ ok: true, ...(await resumeMailSendingInDb(auth.db, auth.staff.staffId, auth.body)) })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
