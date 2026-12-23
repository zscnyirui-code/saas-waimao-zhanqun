// A5-05 / A5-06：商户充值记录列表只读接口 GET /api/wallet/topups（直连 topup 表，严格租户 RLS 与短编码脱敏）。
import { jsonFailure, jsonOk, mapRouteError, NO_STORE_HEADERS, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireActiveWalletMemberRole, toIsoString, toShortWalletCode } from '../_shared'

export const dynamic = 'force-dynamic'

interface TopupRow {
  id: string
  currency: string
  method: 'ONLINE' | 'MANUAL'
  status: string
  amount_minor: string
  fee_minor: string
  credited_micros: string | null
  is_auto: boolean
  bank_reference: string | null
  note: string | null
  created_at: Date | string
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')

    const db = await getDb()
    const items = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      const res = await tx.query<TopupRow>(
        `SELECT
           id,
           currency,
           method,
           status,
           amount_minor::text AS amount_minor,
           fee_minor::text AS fee_minor,
           credited_micros::text AS credited_micros,
           is_auto,
           bank_reference,
           note,
           created_at
           FROM topup
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC
          LIMIT 50`,
        [session.tenantId],
      )

      return res.rows.map((row) => ({
        id: toShortWalletCode(row.id, 'TOP'),
        currency: row.currency,
        method: row.method,
        status: row.status,
        amountMinor: row.amount_minor,
        feeMinor: row.fee_minor,
        creditedMicros: row.credited_micros,
        isAuto: row.is_auto,
        bankReference: row.bank_reference,
        note: row.note,
        createdAt: toIsoString(row.created_at),
      }))
    })

    return jsonOk({ items })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    return Response.json({ code: 'service_unavailable', pspConnected: false }, { status: 503, headers: NO_STORE_HEADERS })
  } catch (error) {
    return mapRouteError(error)
  }
}
