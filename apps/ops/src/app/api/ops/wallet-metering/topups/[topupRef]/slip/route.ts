// GET /api/ops/wallet-metering/topups/:topupRef/slip：能确认到账的员工下载这笔充值的转账水单。
import { mapOpsRouteError, opsJsonFailure, requireOpsApiStaff } from '@/server/ops-api-http'
import { OPS_BANK_TOPUP_ROLES } from '@/server/ops-finance-write'
import { openTopupSlipInDb } from '@/server/ops-topup-slip'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, context: { readonly params: Promise<{ readonly topupRef: string }> }): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口打开银行转账水单')
    if (auth instanceof Response) return auth
    if (auth.qaTenantIds || !OPS_BANK_TOPUP_ROLES.has(auth.staff.staffRole)) return opsJsonFailure('forbidden')
    const { topupRef } = await context.params
    const parts = /^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/.exec(topupRef)
    if (!parts) return opsJsonFailure('not_found')
    const file = await openTopupSlipInDb(auth.db, { staffId: auth.staff.staffId, topupId: parts.slice(1).join('-') })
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
