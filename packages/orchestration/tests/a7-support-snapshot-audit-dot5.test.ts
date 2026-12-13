// A7-02/03, D1-07, I3: local ticket creation and audit, not Chatwoot delivery or a durable ticket read.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime, type SupportEscalationTicket } from '../src/index.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('preserves independent support snapshots across publication without adding leads or copying ticket content into the audit trail', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('The support fixture must stay offline')
  })
  vi.stubGlobal('fetch', network)
  let now = Date.parse('2026-12-13T01:00:00Z')
  const { tenancy, adapters, crmInquiries, siteEngine, orchestration, growthOps } = createPlatformBackendRuntime({ now: () => new Date(now) })
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin'])
  const audit = growthOps.auditLedger

  async function merchant(slug: string, ip: string) {
    const userId = randomUUID()
    const email = slug + '@example.test'
    const otp = await tenancy.requestLoginOtp({ email, ip })
    const { tenant } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId,
      ip,
      tenantName: 'Support fixture ' + slug,
      tenantSlug: slug,
      idempotencyKey: 'register-' + slug,
    })
    const tenantId = tenant.id
    const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: randomUUID() })
    const host = siteEngine.allocatePlatformSubdomain(tenantId, slug)
    // A non-empty inbox prevents an always-empty listing from passing the probe check.
    const { inquiry } = await crmInquiries.submitInquiry({
      tenantId,
      idempotencyKey: 'catalog-' + slug,
      entryKind: 'CONTACT_FORM',
      buyerName: 'Sample buyer',
      buyerEmail: 'buyer@example.test',
      message: 'Please send the product catalogue for ' + slug,
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: ip,
      resolvedCountryCode: 'SG',
    })
    function checkInbox() {
      for (const includeSpam of [false, true]) {
        expect(crmInquiries.listMerchantInquiries(ctx, { includeSpam })).toMatchObject([
          { tenantId, id: inquiry.id, message: inquiry.message, syntheticProbe: false, mergedSubmissionCount: 1 },
        ])
      }
    }
    async function open(subject: string, published: boolean) {
      now += 60_000
      const ticket = await orchestration.escalateSupportTicket(ctx, { subject, domainHostname: host })
      expect(ticket).toMatchObject({ tenantId, subject, status: 'OPEN' })
      const report = ticket.attachedDiagnostics
      expect(report).toMatchObject({ tenantId, checkedAtIso: new Date(now).toISOString(), allHealthy: false })
      expect(report.items).toHaveLength(4)
      expect(Object.fromEntries(report.items.map((item) => [item.check, item.healthy]))).toEqual({
        DOMAIN_DNS_SSL: published,
        INQUIRY_FORM_PROBE: true,
        SOCIAL_ACCOUNT_TOKEN: false,
        PAYOUT_ACCOUNT_STATUS: false,
      })
      for (const item of report.items) {
        expect(item.summary.trim()).not.toBe('')
        if (!item.healthy) expect(item.fixSteps.join(' ').trim()).not.toBe('')
      }
      checkInbox()
      return ticket
    }
    function checkHistory(tickets: SupportEscalationTicket[]) {
      const history = audit.queryForTenant(tenantId)
      const escalations = history.filter((event) => event.action === 'support.ticket_escalated')
      const probes = history.filter((event) => event.action === 'inquiry.submitted' && event.safeMetadata.syntheticProbe === true)
      expect(probes).toHaveLength(tickets.length)
      expect(escalations.map((event) => event.targetId)).toEqual(tickets.map((ticket) => ticket.ticketId))
      for (const [i, ticket] of tickets.entries()) {
        const createdAtIso = ticket.attachedDiagnostics.checkedAtIso
        expect(probes[i]).toMatchObject({ tenantId, createdAtIso, actorKind: 'SYSTEM', safeMetadata: { notificationChannel: 'NONE' } })
        expect(escalations[i]).toMatchObject({ tenantId, createdAtIso, actorKind: 'USER', actorId: userId, targetType: 'support_ticket' })
        expect(escalations[i]?.safeMetadata).toStrictEqual({ allHealthy: false, checkCount: 4 })
      }
    }
    return { tenantId, host, checkInbox, open, checkHistory }
  }

  const a = await merchant('cedar-support', '192.0.2.10')
  const b = await merchant('birch-support', '192.0.2.20')
  const before = await a.open('Cedar catalogue not yet reachable', false)
  const original = structuredClone(before)
  b.checkHistory([])
  await siteEngine.publishStaticRelease({
    tenantId: a.tenantId,
    releaseId: 'cedar-release',
    trustLevel: 'T1',
    files: { 'index.html': { content: 'Sample catalogue', contentType: 'text/html' } },
  })
  expect(await adapters.edgeKv.resolveHost(a.host)).toMatchObject({ tenantId: a.tenantId, releaseId: 'cedar-release' })
  expect(await adapters.edgeKv.resolveHost(b.host)).toBeNull()
  const after = await a.open('Cedar follow-up after publication', true)
  const other = await b.open('Birch publication guidance requested', false)

  expect(new Set([before.ticketId, after.ticketId, other.ticketId]).size).toBe(3)
  expect(before).toStrictEqual(original)
  expect(JSON.stringify(other.attachedDiagnostics)).not.toContain(a.host)
  a.checkInbox()
  a.checkHistory([before, after])
  b.checkHistory([other])
  const recorded = JSON.stringify([audit.queryForTenant(a.tenantId), audit.queryForTenant(b.tenantId)])
  for (const ticket of [before, after, other]) expect(recorded).not.toContain(ticket.subject)
  expect(audit.verifyChainIntegrity()).toMatchObject({ intact: true, brokenAtSeq: null })
  expect(network).not.toHaveBeenCalled()
})
