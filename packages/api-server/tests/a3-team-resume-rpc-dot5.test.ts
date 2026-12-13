// A3-02/14 and A2-03/05/09. Local session resolution, real tenant membership,
// admin RPC dispatch and audit chain in one backend process. No external delivery.
import { randomUUID } from 'node:crypto'
import { createPlatformBackendRuntime, type OnboardingSessionState, type OnboardingStepCode } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer, type SessionResolverResult } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('业主与受邀编辑接力完成向导步骤，进度按工作区保存，审计按实际操作成员记录', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const outbound = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('This team fixture must stay offline')
  })
  let now = Date.parse('2026-12-13T08:18:00Z')
  const clock = () => new Date(now)
  const runtime = createPlatformBackendRuntime({ now: clock })
  const { tenancy, growthOps, adapters } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const sessions = new Map<string, SessionResolverResult>()
  const server = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })

  async function register(slug: string) {
    const ip = '192.0.2.51'
    const email = `${slug}@example.test`
    const otp = await tenancy.requestLoginOtp({ ip, email })
    const { tenant, owner } = await tenancy.registerWithOtp({
      ip,
      userId: `owner-${slug}`,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      tenantName: `Example ${slug}`,
      tenantSlug: slug,
      idempotencyKey: `register-${slug}`,
    })
    return { userId: owner.userId, tenantId: tenant.id, email }
  }

  function open({ tenantId, userId }: SessionResolverResult) {
    const key = randomUUID()
    sessions.set(key, { tenantId, userId })
    async function rpc(method: 'startOrResume' | 'advanceStep', data: Record<string, unknown>) {
      const res = await server.handleAdminFetch(
        new Request(`https://admin.example.test/api/rpc/onboarding.${method}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: JSON.stringify(data),
        }),
      )
      expect(res.status).toBe(200)
      const result = (await res.json()) as { ok: boolean; data: OnboardingSessionState }
      expect(result.ok).toBe(true)
      return result.data
    }
    return {
      resume: (industryCode?: string) => rpc('startOrResume', { industryCode }),
      advance: (completedStep: OnboardingStepCode, elapsedMs: number) => {
        now += elapsedMs
        return rpc('advanceStep', { completedStep, elapsedMs })
      },
      close: () => sessions.delete(key),
    }
  }

  const owner = await register('team-lighting')
  const editor = await register('solo-furniture')
  const solo = open(editor)
  await solo.resume('furniture')
  const personal = await solo.advance('SELECT_INDUSTRY', 840)
  expect(personal).toMatchObject({
    tenantId: editor.tenantId,
    industryCode: 'furniture',
    currentStep: 'IMPORT_MATERIALS',
    stepDurationMsByCode: { SELECT_INDUSTRY: 840 },
  })
  solo.close()

  now += 60_000
  const start = clock().toISOString()
  const team = open(owner)
  expect(await team.resume('lighting')).toMatchObject({ startedAtIso: start, currentStep: 'SELECT_INDUSTRY', completedSteps: [] })
  const saved = await team.advance('SELECT_INDUSTRY', 210)
  expect(saved).toMatchObject({
    tenantId: owner.tenantId,
    industryCode: 'lighting',
    startedAtIso: start,
    currentStep: 'IMPORT_MATERIALS',
    completedSteps: ['SELECT_INDUSTRY'],
    stepDurationMsByCode: { SELECT_INDUSTRY: 210 },
  })
  team.close()

  const ctx = tenancy.switchTenantContext({ userId: owner.userId, targetTenantId: owner.tenantId, requestId: randomUUID() })
  const invite = await tenancy.inviteMember(ctx, { email: editor.email, role: 'EDITOR' })
  const joined = await tenancy.acceptInvite({ inviteId: invite.id, userId: editor.userId, email: editor.email })
  expect(joined).toMatchObject({ status: 'ACTIVE', tenantId: owner.tenantId, userId: editor.userId, role: 'EDITOR' })

  now += 120_000
  const shared = open(joined)
  expect(await shared.resume()).toEqual({ ...saved, lastActiveAtIso: clock().toISOString() })
  const progressed = await shared.advance('IMPORT_MATERIALS', 1750)
  expect(progressed).toMatchObject({
    tenantId: owner.tenantId,
    industryCode: 'lighting',
    startedAtIso: start,
    currentStep: 'CONFIRM_CANDIDATE_FACTS',
    currentStepIndex: 2,
    completedSteps: ['SELECT_INDUSTRY', 'IMPORT_MATERIALS'],
    stepDurationMsByCode: { SELECT_INDUSTRY: 210, IMPORT_MATERIALS: 1750 },
  })
  shared.close()

  now += 60_000
  expect(await open(owner).resume()).toEqual({ ...progressed, lastActiveAtIso: clock().toISOString() })
  expect(await open(editor).resume()).toEqual({ ...personal, lastActiveAtIso: clock().toISOString() })

  const audit = growthOps.auditLedger
  const steps = (tenantId: string) => audit.queryForTenant(tenantId).filter((e) => e.action === 'onboarding.step_advanced')
  const industry = { actorKind: 'USER', targetType: 'onboarding_session', safeMetadata: { completedStep: 'SELECT_INDUSTRY', currentStep: 'IMPORT_MATERIALS' } }
  expect(steps(owner.tenantId)).toMatchObject([
    { ...industry, actorId: owner.userId, targetId: owner.tenantId },
    {
      actorKind: 'USER',
      actorId: editor.userId,
      targetType: 'onboarding_session',
      targetId: owner.tenantId,
      safeMetadata: { completedStep: 'IMPORT_MATERIALS', currentStep: 'CONFIRM_CANDIDATE_FACTS' },
    },
  ])
  expect(steps(editor.tenantId)).toMatchObject([{ ...industry, actorId: editor.userId, targetId: editor.tenantId }])
  expect(audit.verifyChainIntegrity()).toMatchObject({ intact: true, brokenAtSeq: null })
  expect(outbound).not.toHaveBeenCalled()
})
