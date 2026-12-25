// The platform's own Airwallex account (credit top-ups). Settings reach the process only from the server's secrets file
// (tools/dev/app-env.mjs). Unless all four are there, online payment is not available.
import { type AirwallexCredentials, createAirwallexClient } from '@platform/adapters/airwallex'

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
