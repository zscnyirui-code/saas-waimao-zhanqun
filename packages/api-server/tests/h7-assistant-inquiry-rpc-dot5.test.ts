// H7-02/06, G4-01: check the merchant's answer against both public read paths.
// CRM intake and analytics attribution are separate inputs, not an assumed event bridge.
import { randomUUID } from 'node:crypto'
import type { InquiryRecord } from '@platform/crm-inquiries'
import type { WeeklyBusinessDigest } from '@platform/growth-ops'
import { createPlatformBackendRuntime, type MerchantAssistantTurnResult } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer, type SessionResolverResult } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('keeps the assistant’s seven-day counts separate from each merchant’s visible inbox across UTC midnight', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No external requests'))
  let now = Date.parse('2026-12-01T23:59:59.999Z')
  const runtime = createPlatformBackendRuntime({ now: () => new Date(now) })
  expect(runtime.adapters.profile).toBe('local')
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const model = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(new Error('No model calls'))
  const sessions = new Map<string, SessionResolverResult>()
  const server = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })

  async function merchant(label: string) {
    const userId = `owner-${label}`
    const ip = '203.0.113.10'
    const otp = await runtime.tenancy.requestLoginOtp({ email: `${label}@example.test`, ip })
    const { tenant } = await runtime.tenancy.registerWithOtp({
      userId,
      ip,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      tenantName: `Fixture ${label}`,
      tenantSlug: `fixture-${label}`,
      idempotencyKey: `register-${label}`,
    })
    const tenantId = tenant.id
    const session = randomUUID()
    sessions.set(session, { tenantId, userId, locale: 'zh-CN' })

    async function rpc<T>(name: string, body: Record<string, string> = {}) {
      const response = await server.handleAdminFetch(
        new Request(`https://admin.example.test/api/rpc/${name}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      )
      expect(response.status).toBe(200)
      const result = (await response.json()) as { ok: boolean; data: T }
      expect(result.ok).toBe(true)
      return result.data
    }

    const visibleIds: string[] = []
    async function submit(source: 'social' | 'direct' | 'probe') {
      const key = `${label}-${source}`
      const socialPostId = source === 'social' ? `post-${label}` : undefined
      const { inquiry } = await runtime.crmInquiries.submitInquiry({
        tenantId,
        idempotencyKey: key,
        entryKind: 'CONTACT_FORM',
        buyerName: `Buyer ${key}`,
        buyerEmail: `${key}@importer.example`,
        message: 'Please quote 500 LED floodlights with a CE datasheet.',
        turnstileVerified: true,
        hasValidMxRecord: true,
        sourceIpForRateLimit: '198.51.100.11',
        resolvedCountryCode: 'DE',
        sourceSocialPostId: socialPostId,
        syntheticProbe: source === 'probe',
      })
      expect(inquiry.syntheticProbe).toBe(source === 'probe')
      if (source === 'probe') return
      visibleIds.push(inquiry.id)
      runtime.growthOps.recordStorefrontVisit({ tenantId, pathname: '/lights', userAgent: 'Mozilla/5.0', socialPostId })
      runtime.growthOps.recordAttributedInquiry({ tenantId, socialPostId })
    }

    async function check(expected: { visits: number; inquiries: number; social: number; bots: number }) {
      const digest = await rpc<WeeklyBusinessDigest>('analytics.weeklyDigest')
      expect(digest).toMatchObject({
        tenantId,
        totalVisits: expected.visits,
        totalInquiries: expected.inquiries,
        socialAttributedInquiries: expected.social,
        botFilteredCount: expected.bots,
      })
      const inbox = await rpc<InquiryRecord[]>('inquiries.list')
      expect(inbox.map((row) => row.id).sort()).toEqual([...visibleIds].sort())
      const turn = await rpc<MerchantAssistantTurnResult>('assistant.chatTurn', { utterance: '本周访问量和询盘有多少？' })
      expect(turn.intent).toBe('QUERY_ANALYTICS')
      expect(turn.mode).toBe('DIRECT_READONLY_ANSWER')
      expect(turn.confirmationCard).toBeNull()
      expect(turn.dataPayload?.digest).toEqual(digest)
      expect(turn.dataPayload?.visibleInquiryCount).toBe(inbox.length)
      expect(turn.answerText).toContain(`访问 ${digest.totalVisits} 次`)
      expect(turn.answerText).toContain(`有效询盘 ${digest.totalInquiries} 条`)
      expect(turn.answerText).toContain(`可见询盘 ${inbox.length} 条`)
      expect(JSON.stringify(turn)).not.toContain('@importer.example')
    }
    return { tenantId, submit, check }
  }

  const a = await merchant('amber')
  const b = await merchant('indigo')
  expect(a.tenantId).not.toBe(b.tenantId)
  await a.submit('social')
  runtime.growthOps.recordStorefrontVisit({ tenantId: a.tenantId, pathname: '/', userAgent: 'Mozilla/5.0' })
  runtime.growthOps.recordStorefrontVisit({ tenantId: a.tenantId, pathname: '/', userAgent: 'Googlebot' })
  now += 1
  await a.submit('direct')
  await a.submit('probe')
  await b.submit('direct')

  now = Date.parse('2026-12-07T23:59:59.999Z')
  const directOnly = { visits: 1, inquiries: 1, social: 0, bots: 0 }
  const empty = { visits: 0, inquiries: 0, social: 0, bots: 0 }
  await a.check({ visits: 3, inquiries: 2, social: 1, bots: 1 })
  await b.check(directOnly)
  now += 1 // The first day leaves A’s digest, not its inbox. B has no visits that day.
  await a.check(directOnly)
  await b.check(directOnly)
  now = Date.parse('2026-12-09T00:00:00.000Z')
  await a.check(empty)
  await b.check(empty)
  expect(outbound).not.toHaveBeenCalled()
  expect(model).not.toHaveBeenCalled()
})
