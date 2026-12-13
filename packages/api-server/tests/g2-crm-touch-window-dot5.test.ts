// G2-02/03: supply synthetic touches to the analytics service explicitly.
// The inbox provides the canonical inquiry ID and time, not an automatic tracker.
import { randomUUID } from 'node:crypto'
import type { InquiryRecord } from '@platform/crm-inquiries'
import { createGrowthCalendarAndAnalyticsPro } from '@platform/growth-ops'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer, type SessionResolverResult } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('attributes the inbox record at its original submission time, including both ends of thirty days and excluding the next millisecond', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Local attribution only'))
  let clock = '2026-10-28T09:00:00.000Z'
  const now = () => new Date(clock)
  const runtime = createPlatformBackendRuntime({ now })
  expect(runtime.adapters.profile).toBe('local')
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const model = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(new Error('No model calls'))
  const analytics = createGrowthCalendarAndAnalyticsPro({ now })
  const sessions = new Map<string, SessionResolverResult>()
  const server = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })
  const visitorKey = 'fixture-visitor'
  const submittedAt = '2026-12-01T00:00:00.000Z'

  async function shop(label: string) {
    const userId = randomUUID()
    const ip = '203.0.113.12'
    const challenge = await runtime.tenancy.requestLoginOtp({ email: `${label}@example.test`, ip })
    if (!challenge.codeForLocalDevOnly) throw new Error('Expected local registration fixture')
    const { tenant } = await runtime.tenancy.registerWithOtp({
      ip,
      userId,
      challengeId: challenge.challengeId,
      code: challenge.codeForLocalDevOnly,
      tenantName: `Shop ${label}`,
      tenantSlug: `shop-${label}`,
      idempotencyKey: `shop-registration-${label}`,
    })
    const tenantId = tenant.id
    const session = randomUUID()
    sessions.set(session, { tenantId, userId, locale: 'en' })
    const submit = () =>
      runtime.crmInquiries.submitInquiry({
        tenantId,
        idempotencyKey: 'contact-window-01',
        entryKind: 'PRODUCT_BUTTON',
        buyerName: 'Fixture Buyer',
        buyerEmail: 'buyer@importer.example',
        message: 'Please quote 500 outdoor fixtures and include the technical sheet.',
        productIds: [`fixture-${label}`],
        sourceSocialPostId: `post-${label}`,
        turnstileVerified: true,
        hasValidMxRecord: true,
        sourceIpForRateLimit: '198.51.100.31',
        resolvedCountryCode: 'DE',
      })
    async function inbox() {
      const response = await server.handleAdminFetch(
        new Request('https://admin.example.test/api/rpc/inquiries.list', {
          method: 'POST',
          headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' },
          body: JSON.stringify({ includeSpam: false }),
        }),
      )
      expect(response.status).toBe(200)
      const result = (await response.json()) as { ok: boolean; data: InquiryRecord[] }
      expect(result.ok).toBe(true)
      expect(result.data).toHaveLength(1)
      const [row] = result.data
      if (!row) throw new Error('Expected a live inquiry in the merchant inbox')
      expect(row).toMatchObject({
        tenantId,
        createdAtIso: submittedAt,
        mergedSubmissionCount: 1,
        productIds: [`fixture-${label}`],
        sourceSocialPostId: `post-${label}`,
      })
      return row
    }
    return { tenantId, submit, inbox }
  }

  const a = await shop('amber')
  const b = await shop('indigo')
  expect(a.tenantId).not.toBe(b.tenantId)
  clock = submittedAt
  const original = await a.submit()
  const other = await b.submit()
  expect(original.deduplicated).toBe(false)
  expect(other.deduplicated).toBe(false)
  expect(original.inquiry.id).not.toBe(other.inquiry.id)
  const primary = await a.inbox()
  const control = await b.inbox()
  expect(primary.id).toBe(original.inquiry.id)
  expect(control.id).toBe(other.inquiry.id)

  const first = {
    occurredAtIso: '2026-11-01T08:00:00.000+08:00',
    channel: 'organic_search',
    country: 'DE',
    landingPath: '/de/catalog',
    productId: null,
    socialPostId: null,
  }
  const last = {
    occurredAtIso: submittedAt,
    channel: 'linkedin',
    country: 'DE',
    landingPath: '/de/amber',
    productId: 'fixture-amber',
    socialPostId: 'post-amber',
  }
  const independent = {
    ...last,
    occurredAtIso: '2026-11-30T23:59:59.000Z',
    channel: 'facebook',
    landingPath: '/de/indigo',
    productId: 'fixture-indigo',
    socialPostId: 'post-indigo',
  }
  // Reconstruct in reverse order after the buyer's next visit. The same visitor
  // key in another shop has only one independent touch.
  clock = '2026-12-01T00:00:00.002Z'
  for (const touch of [
    { ...last, occurredAtIso: '2026-12-01T00:00:00.001Z', channel: 'direct', landingPath: '/de/next', productId: null, socialPostId: null },
    last,
    { ...first, occurredAtIso: '2026-11-15T09:00:00.000Z', channel: 'email', landingPath: '/de/details' },
    first,
    { ...first, occurredAtIso: '2026-10-31T23:59:59.999Z', channel: 'referral', landingPath: '/de/older' },
  ])
    analytics.recordTouchpointForVisitor({ tenantId: a.tenantId, visitorKey, ...touch })
  analytics.recordTouchpointForVisitor({ tenantId: b.tenantId, visitorKey, ...independent })

  const attribute = (row: InquiryRecord) =>
    analytics.attributeInquiryWithin30Days({ tenantId: row.tenantId, inquiryId: row.id, visitorKey, inquiryAtIso: row.createdAtIso })
  const expected = { inquiryId: primary.id, firstTouch: first, lastTouch: last }
  const expectedOther = { inquiryId: control.id, firstTouch: independent, lastTouch: independent }
  expect(attribute(primary)).toEqual(expected)
  expect(attribute(control)).toEqual(expectedOther)

  // An idempotent resubmission 31 days later must not move the inquiry window.
  clock = '2027-01-01T00:00:00.000Z'
  const retry = await a.submit()
  expect(retry.deduplicated).toBe(true)
  expect(retry.inquiry).toEqual(original.inquiry)
  const reread = await a.inbox()
  expect(reread).toEqual(primary)
  expect(attribute(reread)).toEqual(expected)
  expect(attribute(await b.inbox())).toEqual(expectedOther)
  expect(model).not.toHaveBeenCalled()
  expect(outbound).not.toHaveBeenCalled()
})
