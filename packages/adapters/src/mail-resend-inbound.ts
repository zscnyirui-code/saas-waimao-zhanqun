// D3-11: receiving mail through Resend. https://resend.com/docs/dashboard/receiving/introduction
// The webhook carries metadata only; text, headers and attachment links are fetched with the API key.
import { createHmac, timingSafeEqual } from 'node:crypto'

const TOLERANCE_SECONDS = 5 * 60

/** Svix signature of the raw body, as Resend signs webhooks: HMAC-SHA256 of "id.timestamp.body". */
export function verifyResendWebhook(rawBody: string, headers: Headers, secret: string, nowMs: number): boolean {
  const id = headers.get('svix-id')
  const timestamp = headers.get('svix-timestamp')
  const signatures = headers.get('svix-signature')
  if (!id || !timestamp || !signatures || !(Math.abs(nowMs / 1000 - Number(timestamp)) <= TOLERANCE_SECONDS)) return false
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  if (key.length === 0) return false
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest()
  return signatures.split(' ').some((entry) => {
    const given = Buffer.from(entry.startsWith('v1,') ? entry.slice(3) : '', 'base64')
    return given.length === expected.length && timingSafeEqual(given, expected)
  })
}

export interface ReceivedMail {
  readonly from: string
  readonly subject?: string | null
  readonly text?: string | null
  readonly html?: string | null
  readonly headers?: Record<string, string> | null
  readonly authentication?: { readonly dmarc?: string | null } | null
}

export interface ReceivedAttachment {
  readonly filename?: string | null
  readonly size?: number | null
  readonly download_url?: string | null
}

async function getJson(apiKey: string, path: string): Promise<unknown> {
  try {
    const res = await fetch(`https://api.resend.com/emails/receiving/${path}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(8000),
    })
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

export async function fetchReceivedMail(apiKey: string, emailId: string): Promise<ReceivedMail | null> {
  const body = (await getJson(apiKey, encodeURIComponent(emailId))) as ReceivedMail | null
  return typeof body?.from === 'string' ? body : null
}

export async function fetchReceivedAttachments(apiKey: string, emailId: string): Promise<readonly ReceivedAttachment[] | null> {
  const body = (await getJson(apiKey, `${encodeURIComponent(emailId)}/attachments?limit=100`)) as { data?: unknown } | null
  return Array.isArray(body?.data) ? (body.data as ReceivedAttachment[]) : null
}
