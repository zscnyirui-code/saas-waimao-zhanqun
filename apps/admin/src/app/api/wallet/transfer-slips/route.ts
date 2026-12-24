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
    .refine((v) => v.length >= 3 && v.length <= 512 && !v.includes('..') && !v.startsWith('/'))
    .optional(),
  // 水单页发送的字段：文件本身不上传，所以只记流水号与付款户名，不生成存储键
  slipReferenceNo: z.string().trim().min(4).max(64).optional(),
  payerAccountName: z.string().trim().min(2).max(120).optional(),
  fileName: z.string().max(260).optional(),
  fileMimeType: z.string().max(120).optional(),
  fileSizeBytes: z.number().int().nonnegative().max(20_000_000).optional(),
  voucherCode: z.string().max(64).optional(),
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
    if (!parsed.success || !(parsed.data.slipStorageKey || parsed.data.slipReferenceNo)) return jsonFailure('invalid_input')

    const { session } = gated
    const amountMinorBig = BigInt(String(parsed.data.amountMinor))
    if (amountMinorBig <= 0n) return jsonFailure('invalid_input')
    const requestedCurrency: SupportedWalletCurrency = parsed.data.currency
    const { slipReferenceNo, payerAccountName } = parsed.data
    // 与 /api/wallet/transfers 同一备注格式，回执解析（parseManualTransferNote）能读
    const slipNote = slipReferenceNo ? (payerAccountName ? `${slipReferenceNo} | payer:v1:${payerAccountName}` : slipReferenceNo) : null
    const noteParam = slipNote ?? (parsed.data.note || null)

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

      // 同一银行流水号只登记一次（钱包行锁下查重）
      if (slipReferenceNo) {
        const dup = await tx.query<{ id: string; created_at: Date | string }>(
          `SELECT id, created_at
             FROM topup
            WHERE tenant_id = $1::uuid AND method = 'MANUAL' AND status IN ('PENDING', 'CREDITED')
              AND split_part(note, ' | ', 1) = $2
            ORDER BY created_at
            LIMIT 1`,
          [session.tenantId, slipReferenceNo],
        )
        const original = dup.rows[0]
        if (original) {
          return {
            status: 'duplicate' as const,
            slipReferenceNo,
            originalRecordId: toShortWalletCode(original.id, 'SLP'),
            originalSubmittedAt: toIsoString(original.created_at),
            currency: requestedCurrency,
          }
        }
      }

      const ins = await tx.query<{ id: string; created_at: Date | string }>(
        `INSERT INTO topup (
           tenant_id, currency, method, status, amount_minor, slip_storage_key, note, created_by
         ) VALUES (
           $1::uuid, $2, 'MANUAL', 'PENDING', $3::bigint, $4, $5, $6::uuid
         )
         RETURNING id, created_at`,
        [session.tenantId, requestedCurrency, amountMinorBig.toString(), parsed.data.slipStorageKey ?? null, noteParam, session.userId],
      )
      const created = ins.rows[0]
      if (!created) {
        throw new AppError('external_unavailable', 'Failed to create manual transfer slip topup')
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
      }
    })

    return jsonOk(receipt, receipt.status === 'duplicate' ? 200 : 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
