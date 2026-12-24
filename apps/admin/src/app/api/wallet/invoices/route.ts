// A5-19 / ADM-WALLET-REFUND-INVOICE-API：商户票据引用只读列表 GET /api/wallet/invoices 与开票申请登记 POST /api/wallet/invoices（零税率百分比字段）。
import { AppError } from '@platform/core'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireActiveWalletMemberRole, toIsoString, toShortWalletCode } from '../_shared'

export const dynamic = 'force-dynamic'

const invoiceApplicationBodySchema = z.strictObject({
  taxId: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length >= 4 && v.length <= 80),
  invoiceTitle: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length >= 2 && v.length <= 200),
  amountRangeNote: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length >= 4 && v.length <= 500),
  contactEmail: z.string().trim().max(254).optional(),
})

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')

    const db = await getDb()
    const items = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)

      const res = await tx.query<{
        id: string
        doc_type: string
        number: string
        currency: string
        total_minor: string
        issued_at: Date | string
        file_storage_key: string | null
      }>(
        `SELECT
           id,
           doc_type,
           number,
           currency,
           total_minor::text AS total_minor,
           issued_at,
           file_storage_key
           FROM invoice_ref
          WHERE tenant_id = $1::uuid
            AND voided_at IS NULL
          ORDER BY issued_at DESC, id DESC
          LIMIT 100`,
        [session.tenantId],
      )

      return res.rows.map((row) => ({
        invoiceRef: toShortWalletCode(row.id, 'INV'),
        docType: row.doc_type,
        number: row.number,
        currency: row.currency,
        totalMinor: row.total_minor,
        issuedAt: toIsoString(row.issued_at),
        fileStorageKey: row.file_storage_key,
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

    const parsed = invoiceApplicationBodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const { taxId, invoiceTitle, amountRangeNote, contactEmail } = parsed.data

    const db = await getDb()
    const receipt = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })

      const subject = `Invoice application · ${invoiceTitle.slice(0, 120)}`
      const contextObj = {
        requestKind: 'WALLET_INVOICE_APPLICATION',
        taxId,
        invoiceTitle,
        amountRangeNote,
        ...(contactEmail ? { contactEmail } : {}),
      }

      const ticketIns = await tx.query<{ id: string; created_at: Date | string }>(
        `INSERT INTO ticket (tenant_id, category, priority, subject, source, opened_by, context)
         VALUES ($1::uuid, 'PAYMENT', 'NORMAL', $2, 'ADMIN', $3::uuid, $4::jsonb)
         RETURNING id, created_at`,
        [session.tenantId, subject, session.userId, JSON.stringify(contextObj)],
      )
      const createdTicket = ticketIns.rows[0]
      if (!createdTicket) {
        throw new AppError('external_unavailable', 'Failed to register invoice application')
      }

      const messageBody = `Invoice Title: ${invoiceTitle}\nTax ID: ${taxId}\nScope: ${amountRangeNote}${contactEmail ? `\nContact: ${contactEmail}` : ''}`
      await tx.query(
        `INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body, attachments)
         VALUES ($1::uuid, $2::uuid, 'USER', $3::uuid, $4, '[]'::jsonb)`,
        [session.tenantId, createdTicket.id, session.userId, messageBody],
      )

      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1::uuid, 'USER', $2::uuid, 'wallet.invoice.request', 'ticket', $3::uuid, $4::jsonb)`,
        [session.tenantId, session.userId, createdTicket.id, JSON.stringify({ invoiceTitle, hasTaxId: true })],
      )

      return {
        status: 'invoice_pending' as const,
        registrationNo: toShortWalletCode(createdTicket.id, 'INV-REG'),
        submittedAt: toIsoString(createdTicket.created_at),
      }
    })

    return jsonOk(receipt, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
