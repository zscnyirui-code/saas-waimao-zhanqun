// F2-01/04、B2-03：同一商户逐次确认公司和商品更正，周计划只传平台、支柱与日期，不传任何事实。
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import type { LedgerFactEntry, ProductCatalogItem } from '@platform/catalog-facts'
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
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('两平台每次排期各绑定一次公司和商品的已确认事实，分别确认后只替换对应来源', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const network = vi.fn(() => {
    throw new Error('本地 RPC 验收不得联网')
  })
  vi.stubGlobal('fetch', network)
  const now = () => new Date('2026-12-13T10:00:00.000Z')
  const runtime = createPlatformBackendRuntime({ now })
  const model = vi.spyOn(runtime.modelGateway, 'invoke')
  const ip = '192.0.2.42'
  const login = await runtime.tenancy.requestLoginOtp({ email: 'owner@f2.example.invalid', ip })
  if (!login.codeForLocalDevOnly) throw new Error('需要本地身份适配器')
  const { tenant, owner } = await runtime.tenancy.registerWithOtp({
    challengeId: login.challengeId,
    code: login.codeForLocalDevOnly,
    ip,
    userId: randomUUID(),
    tenantName: 'Fixture Lighting',
    tenantSlug: 'f2-plan-fixture',
    idempotencyKey: 'f2-plan-fixture-signup',
  })
  const session = { userId: owner.userId, tenantId: tenant.id }
  const sessionId = randomUUID()
  const apiServer = createPlatformApiServer({
    runtime,
    resolveAdminSession: (id) => (id === sessionId ? session : null),
  })
  const audit = runtime.growthOps.auditLedger
  mountExtendedDomainProcedures({
    runtime,
    apiServer,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps: runtime.growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [tenant.id], now }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: runtime.adapters.mail, audit, now }),
  })
  const client = createAdminRpcClient({
    baseUrl: 'https://admin.example.invalid',
    getBearerToken: () => sessionId,
    fetchImpl: (request) => apiServer.handleAdminFetch(request),
  })
  const product = await client.call<ProductCatalogItem>('products.upsert', {
    modelCode: 'ALTO-F2',
    categoryCode: 'commercial_lighting',
    variants: [{ sku: 'ALTO-F2-W', attributes: { finish: { t: 'text', text: 'white' } } }],
  })
  expect(product.tenantId).toBe(tenant.id)
  const company = { subjectType: 'COMPANY', subjectId: null, attributeKey: 'company_name' } as const
  const lamp = { subjectType: 'PRODUCT', subjectId: product.id, attributeKey: 'wattage' } as const
  async function draft(subject: typeof company | typeof lamp, value: FactRecord['value']) {
    const fact = await client.call<LedgerFactEntry>('facts.createDraft', { ...subject, value, sourceKind: 'MERCHANT_INPUT' })
    expect(fact).toMatchObject({ ...subject, value, tenantId: tenant.id, status: 'DRAFT' })
    return fact
  }
  async function confirm(fact: LedgerFactEntry, previous?: LedgerFactEntry) {
    const result = await client.call<{ confirmed: LedgerFactEntry; supersededFactId: string | null }>('facts.confirm', {
      factId: fact.id,
      confirmedAtIso: now().toISOString(),
    })
    expect(result.confirmed).toMatchObject({ id: fact.id, confirmedByUserId: owner.userId, status: 'CONFIRMED' })
    expect(result.supersededFactId).toBe(previous?.id ?? null)
  }

  const pack = runtime.industryRegistry.get('lighting')
  if (!pack) throw new Error('缺少灯饰行业包')
  const pillars = pack.contentPillars.filter(({ code }) => code === 'factory_strength' || code === 'product_highlights')
  expect(pillars).toHaveLength(2)
  const platforms = ['linkedin', 'facebook'] as const
  const slotIds = new Set<string>()
  async function plan(weekStartIso: string, companyFact: LedgerFactEntry, productFact: LedgerFactEntry) {
    // 先从正式读取过程核对两条事实，再对所有槽位核对来源；不把事实快照作为排期参数。
    for (const { id, subjectType, subjectId, value, attributeKey } of [companyFact, productFact]) {
      const current = await client.call<readonly FactRecord[]>('facts.list', { subjectType, subjectId })
      expect(current).toEqual([expect.objectContaining({ id, subjectType, subjectId, value, attributeKey, status: 'CONFIRMED' })])
    }
    const slots = await client.call<readonly PlannedSocialSlot[]>('social.generatePlan', { weekStartIso, platforms, pillars })
    expect(slots).toHaveLength(4)
    for (const platform of platforms) {
      const rows = slots.filter((s) => s.platform === platform)
      expect(rows.map((s) => s.sourceFactId).sort()).toEqual([companyFact.id, productFact.id].sort())
      expect(rows.map((s) => s.pillarCode).sort()).toEqual(['factory_strength', 'product_highlights'])
    }
    const start = Date.parse(weekStartIso)
    for (const slot of slots) {
      expect(slot).toMatchObject({ tenantId: tenant.id, status: 'PLANNED' })
      expect(Date.parse(slot.scheduledAtIso)).toBeGreaterThanOrEqual(start)
      expect(Date.parse(slot.scheduledAtIso)).toBeLessThan(start + 7 * 86_400_000)
      slotIds.add(slot.slotId)
    }
  }
  const originalCompany = await draft(company, { t: 'text', text: 'Fixture Lighting' })
  const originalProduct = await draft(lamp, { t: 'number', n: 100, unit: 'W' })
  await confirm(originalCompany)
  await confirm(originalProduct)
  await plan('2026-12-14T00:00:00.000Z', originalCompany, originalProduct)

  const newCompany = await draft(company, { t: 'text', text: 'Fixture Lighting Works' })
  const newProduct = await draft(lamp, { t: 'number', n: 120, unit: 'W' })
  await plan('2026-12-21T00:00:00.000Z', originalCompany, originalProduct)
  await confirm(newProduct, originalProduct)
  await plan('2026-12-28T00:00:00.000Z', originalCompany, newProduct)
  await confirm(newCompany, originalCompany)
  await plan('2027-01-04T00:00:00.000Z', newCompany, newProduct)
  expect(slotIds.size).toBe(16)
  expect(network).not.toHaveBeenCalled()
  expect(model).not.toHaveBeenCalled()
})
