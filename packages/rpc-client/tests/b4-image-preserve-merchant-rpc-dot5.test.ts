// B4-02/03/06 → A3-03: compare the serialized edit with the returned draft and actual onboarding decision.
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

it('商户仅改型号或 SKU 时沿用当前实拍，区分未传、清除和替换主图', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  const network = vi.fn(() => {
    throw new Error('Unexpected external request in the local merchant fixture')
  })
  vi.stubGlobal('fetch', network)
  const confirmedAtIso = '2026-12-13T10:00:00.000Z'
  const runtime = createPlatformBackendRuntime({ now: () => new Date(confirmedAtIso) })
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.87'
  const otp = await runtime.tenancy.requestLoginOtp({ email: 'owner@fixture.example', ip })
  const company = 'Fixture Lighting'
  const { tenant, owner } = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-product-edit-owner',
    tenantName: company,
    tenantSlug: 'fixture-product-edits',
    idempotencyKey: 'fixture-product-edits-registration',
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
  const requests: unknown[] = []
  const client = createAdminRpcClient({
    baseUrl: 'https://admin.platform.local',
    getBearerToken: () => session,
    fetchImpl: async (request) => {
      if (new URL(request.url).pathname === '/api/rpc/products.upsert') requests.push(await request.clone().json())
      return apiServer.handleAdminFetch(request)
    },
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

  const fields = (modelCode: string, sku: string) => ({ modelCode, categoryCode: 'desk-lamp', variants: [{ sku, attributes: {} }] })
  const save = (input: Record<string, unknown>) => client.call<ProductCatalogItem>('products.upsert', input)
  async function check(count: 2 | 3) {
    expect(await runtime.orchestration.checkMinimumReadiness(tenantId)).toEqual({
      confirmedCompanyName: company,
      hasConfirmedContact: true,
      qualifiedProductCount: count,
      ready: count === 3,
      missingItems: count === 3 ? [] : ['AT_LEAST_3_PRODUCTS_WITH_REAL_PHOTO'],
    })
  }

  const original = photo('b')
  const replacement = photo('d')
  expect(replacement).not.toBe(original)
  const first = await save({ ...fields('Desk A', 'A1'), primaryAssetId: photo('a') })
  const middle = await save({ ...fields('Desk B', 'B1'), primaryAssetId: original })
  const last = await save({ ...fields('Desk C', 'C1'), primaryAssetId: photo('c') })
  expect(new Set([first.id, middle.id, last.id]).size).toBe(3)
  expect(middle.primaryAssetId).toBe(original)
  await check(3)

  // Check each new request, not just its response. Omission is a different edit from explicit null.
  async function edit(item: ProductCatalogItem, model: string, sku: string, change: { primaryAssetId?: string | null }, expected: string | null) {
    const details = fields(model, sku)
    const index = requests.length
    const updated = await save({ productId: item.id, ...details, ...change })
    expect(requests).toHaveLength(index + 1)
    expect(requests[index]).toStrictEqual({ productId: item.id, ...fields(model, sku), ...change })
    expect(updated).toStrictEqual({ ...item, ...details, primaryAssetId: expected })
  }

  await edit(middle, 'Reading B', 'B1', {}, original)
  await check(3)
  await edit(middle, 'Reading B', 'B1', { primaryAssetId: null }, null)
  await check(2)
  await edit(middle, 'Reading B', 'B1', { primaryAssetId: replacement }, replacement)
  await check(3)

  // A later SKU edit must retain the current photo, not restore the one from initial creation.
  await edit(middle, 'Reading B', 'B2', {}, replacement)
  await edit(first, 'Desk A', 'A1', {}, first.primaryAssetId)
  await edit(last, 'Desk C', 'C1', {}, last.primaryAssetId)
  await check(3)
  expect(network).not.toHaveBeenCalled()
})
