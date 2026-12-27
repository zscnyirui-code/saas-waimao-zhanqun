// Turns what the provider says about a payment into the wallet's state. Used by the signed webhook, by the pages the
// merchant opens and by the server's own re-read, so a webhook that never arrives does not lose a payment. Crediting goes
// through the once-only database function; nothing the browser sends decides anything.
import { type AirwallexClient, type AirwallexEnv, type AirwallexIntent, toMinorAmount } from '@platform/adapters/airwallex'
import type { Db } from '@platform/db'

export const AIRWALLEX_PROVIDER = 'airwallex'
/** Sandbox keys: never real money. Same value as in the database functions */
export const AIRWALLEX_SANDBOX_PROVIDER = 'airwallex_sandbox'
export const providerFor = (env: AirwallexEnv) => (env === 'prod' ? AIRWALLEX_PROVIDER : AIRWALLEX_SANDBOX_PROVIDER)

export interface PendingTopup {
  readonly id: string
  readonly paymentId: string
  readonly createdAt: Date | string
}

/** An order nobody paid this long after it was made is cancelled at the provider and marked expired */
export const UNPAID_AFTER_MS = 24 * 3600_000
const UNPAID_STATES = ['REQUIRES_PAYMENT_METHOD', 'REQUIRES_CUSTOMER_ACTION']

/**
 * Returns what the database did, or `unconfirmed` while the provider does not yet report the money as captured
 * (not SUCCEEDED or CANCELLED, or SUCCEEDED without a captured amount). Only a captured amount can be credited.
 */
export async function applyAirwallexIntent(db: Db, provider: string, intent: AirwallexIntent, eventId: string): Promise<string> {
  const paid = intent.status === 'SUCCEEDED' && intent.capturedMinor !== null
  if (!paid && intent.status !== 'CANCELLED') return 'unconfirmed'
  const outcome = await db.asAuth({}, async (tx) => {
    const res = paid
      ? await tx.query<{ outcome: string }>('SELECT a5_credit_airwallex_topup($1, $2, $3, $4::bigint, $5, $6) AS outcome', [
          provider,
          intent.id,
          intent.merchantOrderId,
          String(intent.capturedMinor),
          intent.currency,
          eventId,
        ])
      : await tx.query<{ outcome: string }>(`SELECT a5_close_airwallex_topup($1, $2, 'CANCELLED', $3) AS outcome`, [provider, intent.id, eventId])
    return res.rows[0]?.outcome ?? 'unknown'
  })
  if (outcome === 'mismatch' || outcome === 'late_payment') console.error(`airwallex: payment ${intent.id} needs Ops (${outcome}); not credited`)
  return outcome
}

/** A refund or dispute from a signed event: recorded once for Ops */
export async function recordAirwallexReversal(
  db: Db,
  provider: string,
  event: { id: string; name: string; objectId: string | null; paymentIntentId?: string; amount?: number; currency?: string },
): Promise<string> {
  let minor: string | null = null
  if (event.amount !== undefined && event.currency) {
    try {
      minor = String(toMinorAmount(event.amount, event.currency))
    } catch {
      // Recorded without an amount rather than not at all
    }
  }
  return db.asAuth({}, async (tx) => {
    const res = await tx.query<{ outcome: string }>('SELECT a5_record_airwallex_reversal($1, $2, $3, $4, $5, $6::bigint, $7, $8) AS outcome', [
      provider,
      event.paymentIntentId,
      event.name.startsWith('refund.') ? 'REFUND' : 'DISPUTE',
      event.name,
      event.objectId,
      minor,
      event.currency?.slice(0, 3) ?? null,
      event.id,
    ])
    return res.rows[0]?.outcome ?? 'unknown'
  })
}

/** Reads one unpaid order from the provider: credits it if paid, expires it if it was left unpaid too long */
export async function settleFromProvider(db: Db, client: AirwallexClient, order: PendingTopup): Promise<AirwallexIntent> {
  const provider = providerFor(client.env)
  const intent = await client.retrieveIntent(order.paymentId)
  if (UNPAID_STATES.includes(intent.status) && Date.now() - new Date(order.createdAt).getTime() > UNPAID_AFTER_MS) {
    // Cancel there first: if that fails (it was just paid, say) the order stays open
    const cancelled = await client.cancelIntent(intent.id)
    if (cancelled.status === 'CANCELLED') {
      await db.asAuth({}, (tx) => tx.query(`SELECT a5_close_airwallex_topup($1, $2, 'EXPIRED', $3)`, [provider, intent.id, `expire:${intent.id}`]))
    }
    return cancelled
  }
  await applyAirwallexIntent(db, provider, intent, `read:${intent.id}:${intent.status}`)
  return intent
}

/** Every unpaid order of the configured environment */
export async function reconcileAllPendingTopups(db: Db, client: AirwallexClient): Promise<{ checked: number; failed: number }> {
  const orders = await db.asAuth({}, async (tx) => {
    const res = await tx.query<{ topup_id: string; payment_id: string; created_at: Date | string }>(
      'SELECT topup_id::text AS topup_id, payment_id, created_at FROM a5_pending_airwallex_topups($1)',
      [providerFor(client.env)],
    )
    return res.rows.map((r) => ({ id: r.topup_id, paymentId: r.payment_id, createdAt: r.created_at }))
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
