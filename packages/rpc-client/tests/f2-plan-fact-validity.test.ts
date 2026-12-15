// F2-01/04: resolve the merchant's own ledger in the normal in-process plan RPC.
// No caller-supplied fact snapshots, connected accounts, scheduler runs or delivery.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import type { LedgerFactEntry, ProductCatalogItem } from '@platform/catalog-facts'
import { AppError, type FactRecord, isFactUsable } from '@platform/core'
import { createVisualEditorEngine } from '@platform/editor-engine'
import type { PlannedSocialSlot } from '@platform/growth-ops'
import { createSocialAndAnalyticsState } from '@platform/growth-ops/social-and-analytics'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createAdminRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

const expiry = '2032-03-01'
const midnight = Date.parse(expiry + 'T00:00:00.000Z')
const platforms = ['linkedin', 'facebook'] as const
const nextWeek = '2032-03-08T00:00:00.000Z'
const unavailable = { code: 'precondition_failed', httpStatus: 412 }
const usable = (fact: FactRecord, iso: string) => isFactUsable({ status: fact.status, valid_until: fact.validUntil }, iso.slice(0, 10))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function fixture() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const offline = new Error('Offline weekly plan fixture')
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(offline)
  let instant = Date.parse('2032-02-28T10:00:00.000Z')
  const now = () => new Date(instant)
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, adapters, growthOps } = runtime
  expect(adapters.profile === 'local' && adapters.mail.sandbox && adapters.social.sandbox).toBe(true)
  const mail = vi.spyOn(adapters.mail, 'sendMail').mockRejectedValue(offline)
  const model = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(offline)
  const ip = '192.0.2.61'
  const auth = await tenancy.requestLoginOtp({ ip, email: 'owner@fixture.example' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: auth.challengeId,
    code: auth.codeForLocalDevOnly ?? '',
    userId: randomUUID(),
    tenantName: 'Sample Studio',
    tenantSlug: 'sample-studio-facts',
    idempotencyKey: 'sample-studio-registration',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: randomUUID() })
  const email = 'observer@fixture.example'
  const invite = await tenancy.inviteMember(ctx, { email, role: 'VIEWER' })
  const viewerId = randomUUID()
  await tenancy.acceptInvite({ inviteId: invite.id, userId: viewerId, email })
  const sessions = new Map([
    ['planner', { tenantId, userId }],
    ['observer', { tenantId, userId: viewerId }],
  ])
  const apiServer = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })
  const audit = growthOps.auditLedger
  mountExtendedDomainProcedures({
    runtime,
    apiServer,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [tenantId], now }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })
  const client = (role: string) =>
    createAdminRpcClient({
      baseUrl: 'https://admin.example.invalid',
      getBearerToken: () => role,
      fetchImpl: (req) => apiServer.handleAdminFetch(req),
    })
  const rpc = client('planner')
  const product = await rpc.call<ProductCatalogItem>('products.upsert', {
    modelCode: 'Studio-Lamp',
    categoryCode: 'commercial_lighting',
    variants: [{ sku: 'STUDIO-WHITE', attributes: { finish: { t: 'text', text: 'white' } } }],
  })
  const company = { subjectType: 'COMPANY', subjectId: null } as const
  const lamp = { subjectType: 'PRODUCT', subjectId: product.id } as const
  type Subject = typeof company | typeof lamp
  async function fact(subject: Subject, attributeKey: string, text: string, validUntil: string | null, confirm = true) {
    const draft = await rpc.call<LedgerFactEntry>('facts.createDraft', {
      ...subject,
      attributeKey,
      value: { t: 'text', text },
      sourceKind: 'MERCHANT_INPUT',
      validUntil,
    })
    expect(draft).toMatchObject({ ...subject, tenantId, status: 'DRAFT', validUntil })
    if (!confirm) return draft
    const { confirmed } = await rpc.call<{ confirmed: LedgerFactEntry }>('facts.confirm', { factId: draft.id, confirmedAtIso: now().toISOString() })
    expect(confirmed).toMatchObject({ id: draft.id, status: 'CONFIRMED', confirmedByUserId: userId, validUntil })
    return confirmed
  }
  const pillars = runtime.industryRegistry.get('lighting')?.contentPillars.filter((p) => p.code === 'product_highlights')
  expect(pillars).toHaveLength(1)
  async function plan(weekStartIso = nextWeek, role = 'planner') {
    try {
      return await client(role).call<readonly PlannedSocialSlot[]>('social.generatePlan', { weekStartIso, platforms, pillars })
    } finally {
      for (const effect of [network, model, mail]) expect(effect).not.toHaveBeenCalled()
    }
  }
  return {
    company,
    lamp,
    tenantId,
    fact,
    plan,
    read: (subject: Subject) => rpc.call<readonly FactRecord[]>('facts.list', subject),
    at(offsetMs: number) {
      instant = midnight + offsetMs
      return now().toISOString()
    },
  }
}

it('uses the generation day at T−1ms even when both scheduled days are on or beyond the expiry day', async () => {
  const { fact, lamp, at, plan, tenantId } = await fixture()
  const source = await fact(lamp, 'finish', 'Pearl', expiry)
  const iso = at(-1)
  expect(iso).toBe('2032-02-29T23:59:59.999Z')
  expect(usable(source, iso)).toBe(true)
  const slots = await plan('2032-03-01T00:00:00.000Z')
  const common = { tenantId, sourceFactId: source.id, status: 'PLANNED', pillarCode: 'product_highlights' }
  expect(slots).toMatchObject([
    { ...common, platform: 'linkedin', scheduledAtIso: '2032-03-01T09:00:00.000Z' },
    { ...common, platform: 'facebook', scheduledAtIso: '2032-03-02T10:00:00.000Z' },
  ])
  expect(new Set(slots.map((s) => s.slotId)).size).toBe(2)
})

it('keeps role checks, draft exclusion and explicit confirmation of replacement facts', async () => {
  const { fact, company, plan, at } = await fixture()
  await fact(company, 'tagline', 'Candidate', null, false)
  await expect(plan()).rejects.toMatchObject(unavailable)
  const first = await fact(company, 'company_name', 'Studio', null)
  await expect(plan(nextWeek, 'observer')).rejects.toMatchObject({ code: 'forbidden', httpStatus: 403 })
  const original = await plan()
  const revised = await fact(company, 'company_name', 'Studio Lamps', null)
  at(0)
  expect((await plan()).map((s) => s.sourceFactId)).toStrictEqual([revised.id, revised.id])
  expect(original.map((s) => s.sourceFactId)).toStrictEqual([first.id, first.id])
})

it.each([0, 1, 86_400_000])('rejects a still-confirmed but unusable product fact at UTC midnight + %i ms', async (offset) => {
  const { fact, lamp, at, read, plan } = await fixture()
  const source = await fact(lamp, 'finish', 'Amber', expiry)
  expect(usable(source, at(offset))).toBe(false)
  const before = await read(lamp)
  expect(before).toMatchObject([{ id: source.id, status: 'CONFIRMED', validUntil: expiry }])
  await expect(plan()).rejects.toMatchObject(unavailable)
  expect(await read(lamp)).toStrictEqual(before)
})

it('filters before deriving counts and rotating the ordered company/product sources across platforms', async () => {
  const { fact, company, lamp, plan, at } = await fixture()
  await fact(company, 'tagline', 'Last season', '2032-02-29')
  const brand = await fact(company, 'company_name', 'Studio', null)
  await fact(lamp, 'finish', 'Amber', expiry)
  const model = await fact(lamp, 'series', 'Orbit', '2032-03-02')
  const iso = at(0)
  expect([usable(brand, iso), usable(model, iso)]).toStrictEqual([true, true])
  const rows = await plan()
  expect(rows.map((s) => [s.platform, s.sourceFactId])).toStrictEqual([
    ['linkedin', brand.id],
    ['linkedin', model.id],
    ['facebook', model.id],
    ['facebook', brand.id],
  ])
  expect(rows.every((s) => s.status === 'PLANNED' && s.pillarCode === 'product_highlights')).toBe(true)
})

// There is no slot reader. Count the remaining in-memory slots once at fixture disposal;
// never connect an account, freeze a tenant or run the scheduler to observe a rejected call.
it.each([false, true])('does not append or remove slots on repeated refusal (pre-existing plan: %s)', (hasPlan) => {
  let clock = midnight - 1
  const state = createSocialAndAnalyticsState(() => new Date(clock))
  const source: FactRecord = {
    id: randomUUID(),
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: 'company_name',
    value: { t: 'text', text: 'Sample studio' },
    status: 'CONFIRMED',
    validUntil: expiry,
    riskLevel: 'LOW',
  }
  const tenantId = randomUUID()
  const request = {
    tenantId,
    platforms,
    weekStartIso: nextWeek,
    confirmedFacts: [source],
    pillars: [{ code: 'factory_strength', labels: { en: 'Factory', 'zh-CN': '工厂' } }],
  }
  const existing = hasPlan ? state.generateWeeklyContentPlan(request) : []
  expect(existing).toHaveLength(hasPlan ? 2 : 0)
  const original = structuredClone(existing)
  const results = []
  for (clock of [midnight, midnight + 1]) {
    try {
      state.generateWeeklyContentPlan(request)
      results.push('accepted')
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      results.push(error.code)
    }
  }
  expect(existing).toStrictEqual(original)
  expect({ results, count: state.cancelAllPlannedSlotsForTenant(tenantId) }).toStrictEqual({
    results: ['precondition_failed', 'precondition_failed'],
    count: existing.length,
  })
})
