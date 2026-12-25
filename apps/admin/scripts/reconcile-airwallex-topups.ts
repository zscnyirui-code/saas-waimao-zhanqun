#!/usr/bin/env node
// Asks Airwallex about every unpaid online top-up of the last 7 days and credits the ones that were paid, in case a
// webhook never arrived. Run it from the server timer:
//   node apps/admin/scripts/reconcile-airwallex-topups.ts
// Does nothing until the four airwallex_* settings are in .data/secrets.json.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAirwallexClient } from '@platform/adapters/airwallex'
import { connectFromEnv } from '@platform/db'
import { reconcileAllPendingTopups } from '../src/server/airwallex-settle.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const secrets = JSON.parse(fs.readFileSync(path.join(root, '.data/secrets.json'), 'utf8')) as Record<string, string>
const { airwallex_client_id: clientId, airwallex_api_key: apiKey, airwallex_env: env } = secrets

if (!clientId || !apiKey || !secrets.airwallex_webhook_secret || (env !== 'prod' && env !== 'sandbox')) {
  console.log('airwallex top-ups: online payment is not configured, nothing to check')
} else {
  process.env.DATABASE_URL ||= `postgres://app_login_admin:${encodeURIComponent(secrets.pg_admin_password ?? '')}@127.0.0.1:${process.env.PGPORT || '54329'}/${process.env.PGDATABASE || 'platform'}`
  const db = await connectFromEnv({ entry: 'admin', env: process.env })
  try {
    const result = await reconcileAllPendingTopups(db, createAirwallexClient({ clientId, apiKey, env }))
    console.log(`airwallex top-ups: ${result.checked} unpaid orders checked, ${result.failed} could not be read`)
    if (result.failed) process.exitCode = 1
  } finally {
    await db.close()
  }
}
