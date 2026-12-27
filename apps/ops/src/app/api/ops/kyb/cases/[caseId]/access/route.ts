import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { changeKybViewAccessInDb } from '@/server/ops-kyb-manual-screening'
import { canStaffWriteKybCases, resolveOpsKybCaseUuidInDb } from '@/server/ops-kyb-processing-api'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { readonly params: Promise<{ readonly caseId: string }> }): Promise<Response> {
  try {
    const mut = await requireOpsJsonMutation(request, { reason: '运营台接口申请或批准查看企业验证资料' })
    if (mut instanceof Response) return mut
    if (!canStaffWriteKybCases(mut.staff.staffRole)) return opsJsonFailure('forbidden')

    const caseId = await resolveOpsKybCaseUuidInDb(mut.db, {
      staffId: mut.staff.staffId,
      caseIdentifier: (await context.params).caseId,
      reason: '运营台接口解析企业验证案件短码',
    })
    await changeKybViewAccessInDb(mut.db, { staffId: mut.staff.staffId, caseId, body: mut.body })
    return opsJsonOk({ ok: true })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
