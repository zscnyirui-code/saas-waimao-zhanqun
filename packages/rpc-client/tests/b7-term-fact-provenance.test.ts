import { createPlatformApiServer } from '@platform/api-server'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { beforeAll, describe, expect, it } from 'vitest'
import { createAdminRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

async function setup() {
  const runtime = createPlatformBackendRuntime()
  const makeTenant = async (slug: string) => {
    const ip = '203.0.113.29'
    const challenge = await runtime.tenancy.requestLoginOtp({ email: `owner@${slug}.example`, ip })
    return runtime.tenancy.registerWithOtp({
      challengeId: challenge.challengeId,
      code: challenge.codeForLocalDevOnly ?? '',
      userId: `owner-${slug}`,
      tenantName: slug,
      tenantSlug: slug,
      idempotencyKey: `register-${slug}`,
      ip,
    })
  }
  const a = await makeTenant('term-fact-a')
  const b = await makeTenant('term-fact-b')
  const api = createPlatformApiServer({
    runtime,
    resolveAdminSession: (token) => (token === 'member-a' ? { userId: a.owner.userId, tenantId: a.tenant.id } : null),
  })
  const audit = runtime.growthOps.auditLedger
  mountExtendedDomainProcedures({
    runtime,
    apiServer: api,
    editor: createVisualEditorEngine({ audit }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps: runtime.growthOps }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [a.tenant.id, b.tenant.id] }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: runtime.adapters.mail, audit }),
  })
  let wire = ''
  const client = createAdminRpcClient({
    baseUrl: 'https://admin.example.test',
    getBearerToken: () => 'member-a',
    fetchImpl: async (req) => {
      const res = await api.handleAdminFetch(req)
      wire = await res.clone().text()
      return res
    },
  })
  const day = (offset: number) => new Date(Date.now() + offset * 86400_000).toISOString().slice(0, 10)
  let seq = 0
  const fact = async (org: typeof a, confirmed: boolean, validUntil: string | null = null) => {
    const actor = { type: 'USER' as const, id: org.owner.userId }
    const candidate = await runtime.catalogFacts.createCandidateFact({
      tenantId: org.tenant.id,
      actor,
      subjectType: 'BRAND',
      subjectId: null,
      attributeKey: `brand_alias_${++seq}`,
      value: { t: 'text', text: 'Nonpublic fixture alias' },
      riskLevel: 'LOW',
      sourceKind: 'MERCHANT_INPUT',
      validUntil,
    })
    if (confirmed) await runtime.catalogFacts.confirmFact({ tenantId: org.tenant.id, actor, factId: candidate.id, confirmedAtIso: day(-4) + 'T12:00:00Z' })
    return candidate.id
  }
  const upsert = (termKey: string, target: string, extra: Record<string, unknown> = {}) =>
    client.call<{ termKey: string; sourceFactId: string | null }>('glossary.upsertTerm', { termKey, translations: { en: target }, ...extra })
  const stored = (termKey: string) => {
    const l = runtime.catalogFacts.applyGlossaryLocks(a.tenant.id, 'en', termKey)
    return l.restore(l.protectedText)
  }
  return { a, b, fact, upsert, stored, wire: () => wire, day }
}

describe('B7-01 glossary.upsertTerm: optional tenant-bound confirmed fact provenance', () => {
  let h: Awaited<ReturnType<typeof setup>>
  beforeAll(async () => {
    h = await setup()
  })
  it('allows manual terms with absent or explicit null source', async () => {
    await expect(h.upsert('ManualOne', 'first')).resolves.toMatchObject({ sourceFactId: null })
    await expect(h.upsert('ManualTwo', 'second', { sourceFactId: null })).resolves.toMatchObject({ sourceFactId: null })
    expect(h.stored('ManualTwo')).toBe('second')
  })
  it('accepts usable confirmed own facts both without expiry and before expiration', async () => {
    for (const [key, expiry] of [
      ['NoExpiry', null],
      ['FutureDate', h.day(1)],
    ] as const) {
      const id = await h.fact(h.a, true, expiry)
      await expect(h.upsert(key, 'allowed', { sourceFactId: id })).resolves.toMatchObject({ sourceFactId: id })
      expect(h.stored(key)).toBe('allowed')
    }
  })
  it.each(['unknown', 'other tenant', 'unconfirmed', 'expiry date', 'past expiry'] as const)(
    'rejects %s fact with private error and original term unchanged',
    async (kind) => {
      const id =
        kind === 'unknown'
          ? 'fixture-unavailable'
          : kind === 'other tenant'
            ? await h.fact(h.b, true)
            : await h.fact(h.a, kind !== 'unconfirmed', kind === 'expiry date' ? h.day(0) : kind === 'past expiry' ? h.day(-1) : null)
      const key = `Term ${kind}`
      await h.upsert(key, 'keep')
      await expect(h.upsert(key, 'discard', { sourceFactId: id })).rejects.toMatchObject({ code: 'fact_unconfirmed', httpStatus: 422 })
      expect(h.wire()).not.toContain(id)
      expect(h.wire()).not.toContain('Nonpublic fixture alias')
      expect(h.stored(key)).toBe('keep')
    },
  )
  it.each([
    ['blank', '   '],
    ['number', 5],
    ['bool', false],
    ['object', { id: 'fact' }],
    ['list', ['fact']],
  ])('rejects malformed %s source rather than saving as manual', async (_, bad) => {
    const key = 'ShapeCheck'
    await h.upsert(key, 'keep')
    await expect(h.upsert(key, 'discard', { sourceFactId: bad })).rejects.toMatchObject({ code: 'invalid_input', httpStatus: 400 })
    expect(h.stored(key)).toBe('keep')
  })
})
