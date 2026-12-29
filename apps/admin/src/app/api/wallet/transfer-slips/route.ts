import { payableInsteadOf } from '@/server/wallet-currency'
// A5-05 / A5-06 / D-49：线下转账水单提报 POST /api/wallet/transfer-slips（支持 multipart/form-data 与 base64 JSON 真实文件上传、SHA-256 校验与对象存储落盘）。

import { publicUrl } from '@platform/access-gate'
import { AppError } from '@platform/core'
import { z } from 'zod'
import { isBelowMinimumTopup } from '@/lib/min-topup'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { type AdminSession, currentSession } from '@/server/session'
import { MAX_TRANSFER_SLIP_UPLOAD_BYTES, type StoredTransferSlipObject, validateAndStoreTransferSlipBytes } from '@/server/wallet-medium-pg'
import { attachSlipToPendingTopup, auditSlipUpload, decodeSlipBase64, isSameSlip, screenSlip } from '@/server/wallet-slip-attach'
import { requireActiveWalletMemberRole, type SupportedWalletCurrency, toIsoString, toShortWalletCode, WALLET_CURRENCIES } from '../_shared'

export const dynamic = 'force-dynamic'

const MAX_JSON_UPLOAD_BODY_BYTES = 15 * 1024 * 1024

const transferSlipBodySchema = z.strictObject({
  currency: z.enum(WALLET_CURRENCIES),
  amountMinor: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,15}$/)]),
  // accepted from older callers and ignored: only a file received here gives a transfer its storage key
  slipStorageKey: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length >= 3 && v.length <= 512 && !v.includes('..') && !v.startsWith('/'))
    .optional(),
  slipReferenceNo: z.string().trim().min(4).max(64).optional(),
  payerAccountName: z.string().trim().min(2).max(120).optional(),
  fileName: z.string().max(260).optional(),
  fileMimeType: z.string().max(120).optional(),
  fileSizeBytes: z.number().int().positive().max(MAX_TRANSFER_SLIP_UPLOAD_BYTES).optional(),
  fileContentBase64: z.string().min(4).max(14_500_000).optional(),
  voucherCode: z.string().max(64).optional(),
  note: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length <= 500)
    .optional(),
})

interface NormalizedSlipSubmission {
  readonly session: AdminSession
  readonly currency: SupportedWalletCurrency
  readonly amountMinorBig: bigint
  readonly slipReferenceNo?: string
  readonly payerAccountName?: string
  readonly note?: string
  readonly voucherCode?: string
  readonly rawUpload?: {
    readonly fileName: string
    readonly mimeType: string
    readonly declaredSizeBytes?: number
    readonly bytes: Uint8Array
  }
}

async function parseMultipartSubmission(request: Request): Promise<NormalizedSlipSubmission | Response> {
  const session = await currentSession()
  if (!session) return jsonFailure('unauthenticated')

  const url = publicUrl(request)
  if (request.headers.get('origin') !== url.origin) return jsonFailure('forbidden')
  if (url.search) return jsonFailure('invalid_input')

  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return jsonFailure('invalid_input')
  }

  const rawCurrency = String(formData.get('currency') ?? '')
    .trim()
    .toUpperCase()
  const rawAmountMinor = String(formData.get('amountMinor') ?? '').trim()
  const slipReferenceNo = String(formData.get('slipReferenceNo') ?? '').trim() || undefined
  const payerAccountName = String(formData.get('payerAccountName') ?? '').trim() || undefined
  const voucherCode = String(formData.get('voucherCode') ?? '').trim() || undefined
  const note = String(formData.get('note') ?? '').trim() || undefined

  const fileEntry = formData.get('voucherFile') ?? formData.get('file')
  if (!(fileEntry instanceof Blob)) {
    return jsonFailure('invalid_input')
  }

  const fileName = fileEntry instanceof File && fileEntry.name ? fileEntry.name : 'transfer-slip.pdf'
  if (fileEntry.size <= 0 || fileEntry.size > MAX_TRANSFER_SLIP_UPLOAD_BYTES) {
    return jsonFailure('invalid_input')
  }

  const baseParsed = transferSlipBodySchema.safeParse({
    currency: rawCurrency,
    amountMinor: rawAmountMinor,
    ...(slipReferenceNo ? { slipReferenceNo } : {}),
    ...(payerAccountName ? { payerAccountName } : {}),
    ...(voucherCode ? { voucherCode } : {}),
    ...(note ? { note } : {}),
  })
  if (!baseParsed.success || !baseParsed.data.slipReferenceNo) {
    return jsonFailure('invalid_input')
  }

  const bytes = new Uint8Array(await fileEntry.arrayBuffer())
  return {
    session,
    currency: baseParsed.data.currency,
    amountMinorBig: BigInt(String(baseParsed.data.amountMinor)),
    slipReferenceNo: baseParsed.data.slipReferenceNo,
    payerAccountName: baseParsed.data.payerAccountName,
    voucherCode: baseParsed.data.voucherCode,
    note: baseParsed.data.note,
    rawUpload: {
      fileName,
      mimeType: fileEntry.type || 'application/octet-stream',
      declaredSizeBytes: fileEntry.size,
      bytes,
    },
  }
}

async function parseJsonSubmission(request: Request): Promise<NormalizedSlipSubmission | Response> {
  const gated = await requireJsonMutationSession(request, { maxBytes: MAX_JSON_UPLOAD_BODY_BYTES })
  if (gated instanceof Response) return gated

  const parsed = transferSlipBodySchema.safeParse(gated.body)
  if (!parsed.success || !(parsed.data.slipStorageKey || parsed.data.slipReferenceNo)) {
    return jsonFailure('invalid_input')
  }

  const data = parsed.data
  if (data.fileMimeType !== undefined) {
    const normalizedMime = data.fileMimeType.trim().toLowerCase()
    if (normalizedMime !== 'application/pdf' && normalizedMime !== 'image/png' && normalizedMime !== 'image/jpeg' && normalizedMime !== 'image/jpg') {
      return jsonFailure('invalid_input')
    }
  }

  let rawUpload: NormalizedSlipSubmission['rawUpload']
  if (data.fileContentBase64 !== undefined) {
    const decoded = decodeSlipBase64(data.fileContentBase64)
    if (!decoded) return jsonFailure('invalid_input')
    rawUpload = {
      fileName: data.fileName?.trim() || 'transfer-slip.pdf',
      mimeType: data.fileMimeType?.trim() || 'application/octet-stream',
      ...(data.fileSizeBytes !== undefined ? { declaredSizeBytes: data.fileSizeBytes } : {}),
      bytes: decoded,
    }
  }

  return {
    session: gated.session,
    currency: data.currency,
    amountMinorBig: BigInt(String(data.amountMinor)),
    slipReferenceNo: data.slipReferenceNo,
    payerAccountName: data.payerAccountName,
    voucherCode: data.voucherCode,
    note: data.note,
    ...(rawUpload ? { rawUpload } : {}),
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
    const submission = mediaType === 'multipart/form-data' ? await parseMultipartSubmission(request) : await parseJsonSubmission(request)
    if (submission instanceof Response) return submission

    const { session, amountMinorBig, currency: requestedCurrency, slipReferenceNo, payerAccountName } = submission
    if (amountMinorBig <= 0n) return jsonFailure('invalid_input')

    // 与 /api/wallet/transfers 同一备注格式，回执解析（parseManualTransferNote）能读
    const slipNote = slipReferenceNo ? (payerAccountName ? `${slipReferenceNo} | payer:v1:${payerAccountName}` : slipReferenceNo) : null
    const noteParam = slipNote ?? (submission.note || null)

    const db = await getDb()
    const upload = submission.rawUpload
    const scanStatus = upload ? await screenSlip(db, session, upload.bytes, upload.fileName) : 'PENDING'
    const receipt = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
      // the minimum applies to a new top-up only: one already pending still takes its slip and answers as duplicate
      const belowMinimum = isBelowMinimumTopup(amountMinorBig, requestedCurrency)

      let walletRes = await tx.query<{ currency: SupportedWalletCurrency; remittance_code: string }>(
        `SELECT currency, remittance_code
           FROM wallet
          WHERE tenant_id = $1::uuid
          FOR UPDATE`,
        [session.tenantId],
      )

      if (!walletRes.rows[0]) {
        if (belowMinimum) return null
        const payableCurrencies = await payableInsteadOf(tx, requestedCurrency)
        if (payableCurrencies) return { payableCurrencies }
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

      // 同一银行流水号只登记一次（钱包行锁下查重）
      if (slipReferenceNo) {
        const dup = await tx.query<{ id: string; created_at: Date | string; status: string; amount_minor: string; slip_storage_key: string | null }>(
          `SELECT id, created_at, status, amount_minor::text AS amount_minor, slip_storage_key
             FROM topup
            WHERE tenant_id = $1::uuid AND method = 'MANUAL' AND status IN ('PENDING', 'CREDITED')
              AND split_part(note, ' | ', 1) = $2
            ORDER BY (amount_minor = $3::bigint) DESC, created_at
            LIMIT 1`,
          [session.tenantId, slipReferenceNo, amountMinorBig.toString()],
        )
        const original = dup.rows[0]
        if (original) {
          const amountDiffers = BigInt(original.amount_minor) !== amountMinorBig
          const key = original.slip_storage_key
          const bytes = submission.rawUpload?.bytes
          const slipKeptFirst = Boolean(key && bytes && !isSameSlip(key, bytes))
          let attachmentStored = Boolean(key) && !slipKeptFirst && !amountDiffers
          // the earlier submission of the same amount has no file: the one sent now is added to it, not thrown away
          if (!key && !amountDiffers && original.status === 'PENDING' && submission.rawUpload) {
            const added = await validateAndStoreTransferSlipBytes({ tenantId: session.tenantId, ...submission.rawUpload })
            attachmentStored = await attachSlipToPendingTopup(tx, session, original.id, added, { scanStatus })
          }
          return {
            status: 'duplicate' as const,
            attachmentStored,
            ...(slipKeptFirst ? { slipKeptFirst: true } : {}),
            ...(amountDiffers ? { amountDiffers: true, originalAmountMinor: original.amount_minor } : {}),
            slipReferenceNo,
            originalRecordId: toShortWalletCode(original.id, 'SLP'),
            originalSubmittedAt: toIsoString(original.created_at),
            currency: requestedCurrency,
          }
        }
      }

      if (belowMinimum) return null

      let storedObject: StoredTransferSlipObject | null = null
      if (submission.rawUpload) {
        storedObject = await validateAndStoreTransferSlipBytes({
          tenantId: session.tenantId,
          fileName: submission.rawUpload.fileName,
          mimeType: submission.rawUpload.mimeType,
          declaredSizeBytes: submission.rawUpload.declaredSizeBytes,
          bytes: submission.rawUpload.bytes,
        })
      }

      const finalStorageKey = storedObject?.slipStorageKey ?? null

      const ins = await tx.query<{ id: string; created_at: Date | string }>(
        `INSERT INTO topup (
           tenant_id, currency, method, status, amount_minor, slip_storage_key, note, created_by
         ) VALUES (
           $1::uuid, $2, 'MANUAL', 'PENDING', $3::bigint, $4, $5, $6::uuid
         )
         RETURNING id, created_at`,
        [session.tenantId, requestedCurrency, amountMinorBig.toString(), finalStorageKey, noteParam, session.userId],
      )
      const created = ins.rows[0]
      if (!created) {
        throw new AppError('external_unavailable', 'Failed to create manual transfer slip topup')
      }

      if (storedObject) {
        await auditSlipUpload(tx, session, created.id, storedObject, { scanStatus, ...(submission.voucherCode ? { voucherCode: submission.voucherCode } : {}) })
      }

      return {
        status: 'pending_review' as const,
        slipRef: toShortWalletCode(created.id, 'SLP'),
        // 页面回执用它作凭证号，与重复提交时返回的原记录号一致
        receiptId: toShortWalletCode(created.id, 'SLP'),
        currency: requestedCurrency,
        amountMinor: amountMinorBig.toString(),
        remittanceCode: walletRow.remittance_code,
        submittedAt: toIsoString(created.created_at),
        attachmentStored: Boolean(finalStorageKey),
        ...(storedObject
          ? {
              slipStorageKey: storedObject.slipStorageKey,
              fileSha256: storedObject.fileSha256,
              fileSizeBytes: storedObject.fileSizeBytes,
            }
          : {}),
      }
    })

    if (!receipt) return jsonFailure('invalid_input', 400, { reason: 'below_minimum' })
    if ('payableCurrencies' in receipt) return jsonFailure('invalid_input', 400, { reason: 'no_receiving_account', ...receipt })
    return jsonOk(receipt, receipt.status === 'duplicate' ? 200 : 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
