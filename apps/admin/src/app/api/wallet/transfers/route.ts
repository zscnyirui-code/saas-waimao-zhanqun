// A5-05 / A5-06：首笔充值线下转账提报接口 POST /api/wallet/transfers（锁定币种并幂等落盘 PENDING MANUAL topup，不伪造未上传水单键）。
import { AppError } from '@platform/core'
import { z } from 'zod'
import { isBelowMinimumTopup } from '@/lib/min-topup'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { buildManualTransferReceipt, type PendingManualTransferRow } from '@/server/manual-transfer-receipt'
import { payableInsteadOf } from '@/server/wallet-currency'
import { type StoredTransferSlipObject, validateAndStoreTransferSlipBytes } from '@/server/wallet-medium-pg'
import { attachSlipToPendingTopup, auditSlipUpload, decodeSlipBase64, isSameSlip, screenSlip } from '@/server/wallet-slip-attach'
import {
  microsPerMinorUnit,
  readWalletFinancialSnapshotInTx,
  requireActiveWalletMemberRole,
  type SupportedWalletCurrency,
  toBigIntSafe,
  WALLET_CURRENCIES,
} from '../_shared'

export const dynamic = 'force-dynamic'

const MAX_JSON_UPLOAD_BODY_BYTES = 15 * 1024 * 1024

const transferSubmitSchema = z.strictObject({
  method: z.literal('bank_transfer').optional(),
  currency: z.enum(WALLET_CURRENCIES),
  amountMinor: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,15}$/)]),
  amountMajor: z.string().max(64).optional(),
  remittanceRef: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length >= 2 && v.length <= 128),
  payerAccountName: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length >= 1 && v.length <= 160)
    .optional(),
  slipFileName: z.string().max(260).optional(),
  slipFileSize: z.number().int().nonnegative().max(20_000_000).optional(),
  slipSizeBytes: z.number().int().nonnegative().max(20_000_000).optional(),
  slipMimeType: z.string().max(120).optional(),
  fileContentBase64: z.string().min(4).max(14_500_000).optional(),
  note: z.string().max(300).optional(),
  lockCurrency: z.boolean().optional(),
})

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request, { maxBytes: MAX_JSON_UPLOAD_BODY_BYTES })
    if (gated instanceof Response) return gated

    const parsed = transferSubmitSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const requestedCurrency: SupportedWalletCurrency = parsed.data.currency
    const amountMinorBig = BigInt(String(parsed.data.amountMinor))
    if (amountMinorBig <= 0n) return jsonFailure('invalid_input')

    const trailingNote = parsed.data.payerAccountName ?? parsed.data.note?.trim() ?? ''
    // Mark new payer fields; older suffixes could be an unstructured note. Match the old
    // encoding too so historical pending submissions do not duplicate during rollout.
    const legacyNote = (trailingNote ? `${parsed.data.remittanceRef} | ${trailingNote}` : parsed.data.remittanceRef).slice(0, 500)
    const provenance = parsed.data.payerAccountName ? 'payer:v1:' : 'note:v1:'
    const rawNote = (trailingNote ? `${parsed.data.remittanceRef} | ${provenance}${trailingNote}` : parsed.data.remittanceRef).slice(0, 500)
    // Only verified, stored bytes ever give a transfer a storage key; a file name alone records nothing.
    const slipBytes = parsed.data.fileContentBase64 === undefined ? null : decodeSlipBase64(parsed.data.fileContentBase64)
    if (parsed.data.fileContentBase64 !== undefined && !slipBytes) return jsonFailure('invalid_input')

    const db = await getDb()
    const scanStatus = slipBytes ? await screenSlip(db, session, slipBytes, parsed.data.slipFileName ?? '') : 'PENDING'
    const outcome = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
      // the minimum applies to a new top-up only: one already pending still takes its slip and answers as duplicate
      const belowMinimum = isBelowMinimumTopup(amountMinorBig, requestedCurrency)

      let walletRes = await tx.query<{ currency: SupportedWalletCurrency }>(
        `SELECT currency
           FROM wallet
          WHERE tenant_id = $1::uuid
          FOR UPDATE`,
        [session.tenantId],
      )

      if (!walletRes.rows[0]) {
        if (belowMinimum) return null
        const payableCurrencies = await payableInsteadOf(tx, requestedCurrency)
        if (payableCurrencies) return { payableCurrencies }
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

      // Dot5 #1858: transactional idempotent replay under wallet FOR UPDATE lock without touching bank_reference before credit.
      const existingRes = await tx.query<PendingManualTransferRow>(
        `SELECT id::text AS id, currency, amount_minor::text AS amount_minor, note, created_at, slip_storage_key
           FROM topup
          WHERE tenant_id = $1::uuid
            AND method = 'MANUAL'
            AND status = 'PENDING'
            AND currency = $2
            AND amount_minor = $3::bigint
            AND note IN ($4, $5)
          ORDER BY created_at ASC
          LIMIT 1`,
        [session.tenantId, requestedCurrency, amountMinorBig.toString(), rawNote, legacyNote],
      )

      let record = existingRes.rows[0]
      let deduplicated = Boolean(record)
      if (!record && belowMinimum) return null

      let stored: StoredTransferSlipObject | null = null
      // a row that has its slip keeps it, so nothing more is written to disk
      if (slipBytes && !record?.slip_storage_key) {
        const declaredSizeBytes = parsed.data.slipSizeBytes ?? parsed.data.slipFileSize
        stored = await validateAndStoreTransferSlipBytes({
          tenantId: session.tenantId,
          fileName: parsed.data.slipFileName ?? '',
          mimeType: parsed.data.slipMimeType ?? '',
          ...(declaredSizeBytes !== undefined ? { declaredSizeBytes } : {}),
          bytes: slipBytes,
        })
      }
      // sent again with a file: the earlier submission without one gets it
      const slipKeptFirst = Boolean(slipBytes && record?.slip_storage_key && !isSameSlip(record.slip_storage_key, slipBytes))
      if (record && stored && (await attachSlipToPendingTopup(tx, session, record.id, stored, { scanStatus }))) {
        record = { ...record, slip_storage_key: stored.slipStorageKey }
      }

      if (!record) {
        const ins = await tx.query<PendingManualTransferRow>(
          `INSERT INTO topup (
             tenant_id, currency, method, status, amount_minor, slip_storage_key, note, created_by
           ) VALUES (
             $1::uuid, $2, 'MANUAL', 'PENDING', $3::bigint, $4, $5, $6::uuid
           )
           RETURNING id::text AS id, currency, amount_minor::text AS amount_minor, note, created_at, slip_storage_key`,
          [session.tenantId, requestedCurrency, amountMinorBig.toString(), stored?.slipStorageKey ?? null, rawNote, session.userId],
        )
        record = ins.rows[0]
        deduplicated = false
        if (record && stored) await auditSlipUpload(tx, session, record.id, stored, { scanStatus })
      }

      if (!record) {
        throw new AppError('external_unavailable', 'Failed to record manual bank transfer')
      }

      const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
      const pendingRes = await tx.query<{ pending_minor: string | null }>(
        `SELECT COALESCE(SUM(amount_minor), 0)::text AS pending_minor
           FROM topup
          WHERE tenant_id = $1::uuid
            AND method = 'MANUAL'
            AND status = 'PENDING'`,
        [session.tenantId],
      )
      const divisor = microsPerMinorUnit(requestedCurrency)
      const availableMinor = toBigIntSafe(snapshot.availableMicros) / divisor
      const pendingMinor = toBigIntSafe(pendingRes.rows[0]?.pending_minor)

      return {
        statusCode: deduplicated ? 200 : 201,
        payload: {
          deduplicated,
          ...(slipKeptFirst ? { slipKeptFirst: true } : {}),
          transfer: buildManualTransferReceipt(record),
          wallet: {
            currency: requestedCurrency,
            currencyLocked: true,
            remittanceCode: snapshot.remittanceCode,
            availableBalanceMinor: availableMinor.toString(),
            pendingReviewMinor: pendingMinor.toString(),
          },
        },
      }
    })

    if (!outcome) return jsonFailure('invalid_input', 400, { reason: 'below_minimum' })
    if ('payableCurrencies' in outcome) return jsonFailure('invalid_input', 400, { reason: 'no_receiving_account', ...outcome })
    return jsonOk(outcome.payload, outcome.statusCode)
  } catch (error) {
    return mapRouteError(error)
  }
}
