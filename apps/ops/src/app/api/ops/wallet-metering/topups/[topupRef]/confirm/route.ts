// POST /api/ops/wallet-metering/topups/:topupRef/confirm：对着银行流水把商户提报的转账充值入账。
import { confirmBankTopup } from '@/server/ops-bank-topups'
import { handleOpsWrite, OPS_BANK_TOPUP_ROLES } from '@/server/ops-finance-write'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ topupRef: string }> }): Promise<Response> {
  const { topupRef } = await context.params
  return handleOpsWrite(request, '运营台钱包确认银行转账', (write) => confirmBankTopup(write, topupRef), OPS_BANK_TOPUP_ROLES)
}
