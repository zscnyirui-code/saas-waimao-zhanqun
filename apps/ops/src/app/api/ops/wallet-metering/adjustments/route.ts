// POST /api/ops/wallet-metering/adjustments：带 reviewId 是第二人复核（decision CLOSE 为撤回或驳回），否则是发起。

import { WALLET_ADJUSTMENT_ROLES } from '@platform/core'
import { handleOpsWrite } from '@/server/ops-finance-write'
import { approveWalletAdjustment, closeWalletAdjustment, submitWalletAdjustment } from '@/server/ops-wallet-writes'

export const dynamic = 'force-dynamic'

// every role that may do at least one kind; the kind itself is checked per request
const ADJUSTMENT_ROLES: ReadonlySet<string> = new Set(Object.values(WALLET_ADJUSTMENT_ROLES).flat())

export async function POST(request: Request): Promise<Response> {
  return handleOpsWrite(
    request,
    '运营台钱包人工调账',
    (context) => {
      if (!('reviewId' in context.body)) return submitWalletAdjustment(context)
      return context.body.decision === 'CLOSE' ? closeWalletAdjustment(context) : approveWalletAdjustment(context)
    },
    ADJUSTMENT_ROLES,
  )
}
