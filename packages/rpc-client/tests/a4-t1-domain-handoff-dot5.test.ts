// A4-02/03, C8-02/04/12. Real local Admin/Ops procedures with synthetic sessions.
// The hostname stays pending: no DNS observation, certificate activation or public routing.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer, type SessionResolverResult } from '@platform/api-server'
import { fromMajor } from '@platform/core'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime, type SelfServiceDiagnosticReport } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import type { BoundDomainRecord } from '@platform/site-engine'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createAdminRpcClient, createOpsRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('原商户会话在复核通过后可申请自有域名，但仍须验证 TXT；另一店仍需企业验证', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outside = vi.fn(() => {
    throw new Error('Local RPC only')
  })
  vi.stubGlobal('fetch', outside)
  const now = () => new Date('2026-12-13T06:00:00Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, growthOps, adapters } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox && adapters.kyb.sandbox && adapters.customDomain.sandbox).toBe(true)
  expect(adapters.edgeKv.impl).toBe('builtin')
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const requests = vi.spyOn(adapters.customDomain, 'requestHostnameSsl')
  const sessions = new Map<string, SessionResolverResult>()
  const reviewerKey = randomUUID()
  const reviewer = { staffId: randomUUID(), staffRole: 'REVIEWER' as const }
  const apiServer = createPlatformApiServer({
    runtime,
    resolveAdminSession: (key) => sessions.get(key) ?? null,
    resolveOpsStaffSession: (key) => (key === reviewerKey ? reviewer : null),
  })
  const audit = growthOps.auditLedger
  mountExtendedDomainProcedures({
    apiServer,
    runtime,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, now, getKnownTenantIds: () => [...sessions.values()].map((s) => s.tenantId) }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })

  async function shop(label: string) {
    const ip = '192.0.2.31'
    const otp = await tenancy.requestLoginOtp({ email: label + '@example.test', ip })
    if (!otp.codeForLocalDevOnly) throw new Error('Local fixture expected')
    const { tenant, owner } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly,
      userId: randomUUID(),
      ip,
      tenantName: 'Fixture ' + label,
      tenantSlug: 'handoff-' + label,
      idempotencyKey: 'register-' + label,
    })
    const tenantId = tenant.id
    const hostname = 'www.' + label + '.test'
    const key = randomUUID()
    sessions.set(key, { tenantId, userId: owner.userId, locale: 'zh-CN' })
    const admin = createAdminRpcClient({
      baseUrl: 'https://admin.example.test',
      getBearerToken: () => key,
      fetchImpl: (request) => apiServer.handleAdminFetch(request),
    })
    async function checkTier(trustLevel: 'T0' | 'T1') {
      const rows = await admin.call<ReturnType<typeof tenancy.listUserTenants>>('members.listWorkspaces')
      expect(rows).toMatchObject([{ tenant: { id: tenantId, trustLevel }, membership: { userId: owner.userId, role: 'OWNER', status: 'ACTIVE' } }])
    }
    const apply = () => admin.call<BoundDomainRecord>('domains.requestCustomDomain', { hostname })
    async function needsVerification() {
      await checkTier('T0')
      await expect(apply()).rejects.toMatchObject({ httpStatus: 403, code: 'trust_level_required', message: expect.stringContaining('企业验证') })
    }
    return { admin, tenantId, hostname, apply, checkTier, needsVerification }
  }

  const a = await shop('acorn')
  const b = await shop('juniper')
  expect(a.tenantId).not.toBe(b.tenantId)
  await a.needsVerification()
  await b.needsVerification()
  expect(requests).not.toHaveBeenCalled()

  // Fund the in-memory verification fixture only. The document reference has no underlying file.
  const { tenantId, hostname, admin } = a
  await runtime.wallet.topup({ tenantId, amount: fromMajor('20.00', 'USD'), channel: 'AIRWALLEX', idempotencyKey: 'fixture-credit' })
  tenancy.markFirstTopupCompleted(tenantId)
  const submitted = await admin.call<{ id: string }>('kyb.submitCase', {
    registrationCountry: 'MY',
    registrationNumber: 'fixture-acorn',
    legalName: 'Fixture Acorn',
    legalRepresentative: 'Synthetic Owner',
    registeredAddress: 'Test Studio',
    operatingAddress: 'Test Studio',
    beneficialOwners: [{ name: 'Synthetic Owner', nationality: 'MY', residencyCountry: 'MY', ownershipPercent: 100 }],
    documents: [{ docKind: 'BUSINESS_REGISTRATION', encryptedStorageKey: 'fixture/no-document', retainUntilIso: '2033-01-01T00:00:00Z' }],
    domainOrCorporateEmailVerified: false,
    idempotencyKey: 'fixture-case',
  })
  expect(submitted).toMatchObject({ tenantId, status: 'NEEDS_SUPPLEMENT' })
  const caseId = submitted.id
  const appeal = await admin.call('kyb.appealCase', { caseId, supplementNote: 'Synthetic clarification' })
  expect(appeal).toMatchObject({ id: caseId, tenantId, status: 'APPEALED' })
  await a.needsVerification()
  expect(requests).not.toHaveBeenCalled()

  const ops = createOpsRpcClient({ baseUrl: 'https://ops.example.test', getBearerToken: () => reviewerKey, fetchImpl: (req) => apiServer.handleOpsFetch(req) })
  const decision = await ops.call(
    'ops.reviewKybCase',
    { tenantId, caseId, decision: 'APPROVE_T1' },
    { ticketId: 'A4-LOCAL-REVIEW', reason: 'Synthetic fixture reviewed' },
  )
  expect(decision).toMatchObject({ id: caseId, tenantId, status: 'APPROVED' })
  await a.checkTier('T1')
  expect(requests).not.toHaveBeenCalled()
  const pending = await a.apply()
  expect(pending).toMatchObject({ tenantId, hostname, sslStatus: 'PENDING_TXT', txtVerified: false, isPrimary: false })
  expect(pending.txtRecordName).toContain(hostname)
  expect(pending.txtRecordValue.trim()).not.toBe('')
  const guide = pending.dnsSetupGuideNote
  expect(guide).toContain(pending.txtRecordName)
  expect(guide).toContain(pending.txtRecordValue)
  expect(guide).toMatch(/TXT.*验证通过后.*CNAME/)
  expect(guide).toMatch(/保留.*MX/)
  expect(guide).toMatch(/不要修改或删除.*MX/)

  const report = await admin.call<SelfServiceDiagnosticReport>('diagnostics.run', { domainHostname: hostname })
  expect(report.tenantId).toBe(tenantId)
  const domain = report.items.find((item) => item.check === 'DOMAIN_DNS_SSL')
  expect(domain).toMatchObject({ healthy: false, summary: expect.stringContaining(hostname) })
  expect(domain?.fixSteps.join(' ')).toMatch(/TXT.*MX/)
  expect(await adapters.edgeKv.resolveHost(hostname)).toBeNull()
  await b.needsVerification()
  expect(requests).toHaveBeenCalledExactlyOnceWith({ tenantId, hostname })
  expect(mail).not.toHaveBeenCalled()
  expect(outside).not.toHaveBeenCalled()
})
