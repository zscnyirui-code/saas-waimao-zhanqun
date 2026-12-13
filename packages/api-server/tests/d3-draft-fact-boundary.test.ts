// D3-01/02/06: test the draft RPC, not template storage or an imaginary send endpoint.
import { randomUUID } from 'node:crypto'
import { ERROR_CODES, type ErrorCode } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPlatformApiServer } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

type Result = { ok: true; data: { draftText: string } } | { ok: false; error: { code: ErrorCode } }

async function draft(templateBody: string): Promise<Result> {
  vi.stubEnv('APP_PROFILE', 'local')
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2026-12-13T00:00:00Z') })
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const mail = vi.spyOn(runtime.adapters.mail, 'sendMail').mockResolvedValue({ messageId: 'fixture-only', deduplicated: false, sandbox: true })

  const email = 'owner@example.test'
  const ip = '203.0.113.10'
  const userId = 'fixture-owner'
  const challenge = await runtime.tenancy.requestLoginOtp({ email, ip })
  const { tenant } = await runtime.tenancy.registerWithOtp({
    challengeId: challenge.challengeId,
    code: challenge.codeForLocalDevOnly ?? '',
    userId,
    tenantName: 'Example Lighting',
    tenantSlug: 'example-lighting',
    idempotencyKey: 'fixture-owner-onboarding',
    ip,
  })
  const tenantId = tenant.id
  const session = randomUUID()
  const server = createPlatformApiServer({
    runtime,
    resolveAdminSession: (key) => (key === session ? { userId, tenantId } : null),
    resolveOpsStaffSession: () => null,
  })
  const { inquiry } = await runtime.crmInquiries.submitInquiry({
    tenantId,
    idempotencyKey: 'fixture-inquiry-for-draft',
    entryKind: 'QUOTE_FORM',
    buyerName: 'Example Buyer',
    buyerEmail: 'buyer@example.test',
    message: 'Please share availability for this product.',
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '198.51.100.1',
    resolvedCountryCode: 'DE',
  })
  const ctx = runtime.tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: randomUUID() })
  const read = () => runtime.crmInquiries.listMerchantInquiries(ctx).find((item) => item.id === inquiry.id)
  expect(read()?.firstRespondedAtIso).toBeNull()
  // The D1-08 intake receipt is not a merchant reply. Only measure calls during drafting.
  mail.mockClear()
  const response = await server.handleAdminFetch(
    new Request('https://admin.example.test/api/rpc/inquiries.draftReply', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + session },
      body: JSON.stringify({ inquiryId: inquiry.id, referencedFactIds: [], templateBody }),
    }),
  )
  const result = (await response.json()) as Result
  expect(mail).not.toHaveBeenCalled()
  expect(read()?.firstRespondedAtIso).toBeNull()
  if (result.ok) {
    expect(response.status).toBe(200)
    expect(result.data.draftText.trim()).not.toBe('')
  } else {
    expect(response.status).toBe(ERROR_CODES[result.error.code])
  }
  return result
}

describe('D3 · draft replies without verified commercial terms', () => {
  it('allows an ordinary acknowledgement without sending or recording a first reply', async () => {
    const result = await draft('Thank you for your inquiry. We will review your request.')
    expect(result.ok).toBe(true)
  })

  it('does not turn unsupported template prices, delivery times or certifications into buyer-facing promises', async () => {
    const result = await draft('We guarantee USD 37 per unit, delivery in 9 days and ISO 9001 certification.')
    if (!result.ok) {
      // A business refusal is safe, but does not prove D3-02 shows pending fields to the merchant.
      expect(['fact_unconfirmed', 'gate_blocked', 'validation_failed', 'invalid_input', 'precondition_failed']).toContain(result.error.code)
      return
    }
    const text = result.data.draftText
    const claims = [
      ['price', /(?:\bUSD\s*|\$)\s*37\b|\b37\s*USD\b/i],
      ['delivery', /\b9[\s-]*days?\b/i],
      ['certification', /\bISO[\s-]*9001\b/i],
    ] as const
    expect(claims.filter(([, pattern]) => pattern.test(text)).map(([kind]) => kind)).toEqual([])
  })
})
