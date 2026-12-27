// The server re-reads unpaid top-ups on its own, so a payment is credited (or an unpaid order expires) even if no webhook
// arrives and nobody opens a page. Started once by instrumentation.ts.
import { airwallexClient } from './airwallex'
import { reconcileAllPendingTopups } from './airwallex-settle'
import { getDb } from './db'

export const SWEEP_EVERY_MS = 5 * 60_000

export function startAirwallexSweep(): void {
  if (!airwallexClient()) return
  let running = false
  setInterval(async () => {
    const client = airwallexClient()
    if (running || !client) return
    running = true
    try {
      await reconcileAllPendingTopups(await getDb(), client)
    } catch (error) {
      console.error(`airwallex: unpaid orders not checked: ${error instanceof Error ? error.message : 'error'}`)
    } finally {
      running = false
    }
  }, SWEEP_EVERY_MS).unref()
}
