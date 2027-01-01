// A3-02: two authorized sessions share one in-process admin backend. No SQL persistence or site rollback.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer, type SessionResolverResult } from '../src/index.ts'

const action = 'onboarding.rollbackStep'
const timestamp = '2026-12-13T02:30:00.000Z'
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function fixture() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubGlobal('fetch', () => {
    throw new Error('fixture RPCs are local only')
  })
  const runtime = createPlatformBackendRuntime({ now: () => new Date(timestamp) })
  expect(runtime.adapters.profile).toBe('local')
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const sessions = new Map<string, SessionResolverResult>()
  const server = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })
  async function rpc(key: string | null, name: string, body: Record<string, unknown> = {}) {
    const headers = new Headers({ 'content-type': 'application/json' })
    if (key) headers.set('authorization', 'Bearer ' + key)
    const response = await server.handleAdminFetch(
      new Request('https://admin.fixture.test/api/rpc/' + name, { method: 'POST', headers, body: JSON.stringify(body) }),
    )
    return { status: response.status, json: (await response.json()) as { ok: boolean; data?: unknown; error?: { code: string } } }
  }
  async function ok(key: string, name: string, body: Record<string, unknown> = {}) {
    const response = await rpc(key, name, body)
    expect(response).toMatchObject({ status: 200, json: { ok: true } })
    return response.json.data
  }
  async function merchant(label: string) {
    const userId = 'owner-' + label
    const ip = '192.0.2.27'
    const otp = await runtime.tenancy.requestLoginOtp({ email: label + '@fixture.test', ip })
    const {
      tenant: { id: tenantId },
    } = await runtime.tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId,
      ip,
      tenantName: 'Test ' + label,
      tenantSlug: 'rollback-' + label,
      idempotencyKey: 'register-rollback-' + label,
    })
    const key = label + '-primary'
    const device = label + '-second'
    sessions.set(key, { tenantId, userId })
    sessions.set(device, { tenantId, userId })
    return {
      tenantId,
      userId,
      key,
      device,
      start: () => ok(key, 'onboarding.startOrResume', { industryCode: 'lighting' }),
      resume: () => ok(device, 'onboarding.startOrResume'),
      advance: (completedStep: string, elapsedMs: number) => ok(key, 'onboarding.advanceStep', { completedStep, elapsedMs }),
      rollbacks: () => runtime.growthOps.auditLedger.queryForTenant(tenantId).filter((row) => row.action === 'onboarding.step_rolled_back'),
    }
  }
  return { runtime, server, sessions, rpc, ok, merchant }
}

it('rolls back a completed step once across sessions while retaining facts, durations and the other tenant', async () => {
  const { runtime, merchant, ok } = fixture()
  const a = await merchant('alpha')
  const b = await merchant('beta')
  expect(a.tenantId).not.toBe(b.tenantId)
  await a.start()
  await b.start()
  await a.advance('SELECT_INDUSTRY', 80)
  await a.advance('IMPORT_MATERIALS', 120)
  const draft = await runtime.catalogFacts.createCandidateFact({
    tenantId: a.tenantId,
    actor: { type: 'AI', id: 'intake.extract' },
    sourceKind: 'MERCHANT_INPUT',
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: 'company_name',
    value: { t: 'text', text: 'Synthetic catalog' },
    riskLevel: 'LOW',
    validUntil: null,
  })
  await ok(a.key, 'facts.confirm', { factId: draft.id, confirmedAtIso: timestamp })
  const reader = runtime.catalogFacts.readerForTenant(a.tenantId)
  const before = await reader.getMany([draft.id])
  expect(before.get(draft.id)?.status).toBe('CONFIRMED')
  expect(await a.advance('CONFIRM_CANDIDATE_FACTS', 270)).toMatchObject({ currentStep: 'CHECK_MINIMUM_READINESS' })
  const other = await b.advance('SELECT_INDUSTRY', 300)
  const expected = {
    tenantId: a.tenantId,
    industryCode: 'lighting',
    currentStep: 'IMPORT_MATERIALS',
    currentStepIndex: 1,
    completedSteps: ['SELECT_INDUSTRY'],
    stepDurationMsByCode: { SELECT_INDUSTRY: 80, IMPORT_MATERIALS: 120, CONFIRM_CANDIDATE_FACTS: 270 },
  }
  const targetStep = 'IMPORT_MATERIALS'
  const rolled = await ok(a.key, action, { targetStep })
  expect(rolled).toMatchObject(expected)
  expect(await ok(a.device, action, { targetStep })).toStrictEqual(rolled)
  expect(await a.resume()).toMatchObject(expected)
  expect(await b.resume()).toStrictEqual(other)
  expect(await reader.getMany([draft.id])).toStrictEqual(before)
  expect(a.rollbacks()).toHaveLength(1)
  expect(a.rollbacks()[0]).toMatchObject({
    tenantId: a.tenantId,
    actorKind: 'USER',
    actorId: a.userId,
    targetType: 'onboarding_session',
    safeMetadata: { fromStep: 'CHECK_MINIMUM_READINESS', targetStep },
  })
  expect(b.rollbacks()).toHaveLength(0)
  expect(runtime.growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(await ok(a.device, 'onboarding.advanceStep', { completedStep: 'IMPORT_MATERIALS', elapsedMs: 5 })).toMatchObject({
    currentStep: 'CONFIRM_CANDIDATE_FACTS',
    stepDurationMsByCode: { IMPORT_MATERIALS: 125 },
  })
})

it('does not start an unseen wizard or jump forward or back to an earlier unfinished step', async () => {
  const { merchant, rpc } = fixture()
  const a = await merchant('incomplete')
  const denied = { status: 412, json: { ok: false, error: { code: 'precondition_failed' } } }
  expect.soft(await rpc(a.key, action, { targetStep: 'SELECT_INDUSTRY' })).toMatchObject(denied)
  const first = await a.start()
  expect.soft(await rpc(a.key, action, { targetStep: 'CHECK_MINIMUM_READINESS' })).toMatchObject(denied)
  expect(await a.resume()).toStrictEqual(first)
  // An existing partial completion can have a gap: rollback may only reopen completed work.
  const partial = await a.advance('IMPORT_MATERIALS', 30)
  expect(partial).toMatchObject({ currentStep: 'CONFIRM_CANDIDATE_FACTS', completedSteps: ['IMPORT_MATERIALS'] })
  expect.soft(await rpc(a.key, action, { targetStep: 'SELECT_INDUSTRY' })).toMatchObject(denied)
  expect(await a.resume()).toStrictEqual(partial)
  expect(a.rollbacks()).toHaveLength(0)
})

it('rejects missing, blank and unknown step codes without changing a started session', async () => {
  const { merchant, rpc } = fixture()
  const a = await merchant('invalid')
  const original = await a.start()
  for (const body of [{}, { targetStep: ' ' }, { targetStep: 'UNKNOWN' }]) {
    expect.soft(await rpc(a.key, action, body)).toMatchObject({ status: 400, json: { ok: false, error: { code: 'invalid_input' } } })
  }
  expect(await a.resume()).toStrictEqual(original)
  expect(a.rollbacks()).toHaveLength(0)
})

it('requires a session and the normal admin write permission; a viewer cannot reopen work', async () => {
  const { runtime, server, sessions, merchant, rpc } = fixture()
  const a = await merchant('access')
  const owner = runtime.tenancy.switchTenantContext({ userId: a.userId, targetTenantId: a.tenantId, requestId: 'test-viewer-setup' })
  const email = 'reader@fixture.test'
  const invite = await runtime.tenancy.inviteMember(owner, { email, role: 'VIEWER' })
  const userId = 'reader-fixture'
  await runtime.tenancy.acceptInvite({ inviteId: invite.id, userId, email })
  sessions.set('viewer', { tenantId: a.tenantId, userId })
  await a.start()
  const original = await a.advance('SELECT_INDUSTRY', 80)
  const body = { targetStep: 'SELECT_INDUSTRY' }
  expect(await rpc(null, action, body)).toMatchObject({ status: 401, json: { ok: false, error: { code: 'unauthenticated' } } })
  expect.soft(await rpc('viewer', action, body)).toMatchObject({ status: 403, json: { ok: false, error: { code: 'forbidden' } } })
  expect.soft(server.listAdminProcedures()).toContainEqual(expect.objectContaining({ name: action, permission: 'fact.manage', mode: 'write' }))
  expect(await a.resume()).toStrictEqual(original)
  expect(a.rollbacks()).toHaveLength(0)
})
