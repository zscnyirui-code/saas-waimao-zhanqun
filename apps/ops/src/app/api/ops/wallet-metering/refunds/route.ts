// GET /api/ops/wallet-metering/refunds：商户的余额退款申请（待处理在前）。
import { listRefundRequests } from '@/server/ops-refund-requests'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return listRefundRequests()
}
