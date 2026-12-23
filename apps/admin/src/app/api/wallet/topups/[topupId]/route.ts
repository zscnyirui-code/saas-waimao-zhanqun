// A5-05 / A5-06 单笔充值订单详情只读接口 GET /api/wallet/topups/[topupId]（支持短编码 TOP-XXXXYYYY 与 UUID，严格租户 RLS）。
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireActiveWalletMemberRole, toIsoString, toShortWalletCode } from '../../_shared'

export const dynamic = 'force-dynamic'

interface TopupDetailRow {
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
  credited_at: Date | string | null
}

function mapFriendlyTopupStatus(rawStatus: string): 'pending' | 'succeeded' | 'failed' | 'expired' {
  switch (rawStatus.toUpperCase()) {
    case 'CREDITED':
    case 'SUCCEEDED':
      return 'succeeded'
    case 'FAILED':
    case 'REJECTED':
      return 'failed'
    case 'EXPIRED':
    case 'CANCELLED':
      return 'expired'
    default:
      return 'pending'
  }
}

export async function GET(_request: Request, context: { params: Promise<{ topupId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const { topupId } = await context.params
    const trimmed = String(topupId ?? '').trim()
    if (!trimmed || trimmed.length > 80) {
      return jsonFailure('invalid_input')
    }

    const db = await getDb()
    const detail = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      const res = await tx.query<TopupDetailRow>(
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
           created_at,
           credited_at
           FROM topup
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC
          LIMIT 200`,
        [session.tenantId],
      )

      const upperTarget = trimmed.toUpperCase()
      const row = res.rows.find((candidate) => candidate.id.toUpperCase() === upperTarget || toShortWalletCode(candidate.id, 'TOP') === upperTarget)
      if (!row) return null

      const status = mapFriendlyTopupStatus(row.status)
      return {
        id: toShortWalletCode(row.id, 'TOP'),
        currency: row.currency,
        method: row.method,
        status,
        rawStatus: row.status,
        amountMinor: row.amount_minor,
        feeMinor: row.fee_minor,
        creditedMicros: row.credited_micros,
        isAuto: row.is_auto,
        bankReference: row.bank_reference,
        note: row.note,
        createdAt: toIsoString(row.created_at),
        settledAt: row.credited_at ? toIsoString(row.credited_at) : null,
      }
    })

    if (!detail) {
      return jsonFailure('not_found')
    }

    return jsonOk(detail)
  } catch (error) {
    return mapRouteError(error)
  }
}
