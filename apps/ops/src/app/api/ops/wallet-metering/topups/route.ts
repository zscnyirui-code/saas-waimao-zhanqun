// GET /api/ops/wallet-metering/topups：待核对的银行转账充值。
import { listPendingBankTopups } from '@/server/ops-bank-topups'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return listPendingBankTopups()
}
