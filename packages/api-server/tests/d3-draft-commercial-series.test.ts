// D3-02: a shared final noun applies to each certificate in the same affirmative list, not the next predicate.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function draft(templateBody: string, citeUkca = false) {
  vi.stubEnv('APP_PROFILE', 'local')
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Offline'))
  const now = '2026-12-14T08:00:00Z'
  const runtime = createPlatformBackendRuntime({ now: () => new Date(now) })
  const { adapters, tenancy, catalogFacts, crmInquiries } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const model = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(new Error('No model'))
  const userId = 'series-owner',
    ip = '192.0.2.41'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@series.example' })
  const {
    tenant: { id: tenantId },
  } = await tenancy.registerWithOtp({
    userId,
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    tenantName: 'Series Fixture',
    tenantSlug: 'series-fixture',
    idempotencyKey: 'register-series',
  })
  const subjectId = 'fixture-kettle',
    buyerEmail = 'buyer@series.example'
  await adapters.mail.addSuppression(tenantId, buyerEmail)
  const { inquiry } = await crmInquiries.submitInquiry({
    tenantId,
    entryKind: 'CONTACT_FORM',
    idempotencyKey: 'series-inquiry',
    buyerEmail,
    buyerName: 'Fixture Buyer',
    productIds: [subjectId],
    message: 'Which certifications does the kettle have?',
    sourceIpForRateLimit: '198.51.100.17',
    turnstileVerified: true,
    hasValidMxRecord: true,
    resolvedCountryCode: 'GB',
  })
  const referencedFactIds: string[] = []
  if (citeUkca) {
    const actor = { type: 'USER', id: userId } as const
    const { id: factId } = await catalogFacts.createCandidateFact({
      tenantId,
      actor,
      sourceKind: 'MERCHANT_INPUT',
      subjectType: 'PRODUCT',
      subjectId,
      attributeKey: 'certifications',
      value: { t: 'list', items: ['UKCA'] },
    })
    await catalogFacts.confirmFact({ tenantId, actor, factId, confirmedAtIso: now, evidence: { evidenceFileId: 'fixture-ukca' } })
    referencedFactIds.push(factId)
  }
  const mail = vi.spyOn(adapters.mail, 'sendMail').mockRejectedValue(new Error('Draft only'))
  const api = createPlatformApiServer({ runtime, resolveAdminSession: (key) => (key === 'fixture' ? { tenantId, userId } : null) })
  const response = await api.handleAdminFetch(
    new Request('https://admin.example.test/api/rpc/inquiries.draftReply', {
      method: 'POST',
      headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
      body: JSON.stringify({ inquiryId: inquiry.id, templateBody, referencedFactIds }),
    }),
  )
  for (const call of [network, model, mail]) expect(call).not.toHaveBeenCalled()
  expect(response.status).toBe(200)
  const { data } = (await response.json()) as { data: { draftText: string } }
  const [greeting, body, ...rest] = data.draftText.split('\n\n')
  expect(greeting).toBe('Dear Fixture Buyer,')
  expect(rest).toEqual([...(citeUkca ? ['Verified product & company facts:\n- certifications: UKCA'] : []), 'Best regards,\nSales Team'])
  return body
}

it.each(['', ','])('marks each unsupported certificate with final separator "%s and"', async (comma) => {
  expect(await draft(`The product has CE, UKCA${comma} and ISO 9001 certifications.`)).toBe(
    `The product has [CERTIFICATION], [CERTIFICATION]${comma} and [CERTIFICATION] certifications.`,
  )
})

it.each(['', ','])('keeps just the confirmed middle item with final separator "%s and"', async (comma) => {
  expect(await draft(`The product has CE, UKCA${comma} and ISO 9001 certifications.`, true)).toBe(
    `The product has [CERTIFICATION], UKCA${comma} and [CERTIFICATION] certifications.`,
  )
})

it.each([
  'Does the product have CE, UKCA and ISO 9001 certifications?',
  'The product does not have CE, UKCA, and ISO 9001 certifications.',
  'The product has UKCA certification and we are reviewing CE and ISO 9001 certifications.',
])('preserves non-claims: %s', async (text) => {
  expect(await draft(text, true)).toBe(text)
})
