// F2-02/04. Serial SDK retries after a completed call, on one in-memory API server only.
import { createPlatformApiServer } from '@platform/api-server'
import type { LedgerFactEntry } from '@platform/catalog-facts'
import { createVisualEditorEngine } from '@platform/editor-engine'
import type { PlannedSocialSlot } from '@platform/growth-ops'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createAdminRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

const week = '2026-12-14T00:00:00Z'
const key = 'sample-week-plan'
const ids = (slots: readonly PlannedSocialSlot[]) => slots.map((slot) => slot.slotId)

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function fixture() {
  vi.stubEnv('APP_PROFILE', 'local')
  const offline = new Error('Local planning only')
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(offline)
  const now = () => new Date('2026-12-13T09:00:00Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { growthOps, tenancy, adapters } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const model = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(offline)
  const connect = vi.spyOn(growthOps, 'connectSocialAccount').mockImplementation(() => {
    throw offline
  })
  // Observe the real generator, not just the HTTP receipt: each successful return lists the slots appended by that invocation.
  const generate = vi.spyOn(growthOps, 'generateWeeklyContentPlan')
  const generatedIds = () => generate.mock.results.flatMap((result) => (result.type === 'return' ? ids(result.value) : []))
  const access = vi.spyOn(tenancy, 'assertAccess')
  const sessions = new Map<string, { tenantId: string; userId: string }>()
  const apiServer = createPlatformApiServer({ runtime, resolveAdminSession: (token) => sessions.get(token) ?? null })
  const audit = growthOps.auditLedger
  mountExtendedDomainProcedures({
    runtime,
    apiServer,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => Array.from(sessions.values(), (s) => s.tenantId), now }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })
  const pillars = runtime.industryRegistry.get('lighting')?.contentPillars.filter((p) => p.code === 'factory_strength' || p.code === 'product_highlights')
  expect(pillars).toHaveLength(2)

  async function merchant(label: string, confirmed = true) {
    const ip = '192.0.2.34'
    const login = await tenancy.requestLoginOtp({ email: label + '@planning.example', ip })
    const userId = 'owner-' + label
    const {
      tenant: { id: tenantId },
    } = await tenancy.registerWithOtp({
      challengeId: login.challengeId,
      code: login.codeForLocalDevOnly ?? '',
      ip,
      userId,
      tenantName: 'Fixture ' + label,
      tenantSlug: 'plan-' + label,
      idempotencyKey: 'register-' + label,
    })
    sessions.set(label, { tenantId, userId })
    const client = createAdminRpcClient({
      baseUrl: 'https://planning.example.invalid',
      getBearerToken: () => label,
      fetchImpl: (req) => apiServer.handleAdminFetch(req),
    })
    const fact = await client.call<LedgerFactEntry>('facts.createDraft', {
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'company_name',
      value: { t: 'text', text: 'Fixture ' + label },
      sourceKind: 'MERCHANT_INPUT',
    })
    expect(fact.status).toBe('DRAFT')
    async function confirm() {
      const result = await client.call<{ confirmed: LedgerFactEntry }>('facts.confirm', { factId: fact.id, confirmedAtIso: now().toISOString() })
      expect(result.confirmed).toMatchObject({ id: fact.id, status: 'CONFIRMED', tenantId, confirmedByUserId: userId })
    }
    if (confirmed) await confirm()

    async function plan(idempotencyKey?: string, weekStartIso = week) {
      const checks = access.mock.calls.length
      try {
        const slots = await client.call<readonly PlannedSocialSlot[]>(
          'social.generatePlan',
          { weekStartIso, platforms: ['linkedin'], pillars },
          { idempotencyKey },
        )
        expect(slots).toHaveLength(2)
        for (const slot of slots) expect(slot).toMatchObject({ tenantId, sourceFactId: fact.id, platform: 'linkedin', status: 'PLANNED' })
        expect(new Set(ids(slots)).size).toBe(2)
        return slots
      } finally {
        const checked = access.mock.calls.slice(checks).map(([ctx, permission, mode]) => [ctx.tenantId, ctx.userId, permission, mode])
        expect(checked).toContainEqual([tenantId, userId, 'content_plan.manage', 'write'])
        for (const call of [network, model, connect]) expect(call).not.toHaveBeenCalled()
      }
    }
    return { plan, confirm, client }
  }
  return { merchant, generatedIds, apiServer }
}

it('returns the first creation receipt and appends no slots on a completed SDK retry', async () => {
  const { merchant, generatedIds } = fixture()
  const { plan } = await merchant('amber')
  const first = await plan(key)
  const replay = await plan(key)
  expect.soft(replay).toStrictEqual(first)
  expect(generatedIds()).toStrictEqual(ids(first))
})

it('rejects a changed week under the same key without scheduling more slots', async () => {
  const { merchant, generatedIds } = fixture()
  const { plan } = await merchant('amber')
  const first = await plan(key)
  await expect.soft(plan(key, '2026-12-21T00:00:00Z')).rejects.toMatchObject({ httpStatus: 409, code: 'idempotency_conflict' })
  expect(generatedIds()).toStrictEqual(ids(first))
})

it('a failed plan reserves no receipt; the same input can succeed once the fact is confirmed', async () => {
  const { merchant, generatedIds } = fixture()
  const { plan, confirm } = await merchant('amber', false)
  await expect(plan(key)).rejects.toMatchObject({ httpStatus: 412, code: 'precondition_failed' })
  expect(generatedIds()).toStrictEqual([])
  await confirm()
  const first = await plan(key)
  expect(generatedIds()).toStrictEqual(ids(first))
})

it('allows each owner and each procedure its own receipt namespace', async () => {
  const { merchant, generatedIds, apiServer } = fixture()
  const a = await merchant('amber')
  const b = await merchant('teal')
  // An inert test receipt exercises the other procedure scope without invoking another business operation.
  apiServer.registerAdminProcedure({
    name: 'fixture.receipt',
    permission: 'content_plan.manage',
    mode: 'write',
    idempotentWrite: true,
    handler: () => ({ kind: 'fixture' }),
  })
  const first = await a.plan(key)
  expect(await a.client.call('fixture.receipt', {}, { idempotencyKey: key })).toStrictEqual({ kind: 'fixture' })
  const second = await b.plan(key)
  const all = [...ids(first), ...ids(second)]
  expect(new Set(all).size).toBe(4)
  expect(generatedIds()).toStrictEqual(all)
})

it('keeps distinct keys and ordinary unkeyed calls as separate planning actions', async () => {
  const { merchant, generatedIds } = fixture()
  const { plan } = await merchant('amber')
  const all = [...ids(await plan('one')), ...ids(await plan('two')), ...ids(await plan()), ...ids(await plan())]
  expect(new Set(all).size).toBe(8)
  expect(generatedIds()).toStrictEqual(all)
})
