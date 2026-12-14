// B4-PRODUCT-VARIANTS-ARRAY-SHAPE-RPC: products.upsert rejects non-array variants explicitly instead of coercing to [].
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import type { ProductCatalogItem } from '@platform/catalog-facts'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAdminRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function createFixture() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2026-12-14T02:00:00.000Z') })
  const ip = '192.0.2.91'
  const otp = await runtime.tenancy.requestLoginOtp({ email: 'owner@variants-shape.example', ip })
  const { tenant, owner } = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-variants-shape-owner',
    tenantName: 'Fixture Variants Co',
    tenantSlug: 'fixture-variants-shape',
    idempotencyKey: 'fixture-variants-shape-registration',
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
  return { runtime, tenantId, client }
}

describe('B4-PRODUCT-VARIANTS-ARRAY-SHAPE-RPC: products.upsert variants outer shape validation', () => {
  it('rejects non-array variants (object, string, number, boolean, null) with invalid_input without calling upsertProduct', async () => {
    const { runtime, client } = await createFixture()
    const created = await client.call<ProductCatalogItem>('products.upsert', {
      modelCode: 'M-100',
      categoryCode: 'valves',
      variants: [{ sku: 'M-100-DN25', attributes: { size: { t: 'text', text: 'DN25' } } }],
    })
    expect(created.variants).toEqual([{ sku: 'M-100-DN25', attributes: { size: { t: 'text', text: 'DN25' } } }])

    const upsertSpy = vi.spyOn(runtime.catalogFacts, 'upsertProduct')
    const malformedValues: readonly unknown[] = [null, { sku: 'BAD-OBJ' }, 'M-100-STR', 42, true]

    for (const badVariants of malformedValues) {
      await expect(
        client.call('products.upsert', {
          productId: created.id,
          modelCode: 'M-100',
          categoryCode: 'valves',
          variants: badVariants,
        }),
      ).rejects.toMatchObject({ code: 'invalid_input', httpStatus: 400 })
    }

    expect(upsertSpy).not.toHaveBeenCalled()
  })

  it('allows omitted variants (defaults to []) and valid variants arrays', async () => {
    const { client } = await createFixture()

    const omitted = await client.call<ProductCatalogItem>('products.upsert', {
      modelCode: 'M-200',
      categoryCode: 'valves',
    })
    expect(omitted.variants).toEqual([])

    const emptyArr = await client.call<ProductCatalogItem>('products.upsert', {
      productId: omitted.id,
      modelCode: 'M-200',
      categoryCode: 'valves',
      variants: [],
    })
    expect(emptyArr.variants).toEqual([])

    const populated = await client.call<ProductCatalogItem>('products.upsert', {
      productId: omitted.id,
      modelCode: 'M-200',
      categoryCode: 'valves',
      variants: [{ sku: 'M-200-DN50', attributes: { size: { t: 'text', text: 'DN50' } } }],
    })
    expect(populated.variants).toEqual([{ sku: 'M-200-DN50', attributes: { size: { t: 'text', text: 'DN50' } } }])
  })
})
