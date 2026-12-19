// A5-05 / A5-06 / ADM-WALLET-REFUND-INVOICE-API：线下转账水单提报 POST /api/wallet/transfer-slips（自动开户锁定币种，落盘 PENDING topup）。
import { AppError } from '@platform/core'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireActiveWalletMemberRole, type SupportedWalletCurrency, toIsoString, toShortWalletCode, WALLET_CURRENCIES } from '../_shared'

export const dynamic = 'force-dynamic'

const transferSlipBodySchema = z.strictObject({
  currency: z.enum(WALLET_CURRENCIES),
  amountMinor: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,15}$/)]),
  slipStorageKey: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length >= 3 && v.length <= 512 && !v.includes('..') && !v.startsWith('/')),
  note: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length <= 500)
    .optional(),
})

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated

    const parsed = transferSlipBodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const amountMinorBig = BigInt(String(parsed.data.amountMinor))
    if (amountMinorBig <= 0n) return jsonFailure('invalid_input')
    const requestedCurrency: SupportedWalletCurrency = parsed.data.currency
    const noteParam = parsed.data.note && parsed.data.note.length > 0 ? parsed.data.note : null

    const db = await getDb()
    const receipt = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })

      let walletRes = await tx.query<{ currency: SupportedWalletCurrency; remittance_code: string }>(
        `SELECT currency, remittance_code
           FROM wallet
          WHERE tenant_id = $1::uuid
          FOR UPDATE`,
        [session.tenantId],
      )

      if (!walletRes.rows[0]) {
        walletRes = await tx.query<{ currency: SupportedWalletCurrency; remittance_code: string }>(
          `INSERT INTO wallet (tenant_id, currency, created_by)
           VALUES ($1::uuid, $2, $3::uuid)
           ON CONFLICT (tenant_id) DO NOTHING
           RETURNING currency, remittance_code`,
          [session.tenantId, requestedCurrency, session.userId],
        )
        if (!walletRes.rows[0]) {
          walletRes = await tx.query<{ currency: SupportedWalletCurrency; remittance_code: string }>(
            `SELECT currency, remittance_code
               FROM wallet
              WHERE tenant_id = $1::uuid
              FOR UPDATE`,
            [session.tenantId],
          )
        }
      }

      const walletRow = walletRes.rows[0]
      if (!walletRow) {
        throw new AppError('external_unavailable', 'Failed to open or read tenant wallet')
      }
      if (walletRow.currency !== requestedCurrency) {
        throw new AppError('conflict', `Wallet currency is locked to ${walletRow.currency}`)
      }

      const ins = await tx.query<{ id: string; created_at: Date | string }>(
        `INSERT INTO topup (
           tenant_id, currency, method, status, amount_minor, slip_storage_key, note, created_by
         ) VALUES (
           $1::uuid, $2, 'MANUAL', 'PENDING', $3::bigint, $4, $5, $6::uuid
         )
         RETURNING id, created_at`,
        [session.tenantId, requestedCurrency, amountMinorBig.toString(), parsed.data.slipStorageKey, noteParam, session.userId],
      )
      const created = ins.rows[0]
      if (!created) {
        throw new AppError('external_unavailable', 'Failed to create manual transfer slip topup')
      }

      return {
        status: 'pending_review' as const,
        slipRef: toShortWalletCode(created.id, 'SLP'),
        currency: requestedCurrency,
        amountMinor: amountMinorBig.toString(),
        remittanceCode: walletRow.remittance_code,
        submittedAt: toIsoString(created.created_at),
      }
    })

    return jsonOk(receipt, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
