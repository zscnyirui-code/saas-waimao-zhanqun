import type { Db } from '@platform/db'
import type { AdminSession } from './session'
import { fireAndForgetTenantWebhookEvent } from './tenant-webhooks'

/** Tells the merchant's own system that a confirmed slip completed the payment; the same event mark-offline sends. */
export function announceSlipPayment(db: Db, session: AdminSession, request: { id: string; currency: string; amountMinor: string; status: string }): void {
  fireAndForgetTenantWebhookEvent({
    db,
    session,
    eventType: 'payment.received',
    payload: {
      source: 'OFFLINE_RECONCILED',
      paymentRequestId: request.id,
      currency: request.currency,
      amountMinor: request.amountMinor,
      status: request.status,
    },
  })
}
