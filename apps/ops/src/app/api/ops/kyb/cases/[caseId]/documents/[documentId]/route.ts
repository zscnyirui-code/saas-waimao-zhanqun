import { mapOpsRouteError, opsJsonFailure, requireOpsApiStaff } from '@/server/ops-api-http'
import { openKybDocumentInDb } from '@/server/ops-kyb-document'
import { canStaffWriteKybCases, resolveOpsKybCaseUuidInDb } from '@/server/ops-kyb-processing-api'

export const dynamic = 'force-dynamic'

export async function GET(
  _request: Request,
  context: { readonly params: Promise<{ readonly caseId: string; readonly documentId: string }> },
): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口打开企业验证文件')
    if (auth instanceof Response) return auth
    const { staff, db } = auth
    if (auth.qaTenantIds || !canStaffWriteKybCases(staff.staffRole)) return opsJsonFailure('forbidden')
    const { caseId, documentId } = await context.params
    const resolved = await resolveOpsKybCaseUuidInDb(db, { staffId: staff.staffId, caseIdentifier: caseId, reason: '运营台接口解析企业验证案件短码' })
    const file = await openKybDocumentInDb(db, { staffId: staff.staffId, caseId: resolved, documentId })
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${file.fileName}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
