// B4-06, B5-01, A3-03. Save products through the merchant RPC and read the actual onboarding decision.
// Only the asset metadata is seeded locally; this is not a file upload or an image classification test.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import type { ProductCatalogItem } from '@platform/catalog-facts'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createAdminRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('counts products with real primary photos, not saves, and revises readiness after removal and restoration', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  const network = vi.fn(() => {
    throw new Error('Unexpected external request in the local merchant fixture')
  })
  vi.stubGlobal('fetch', network)
  const confirmedAtIso = '2026-12-13T10:00:00.000Z'
  const runtime = createPlatformBackendRuntime({ now: () => new Date(confirmedAtIso) })
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.74'
  const otp = await runtime.tenancy.requestLoginOtp({ email: 'owner@fixture.example', ip })
  const company = 'Fixture Lighting'
  const { tenant, owner } = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-photo-owner',
    tenantName: company,
    tenantSlug: 'fixture-photos',
    idempotencyKey: 'fixture-photos-registration',
    ip,
  })
  const tenantId = tenant.id
  const session = randomUUID()
  const apiServer = createPlatformApiServer({
    runtime,
    resolveAdminSession: (token) => (token === session ? { tenantId, userId: owner.userId } : null),
  })
  const audit = runtime.growthOps.auditLedger
  mountExtendedDomainProcedures({
    apiServer,
    runtime,
    editor: createVisualEditorEngine({ audit }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps: runtime.growthOps }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [tenantId] }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: runtime.adapters.mail, audit }),
  })
  const client = createAdminRpcClient({
    baseUrl: 'https://admin.platform.local',
    getBearerToken: () => session,
    fetchImpl: (request) => apiServer.handleAdminFetch(request),
  })
  await client.call('onboarding.startOrResume', { industryCode: 'lighting' })
  for (const [attributeKey, text] of Object.entries({ company_name: company, contact_email: 'sales@fixture.example' })) {
    const draft = await client.call<{ id: string }>('facts.createDraft', {
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey,
      value: { t: 'text', text },
      sourceKind: 'MERCHANT_INPUT',
    })
    await client.call('facts.confirm', { factId: draft.id, confirmedAtIso })
  }

  function photo(digit: string) {
    return runtime.catalogFacts.registerAsset({
      tenantId,
      sha256: digit.repeat(64),
      width: 1200,
      height: 900,
      origin: 'MERCHANT',
      hasThirdPartyWatermark: false,
    }).id
  }
  async function save(modelCode: string, primaryAssetId: string | null, productId?: string) {
    const item = await client.call<ProductCatalogItem>('products.upsert', {
      productId,
      modelCode,
      categoryCode: 'high-bay',
      primaryAssetId,
      variants: [{ sku: modelCode + '-cool', attributes: {} }],
    })
    expect(item).toMatchObject({ id: productId ?? expect.any(String), modelCode, primaryAssetId })
    return item.id
  }
  async function check(qualifiedProductCount: 2 | 3) {
    const ready = qualifiedProductCount === 3
    expect(await runtime.orchestration.checkMinimumReadiness(tenantId)).toEqual({
      confirmedCompanyName: company,
      hasConfirmedContact: true,
      qualifiedProductCount,
      ready,
      missingItems: ready ? [] : ['AT_LEAST_3_PRODUCTS_WITH_REAL_PHOTO'],
    })
  }

  const photoA = photo('a')
  const photoC = photo('c')
  const a = await save('Lamp-A', photoA)
  const b = await save('Lamp-B', photo('b'))
  const c = await save('Lamp-C', null)
  expect(new Set([a, b, c]).size).toBe(3)
  await check(2)
  await save('Lamp-A', photoA, a)
  await check(2)
  await save('Lamp-C', photoC, c)
  await check(3)
  await save('Lamp-C', photoC, c)
  await check(3)

  // Remove A, not the last edited product. Another save of C cannot fill A's missing photo.
  await save('Lamp-A', null, a)
  await check(2)
  await save('Lamp-C', photoC, c)
  await check(2)
  await save('Lamp-A', photoA, a)
  await check(3)
  expect(network).not.toHaveBeenCalled()
})
