// B2-10 × F2-01/04：验证真实巡检后的新周计划，不据此推断已有排期或帖子已撤销。
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import type { CertificateRecord, LedgerFactEntry } from '@platform/catalog-facts'
import type { FactRecord } from '@platform/core'
import { createVisualEditorEngine } from '@platform/editor-engine'
import type { PlannedSocialSlot } from '@platform/growth-ops'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createAdminRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it('双证分批到期：每轮巡检后双平台只用剩余事实，全部过期时拒绝排期，续登记后只引用新证', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2032-03-01T00:00:00Z'))
  const now = () => new Date()
  const offline = new Error('Local certificate planning only')
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(offline)
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, tenancy, growthOps } = runtime
  expect(adapters.profile === 'local' && adapters.mail.sandbox && adapters.social.sandbox).toBe(true)
  const mail = vi.spyOn(adapters.mail, 'sendMail').mockRejectedValue(offline)
  const publish = vi.spyOn(adapters.social, 'publishPost').mockRejectedValue(offline)
  const model = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(offline)
  const ip = '192.0.2.32'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@cert-plan.example.invalid', ip })
  if (!otp.codeForLocalDevOnly) throw new Error('Local identity fixture required')
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    ip,
    userId: randomUUID(),
    tenantName: 'Fixture Lighting',
    tenantSlug: 'fixture-cert-plan',
    idempotencyKey: 'fixture-cert-plan-signup',
  })
  const tenantId = tenant.id
  const session = randomUUID()
  const apiServer = createPlatformApiServer({ runtime, resolveAdminSession: (key) => (key === session ? { tenantId, userId: owner.userId } : null) })
  const audit = growthOps.auditLedger
  const scheduler = createPlatformScheduler({ runtime, getKnownTenantIds: () => [tenantId], now })
  mountExtendedDomainProcedures({
    runtime,
    apiServer,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
    scheduler,
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })
  const rpc = createAdminRpcClient({
    baseUrl: 'https://admin.example.invalid',
    getBearerToken: () => session,
    fetchImpl: (request) => apiServer.handleAdminFetch(request),
  })
  async function register(certNumber: string, validUntilDate: string) {
    const { certificate, fact } = await rpc.call<{ certificate: CertificateRecord; fact: LedgerFactEntry }>('certificates.register', {
      certNumber,
      validUntilDate,
      standard: 'Synthetic-QA',
      issuer: 'Fixture Lab',
      applicableModels: ['Sample-01'],
      holderName: tenant.name,
      tenantLegalName: tenant.name,
      hasAuthorizationDoc: false,
      evidenceFileId: 'fixture-' + certNumber,
    })
    expect(certificate).toMatchObject({ tenantId, status: 'ACTIVE', factId: fact.id, certNumber })
    expect(fact).toMatchObject({
      tenantId,
      subjectType: 'CERTIFICATE',
      subjectId: certificate.id,
      status: 'CONFIRMED',
      confirmedByUserId: owner.userId,
      validUntil: validUntilDate,
    })
    return fact
  }

  const listed = (fact: LedgerFactEntry) => rpc.call<readonly FactRecord[]>('facts.list', { subjectType: 'CERTIFICATE', subjectId: fact.subjectId })
  async function sweep(due?: LedgerFactEntry) {
    // 生成器也会按日期过滤。对照当天巡检前后的账本，避免仅凭计划输出误判巡检生效。
    if (due) {
      vi.setSystemTime(new Date(due.validUntil + 'T00:00:00Z'))
      expect(await listed(due)).toMatchObject([{ id: due.id, status: 'CONFIRMED' }])
    }
    const result = await scheduler.runJob('CERT_EXPIRY_SWEEP', { holderId: 'cert-plan-fixture' })
    expect(result).toMatchObject({ status: 'SUCCEEDED', summary: { checkedTenants: 1, expiredFactCount: due ? 1 : 0 } })
    if (due) {
      expect(await listed(due)).toEqual([])
      const ledger = await runtime.catalogFacts.readerForTenant(tenantId).getMany([due.id])
      expect(ledger.get(due.id)).toMatchObject({ id: due.id, status: 'EXPIRED' })
    }
  }

  const platforms = ['linkedin', 'facebook'] as const
  const pillars = runtime.industryRegistry.get('lighting')?.contentPillars.filter((p) => p.code === 'product_highlights')
  expect(pillars).toHaveLength(1)
  const slotIds = new Set<string>()
  const plan = () => rpc.call<readonly PlannedSocialSlot[]>('social.generatePlan', { weekStartIso: now().toISOString(), platforms, pillars })
  async function checkNewPlan(...current: LedgerFactEntry[]) {
    for (const f of current) expect(await listed(f)).toMatchObject([{ id: f.id, status: 'CONFIRMED' }])
    const slots = await plan()
    expect(slots).toHaveLength(current.length * platforms.length)
    for (const platform of platforms) {
      const refs = slots.filter((s) => s.platform === platform).map((s) => s.sourceFactId)
      expect(refs.sort()).toEqual(current.map((f) => f.id).sort())
    }
    for (const slot of slots) {
      expect(slot).toMatchObject({ tenantId, status: 'PLANNED', pillarCode: 'product_highlights' })
      const offset = Date.parse(slot.scheduledAtIso) - now().getTime()
      expect(offset).toBeGreaterThanOrEqual(0)
      expect(offset).toBeLessThan(7 * 86_400_000)
      slotIds.add(slot.slotId)
    }
  }

  const first = await register('fixture-A', '2032-03-08')
  const second = await register('fixture-B', '2032-03-15')
  await sweep()
  await checkNewPlan(first, second)
  await sweep(first)
  await checkNewPlan(second)
  await sweep(second)
  await expect(plan()).rejects.toMatchObject({ code: 'precondition_failed', httpStatus: 412 })
  const renewal = await register('fixture-C', '2032-04-01')
  expect(new Set([first.id, second.id, renewal.id]).size).toBe(3)
  await checkNewPlan(renewal)
  expect(slotIds.size).toBe(8)
  const expired = audit.queryForTenant(tenantId).filter((e) => e.action === 'fact.expire')
  expect(expired).toMatchObject([first, second].map((f) => ({ actorKind: 'SYSTEM', targetId: f.id, safeMetadata: { sweepDate: f.validUntil } })))
  expect(audit.verifyChainIntegrity().intact).toBe(true)
  for (const effect of [network, mail, publish, model]) expect(effect).not.toHaveBeenCalled()
})
