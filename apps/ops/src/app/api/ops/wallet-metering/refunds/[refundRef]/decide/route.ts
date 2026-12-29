// POST /api/ops/wallet-metering/refunds/:refundRef/decide：批准（记一次钱包扣款）或拒绝一份退款申请。
import { handleOpsWrite, OPS_BANK_TOPUP_ROLES } from '@/server/ops-finance-write'
import { decideRefundRequest } from '@/server/ops-refund-requests'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ refundRef: string }> }): Promise<Response> {
  const { refundRef } = await context.params
  return handleOpsWrite(request, '运营台钱包处理退款申请', (write) => decideRefundRequest(write, refundRef), OPS_BANK_TOPUP_ROLES)
}
