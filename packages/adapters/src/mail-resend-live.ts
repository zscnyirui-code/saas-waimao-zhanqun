// Live transactional mail through Resend. The result is `messageId` only when the provider accepted the message.
export interface ResendMessage {
  readonly from: string
  readonly to: string
  readonly replyTo?: string | null
  readonly subject: string
  readonly text: string
  /** ISO time: the provider holds the message and sends it then. */
  readonly scheduledAt?: string
  /** Files the provider fetches from the given link and attaches. */
  readonly attachments?: readonly { readonly filename: string; readonly path: string }[]
  readonly idempotencyKey: string
}

export async function sendResendMail(apiKey: string, message: ResendMessage): Promise<{ readonly messageId: string } | { readonly failure: string }> {
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': message.idempotencyKey.slice(0, 256) },
      body: JSON.stringify({
        from: message.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        ...(message.replyTo ? { reply_to: message.replyTo } : {}),
        ...(message.scheduledAt ? { scheduled_at: message.scheduledAt } : {}),
        ...(message.attachments?.length ? { attachments: message.attachments } : {}),
      }),
      signal: AbortSignal.timeout(8000),
    })
    const body = (await res.json().catch(() => null)) as { id?: unknown; message?: unknown } | null
    if (res.ok && typeof body?.id === 'string' && body.id) return { messageId: body.id }
    return { failure: `provider_rejected:${res.status} ${typeof body?.message === 'string' ? body.message : ''}`.trim() }
  } catch {
    return { failure: 'provider_unreachable' }
  }
}
