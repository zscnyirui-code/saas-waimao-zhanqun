// POST /api/webhooks/airwallex: the provider's signed notification. No session and no Origin check: the signature over the
// raw body is the only thing that lets it in. The event is a hint only; the amount credited is the one read back from the
// provider, and the database requires it to equal the stored top-up. The buyer's return page credits nothing.
import { verifyAirwallexWebhook } from '@platform/adapters/airwallex'
import { airwallexClient, airwallexSettings } from '@/server/airwallex'
import { applyAirwallexIntent } from '@/server/airwallex-settle'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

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
  })
  if (!event) return answer(400, { code: 'invalid_input' })
  if (!event.name.startsWith('payment_intent.') || !event.objectId) return answer(200, { outcome: 'ignored' })

  try {
    const intent = await client.retrieveIntent(event.objectId)
    const outcome = await applyAirwallexIntent(await getDb(), intent, event.id)
    if (outcome === 'mismatch') console.error(`airwallex webhook: amount or currency does not match the top-up (event ${event.id})`)
    return answer(200, { outcome })
  } catch (error) {
    // Not 200: the provider sends it again
    console.error(`airwallex webhook: event ${event.id} not processed: ${error instanceof Error ? error.message : 'error'}`)
    return answer(503, { code: 'service_unavailable' })
  }
}
