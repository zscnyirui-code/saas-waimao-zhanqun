// POST /api/ops/wallet-metering/reconciliation/[id]/acknowledge：id 为 provider_usage_daily.id。

import { handleOpsWrite } from '@/server/ops-finance-write'
import { acknowledgeReconciliation } from '@/server/ops-wallet-writes'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await context.params
  return handleOpsWrite(request, '运营台登记计量对账差异', (write) => acknowledgeReconciliation(write, id))
}
