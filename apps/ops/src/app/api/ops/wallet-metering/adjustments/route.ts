// POST /api/ops/wallet-metering/adjustments：带 reviewId 是第二人复核，否则是发起。

import { handleOpsWrite } from '@/server/ops-finance-write'
import { approveWalletAdjustment, submitWalletAdjustment } from '@/server/ops-wallet-writes'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleOpsWrite(request, '运营台钱包人工调账', (context) =>
    'reviewId' in context.body ? approveWalletAdjustment(context) : submitWalletAdjustment(context),
  )
}
