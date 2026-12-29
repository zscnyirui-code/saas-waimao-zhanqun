// POST /api/ops/wallet-metering/refunds/:refundRef/paid：记下财务已经汇出的银行或通道编号。
import { handleOpsWrite, OPS_BANK_TOPUP_ROLES } from '@/server/ops-finance-write'
import { recordRefundPaid } from '@/server/ops-refund-requests'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ refundRef: string }> }): Promise<Response> {
  const { refundRef } = await context.params
  return handleOpsWrite(request, '运营台钱包记录退款汇出', (write) => recordRefundPaid(write, refundRef), OPS_BANK_TOPUP_ROLES)
}
