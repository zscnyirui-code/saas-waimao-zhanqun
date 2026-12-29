// POST /api/ops/wallet-metering/refunds/:refundRef/failed：转账失败或被退回，发起第二人复核的整笔冲正。
import { handleOpsWrite, OPS_BANK_TOPUP_ROLES } from '@/server/ops-finance-write'
import { reportRefundTransferFailed } from '@/server/ops-refund-requests'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ refundRef: string }> }): Promise<Response> {
  const { refundRef } = await context.params
  return handleOpsWrite(request, '运营台钱包报告退款转账失败', (write) => reportRefundTransferFailed(write, refundRef), OPS_BANK_TOPUP_ROLES)
}
