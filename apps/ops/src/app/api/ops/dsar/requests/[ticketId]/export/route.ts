// POST /api/ops/dsar/requests/:ticketId/export  生成并下载申请人本人的数据文件（先核验身份；支持 UUID 与 CSR 短码；每次生成都记审计）。
import { isAppError } from '@platform/core'
import { toDsarShortRef } from '@/app/dsar-workflow/dsar-workflow-model'
import { mapOpsRouteError, OPS_NO_STORE_HEADERS, opsJsonFailure, requireOpsJsonMutation } from '@/server/ops-api-http'
import { exportOpsDsarDataFromDb } from '@/server/ops-dsar'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ ticketId: string }> }): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台生成个人数据文件' })
    if (auth instanceof Response) return auth
    const { ticketId } = await context.params
    const file = await exportOpsDsarDataFromDb(auth.db, {
      staffId: auth.staff.staffId,
      email: auth.staff.email,
      ticketId,
      reason: auth.body.reason,
    })
    const safeRef = toDsarShortRef(ticketId, 'CSR').toLowerCase()
    const type = file.startsWith('{') ? 'json' : 'csv'
    return new Response(file, {
      headers: {
        ...OPS_NO_STORE_HEADERS,
        'Content-Type': `${type === 'json' ? 'application/json' : 'text/csv'}; charset=utf-8`,
        'Content-Disposition': `attachment; filename="data-request-${safeRef}.${type}"`,
      },
    })
  } catch (error) {
    if (isAppError(error) && error.message === 'workspace export too large') {
      return opsJsonFailure('conflict', undefined, { reason: 'export_too_large' })
    }
    return mapOpsRouteError(error)
  }
}
