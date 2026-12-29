// D3-11: the signed webhook for mail sent to an inquiry's own reply address. The address alone decides the workspace and
// inquiry. Stored as plain text, once per message; the merchant's mailbox gets a copy. Nothing is ever sent to the sender.
import { fetchReceivedAttachments, fetchReceivedMail, type ReceivedMail, sendResendMail, verifyResendWebhook } from '@platform/adapters'
import { jsonResponse } from './http.ts'
import type { StorefrontPgEdgeConfig } from './types.ts'

export const INBOUND_MAIL_PATH = '/_api/webhooks/inbound-mail'
/** The event carries addresses and file names only. */
const MAX_EVENT_BYTES = 64 * 1024
/** The mail provider accepts at most 40 MB per message after encoding. */
const MAX_COPY_ATTACHMENT_BYTES = 28 * 1024 * 1024
const NO_TENANT = '00000000-0000-0000-0000-000000000000'

const reply = (status: number, body: Record<string, unknown>) => jsonResponse(status, body, { noindex: true })

/**
 * The one address a From or To value names, lower case; '' when there is not exactly one to read. The sender chooses this
 * text: quoted names and comments can hold anything that looks like an address, so they are dropped first.
 * Exported for its test.
 */
export function bareAddress(value: string): string {
  let plain = ''
  let quoted = false
  let depth = 0
  for (let i = 0; i < value.length; i++) {
    const c = value[i]
    if ((quoted || depth > 0) && c === '\\') i++
    else if (quoted) quoted = c !== '"'
    else if (c === '(') depth++
    else if (depth > 0) depth -= c === ')' ? 1 : 0
    else if (c === '"') {
      quoted = true
      plain += ' '
    } else plain += c
  }
  if (quoted || depth > 0) return ''
  const angles = [...plain.matchAll(/<([^<>]*)>/g)]
  const last = angles.at(-1)
  let address = plain
  if (last) {
    const outside = plain.replace(/<[^<>]*>/g, ' ')
    // nothing may follow it, and a comma makes a list unless it only splits an unquoted name ("Smith, Jo <...>")
    if (plain.slice(last.index + last[0].length).trim() || (outside.includes(',') && (angles.length > 1 || outside.includes('@')))) return ''
    address = last[1] ?? ''
  }
  address = address.trim().toLowerCase()
  // the database refuses a NUL, and '?' in a domain is an encoded word, not an address
  return address.length <= 320 && /^[^\s\p{Cc}@<>,;:"]+@[^\s\p{Cc}@<>,;:"?]+$/u.test(address) ? address : ''
}

/** HTML beyond this is not converted: the stored text is at most 40 000 characters. */
const MAX_HTML_CHARS = 200_000
const LINE_BREAK_TAGS = new Set(['br', '/p', '/div', '/tr', '/li', '/h1', '/h2', '/h3', '/h4', '/h5', '/h6'])
const DROPPED_BLOCKS = new Set(['style', 'script', 'head'])

/** A cut can halve an emoji, and the database refuses half a character. */
const wellFormed = (value: string): string => value.replace(/[\uD800-\uDFFF]/gu, '\uFFFD')

/**
 * One forward pass: any sender chooses this text and one process serves every site, so no step may rescan it.
 * Exported for its timing test.
 */
export function htmlToText(html: string): string {
  const source = html.slice(0, MAX_HTML_CHARS)
  const lower = source.replace(/[A-Z]+/g, (run) => run.toLowerCase())
  const unclosed = new Set<string>()
  let text = ''
  let at = 0
  while (at < source.length) {
    const open = source.indexOf('<', at)
    const close = open === -1 ? -1 : source.indexOf('>', open + 1)
    if (close === -1) {
      text += source.slice(at)
      break
    }
    text += source.slice(at, open)
    at = close + 1
    const name = /^\/?\w+/.exec(lower.slice(open + 1, close))?.[0] ?? ''
    if (LINE_BREAK_TAGS.has(name)) text += '\n'
    else if (DROPPED_BLOCKS.has(name) && !unclosed.has(name)) {
      const end = lower.indexOf(`</${name}>`, at)
      // searched once per name: a block that never closes would otherwise be searched for at every opening tag
      if (end === -1) unclosed.add(name)
      else at = end + name.length + 3
    }
  }
  const entity: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' }
  return text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, key: string) => entity[key] ?? '').replace(/\n{3,}/g, '\n\n')
}

/** Out-of-office answers and bounces: kept in the thread, but they do not count as the buyer writing. */
function isAutomatic(mail: ReceivedMail, from: string): boolean {
  const headers = Object.fromEntries(Object.entries(mail.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v).toLowerCase()]))
  return (
    (headers['auto-submitted'] !== undefined && headers['auto-submitted'] !== 'no') ||
    /bulk|junk|list|auto_reply/.test(headers.precedence ?? '') ||
    headers['x-autoreply'] !== undefined ||
    headers['x-autorespond'] !== undefined ||
    headers['return-path'] === '<>' ||
    /^(mailer-daemon|postmaster)@/.test(from)
  )
}

export async function handleInboundMail(request: Request, pgEdge: StorefrontPgEdgeConfig | undefined, nowMs: number): Promise<Response> {
  const domain = process.env.INBOUND_MAIL_DOMAIN?.trim().toLowerCase()
  const secret = process.env.INBOUND_MAIL_WEBHOOK_SECRET?.trim()
  const apiKey = process.env.RESEND_API_KEY?.trim()
  if (!domain || !secret || !apiKey) return reply(404, { code: 'not_found' })
  if (request.method !== 'POST') return reply(405, { code: 'invalid_input' })
  if (!pgEdge) return reply(503, { code: 'service_unavailable' })

  const bytes = await request.arrayBuffer()
  if (bytes.byteLength > MAX_EVENT_BYTES) return reply(413, { code: 'payload_too_large' })
  const rawBody = new TextDecoder().decode(bytes)
  if (!verifyResendWebhook(rawBody, request.headers, secret, nowMs)) return reply(401, { code: 'unauthenticated' })

  let event: { type?: unknown; data?: { email_id?: unknown; to?: unknown; received_for?: unknown } }
  try {
    event = JSON.parse(rawBody)
  } catch {
    return reply(400, { code: 'invalid_input' })
  }
  if (event.type !== 'email.received') return reply(200, { ignored: true })
  const emailId = event.data?.email_id
  if (typeof emailId !== 'string' || !emailId || emailId.length > 200) return reply(400, { code: 'invalid_input' })

  const recipients = [event.data?.received_for, event.data?.to].flatMap((list) => (Array.isArray(list) ? list : []))
  const token = recipients.map((value) => bareAddress(String(value)).match(/^r-([0-9a-f]{32})@(.+)$/)).find((match) => match?.[2] === domain)?.[1]

  try {
    const known =
      token !== undefined &&
      (await pgEdge.edgeDb.asPublic({ tenantId: NO_TENANT }, (tx) => tx.query<{ known: boolean }>('SELECT d3_inbound_address_known($1) AS known', [token])))
        .rows[0]?.known === true
    if (!known) {
      console.warn('inbound mail dropped: unknown address', emailId)
      return reply(200, { dropped: true })
    }

    const mail = await fetchReceivedMail(apiKey, emailId)
    const files = mail && (await fetchReceivedAttachments(apiKey, emailId))
    if (!mail || !files) return reply(503, { code: 'external_unavailable' })
    // 'unknown' holds no '@': it matches no member and no buyer, and nothing is addressed to it
    const from = wellFormed(bareAddress(mail.from)) || 'unknown'
    const platform = process.env.RESEND_FROM_EMAIL?.trim() || process.env.MAIL_FROM?.trim() || 'no-reply@residential-agent.com'
    // our own mail coming back would go round for ever
    if (from.endsWith(`@${domain}`) || from === bareAddress(platform)) {
      console.warn('inbound mail dropped: sent by this platform', emailId)
      return reply(200, { dropped: true })
    }

    const text = (mail.text?.trim() || htmlToText(mail.html ?? '').trim()).replaceAll('\u0000', '')
    const body = wellFormed(text.length > 40_000 ? `${text.slice(0, 40_000)}\n[...]` : text)
    const names = files.slice(0, 20).map((file) =>
      wellFormed(
        String(file.filename ?? 'attachment')
          .replaceAll('\u0000', '')
          .slice(0, 200),
      ),
    )
    const subject = wellFormed(String(mail.subject ?? '').replaceAll('\u0000', ''))
    const unverified = mail.authentication?.dmarc === 'fail' || from === 'unknown'
    const size = files.reduce((sum, file) => sum + (file.size ?? 0), 0)
    const attach = size <= MAX_COPY_ATTACHMENT_BYTES
    const copyBody = [
      ...(from === 'unknown'
        ? ['A reply arrived whose From line holds no single readable address.', '收到一封来信，无法读出唯一的发件地址。']
        : [
            `Buyer reply from ${from}. Replying to this copy writes to them directly and is not recorded in the inquiry.`,
            `买家回信，发件人 ${from}。直接回复本邮件会发给对方，但不会记录在询盘里。`,
          ]),
      ...(unverified ? ['Warning: the sender could not be verified. 注意：发件人身份未通过验证。'] : []),
      ...(!attach ? [`Attachments too large to copy 附件过大未随信转发: ${names.join(', ')}`] : []),
      '',
      body,
    ].join('\n')

    const stored = (
      await pgEdge.edgeDb.asPublic({ tenantId: NO_TENANT }, (tx) =>
        tx.query<{
          outcome: string
          tenant_id: string | null
          copy_id: string | null
          to_email: string | null
          from_name: string | null
          subject: string | null
          body_text: string | null
          reply_to_email: string | null
        }>('SELECT * FROM d3_store_inbound_mail($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12)', [
          token,
          emailId,
          from,
          subject,
          body,
          JSON.stringify(names),
          isAutomatic(mail, from),
          unverified,
          bareAddress(platform),
          `Buyer reply / 买家回复: ${subject}`,
          copyBody,
          'resend',
        ]),
      )
    ).rows[0]
    if (stored?.outcome === 'dropped') console.warn('inbound mail dropped: daily limit for one inquiry', emailId)

    if (stored?.copy_id && stored.tenant_id && stored.to_email) {
      const result = await sendResendMail(apiKey, {
        from: platform,
        to: stored.to_email,
        replyTo: stored.reply_to_email,
        subject: stored.subject ?? '',
        text: stored.body_text ?? '',
        attachments: attach ? files.flatMap((file, i) => (file.download_url ? [{ filename: names[i] ?? 'attachment', path: file.download_url }] : [])) : [],
        idempotencyKey: stored.copy_id,
      })
      // the copy stays queued and the provider delivers the event again
      if (!('messageId' in result)) return reply(503, { code: 'external_unavailable' })
      const { copy_id: copyId, tenant_id: tenantId } = stored
      await pgEdge.edgeDb.asPublic({ tenantId }, (tx) => tx.query('SELECT d3_record_inbound_copy($1::uuid, $2)', [copyId, result.messageId]))
    }
    return reply(200, { received: true })
  } catch (error) {
    console.error('inbound mail not processed:', error instanceof Error ? error.message : 'unknown error')
    return reply(503, { code: 'service_unavailable' })
  }
}
