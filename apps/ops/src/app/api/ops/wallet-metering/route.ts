// 运营台钱包与计量监控快照接口 GET /api/ops/wallet-metering（直连 tenant / wallet / balance_gate / wallet_ledger / usage_charge）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { readOpsWalletMeteringSnapshotPayload } from '@/server/ops-wallet-metering-snapshot'

export const dynamic = 'force-dynamic'

export async function GET(request?: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取钱包与用量计量快照')
    if (auth instanceof Response) return auth

    const url = request ? new URL(request.url) : null
    const payload = await readOpsWalletMeteringSnapshotPayload(auth.db, {
      staff: auth.staff,
      qaTenantIds: auth.qaTenantIds,
      periodMonth: url?.searchParams.get('periodMonth'),
      keyword: url?.searchParams.get('keyword'),
    })

    return opsJsonOk(payload)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
