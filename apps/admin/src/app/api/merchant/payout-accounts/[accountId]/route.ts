import { changePayoutAccount } from '@/server/payout-account'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ accountId: string }> }): Promise<Response> {
  return changePayoutAccount(request, (await params).accountId)
}
