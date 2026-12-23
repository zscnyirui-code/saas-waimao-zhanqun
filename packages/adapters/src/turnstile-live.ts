import { createSandboxTurnstileAdapter } from './external-sandbox-adapters.ts'
import type { TurnstileCaptchaAdapter } from './types.ts'

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

/** Checks each token with Cloudflare. A network failure throws, which the inquiry API answers with 503. */
export function createCloudLiveTurnstileAdapter(secretKey: string, fetchImpl: typeof fetch = fetch): TurnstileCaptchaAdapter {
  return {
    ...createSandboxTurnstileAdapter(),
    impl: 'cloud_live',
    sandbox: false,
    replaceGuide: '',
    async verifyToken({ token }) {
      const res = await fetchImpl(SITEVERIFY_URL, {
        method: 'POST',
        body: new URLSearchParams({ secret: secretKey, response: token }),
        signal: AbortSignal.timeout(8000),
      })
      if (!res.ok) throw new Error(`Turnstile siteverify returned ${res.status}`)
      const body = (await res.json()) as { success?: boolean; challenge_ts?: string; 'error-codes'?: string[] }
      // A wrong secret key is our configuration error, not a failed visitor
      if (body['error-codes']?.some((code) => code.endsWith('-input-secret'))) throw new Error('Turnstile secret key was rejected')
      return { verified: body.success === true, sandbox: false, challengeId: body.challenge_ts ?? '' }
    },
  }
}
