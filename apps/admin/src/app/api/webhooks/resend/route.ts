// D3-10: delivery, bounce and complaint events from the mail provider (Resend, signed the Svix way). No session: the
// signature over the raw body is the only proof. Nothing from the request is logged or echoed: it holds buyer addresses.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const MAX_BYTES = 65_536
const TOLERANCE_SECONDS = 300
// an event can overtake the write of the message id: an unknown one this young is asked for again
const EARLY_EVENT_MS = 10 * 60_000

const eventSchema = z.object({
  type: z.string(),
  created_at: z.string().optional(),
  data: z.object({ email_id: z.string().min(1).max(200), bounce: z.object({ type: z.string() }).partial().optional() }),
})

function answer(status: number): Response {
  return new Response(null, { status, headers: { 'Cache-Control': 'private, no-store' } })
}

/** The body as sent, or null when it is larger than any event of the provider. */
async function readRawBody(request: Request): Promise<Buffer | null> {
  const chunks: Uint8Array[] = []
  let length = 0
  for await (const chunk of request.body ?? []) {
    length += chunk.byteLength
    if (length > MAX_BYTES) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function signedByProvider(headers: Headers, body: Buffer, key: Buffer): boolean {
  const id = headers.get('svix-id')
  const timestamp = headers.get('svix-timestamp')
  const signatures = headers.get('svix-signature')
  if (!id || !timestamp || !signatures || !/^\d{1,12}$/.test(timestamp)) return false
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(body).digest()
  // the header may hold several space-separated "v1,<base64>" entries while the provider rotates its key
  return signatures.split(' ').some((entry) => {
    const [version, value] = entry.split(',', 2)
    const given = Buffer.from(value ?? '', 'base64')
    return version === 'v1' && given.length === expected.length && timingSafeEqual(given, expected)
  })
}

function parseEvent(body: Buffer): z.infer<typeof eventSchema> | null {
  try {
    return eventSchema.safeParse(JSON.parse(body.toString('utf8'))).data ?? null
  } catch {
    return null
  }
}

export async function POST(request: Request): Promise<Response> {
  const key = Buffer.from((process.env.RESEND_WEBHOOK_SECRET ?? '').trim().replace(/^whsec_/, ''), 'base64')
  if (key.length === 0) return answer(503)
  const body = await readRawBody(request)
  if (!body) return answer(413)
  if (!signedByProvider(request.headers, body, key)) return answer(401)

  // other event types (and shapes we do not know) are acknowledged, so the provider does not repeat them
  const event = parseEvent(body)
  if (!event) return answer(200)
  const kind =
    event.type === 'email.delivered'
      ? 'DELIVERED'
      : event.type === 'email.complained'
        ? 'COMPLAINT'
        : event.type === 'email.bounced'
          ? event.data.bounce?.type === 'Permanent'
            ? 'HARD_BOUNCE'
            : 'SOFT_BOUNCE'
          : null
  if (!kind) return answer(200)

  // a database failure answers 500, so the provider delivers the event again
  const db = await getDb()
  const { rows } = await db.asAuth({}, (tx) => tx.query<{ known: boolean }>('SELECT d3_record_delivery_event($1, $2) AS known', [event.data.email_id, kind]))
  const early = !rows[0]?.known && Date.now() - Date.parse(event.created_at ?? '') < EARLY_EVENT_MS
  return answer(early ? 503 : 200)
}
