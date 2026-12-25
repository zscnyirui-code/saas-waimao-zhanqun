import { filterSettlementItems, normalizeSettlementItem } from '@/app/finance/reconciliation-exports/recon-exports-model'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { assertReconcileRole, querySettlementItems } from '@/server/reconciliation'
import { settlementFilterSchema } from '@/server/reconciliation-filter'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const parsed = settlementFilterSchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
    if (!parsed.success) return jsonFailure('invalid_input')
    const db = await getDb()
    const all = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await assertReconcileRole(tx)
      return querySettlementItems(tx)
    })
    const items = all.filter((item) => filterSettlementItems([normalizeSettlementItem(item)], parsed.data).length > 0)
    return jsonOk({ externalGatewayConnected: false, items })
  } catch (error) {
    return mapRouteError(error)
  }
}
