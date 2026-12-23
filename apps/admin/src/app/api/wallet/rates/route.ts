// A5-21 参考汇率只读接口 GET /api/wallet/rates（直连 fx_rate 表；无数据时诚实返回 available: false）。
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireActiveWalletMemberRole, toIsoString } from '../_shared'

export const dynamic = 'force-dynamic'

interface FxRateRow {
  quote_currency: string
  rate: string
  effective_date: Date | string
  source: string
  created_at: Date | string
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')

    const db = await getDb()
    const payload = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      const res = await tx.query<FxRateRow>(
        `SELECT DISTINCT ON (quote_currency)
                quote_currency,
                rate::text AS rate,
                effective_date,
                source,
                created_at
           FROM fx_rate
          WHERE base_currency = 'USD'
          ORDER BY quote_currency, effective_date DESC, created_at DESC`,
      )

      const rates = res.rows.map((row) => ({
        baseCurrency: 'USD' as const,
        quoteCurrency: row.quote_currency,
        rate: row.rate,
        effectiveDate: row.effective_date instanceof Date ? row.effective_date.toISOString().slice(0, 10) : String(row.effective_date).slice(0, 10),
        source: row.source,
        recordedAt: toIsoString(row.created_at),
      }))

      return {
        baseCurrency: 'USD' as const,
        available: rates.length > 0,
        rates,
      }
    })

    return jsonOk(payload)
  } catch (error) {
    return mapRouteError(error)
  }
}
