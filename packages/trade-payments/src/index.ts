// @platform/trade-payments（E1/E2/E3/E4 贸易报价、防诈骗收款账户、里程碑托管收款、乱序对账与退款争议领域服务）

import { createMilestonesAndReconcileHandlers } from './milestones-and-reconcile.ts'
import { createPayoutAndQuotesHandlers } from './payout-and-quotes.ts'
import { createTradePaymentsStore } from './store.ts'
import type { TradePaymentsDeps, TradePaymentsService } from './types.ts'

export * from './quote-preview.ts'
export * from './types.ts'

/** 创建 E1/E2/E3/E4 纯后端贸易报价与收款服务实例 */
export function createTradePaymentsService(deps: TradePaymentsDeps): TradePaymentsService {
  const store = createTradePaymentsStore(deps)
  return {
    ...createPayoutAndQuotesHandlers(store),
    ...createMilestonesAndReconcileHandlers(store),
  }
}
