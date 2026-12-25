// The platform's own Airwallex account (credit top-ups). Settings reach the process only from the server's secrets file
// (tools/dev/app-env.mjs). Unless all four are there, online payment is not available.
import { type AirwallexCredentials, createAirwallexClient } from '@platform/adapters/airwallex'
import type { Db } from '@platform/db'
import { settleFromProvider } from './airwallex-settle'
import type { AdminSession } from './session'

export const AIRWALLEX_PROVIDER = 'airwallex'

export function airwallexSettings(): (AirwallexCredentials & { readonly webhookSecret: string }) | null {
  const { AIRWALLEX_CLIENT_ID: clientId, AIRWALLEX_API_KEY: apiKey, AIRWALLEX_WEBHOOK_SECRET: webhookSecret, AIRWALLEX_ENV: env } = process.env
  if (!clientId || !apiKey || !webhookSecret || (env !== 'prod' && env !== 'sandbox')) return null
  return { clientId, apiKey, webhookSecret, env }
}

export function airwallexClient() {
  const settings = airwallexSettings()
  return settings ? createAirwallexClient(settings) : null
}

/** Before a wallet page is shown: ask the provider about this workspace's own unpaid orders. Never fails the page. */
export async function checkPendingTopups(db: Db, session: AdminSession): Promise<void> {
  const client = airwallexClient()
  if (!client) return
  try {
    const orders = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ id: string; payment_id: string; amount_minor: string; currency: string }>(
        `SELECT id::text AS id, provider_payment_id AS payment_id, amount_minor::text AS amount_minor, currency FROM topup
          WHERE tenant_id = app_tenant_id() AND provider = $1 AND status = 'PENDING' AND created_at > now() - interval '7 days'
          ORDER BY created_at DESC LIMIT 5`,
        [AIRWALLEX_PROVIDER],
      )
      return res.rows.map((r) => ({ id: r.id, paymentId: r.payment_id, amountMinor: r.amount_minor, currency: r.currency }))
    })
    await Promise.all(orders.map((order) => settleFromProvider(db, client, order)))
  } catch (error) {
    console.error(`airwallex: unpaid orders not checked: ${error instanceof Error ? error.message : 'error'}`)
  }
}
