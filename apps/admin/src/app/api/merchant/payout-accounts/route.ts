import { addPayoutAccount, listPayoutAccounts } from '@/server/payout-account'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return listPayoutAccounts()
}

export async function POST(request: Request): Promise<Response> {
  return addPayoutAccount(request)
}
