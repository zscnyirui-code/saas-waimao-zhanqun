// A3-FIRST-ROLLBACK-WIZARD (A3-02 / A3-12 / C6-09):
// 首次发布冒烟失败撤路由后，开通向导续读 publishedReleaseId 归零（不残留失败版本号），
// 未退订且未完成时 24 / 72 小时各有一次提醒资格；重发成功或次版失败回滚到原线上版时只认实际生效版本且不再提醒，
// 并完整保留已发提醒次数与退订状态。
import { createReleaseLifecycleAndAiBuilder } from '@platform/site-engine'
import { coreRegistry } from '@platform/sitespec'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime, ONBOARDING_STEP_CODES } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function setupLocalHarness() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('No external network calls allowed in local rollback wizard test')
  })
  vi.stubGlobal('fetch', outbound)

  let clock = Date.parse('2026-12-14T08:00:00.000Z')
  const now = () => new Date(clock)
  const runtime = createPlatformBackendRuntime({ now })
  const manager = createReleaseLifecycleAndAiBuilder({
    siteEngine: runtime.siteEngine,
    edgeKv: runtime.adapters.edgeKv,
    storage: runtime.adapters.storage,
    blockRegistry: coreRegistry,
    audit: runtime.growthOps.auditLedger,
    now,
  })

  async function createWizardShop(slug: string, ip: string) {
    const userId = `owner-${slug}`
    const otp = await runtime.tenancy.requestLoginOtp({ email: `${slug}@example.test`, ip })
    const { tenant } = await runtime.tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId,
      ip,
      tenantName: `Shop ${slug}`,
      tenantSlug: slug,
      idempotencyKey: `reg-${slug}`,
    })
    const ctx = runtime.tenancy.switchTenantContext({
      userId,
      targetTenantId: tenant.id,
      requestId: `ctx-${slug}`,
    })
    runtime.orchestration.startOrResumeOnboarding(ctx, 'lighting')
    for (const step of ONBOARDING_STEP_CODES.slice(0, -1)) {
      runtime.orchestration.advanceOnboardingStep(ctx, step, 100)
    }
    const hostname = runtime.siteEngine.allocatePlatformSubdomain(tenant.id, slug)
    return { tenantId: tenant.id, ctx, hostname }
  }

  return {
    runtime,
    manager,
    outbound,
    createWizardShop,
    advanceHours(h: number) {
      clock += h * 3_600_000
    },
  }
}

const HEALTHY_FILES = (title: string) => ({
  'index.html': { content: `<!doctype html><html><body><h1>${title} Home</h1></body></html>`, contentType: 'text/html; charset=utf-8' },
  'contact/index.html': { content: `<!doctype html><html><body><h1>${title} Contact</h1></body></html>`, contentType: 'text/html; charset=utf-8' },
})

const BROKEN_MISSING_HOME_FILES = (title: string) => ({
  'contact/index.html': { content: `<!doctype html><html><body><h1>${title} Contact</h1></body></html>`, contentType: 'text/html; charset=utf-8' },
  '404.html': { content: `<!doctype html><html><body><h1>${title} 404</h1></body></html>`, contentType: 'text/html; charset=utf-8' },
})

describe('A3-FIRST-ROLLBACK-WIZARD 首发冒烟回滚后的向导版本与流失提醒资格', () => {
  it('三店对照：首发冒烟失败撤路由后向导无已发布版本且 24/72 小时各提醒一次，重发成功后对齐新版本且保留已发次数', async () => {
    const { runtime, manager, outbound, createWizardShop } = setupLocalHarness()
    const shopA = await createWizardShop('alpha-rollback', '192.0.2.71')
    const shopB = await createWizardShop('beta-live', '192.0.2.72')
    const shopC = await createWizardShop('gamma-unpub', '192.0.2.73')

    // A 首发缺失 index.html -> 冒烟自检失败自动撤路由
    const rolledBackA = await manager.publishWithPrewarmAndAutoRollback({
      tenantId: shopA.tenantId,
      hostname: shopA.hostname,
      releaseId: 'a-v1',
      specVersion: 1,
      trustLevel: 'T0',
      servingState: 'NORMAL',
      files: BROKEN_MISSING_HOME_FILES('Alpha v1'),
    })
    expect(rolledBackA).toMatchObject({
      outcome: 'AUTO_ROLLED_BACK',
      activeReleaseId: null,
      retainedReleaseIds: [],
    })
    expect(await runtime.adapters.edgeKv.resolveHost(shopA.hostname)).toBeNull()
    expect((await runtime.siteEngine.handleStorefrontRequest({ method: 'GET', hostname: shopA.hostname, pathname: '/' })).status).toBe(404)

    // B 正常首发成功
    const liveB = await manager.publishWithPrewarmAndAutoRollback({
      tenantId: shopB.tenantId,
      hostname: shopB.hostname,
      releaseId: 'b-v1',
      specVersion: 1,
      trustLevel: 'T0',
      servingState: 'NORMAL',
      files: HEALTHY_FILES('Beta v1'),
    })
    expect(liveB).toMatchObject({
      outcome: 'PUBLISHED_LIVE',
      activeReleaseId: 'b-v1',
    })

    // A 续读向导不得残留失败版本号 a-v1；B 为 b-v1；C 为 null
    expect(runtime.orchestration.startOrResumeOnboarding(shopA.ctx)).toMatchObject({
      currentStep: 'PUBLISH_FIRST_SITE',
      publishedReleaseId: null,
      reminderCountSent: 0,
      optedOutReminders: false,
    })
    expect(runtime.orchestration.startOrResumeOnboarding(shopB.ctx)).toMatchObject({
      publishedReleaseId: 'b-v1',
    })
    expect(runtime.orchestration.startOrResumeOnboarding(shopC.ctx)).toMatchObject({
      publishedReleaseId: null,
    })

    // 23 / 24 / 24 / 72 / 72 小时提醒评估：A 为 0/1/0/1/0（共 2 次），B 为 0，C 为 0/1/0/1/0（共 2 次）
    const windows = [23, 24, 24, 72, 72] as const
    const firedA: number[] = []
    const firedB: number[] = []
    const firedC: number[] = []
    for (const h of windows) {
      firedA.push(runtime.orchestration.evaluateOnboardingChurnReminders(shopA.tenantId, h).shouldSendReminder ? 1 : 0)
      firedB.push(runtime.orchestration.evaluateOnboardingChurnReminders(shopB.tenantId, h).shouldSendReminder ? 1 : 0)
      firedC.push(runtime.orchestration.evaluateOnboardingChurnReminders(shopC.tenantId, h).shouldSendReminder ? 1 : 0)
    }
    expect(firedA).toEqual([0, 1, 0, 1, 0])
    expect(firedB).toEqual([0, 0, 0, 0, 0])
    expect(firedC).toEqual([0, 1, 0, 1, 0])

    // A 修复首页后以 a-v2 重发成功：首页 200，向导版本更新为 a-v2 且保留已发提醒次数 2
    const repairedA = await manager.publishWithPrewarmAndAutoRollback({
      tenantId: shopA.tenantId,
      hostname: shopA.hostname,
      releaseId: 'a-v2',
      specVersion: 2,
      trustLevel: 'T0',
      servingState: 'NORMAL',
      files: HEALTHY_FILES('Alpha v2'),
    })
    expect(repairedA).toMatchObject({
      outcome: 'PUBLISHED_LIVE',
      activeReleaseId: 'a-v2',
    })
    expect((await runtime.siteEngine.handleStorefrontRequest({ method: 'GET', hostname: shopA.hostname, pathname: '/' })).status).toBe(200)
    expect(runtime.orchestration.startOrResumeOnboarding(shopA.ctx)).toMatchObject({
      publishedReleaseId: 'a-v2',
      reminderCountSent: 2,
      optedOutReminders: false,
    })
    expect(outbound).not.toHaveBeenCalled()
  })

  it('24h 提醒后重发成功不再发 72h 提醒；次版失败回滚到原线上版只认原线上版且不提醒；退订与已完成状态严格保持', async () => {
    const { runtime, manager, createWizardShop } = setupLocalHarness()
    const shopMid = await createWizardShop('mid-republish', '192.0.2.74')
    const shopRevert = await createWizardShop('revert-prior-live', '192.0.2.75')
    const shopOptOut = await createWizardShop('optout-rollback', '192.0.2.76')

    // 1) shopMid：首发回滚 -> 24h 提醒 1 次 -> 重发 m-v2 成功 -> 72h 不再提醒且保持 reminderCountSent = 1
    await manager.publishWithPrewarmAndAutoRollback({
      tenantId: shopMid.tenantId,
      hostname: shopMid.hostname,
      releaseId: 'm-v1',
      specVersion: 1,
      trustLevel: 'T0',
      servingState: 'NORMAL',
      files: BROKEN_MISSING_HOME_FILES('Mid v1'),
    })
    expect(runtime.orchestration.evaluateOnboardingChurnReminders(shopMid.tenantId, 24)).toEqual({
      shouldSendReminder: true,
      totalRemindersSent: 1,
    })
    await manager.publishWithPrewarmAndAutoRollback({
      tenantId: shopMid.tenantId,
      hostname: shopMid.hostname,
      releaseId: 'm-v2',
      specVersion: 2,
      trustLevel: 'T0',
      servingState: 'NORMAL',
      files: HEALTHY_FILES('Mid v2'),
    })
    expect(runtime.orchestration.evaluateOnboardingChurnReminders(shopMid.tenantId, 72)).toEqual({
      shouldSendReminder: false,
      totalRemindersSent: 1,
    })
    expect(runtime.orchestration.startOrResumeOnboarding(shopMid.ctx)).toMatchObject({
      publishedReleaseId: 'm-v2',
      reminderCountSent: 1,
    })

    // 2) shopRevert：r-v1 已上线，r-v2 冒烟失败自动回滚到 r-v1 -> 向导只认实际生效版本 r-v1（绝不报 r-v2 或 null），且不提醒
    await manager.publishWithPrewarmAndAutoRollback({
      tenantId: shopRevert.tenantId,
      hostname: shopRevert.hostname,
      releaseId: 'r-v1',
      specVersion: 1,
      trustLevel: 'T0',
      servingState: 'NORMAL',
      files: HEALTHY_FILES('Revert v1'),
    })
    const failedV2 = await manager.publishWithPrewarmAndAutoRollback({
      tenantId: shopRevert.tenantId,
      hostname: shopRevert.hostname,
      releaseId: 'r-v2',
      specVersion: 2,
      trustLevel: 'T0',
      servingState: 'NORMAL',
      files: BROKEN_MISSING_HOME_FILES('Revert v2'),
    })
    expect(failedV2).toMatchObject({
      outcome: 'AUTO_ROLLED_BACK',
      activeReleaseId: 'r-v1',
    })
    expect(runtime.orchestration.startOrResumeOnboarding(shopRevert.ctx)).toMatchObject({
      publishedReleaseId: 'r-v1',
      reminderCountSent: 0,
    })
    expect(runtime.orchestration.evaluateOnboardingChurnReminders(shopRevert.tenantId, 24)).toEqual({
      shouldSendReminder: false,
      totalRemindersSent: 0,
    })
    expect(runtime.orchestration.evaluateOnboardingChurnReminders(shopRevert.tenantId, 72)).toEqual({
      shouldSendReminder: false,
      totalRemindersSent: 0,
    })

    // 3) shopOptOut：24h 已发 1 次后退订，随后首发 o-v1 冒烟回滚 -> publishedReleaseId 为 null，但保持 optedOutReminders=true 与已发次数 1，72h 不发
    expect(runtime.orchestration.evaluateOnboardingChurnReminders(shopOptOut.tenantId, 24)).toEqual({
      shouldSendReminder: true,
      totalRemindersSent: 1,
    })
    runtime.orchestration.optOutOnboardingReminders(shopOptOut.tenantId)
    await manager.publishWithPrewarmAndAutoRollback({
      tenantId: shopOptOut.tenantId,
      hostname: shopOptOut.hostname,
      releaseId: 'o-v1',
      specVersion: 1,
      trustLevel: 'T0',
      servingState: 'NORMAL',
      files: BROKEN_MISSING_HOME_FILES('OptOut v1'),
    })
    expect(runtime.orchestration.startOrResumeOnboarding(shopOptOut.ctx)).toMatchObject({
      publishedReleaseId: null,
      reminderCountSent: 1,
      optedOutReminders: true,
    })
    expect(runtime.orchestration.evaluateOnboardingChurnReminders(shopOptOut.tenantId, 72)).toEqual({
      shouldSendReminder: false,
      totalRemindersSent: 1,
    })
  })
})
