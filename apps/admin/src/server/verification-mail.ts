// Verification-code email for sign-in and signup. Resend is the only sender implemented; without its key nothing can be sent.
import { mailLocale } from './mail-locale.ts'

export function resendConfig(): { readonly apiKey: string; readonly from: string } | null {
  const apiKey = process.env.RESEND_API_KEY?.trim()
  if (!apiKey) return null
  return { apiKey, from: process.env.RESEND_FROM_EMAIL?.trim() || process.env.MAIL_FROM?.trim() || 'no-reply@residential-agent.com' }
}

export const isVerificationMailConfigured = (): boolean => resendConfig() !== null

export type MailReceipt = {
  readonly ok: boolean
  /** The provider's id for an accepted message; null when its answer carried none */
  readonly messageId: string | null
  /** HTTP_<status>, NOT_CONFIGURED or NETWORK; null when accepted */
  readonly failure: string | null
}

interface Mail {
  readonly email: string
  readonly subject: string
  readonly text: string
  /** shown as the sender, in front of the platform's address */
  readonly fromName?: string
  readonly replyTo?: string | null
}

export async function sendMailWithReceipt(input: Mail): Promise<MailReceipt> {
  const refused = (failure: string): MailReceipt => ({ ok: false, messageId: null, failure })
  const config = resendConfig()
  if (!config) return refused('NOT_CONFIGURED')
  const name = input.fromName?.replace(/["<>\r\n]/g, '').trim()
  const from = name ? `"${name}" <${config.from.match(/<([^>]+)>/)?.[1] ?? config.from}>` : config.from
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [input.email],
        ...(input.replyTo ? { reply_to: input.replyTo } : {}),
        subject: input.subject,
        text: input.text,
      }),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return refused(`HTTP_${res.status}`)
    // The message is accepted at this point; an unreadable body only costs us the id
    const body = (await res.json().catch(() => null)) as { id?: unknown } | null
    const id = typeof body?.id === 'string' ? body.id : ''
    return { ok: true, messageId: id.length > 0 && id.length <= 200 ? id : null, failure: null }
  } catch {
    return refused('NETWORK')
  }
}

/** True only when the provider accepted the message */
export async function sendMail(input: Mail): Promise<boolean> {
  return (await sendMailWithReceipt(input)).ok
}

export async function sendVerificationEmail(input: {
  readonly email: string
  readonly code: string
  readonly purpose: 'workspace signup' | 'sign-in'
  readonly expiresInSec: number
}): Promise<boolean> {
  const ttlMinutes = Math.max(1, Math.round(input.expiresInSec / 60))
  if ((await mailLocale()) === 'zh-CN') {
    const what = input.purpose === 'sign-in' ? '登录' : '注册'
    return sendMail({
      email: input.email,
      subject: `您的验证码：${input.code}`,
      text: `您的${what}验证码是 ${input.code}，${ttlMinutes} 分钟内有效。`,
    })
  }
  return sendMail({
    email: input.email,
    subject: `Your verification code: ${input.code}`,
    text: `Your ${input.purpose} verification code is ${input.code}. It expires in ${ttlMinutes} minutes.`,
  })
}
