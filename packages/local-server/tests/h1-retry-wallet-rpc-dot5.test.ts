// H1-16/18, A5-02/03/08/12. The caller is the local runtime, not a model RPC.
// Only the owner balance is read over the in-process admin HTTP entry.
import { randomUUID } from 'node:crypto'
import { fromMajor, type ModelRequest } from '@platform/core'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('未充值不扣费，结构化文案三次失败合计一笔，后续成功另计一笔，余额与审计一致', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Only in-process requests are expected')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T09:00:00Z') })
  const { tenancy, adapters, modelGateway, wallet, growthOps } = cluster.runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.payment.sandbox).toBe(true)
  const checkout = vi.spyOn(adapters.payment, 'createHostedCheckout')
  const remoteChat = vi.spyOn(adapters.modelGateway, 'completeChat')

  const ip = '192.0.2.14'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@fixture-lighting.example', ip })
  if (!otp.codeForLocalDevOnly) throw new Error('Expected a local registration challenge')
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    ip,
    userId: randomUUID(),
    tenantName: 'Fixture Lighting',
    tenantSlug: 'h1-studio-preview',
    idempotencyKey: randomUUID(),
  })
  const tenantId = tenant.id
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { userId: owner.userId, tenantId, locale: 'en' })
  const audit = () => growthOps.auditLedger.queryForTenant(tenantId).filter((event) => event.action === 'model.gateway_invoked')
  const charges = () => wallet.listEntries(tenantId).filter((row) => row.kind === 'USAGE_CHARGE')
  async function checkBalance(micros: number) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/wallet.getSnapshot', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      ok: true,
      data: {
        exists: micros > 0,
        currency: micros > 0 ? 'USD' : null,
        totalBalanceMicros: micros,
        activeHoldMicros: 0,
        availableMicros: micros,
      },
    })
  }

  const copy = (title: Record<string, unknown>): ModelRequest => ({
    taskKey: 'site.copy',
    dataLevel: 'PUBLIC',
    modality: 'TEXT',
    initiator: { kind: 'MEMBER', country: 'SG' },
    variables: { tenantId, productSummary: 'Fixture lighting for small studios' },
    outputSchema: { type: 'object', required: ['title'], properties: { title } },
    idempotencyKey: randomUUID(),
  })
  // The built-in deterministic transport returns "ok" for free text, which
  // cannot satisfy the merchant's minimum title length. No transport stub.
  const headline = { type: 'string', minLength: 8 }
  await expect(modelGateway.invoke(copy(headline))).rejects.toMatchObject({ code: 'insufficient_balance' })
  expect(wallet.listEntries(tenantId)).toEqual([])
  expect(audit()).toEqual([])
  await checkBalance(0)

  // A synthetic opening balance in the in-memory ledger, not a checkout.
  await wallet.topup({ tenantId, amount: fromMajor('10.00', 'USD'), channel: 'STRIPE', idempotencyKey: randomUUID() })
  await checkBalance(10_000_000)
  const failed = copy(headline)
  await expect(modelGateway.invoke(failed)).rejects.toMatchObject({ code: 'validation_failed' })
  await checkBalance(9_987_715)
  // Per local attempt in USD micros: 800×1.5 + 320×6 + 100×0.3 = 3,150
  // before the default 30% markup; three attempts must bill 12,285 once.
  const endpoint = { endpointKey: 'qwen_intl_sg', provider: 'qwen_intl' }
  const [failure] = audit()
  if (!failure?.targetId) throw new Error('Missing rejected call receipt')
  const failedAudit = {
    tenantId,
    actorKind: 'AI',
    actorId: 'site.copy',
    targetType: 'model_call',
    targetId: failure.targetId,
    safeMetadata: { ...endpoint, status: 'FAILED', rawCostMicrosUsd: 9_450, chargedMicrosUsd: 12_285 },
  }
  const failedDebit = {
    tenantId,
    taskKey: 'site.copy',
    idempotencyKey: failed.idempotencyKey,
    currency: 'USD',
    deltaMicros: -12_285,
    amountUsdMicros: 12_285,
    balanceAfterMicros: 9_987_715,
    meta: { ...endpoint, callId: failure.targetId, attempts: 3, usedFallback: false },
  }
  expect(audit()).toMatchObject([failedAudit])
  expect(charges()).toMatchObject([failedDebit])

  // A separate job selects one of two prewritten titles. It must not rebill
  // the first job's failed attempts or overwrite the failed call's receipt.
  const next = copy({ type: 'string', enum: ['Studio lighting', 'Office lighting'] })
  const result = await modelGateway.invoke(next)
  expect(result).toMatchObject({
    output: { title: 'Studio lighting' },
    endpointKey: endpoint.endpointKey,
    usedFallback: false,
    usage: { inputTokens: 800, outputTokens: 320, cachedTokens: 100 },
    costMicrosUsd: 4_095,
    callId: expect.any(String),
  })
  expect(result.callId).not.toBe(failure.targetId)
  expect(audit()).toMatchObject([
    failedAudit,
    {
      tenantId,
      actorKind: 'AI',
      actorId: 'site.copy',
      targetType: 'model_call',
      targetId: result.callId,
      safeMetadata: { ...endpoint, status: 'SUCCEEDED', rawCostMicrosUsd: 3_150, chargedMicrosUsd: 4_095 },
    },
  ])
  expect(charges()).toMatchObject([
    failedDebit,
    {
      tenantId,
      taskKey: 'site.copy',
      idempotencyKey: next.idempotencyKey,
      currency: 'USD',
      deltaMicros: -4_095,
      amountUsdMicros: 4_095,
      balanceAfterMicros: 9_983_620,
      meta: { ...endpoint, callId: result.callId, attempts: 1, usedFallback: false },
    },
  ])
  await checkBalance(9_983_620)
  expect(wallet.listEntries(tenantId).map((entry) => entry.kind)).toEqual(['TOPUP_GATEWAY', 'USAGE_CHARGE', 'USAGE_CHARGE'])
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  for (const external of [network, checkout, remoteChat]) expect(external).not.toHaveBeenCalled()
})
