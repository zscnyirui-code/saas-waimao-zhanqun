import { describe, expect, it } from 'vitest'
import { parsePublishReleaseOutcome } from '@/app/onboarding/preflight/preflight-done-model'

describe('a publish refused for missing translations', () => {
  it('sends the merchant from the onboarding check to Site > Languages', () => {
    const outcome = parsePublishReleaseOutcome(422, {
      ok: false,
      code: 'validation_failed',
      findings: [{ severity: 'BLOCKER', code: 'translation_missing', message: 'No Arabic translation for /about', fixUrl: '/site/languages' }],
    })
    expect(outcome).toMatchObject({ kind: 'validation_failed', findings: [{ fixHref: '/site/languages' }] })
  })
})
