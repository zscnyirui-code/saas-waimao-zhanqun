// A5-19：开票抬头保存接口 PUT /api/wallet/invoices/profile（持久化到租户级 invoice_profile 表，并返回确认回执）。
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireActiveWalletMemberRole, toIsoString } from '../../_shared'

export const dynamic = 'force-dynamic'

const invoiceProfileSchema = z.strictObject({
  legalName: z.string().trim().min(1).max(200),
  taxId: z.string().trim().min(1).max(80),
  registeredAddress: z.string().trim().min(1).max(400),
  billingEmail: z.string().trim().email().max(200),
})

interface InvoiceProfileRow {
  id: string
  legal_name: string
  tax_id: string
  registered_address: string
  billing_email: string
  version: number
  updated_at: Date | string
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated

    const parsed = invoiceProfileSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const { legalName, taxId, registeredAddress, billingEmail } = parsed.data
    const normalizedTaxId = taxId.toUpperCase()
    const normalizedEmail = billingEmail.toLowerCase()

    const db = await getDb()
    const row = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: false }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })

      const res = await tx.query<InvoiceProfileRow>(
        `INSERT INTO invoice_profile (
           tenant_id,
           legal_name,
           tax_id,
           registered_address,
           billing_email,
           version,
           created_at,
           updated_at
         )
         VALUES ($1::uuid, $2, $3, $4, $5, 1, now(), now())
         ON CONFLICT (tenant_id) DO UPDATE SET
           legal_name = EXCLUDED.legal_name,
           tax_id = EXCLUDED.tax_id,
           registered_address = EXCLUDED.registered_address,
           billing_email = EXCLUDED.billing_email,
           version = invoice_profile.version + 1,
           updated_at = now()
         RETURNING id, legal_name, tax_id, registered_address, billing_email, version, updated_at`,
        [session.tenantId, legalName, normalizedTaxId, registeredAddress, normalizedEmail],
      )
      const saved = res.rows[0]
      if (!saved) throw new Error('invoice_profile upsert returned no row')
      return saved
    })

    const versionTag = `v${row.version}`
    const updatedAt = toIsoString(row.updated_at)

    return jsonOk({
      invoiceProfileId: row.id,
      version: versionTag,
      updatedAt,
      invoiceProfile: {
        id: row.id,
        invoiceProfileId: row.id,
        version: versionTag,
        legalName: row.legal_name,
        taxId: row.tax_id,
        registeredAddress: row.registered_address,
        billingEmail: row.billing_email,
        updatedAt,
      },
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
