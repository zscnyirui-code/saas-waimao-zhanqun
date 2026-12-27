// A new workspace has no release yet. The check page must let it publish the first one, and must tell a member
// without the publish right why nothing happened.
import { describe, expect, it } from 'vitest'
import { evaluatePreflightChecklist, type PreflightEvaluationInput, parsePublishReleaseOutcome } from '@/app/onboarding/preflight/preflight-done-model'

const base = {
  legalConsentActive: true,
  qaPhase: 'ready',
  releasesSnapshot: { site: { id: 's', defaultLocale: 'en', locales: ['en'], currentReleaseId: null, draftPageCount: 5 }, releases: [] },
  qaReport: null,
  serverPublishBlockers: [],
  domainsPhase: 'ready',
  domainsSnapshot: { siteId: 's', domains: [] },
  inquirySettingsPhase: 'ready',
  inquirySettings: { configured: true, hasRequiredContactFields: true },
  externalChannelsDisabled: false,
  fallbackMessages: { missingReleaseCandidate: 'no release yet', legalPending: '', domainUnprovisioned: '', domainFailedPrefix: '', contactUnconfigured: '' },
} as unknown as PreflightEvaluationInput

describe('preflight before the first release', () => {
  it('can publish when everything else passes', () => {
    const result = evaluatePreflightChecklist(base)
    expect(result.canPublish).toBe(true)
    expect(result.pillars.qa_report).toMatchObject({ status: 'warning', note: 'no release yet' })
    expect(result.blockers).toEqual([])
  })

  it('still holds for the other checks', () => {
    expect(evaluatePreflightChecklist({ ...base, legalConsentActive: false }).canPublish).toBe(false)
  })

  it('tells a refused publish apart from a failed one', () => {
    expect(parsePublishReleaseOutcome(403, { code: 'forbidden' })).toEqual({ ok: false, kind: 'forbidden' })
    expect(parsePublishReleaseOutcome(500, { code: 'external_unavailable' })).toEqual({ ok: false, kind: 'server_failed' })
  })
})
