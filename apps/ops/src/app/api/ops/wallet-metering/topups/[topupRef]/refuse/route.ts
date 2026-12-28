// POST /api/ops/wallet-metering/topups/:topupRef/refuse：拒绝一笔待核对的银行转账（水单不对、钱没到）。
import { refuseBankTopup } from '@/server/ops-bank-topups'
import { handleOpsWrite, OPS_BANK_TOPUP_ROLES } from '@/server/ops-finance-write'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ topupRef: string }> }): Promise<Response> {
  const { topupRef } = await context.params
  return handleOpsWrite(request, '运营台钱包拒绝银行转账', (write) => refuseBankTopup(write, topupRef), OPS_BANK_TOPUP_ROLES)
}
