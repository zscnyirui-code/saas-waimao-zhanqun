// Verification-code email for sign-in and signup. Resend is the only sender implemented; without its key nothing can be sent.

export function resendConfig(): { readonly apiKey: string; readonly from: string } | null {
  const apiKey = process.env.RESEND_API_KEY?.trim()
  if (!apiKey) return null
  return { apiKey, from: process.env.RESEND_FROM_EMAIL?.trim() || process.env.MAIL_FROM?.trim() || 'no-reply@residential-agent.com' }
}

export const isVerificationMailConfigured = (): boolean => resendConfig() !== null

/** True only when the provider accepted the message */
export async function sendMail(input: { readonly email: string; readonly subject: string; readonly text: string }): Promise<boolean> {
  const config = resendConfig()
  if (!config) return false
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: config.from, to: [input.email], subject: input.subject, text: input.text }),
      signal: AbortSignal.timeout(8000),
    })
    return res.ok
  } catch {
    return false
  }
}

export async function sendVerificationEmail(input: {
  readonly email: string
  readonly code: string
  readonly purpose: 'workspace signup' | 'sign-in'
  readonly expiresInSec: number
}): Promise<boolean> {
  const ttlMinutes = Math.max(1, Math.round(input.expiresInSec / 60))
  return sendMail({
    email: input.email,
    subject: `Your verification code: ${input.code}`,
    text: `Your ${input.purpose} verification code is ${input.code}. It expires in ${ttlMinutes} minutes.`,
  })
}
