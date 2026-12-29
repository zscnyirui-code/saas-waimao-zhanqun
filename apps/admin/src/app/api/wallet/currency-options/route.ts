// A5-05: GET /api/wallet/currency-options. Before the wallet exists, which currencies can be paid and used; once it does
// there is no choice left and nothing is listed.
import { airwallexFor } from '@/server/airwallex'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readWalletCurrencyOptions } from '@/server/wallet-currency'
import { readWalletFinancialSnapshotInTx, requireActiveWalletMemberRole } from '../_shared'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')

    const db = await getDb()
    const body = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      if ((await readWalletFinancialSnapshotInTx(tx, session.tenantId)).walletOpened) return { walletOpened: true }
      const gateway = await airwallexFor(tx, session.tenantId)
      return { walletOpened: false, currencyOptions: await readWalletCurrencyOptions(tx, { onlineGateway: gateway !== null }) }
    })
    return jsonOk(body)
  } catch (error) {
    return mapRouteError(error)
  }
}
