// A5-17 / 决策 88 / ADM-WALLET-REFUND-INVOICE-API：未用余额退款申请 POST /api/wallet/refunds（严格排除不可退运营补偿额度，落盘 REQUESTED refund_request）。
// GET 给退款与开票页读本租户的可退额度、用量明细和已开票据。
import { AppError, money, toMajorString } from '@platform/core'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { hasTwoFactor } from '@/server/members-audit-pg'
import { refusedStepUp } from '@/server/step-up-if-enrolled'
import { readWalletOwnRequestsInTx } from '../_requests'
import {
  canDisputeCharge,
  canWriteWalletFinance,
  microsPerMinorUnit,
  readWalletFinancialSnapshotInTx,
  requireActiveWalletMemberRole,
  toBigIntSafe,
  toIsoString,
  toShortWalletCode,
  USAGE_CHARGE_STATE_SQL,
} from '../_shared'

export const dynamic = 'force-dynamic'

const refundRequestBodySchema = z.strictObject({
  requestedMicros: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,17}$/)]).optional(),
  amountMinor: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,15}$/)]).optional(),
  amountMajor: z.string().trim().max(40).optional(),
  currency: z
    .string()
    .trim()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  sourceRouteRef: z.string().trim().max(80).optional(),
  reasonCode: z.string().trim().max(80).optional(),
  totpCode: z.string().trim().max(12).optional(),
  reason: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length <= 1000)
    .optional(),
  // 页面上的“备注”字段；与 reason 同义
  note: z.string().trim().max(1000).optional(),
})

const display = (micros: bigint, currency: string) => `${currency} ${toMajorString(money(Number(micros / microsPerMinorUnit(currency)), currency))}`

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const db = await getDb()
    const payload = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const role = await requireActiveWalletMemberRole(tx, session)
      const canManageWallet = canWriteWalletFinance(role)
      const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
      const { currency, refundableMicros, nonRefundableGrantMicros } = snapshot
      const usage = await tx.query<{ id: string; task_key: string; currency: string; amount_micros: string; occurred_at: Date | string; state: string }>(
        `SELECT u.id, u.task_key, u.currency, u.amount_micros::text AS amount_micros, u.occurred_at,
                ${USAGE_CHARGE_STATE_SQL} AS state
           FROM usage_charge u
          WHERE u.tenant_id = $1::uuid
          ORDER BY u.occurred_at DESC, u.id
          LIMIT 50`,
        [session.tenantId],
      )
      // The same rows the non-refundable total adds up.
      const grants = await tx.query<{ id: string; reason: string; currency: string; amount_micros: string; created_at: Date | string }>(
        `SELECT id, reason, currency, amount_micros::text AS amount_micros, created_at
           FROM credit_grant
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC, id`,
        [session.tenantId],
      )
      const invoices = await tx.query<{ id: string; number: string; currency: string; total_minor: string; issued_at: Date | string }>(
        `SELECT id, number, currency, total_minor::text AS total_minor, issued_at
           FROM invoice_ref
          WHERE tenant_id = $1::uuid AND voided_at IS NULL
          ORDER BY issued_at DESC, id
          LIMIT 50`,
        [session.tenantId],
      )
      return {
        requests: await readWalletOwnRequestsInTx(tx, session.tenantId),
        canManageWallet,
        refundQuote:
          currency && refundableMicros !== null
            ? {
                refundableTopupDisplay: display(refundableMicros, currency),
                // 通道手续费由收单机构核定，这里没有数据，不填数
                channelFeeDeductionDisplay: '—',
                nonRefundableGrantDisplay: display(nonRefundableGrantMicros ?? 0n, currency),
                estimatedNetRefundDisplay: display(refundableMicros, currency),
                // empty: the page then says how it is returned (a transfer by hand)
                originalChannelDisplay: '',
                canSubmitRefund: canManageWallet && refundableMicros > 0n,
                nonRefundableItems: grants.rows.map((row) => ({
                  id: row.id,
                  label: row.reason,
                  amountDisplay: display(toBigIntSafe(row.amount_micros), row.currency),
                  reason: toIsoString(row.created_at).slice(0, 10),
                })),
              }
            : null,
        usageItems: usage.rows.map((row) => ({
          id: row.id,
          title: row.task_key,
          occurredAt: toIsoString(row.occurred_at),
          billedAmountDisplay: display(toBigIntSafe(row.amount_micros), row.currency),
          status: row.state.toLowerCase(),
          ...(canDisputeCharge(role) ? {} : { canDispute: false }),
        })),
        issuedSamples: invoices.rows.map((row) => ({
          id: row.id,
          sampleNo: row.number,
          issuedAt: toIsoString(row.issued_at),
          invoiceTitle: '',
          faceAmountDisplay: `${row.currency} ${toMajorString(money(Number(row.total_minor), row.currency))}`,
        })),
      }
    })

    // 开了两步验证的账号，页面提交退款前要先收验证码
    return jsonOk({ ...payload, stepUpRequired: await hasTwoFactor(db, session) })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const refusal = await refusedStepUp(await getDb(), gated.session, { stepUpCode: request.headers.get('x-step-up-code') })
    if (refusal) return refusal

    const parsed = refundRequestBodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const reasonParam = parsed.data.reason || parsed.data.note || parsed.data.reasonCode || null

    const db = await getDb()
    const receipt = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })

      // 先锁定 balance_gate，防止并发退款超额提报
      await tx.query(`SELECT tenant_id FROM balance_gate WHERE tenant_id = $1::uuid FOR UPDATE`, [session.tenantId])
      const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
      if (!snapshot.walletOpened || !snapshot.currency || snapshot.refundableMicros === null) {
        throw new AppError('validation_failed', 'Tenant wallet has not been opened or has no refundable balance')
      }

      if (parsed.data.currency && parsed.data.currency.toUpperCase() !== snapshot.currency) {
        throw new AppError('conflict', `Wallet currency is locked to ${snapshot.currency}`)
      }

      const factor = microsPerMinorUnit(snapshot.currency)
      const maxRefundable = snapshot.refundableMicros
      const requested =
        parsed.data.requestedMicros !== undefined
          ? BigInt(String(parsed.data.requestedMicros))
          : parsed.data.amountMinor !== undefined
            ? BigInt(String(parsed.data.amountMinor)) * factor
            : maxRefundable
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

      const appNo = toShortWalletCode(created.id, 'RFD')
      return {
        status: 'refund_pending' as const,
        applicationNo: appNo,
        refundId: appNo,
        currency: snapshot.currency,
        amountMinor: String(requested / factor),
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
