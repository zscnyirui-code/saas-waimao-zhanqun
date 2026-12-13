// A7-03, D1-07: fail a single local CRM probe, not the diagnostic RPC or its report.
// The two ordinary synthetic leads are positive controls for the inbox and overdue reads.
import { randomUUID } from 'node:crypto'
import { createPlatformBackendRuntime, type SelfServiceDiagnosticReport } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer, type SessionResolverResult } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('retains the other checks on a form outage and clears guidance on an explicit retry without introducing leads', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Only in-process diagnostics are permitted')
  })
  vi.stubGlobal('fetch', network)
  let now = Date.parse('2026-12-13T08:00:00Z')
  const runtime = createPlatformBackendRuntime({ now: () => new Date(now) })
  const { adapters, tenancy, crmInquiries, growthOps } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const sessions = new Map<string, SessionResolverResult>()
  const server = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })

  async function merchant(slug: string) {
    const userId = randomUUID()
    const ip = '192.0.2.42'
    const otp = await tenancy.requestLoginOtp({ email: slug + '@example.test', ip })
    const { tenant } = await tenancy.registerWithOtp({
      userId,
      ip,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      tenantName: 'Fixture ' + slug,
      tenantSlug: slug,
      idempotencyKey: 'register-' + slug,
    })
    const tenantId = tenant.id
    const key = randomUUID()
    sessions.set(key, { tenantId, userId })
    async function rpc<T>(method: string, body: object) {
      const response = await server.handleAdminFetch(
        new Request('https://admin.example.test/api/rpc/' + method, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      )
      expect(response.status, method).toBe(200)
      const result = (await response.json()) as { ok: boolean; data: T }
      expect(result.ok, method).toBe(true)
      return result.data
    }

    const buyerEmail = slug + '@buyer.example'
    await adapters.mail.addSuppression(tenantId, buyerEmail)
    const { inquiry } = await crmInquiries.submitInquiry({
      tenantId,
      idempotencyKey: 'catalogue-' + slug,
      entryKind: 'CONTACT_FORM',
      buyerName: 'Example buyer',
      buyerEmail,
      message: 'Please send the lighting catalogue for ' + slug,
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.32',
      resolvedCountryCode: 'SG',
    })
    expect(inquiry).toMatchObject({ tenantId, syntheticProbe: false, status: 'NEW', mergedSubmissionCount: 1 })
    async function checkQueues(overdue: boolean) {
      for (const includeSpam of [false, true]) expect(await rpc('inquiries.list', { includeSpam })).toEqual([inquiry])
      expect(crmInquiries.listContacts(tenantId)).toMatchObject([{ tenantId, id: inquiry.contactId, email: buyerEmail, inquiryCount: 1 }])
      expect(crmInquiries.findOverdueUnrespondedInquiries(tenantId)).toEqual(overdue ? [inquiry] : [])
      expect(adapters.mail.listInboxForTenant(tenantId)).toEqual([])
    }
    async function diagnose(healthy: boolean) {
      const report = await rpc<SelfServiceDiagnosticReport>('diagnostics.run', {})
      expect(report).toMatchObject({ tenantId, checkedAtIso: new Date(now).toISOString(), allHealthy: false })
      expect(report.items.map((i) => i.check).sort()).toEqual(['DOMAIN_DNS_SSL', 'INQUIRY_FORM_PROBE', 'PAYOUT_ACCOUNT_STATUS', 'SOCIAL_ACCOUNT_TOKEN'])
      const form = report.items.find((i) => i.check === 'INQUIRY_FORM_PROBE')
      if (!form) throw new Error('Missing form diagnostic')
      expect(form.healthy).toBe(healthy)
      expect(form.summary.trim()).not.toBe('')
      if (healthy) {
        expect(form.fixSteps).toEqual([])
      } else {
        expect(form.fixSteps.join(' ')).toMatch(/InquiryForm|表单/)
        expect(form.fixSteps.join(' ')).toContain('重试')
      }
      const rest = report.items.filter((i) => i !== form)
      for (const item of rest) {
        expect(item.healthy).toBe(false)
        expect(item.fixSteps.join(' ').trim()).not.toBe('')
      }
      return rest
    }
    const probes = () =>
      growthOps.auditLedger.queryForTenant(tenantId).filter((event) => event.action === 'inquiry.submitted' && event.safeMetadata.syntheticProbe === true)
    return { tenantId, checkQueues, diagnose, probes }
  }

  const a = await merchant('cedar-diagnostics')
  const b = await merchant('lilac-diagnostics')
  expect(a.tenantId).not.toBe(b.tenantId)
  for (const shop of [a, b]) await shop.checkQueues(false)

  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const submit = vi.spyOn(crmInquiries, 'submitInquiry').mockRejectedValueOnce(new Error('temporary local intake outage'))
  const unchanged = await a.diagnose(false)
  expect(submit).toHaveBeenCalledTimes(1)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ tenantId: a.tenantId, syntheticProbe: true, entryKind: 'CONTACT_FORM' }))
  expect(a.probes()).toEqual([])
  await a.checkQueues(false)

  // After the one-shot outage, call through to the real CRM for both merchants.
  now += 60_000
  await b.diagnose(true)
  expect(a.probes()).toEqual([])
  now += 60_000
  expect(await a.diagnose(true)).toEqual(unchanged)
  expect(submit.mock.calls.map(([input]) => [input.tenantId, input.syntheticProbe, input.entryKind])).toEqual([
    [a.tenantId, true, 'CONTACT_FORM'],
    [b.tenantId, true, 'CONTACT_FORM'],
    [a.tenantId, true, 'CONTACT_FORM'],
  ])
  for (const shop of [a, b]) {
    expect(shop.probes()).toMatchObject([{ tenantId: shop.tenantId, actorKind: 'SYSTEM', safeMetadata: { notificationChannel: 'NONE', status: 'NEW' } }])
    await shop.checkQueues(false)
  }
  // Even the last successful probe is now older than the 120-minute follow-up threshold.
  now += 121 * 60_000
  for (const shop of [a, b]) await shop.checkQueues(true)
  expect(mail).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
