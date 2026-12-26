import { isAppError } from '@platform/core'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { markMerchantPaymentRequestOffline, markOfflinePaymentSchema } from '@/server/payment-request-detail-api'
import { readMatchAmount } from '@/server/reconciliation'
import { fireAndForgetTenantWebhookEvent } from '@/server/tenant-webhooks'

export const dynamic = 'force-dynamic'

// The page's transaction id is the payment request id (see GET /api/merchant/ledger/transactions).
const matchSchema = z
  .strictObject({
    transactionId: z.uuid(),
    paymentRequestId: z.uuid(),
    slipId: z.uuid().nullable().optional(),
    voucherSerial: markOfflinePaymentSchema.shape.bankReference,
    voucherFileName: z.string().trim().min(1).max(255),
    note: z.string().trim().max(500).optional(),
    confirmDuplicate: z.boolean().optional(),
  })
  .refine((v) => v.transactionId === v.paymentRequestId)

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const parsed = matchSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const { paymentRequestId, voucherSerial, voucherFileName, note } = parsed.data
    const slipId = parsed.data.slipId ?? null
    const db = await getDb()
    const result = await markMerchantPaymentRequestOffline(
      db,
      gated.session,
      paymentRequestId,
      {
        bankReference: voucherSerial,
        receivedAmountMinor: await readMatchAmount(db, gated.session, paymentRequestId, slipId),
        note: [voucherFileName, note].filter(Boolean).join(' · '),
        ...(slipId ? { slipId } : {}),
        ...(parsed.data.confirmDuplicate ? { confirmDuplicate: true } : {}),
      },
      { requireFullPayment: true },
    )
    fireAndForgetTenantWebhookEvent({
      db,
      session: gated.session,
      eventType: 'payment.received',
      payload: {
        source: 'OFFLINE_RECONCILED',
        paymentRequestId,
        bankReference: voucherSerial,
        currency: result.paymentRequest.currency,
        amountMinor: result.paymentRequest.amountMinor,
        status: result.paymentRequest.status,
      },
    })
    return jsonOk({ matchId: result.receiptId, matchedAtIso: result.paymentRequest.paidAtIso ?? result.paymentRequest.statusChangedAt }, 201)
  } catch (error) {
    // The refusals the dialog can tell apart.
    if (
      isAppError(error) &&
      (error.message === 'slip_partial' || error.message === 'serial_recorded' || error.message === 'over_due' || error.message === 'possible_duplicate')
    ) {
      return jsonFailure('conflict', 409, { reason: error.message })
    }
    return mapRouteError(error)
  }
}
