// A5-17 / 决策 88 / ADM-WALLET-REFUND-INVOICE-API：未用余额退款申请 POST /api/wallet/refunds（严格排除不可退运营补偿额度，落盘 REQUESTED refund_request）。
import { AppError } from '@platform/core'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readWalletFinancialSnapshotInTx, requireActiveWalletMemberRole, toIsoString, toShortWalletCode } from '../_shared'

export const dynamic = 'force-dynamic'

const refundRequestBodySchema = z.strictObject({
  requestedMicros: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,17}$/)]).optional(),
  reason: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length <= 1000)
    .optional(),
})

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated

    const parsed = refundRequestBodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const reasonParam = parsed.data.reason && parsed.data.reason.length > 0 ? parsed.data.reason : null

    const db = await getDb()
    const receipt = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })

      // 先锁定 balance_gate，防止并发退款超额提报
      await tx.query(`SELECT tenant_id FROM balance_gate WHERE tenant_id = $1::uuid FOR UPDATE`, [session.tenantId])
      const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
      if (!snapshot.walletOpened || !snapshot.currency || snapshot.refundableMicros === null) {
        throw new AppError('validation_failed', 'Tenant wallet has not been opened or has no refundable balance')
      }

      const maxRefundable = snapshot.refundableMicros
      const requested = parsed.data.requestedMicros !== undefined ? BigInt(String(parsed.data.requestedMicros)) : maxRefundable
      if (requested <= 0n || requested > maxRefundable) {
        throw new AppError('validation_failed', 'Requested refund exceeds refundable top-up balance (compensation grants are non-refundable)')
      }

      const ins = await tx.query<{ id: string; created_at: Date | string }>(
        `INSERT INTO refund_request (
           tenant_id, currency, status, requested_micros, reason, requested_by
         ) VALUES (
           $1::uuid, $2, 'REQUESTED', $3::bigint, $4, $5::uuid
         )
         RETURNING id, created_at`,
        [session.tenantId, snapshot.currency, requested.toString(), reasonParam, session.userId],
      )
      const created = ins.rows[0]
      if (!created) {
        throw new AppError('external_unavailable', 'Failed to create wallet refund request')
      }

      return {
        status: 'refund_pending' as const,
        applicationNo: toShortWalletCode(created.id, 'RFD'),
        currency: snapshot.currency,
        requestedMicros: requested.toString(),
        nonRefundableGrantMicros: String(snapshot.nonRefundableGrantMicros ?? 0n),
        submittedAt: toIsoString(created.created_at),
      }
    })

    return jsonOk(receipt, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
