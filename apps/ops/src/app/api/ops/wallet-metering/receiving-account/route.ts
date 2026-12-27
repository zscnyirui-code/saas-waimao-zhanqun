// GET/POST /api/ops/wallet-metering/receiving-account：平台收款账户（仅 PLATFORM_ADMIN）。

import { handleOpsWrite } from '@/server/ops-finance-write'
import { readReceivingAccount, saveReceivingAccount } from '@/server/ops-receiving-account'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return readReceivingAccount()
}

export async function POST(request: Request): Promise<Response> {
  return handleOpsWrite(request, '运营台保存平台收款账户', saveReceivingAccount)
}
