// Turns what the provider says about a payment into the wallet's state. Used by the signed webhook, by the pages the
// merchant opens and by the server timer, so a webhook that never arrives does not lose a payment. Crediting goes through
// the once-only database function; nothing the browser sends decides anything.
// Imports stay relative or by package name: the timer script runs this file with plain Node.
import type { AirwallexClient, AirwallexIntent } from '@platform/adapters/airwallex'
import type { Db } from '@platform/db'

export interface PendingTopup {
  readonly id: string
  readonly paymentId: string
  readonly amountMinor: string
  readonly currency: string
}

/** Unpaid after this long is shown as unpaid. The order stays open in the database, so late money is still credited. */
export const UNPAID_AFTER_MS = 24 * 3600_000

export async function applyAirwallexIntent(db: Db, intent: AirwallexIntent, eventId: string): Promise<string> {
  if (intent.status !== 'SUCCEEDED' && intent.status !== 'CANCELLED') return 'ignored'
  return db.asAuth({}, async (tx) => {
    const res =
      intent.status === 'SUCCEEDED'
        ? await tx.query<{ outcome: string }>('SELECT a5_credit_airwallex_topup($1, $2::bigint, $3, $4) AS outcome', [
            intent.id,
            // A captured amount that differs from the order is a mismatch too
            String(intent.capturedMinor ?? intent.amountMinor),
            intent.currency,
            eventId,
          ])
        : await tx.query<{ outcome: string }>('SELECT a5_cancel_airwallex_topup($1, $2) AS outcome', [intent.id, eventId])
    return res.rows[0]?.outcome ?? 'unknown'
  })
}

/** Reads one unpaid order from the provider. Amount, currency and our order reference must be those of the order. */
export async function settleFromProvider(db: Db, client: AirwallexClient, order: PendingTopup): Promise<AirwallexIntent> {
  const intent = await client.retrieveIntent(order.paymentId)
  const amount = String(intent.capturedMinor ?? intent.amountMinor)
  const matches = intent.merchantOrderId === order.id && intent.currency === order.currency && amount === order.amountMinor
  if (intent.status === 'CANCELLED' || (intent.status === 'SUCCEEDED' && matches)) {
    await applyAirwallexIntent(db, intent, `read:${intent.id}:${intent.status}`)
  } else if (intent.status === 'SUCCEEDED') {
    console.error(`airwallex: payment ${intent.id} does not match its order (amount, currency or reference); not credited`)
  }
  return intent
}

/** Every unpaid order younger than 7 days, for the server timer */
export async function reconcileAllPendingTopups(db: Db, client: AirwallexClient): Promise<{ checked: number; failed: number }> {
  const orders = await db.asAuth({}, async (tx) => {
    const res = await tx.query<{ topup_id: string; payment_id: string; amount_minor: string; currency: string }>(
      'SELECT topup_id::text AS topup_id, payment_id, amount_minor::text AS amount_minor, currency FROM a5_pending_airwallex_topups()',
    )
    return res.rows.map((r) => ({ id: r.topup_id, paymentId: r.payment_id, amountMinor: r.amount_minor, currency: r.currency }))
  })
  let failed = 0
  for (const order of orders) {
    await settleFromProvider(db, client, order).catch((error) => {
      failed += 1
      console.error(`airwallex: order ${order.id} not checked: ${error instanceof Error ? error.message : 'error'}`)
    })
  }
  return { checked: orders.length, failed }
}
