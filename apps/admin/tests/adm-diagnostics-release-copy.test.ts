// #34 /help/diagnostics: a storefront with no release at all must not be told that drafts exist.
import { expect, it } from 'vitest'
import en from '@/app/help/diagnostics/messages.en.json'
import { evaluateReleasesProbe } from '@/app/help/diagnostics/self-diagnostics-model'

it('does not claim drafts exist when the workspace has none', () => {
  const result = evaluateReleasesProbe({ okHttp: true, status: 200, payload: { site: { id: 's', currentReleaseId: null }, releases: [] } })
  expect(result).toMatchObject({ reasonCode: 'no_live_release_yet', pendingDraftCount: 0 })
  expect(en.checks.SITE_RELEASE.reasons[result.reasonCode]).not.toMatch(/drafts? exist/i)
})
