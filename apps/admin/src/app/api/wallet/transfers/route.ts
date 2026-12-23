// A5-05 / A5-06：首笔充值线下转账提报接口 POST /api/wallet/transfers（锁定币种并落盘 PENDING MANUAL topup）。
import { AppError } from '@platform/core'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import {
  microsPerMinorUnit,
  readWalletFinancialSnapshotInTx,
  requireActiveWalletMemberRole,
  type SupportedWalletCurrency,
  toBigIntSafe,
  toIsoString,
  toShortWalletCode,
  WALLET_CURRENCIES,
} from '../_shared'

export const dynamic = 'force-dynamic'

const transferSubmitSchema = z.strictObject({
  currency: z.enum(WALLET_CURRENCIES),
  amountMinor: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,15}$/)]),
  remittanceRef: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length >= 2 && v.length <= 128),
  payerAccountName: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length >= 1 && v.length <= 160),
  slipFileName: z.string().max(260).optional(),
  slipFileSize: z.number().int().nonnegative().max(20_000_000).optional(),
  slipMimeType: z.string().max(120).optional(),
  lockCurrency: z.boolean().optional(),
})

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated

    const parsed = transferSubmitSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const requestedCurrency: SupportedWalletCurrency = parsed.data.currency
    const amountMinorBig = BigInt(String(parsed.data.amountMinor))
    if (amountMinorBig <= 0n) return jsonFailure('invalid_input')

    const rawNote = `${parsed.data.remittanceRef} | ${parsed.data.payerAccountName}`.slice(0, 500)
    const slipFileName = (parsed.data.slipFileName ?? '').trim()
    const slipStorageKey =
      slipFileName.length > 0 && !slipFileName.includes('..') && !slipFileName.startsWith('/') ? `pending-slip/${slipFileName}`.slice(0, 512) : null

    const db = await getDb()
    const payload = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })

      let walletRes = await tx.query<{ currency: SupportedWalletCurrency }>(
        `SELECT currency
           FROM wallet
          WHERE tenant_id = $1::uuid
          FOR UPDATE`,
        [session.tenantId],
      )

      if (!walletRes.rows[0]) {
        walletRes = await tx.query<{ currency: SupportedWalletCurrency }>(
          `INSERT INTO wallet (tenant_id, currency, created_by)
           VALUES ($1::uuid, $2, $3::uuid)
           ON CONFLICT (tenant_id) DO NOTHING
           RETURNING currency`,
          [session.tenantId, requestedCurrency, session.userId],
        )
        if (!walletRes.rows[0]) {
          walletRes = await tx.query<{ currency: SupportedWalletCurrency }>(
            `SELECT currency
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
        [session.tenantId, requestedCurrency, amountMinorBig.toString(), slipStorageKey, rawNote, session.userId],
      )
      const created = ins.rows[0]
      if (!created) {
        throw new AppError('external_unavailable', 'Failed to record manual bank transfer')
      }

      const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
      const pendingRes = await tx.query<{ pending_minor: string | null }>(
        `SELECT COALESCE(SUM(amount_minor), 0)::text AS pending_minor
           FROM topup
          WHERE tenant_id = $1::uuid
            AND status IN ('PENDING', 'REVIEWING')`,
        [session.tenantId],
      )
      const divisor = microsPerMinorUnit(requestedCurrency)
      const availableMinor = toBigIntSafe(snapshot.availableMicros) / divisor
      const pendingMinor = toBigIntSafe(pendingRes.rows[0]?.pending_minor)

      return {
        transfer: {
          transferId: toShortWalletCode(created.id, 'TRF'),
          currency: requestedCurrency,
          amountMinor: amountMinorBig.toString(),
          status: 'PENDING_REVIEW' as const,
          remittanceRef: parsed.data.remittanceRef,
          submittedAt: toIsoString(created.created_at),
        },
        wallet: {
          currency: requestedCurrency,
          currencyLocked: true,
          availableBalanceMinor: availableMinor.toString(),
          pendingReviewMinor: pendingMinor.toString(),
        },
      }
    })

    return jsonOk(payload, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
