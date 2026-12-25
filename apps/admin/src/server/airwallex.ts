// The platform's own Airwallex account (credit top-ups). Settings reach the process only from the server's secrets file
// (tools/dev/app-env.mjs). Unless all four are there, online payment is not available.
import { type AirwallexAuth, createAirwallexClient } from '@platform/adapters/airwallex'
import type { Db, Tx } from '@platform/db'
import { providerFor, settleFromProvider } from './airwallex-settle'
import type { AdminSession } from './session'

/** With sandbox keys only this test workspace may pay; the database function checks the same */
export const AIRWALLEX_SANDBOX_WORKSPACE = 'qa-synthetic-a'

export function airwallexSettings(): (AirwallexAuth & { readonly webhookSecret: string }) | null {
  const { AIRWALLEX_CLIENT_ID: clientId, AIRWALLEX_API_KEY: apiKey, AIRWALLEX_WEBHOOK_SECRET: webhookSecret, AIRWALLEX_ENV: env } = process.env
  if (!clientId || !apiKey || !webhookSecret || (env !== 'prod' && env !== 'sandbox')) return null
  return { clientId, apiKey, webhookSecret, env }
}

export function airwallexClient() {
  const settings = airwallexSettings()
  return settings ? createAirwallexClient(settings) : null
}

/** Whether this workspace can pay online now, and under which provider value */
export async function airwallexFor(tx: Tx, tenantId: string): Promise<{ provider: string; sandbox: boolean } | null> {
  const settings = airwallexSettings()
  if (!settings) return null
  if (settings.env === 'sandbox') {
    const res = await tx.query<{ slug: string }>('SELECT slug FROM tenant WHERE id = $1::uuid', [tenantId])
    if (res.rows[0]?.slug !== AIRWALLEX_SANDBOX_WORKSPACE) return null
  }
  return { provider: providerFor(settings.env), sandbox: settings.env === 'sandbox' }
}

/** Before a wallet page is shown: ask the provider about this workspace's own unpaid orders. Never fails the page. */
export async function checkPendingTopups(db: Db, session: AdminSession): Promise<void> {
  const client = airwallexClient()
  if (!client) return
  try {
    const orders = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ id: string; payment_id: string; created_at: Date | string }>(
        `SELECT id::text AS id, provider_payment_id AS payment_id, created_at FROM topup
          WHERE tenant_id = app_tenant_id() AND provider = $1 AND status = 'PENDING'
          ORDER BY created_at DESC LIMIT 5`,
        [providerFor(client.env)],
      )
      return res.rows.map((r) => ({ id: r.id, paymentId: r.payment_id, createdAt: r.created_at }))
    })
    await Promise.all(orders.map((order) => settleFromProvider(db, client, order)))
  } catch (error) {
    console.error(`airwallex: unpaid orders not checked: ${error instanceof Error ? error.message : 'error'}`)
  }
}
