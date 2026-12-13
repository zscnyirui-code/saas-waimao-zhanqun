// A3-02 / A3-03 / B2-10: local admin RPCs and the readiness service share one in-memory backend.
// A new session here is a different request identity, not a server restart or a SQL persistence test.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer, type SessionResolverResult } from '../src/index.ts'

afterEach(() => {
  vi.unstubAllEnvs()
})

function harness() {
  vi.stubEnv('APP_PROFILE', 'local')
  let now = '2026-12-12T23:59:59.999Z'
  const runtime = createPlatformBackendRuntime({ now: () => new Date(now) })
  const sessions = new Map<string, SessionResolverResult>()
  const server = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })

  async function rpc(key: string, name: string, body: Record<string, unknown> = {}) {
    const response = await server.handleAdminFetch(
      new Request(`https://admin.example.test/api/rpc/${name}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    expect(response.status).toBe(200)
    const result = (await response.json()) as { ok: boolean; data: unknown }
    expect(result.ok).toBe(true)
    return result.data
  }

  async function merchant(name: string, validUntil: string | null) {
    const userId = `owner-${name}`
    const ip = '203.0.113.12'
    const otp = await runtime.tenancy.requestLoginOtp({ email: `${name}@example.test`, ip })
    const { tenant } = await runtime.tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId,
      ip,
      tenantName: `Synthetic ${name}`,
      tenantSlug: `fixture-${name}`,
      idempotencyKey: `register-${name}`,
    })
    const tenantId = tenant.id
    let key = `first-${name}`
    sessions.set(key, { tenantId, userId })
    const advance = (completedStep: string, elapsedMs: number) => rpc(key, 'onboarding.advanceStep', { completedStep, elapsedMs })
    const readiness = () => runtime.orchestration.checkMinimumReadiness(tenantId)
    const candidate = (attributeKey: string, text: string, expiry: string | null = null) =>
      runtime.catalogFacts.createCandidateFact({
        tenantId,
        actor: { type: 'AI', id: 'intake.extract' },
        sourceKind: 'MERCHANT_INPUT',
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey,
        value: { t: 'text', text },
        riskLevel: 'LOW',
        validUntil: expiry,
      })
    const confirm = (factId: string) => rpc(key, 'facts.confirm', { factId, confirmedAtIso: now })

    expect(await rpc(key, 'onboarding.startOrResume', { industryCode: 'lighting' })).toMatchObject({ tenantId, currentStep: 'SELECT_INDUSTRY' })
    await confirm((await candidate('company_name', name)).id)
    for (const n of [1, 2, 3]) {
      const asset = runtime.catalogFacts.registerAsset({
        tenantId,
        sha256: String(n).repeat(64),
        width: 1200,
        height: 900,
        origin: 'MERCHANT',
        hasThirdPartyWatermark: false,
      })
      runtime.catalogFacts.upsertProduct({
        tenantId,
        modelCode: `lamp-${n}`,
        categoryCode: 'high-bay',
        primaryAssetId: asset.id,
        variants: [{ sku: `led-${n}`, attributes: { wattage: { t: 'number', n: 100, unit: 'W' } } }],
      })
    }
    const email = await candidate('contact_email', `sales@${name}.example.test`, validUntil)
    const materials = { confirmedCompanyName: name, qualifiedProductCount: 3 }
    const missing = { ...materials, ready: false, hasConfirmedContact: false, missingItems: ['CONTACT_INFO'] }
    const complete = { ...materials, ready: true, hasConfirmedContact: true, missingItems: [] }
    expect(await readiness()).toEqual(missing)
    await confirm(email.id)
    expect(await readiness()).toEqual(complete)

    function resume() {
      sessions.delete(key)
      key = `resumed-${name}`
      sessions.set(key, { tenantId, userId })
      return rpc(key, 'onboarding.startOrResume')
    }
    return { tenantId, advance, resume, readiness, missing, complete, candidate, confirm }
  }
  return {
    merchant,
    midnight: () => {
      now = '2026-12-13T00:00:00.000Z'
    },
  }
}

it('at UTC expiry, resuming preserves each merchant’s progress but requires a newly confirmed contact only for the affected tenant', async () => {
  const { merchant, midnight } = harness()
  const a = await merchant('alpha', '2026-12-13')
  const b = await merchant('bravo', null)
  expect(a.tenantId).not.toBe(b.tenantId)
  await a.advance('SELECT_INDUSTRY', 120)
  await b.advance('SELECT_INDUSTRY', 250)
  await b.advance('IMPORT_MATERIALS', 510)

  midnight()
  expect(await a.resume()).toMatchObject({
    tenantId: a.tenantId,
    currentStep: 'IMPORT_MATERIALS',
    completedSteps: ['SELECT_INDUSTRY'],
    stepDurationMsByCode: { SELECT_INDUSTRY: 120 },
  })
  expect(await b.resume()).toMatchObject({
    tenantId: b.tenantId,
    currentStep: 'CONFIRM_CANDIDATE_FACTS',
    completedSteps: ['SELECT_INDUSTRY', 'IMPORT_MATERIALS'],
    stepDurationMsByCode: { SELECT_INDUSTRY: 250, IMPORT_MATERIALS: 510 },
  })
  expect(await a.readiness()).toEqual(a.missing)
  expect(await b.readiness()).toEqual(b.complete)

  const replacement = await a.candidate('contact_phone', 'Office extension 300')
  expect(await a.readiness()).toEqual(a.missing)
  await a.confirm(replacement.id)
  expect(await a.readiness()).toEqual(a.complete)
  expect(await b.readiness()).toEqual(b.complete)
})
