// A5-19 / ADM-WALLET-REFUND-INVOICE-API：单张有效票据详情只读接口 GET /api/wallet/invoices/[invoiceId]（隐藏已作废与跨租户票据）。
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireActiveWalletMemberRole, toIsoString, toShortWalletCode } from '../../_shared'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, context: { params: Promise<{ invoiceId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')

    const { invoiceId } = await context.params
    if (!isValidUuid(invoiceId)) return jsonFailure('not_found')

    const db = await getDb()
    const detail = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)

      const res = await tx.query<{
        id: string
        doc_type: string
        number: string
        currency: string
        total_minor: string
        issued_at: Date | string
        period_start: Date | string | null
        period_end: Date | string | null
        file_storage_key: string | null
      }>(
        `SELECT
           id,
           doc_type,
           number,
           currency,
           total_minor::text AS total_minor,
           issued_at,
           period_start::text AS period_start,
           period_end::text AS period_end,
           file_storage_key
           FROM invoice_ref
          WHERE tenant_id = $1::uuid
            AND id = $2::uuid
            AND voided_at IS NULL
          LIMIT 1`,
        [session.tenantId, invoiceId.toLowerCase()],
      )
      const row = res.rows[0]
      if (!row) return null

      return {
        invoiceRef: toShortWalletCode(row.id, 'INV'),
        docType: row.doc_type,
        number: row.number,
        currency: row.currency,
        totalMinor: row.total_minor,
        issuedAt: toIsoString(row.issued_at),
        periodStart: row.period_start ?? null,
        periodEnd: row.period_end ?? null,
        fileStorageKey: row.file_storage_key,
      }
    })

    if (!detail) return jsonFailure('not_found')
    return jsonOk(detail)
  } catch (error) {
    return mapRouteError(error)
  }
}
