// POST /api/webhooks/airwallex: the provider's signed notification. No session and no Origin check: the signature over the
// raw body is the only thing that lets it in. A payment event is a hint only; the amount credited is the one read back from
// the provider, and the database requires it to equal the stored top-up. Refund and dispute events are recorded for Ops.
// The buyer's return page credits nothing.
import { verifyAirwallexWebhook } from '@platform/adapters/airwallex'
import { airwallexClient, airwallexSettings } from '@/server/airwallex'
import { applyAirwallexIntent, providerFor, recordAirwallexReversal } from '@/server/airwallex-settle'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

// Retries go on for about three days (https://www.airwallex.com/docs/developer-tools/webhooks/webhooks-overview). The
// documentation does not say whether a retry is signed again with a new timestamp, so the first one must stay acceptable
// that long, plus a day. Replays in that time change nothing: each event id counts once and payments are read back.
const RETRY_WINDOW_MS = 4 * 24 * 3600_000

const answer = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

export async function POST(request: Request): Promise<Response> {
  const settings = airwallexSettings()
  const client = airwallexClient()
  if (!settings || !client) return answer(503, { code: 'service_unavailable' })
  if (Number(request.headers.get('content-length') ?? 0) > 256_000) return answer(413, { code: 'invalid_input' })
  const rawBody = await request.text()
  const event = verifyAirwallexWebhook({
    rawBody,
    timestamp: request.headers.get('x-timestamp'),
    signature: request.headers.get('x-signature'),
    secret: settings.webhookSecret,
    toleranceMs: RETRY_WINDOW_MS,
  })
  if (!event) return answer(400, { code: 'invalid_input' })
  const provider = providerFor(settings.env)

  try {
    if (/^(refund|payment_dispute)\./.test(event.name)) {
      const outcome = event.paymentIntentId ? await recordAirwallexReversal(await getDb(), provider, event) : 'unknown'
      console.error(`airwallex webhook: ${event.name} (event ${event.id}): ${outcome}; Ops to check`)
      return answer(200, { outcome })
    }
    if (!event.name.startsWith('payment_intent.') || !event.objectId) return answer(200, { outcome: 'ignored' })

    const intent = await client.retrieveIntent(event.objectId)
    const outcome = await applyAirwallexIntent(await getDb(), provider, intent, event.id)
    if (outcome === 'unconfirmed') {
      // The event says it happened but the read-back does not yet: not 200, so the provider sends it again
      if (/\.(succeeded|cancelled)$/.test(event.name)) return answer(503, { code: 'service_unavailable' })
      return answer(200, { outcome: 'ignored' })
    }
    return answer(200, { outcome })
  } catch (error) {
    // Not 200: the provider sends it again
    console.error(`airwallex webhook: event ${event.id} not processed: ${error instanceof Error ? error.message : 'error'}`)
    return answer(503, { code: 'service_unavailable' })
  }
}
