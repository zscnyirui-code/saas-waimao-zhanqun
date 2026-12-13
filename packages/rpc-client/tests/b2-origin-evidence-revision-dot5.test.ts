// B2-03/04/05/06/14. Merchant-entered metadata only: no files, document checks or publication.
// The FactValue contract uses lowercase codes. This is not a test of B6 uppercase dictionary ingestion.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import type { LedgerFactEntry, ProductCatalogItem } from '@platform/catalog-facts'
import type { FactRecord } from '@platform/core'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createAdminRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('同批两款灯具都确认 my，只将一款改为 vn：当前值、证据编号和替代审计逐版吻合', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('Local fixture only')
  })
  let instant = Date.parse('2026-12-13T14:48:00.000Z')
  const now = () => new Date(instant)
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, growthOps, adapters } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const screening = vi.spyOn(adapters.kyb, 'screenEntity')
  const ip = '192.0.2.66'
  const otp = await tenancy.requestLoginOtp({ email: 'origin@example.test', ip })
  if (!otp.codeForLocalDevOnly) throw new Error('Local identity fixture required')
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    ip,
    userId: randomUUID(),
    tenantName: 'Example Fixture Lighting',
    tenantSlug: 'fixture-origin',
    idempotencyKey: 'register-origin-fixture',
  })
  const session = randomUUID()
  const apiServer = createPlatformApiServer({
    runtime,
    resolveAdminSession: (key) => (key === session ? { tenantId: tenant.id, userId: owner.userId } : null),
  })
  const audit = growthOps.auditLedger
  mountExtendedDomainProcedures({
    runtime,
    apiServer,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [tenant.id], now }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })
  const rpc = createAdminRpcClient({
    baseUrl: 'https://admin.example.test',
    getBearerToken: () => session,
    fetchImpl: (request) => apiServer.handleAdminFetch(request),
  })
  const lamp = (modelCode: string) =>
    rpc.call<ProductCatalogItem>('products.upsert', {
      modelCode,
      categoryCode: 'commercial_lighting',
      variants: [{ sku: modelCode, attributes: {} }],
    })
  const a = await lamp('Panel-A')
  const b = await lamp('Panel-B')
  expect(a.id).not.toBe(b.id)

  const subjectType = 'PRODUCT'
  const attributeKey = 'origin_country'
  const sourceKind = 'MERCHANT_INPUT'
  const list = (subjectId: string) => rpc.call<FactRecord[]>('facts.list', { subjectType, subjectId })
  const confirmations = () => audit.queryForTenant(tenant.id).filter((r) => r.action === 'fact.confirm')
  const proof = (evidenceFileId: string) => ({ evidenceFileId, holderMatched: true, modelMatched: true })
  async function propose(subjectId: string, code: 'my' | 'vn', evidenceFileId?: string) {
    const input = { subjectType, subjectId, attributeKey, value: { t: 'enum', code }, sourceKind, evidence: evidenceFileId ? proof(evidenceFileId) : null }
    const draft = await rpc.call<LedgerFactEntry>('facts.createDraft', input)
    // The merchant supplies no risk override.
    expect(draft).toMatchObject({ ...input, tenantId: tenant.id, riskLevel: 'HIGH', status: 'DRAFT', confirmedByUserId: null, confirmedAtIso: null })
    return draft.id
  }
  async function confirm(factId: string, evidenceFileId: string, supersededFactId: string | null) {
    instant += 1000
    const confirmedAtIso = now().toISOString()
    // Initial records reuse the draft's evidence; the revision supplies its own at confirmation.
    const receipt = await rpc.call<{ confirmed: LedgerFactEntry; supersededFactId: string | null }>('facts.confirm', {
      factId,
      confirmedAtIso,
      ...(supersededFactId ? { evidence: proof(evidenceFileId) } : {}),
    })
    expect(receipt.supersededFactId).toBe(supersededFactId)
    expect(receipt.confirmed).toMatchObject({
      id: factId,
      status: 'CONFIRMED',
      riskLevel: 'HIGH',
      confirmedByUserId: owner.userId,
      confirmedAtIso,
      evidence: proof(evidenceFileId),
      supersededByFactId: null,
    })
    return confirmedAtIso
  }
  // Synthetic cells here have no delimiters or quotes. Compare rows by ID, not insertion order.
  async function history() {
    const { csv } = await rpc.call<{ csv: string }>('facts.exportCsv')
    const [header, ...lines] = csv.trimEnd().split(/\r?\n/)
    if (!header) throw new Error('No history header')
    const columns = header.split(',')
    return lines.map((line) => {
      const cells = line.split(',')
      expect(cells).toHaveLength(columns.length)
      return Object.fromEntries(columns.map((name, i) => [name, cells[i]]))
    })
  }
  const current = (id: string, subjectId: string, code: string) => ({
    id,
    subjectType,
    subjectId,
    attributeKey,
    riskLevel: 'HIGH',
    status: 'CONFIRMED',
    value: { t: 'enum', code },
  })
  const row = (id: string, subjectId: string, value: string, evidenceFileId: string, confirmedAtIso: string) => ({
    ...current(id, subjectId, value),
    valueType: 'enum',
    value,
    tenantId: tenant.id,
    sourceKind,
    evidenceFileId,
    confirmedByUserId: owner.userId,
    confirmedAtIso,
    supersededByFactId: '',
  })
  const a1 = await propose(a.id, 'my', 'fixture-a1')
  const b1 = await propose(b.id, 'my', 'fixture-b1')
  expect(await list(a.id)).toEqual([])
  expect(await list(b.id)).toEqual([])
  const timeB = await confirm(b1, 'fixture-b1', null)
  const timeA = await confirm(a1, 'fixture-a1', null)
  const firstA = row(a1, a.id, 'my', 'fixture-a1', timeA)
  const firstB = row(b1, b.id, 'my', 'fixture-b1', timeB)
  const before = await history()
  expect(before).toHaveLength(2)
  expect(before).toEqual(expect.arrayContaining([expect.objectContaining(firstA), expect.objectContaining(firstB)]))
  const oldA = await list(a.id)
  const oldB = await list(b.id)
  expect(oldA).toMatchObject([current(a1, a.id, 'my')])
  expect(oldB).toMatchObject([current(b1, b.id, 'my')])

  const a2 = await propose(a.id, 'vn')
  expect(new Set([a1, a2, b1]).size).toBe(3)
  expect(await list(a.id)).toEqual(oldA)
  expect(await list(b.id)).toEqual(oldB)
  expect(confirmations()).toHaveLength(2)
  const pending = await history()
  expect(pending).toHaveLength(3)
  expect(pending).toEqual(expect.arrayContaining(before))
  expect(pending.find((r) => r.id === a2)).toMatchObject({
    subjectId: a.id,
    status: 'DRAFT',
    value: 'vn',
    evidenceFileId: '',
    confirmedAtIso: '',
    confirmedByUserId: '',
  })

  const timeA2 = await confirm(a2, 'fixture-a2', a1)
  expect(await list(a.id)).toMatchObject([current(a2, a.id, 'vn')])
  expect(await list(b.id)).toEqual(oldB)
  const after = await history()
  expect(after).toHaveLength(3)
  expect(after.find((r) => r.id === b1)).toEqual(before.find((r) => r.id === b1))
  expect(after.find((r) => r.id === a1)).toEqual({ ...before.find((r) => r.id === a1), status: 'SUPERSEDED', supersededByFactId: a2 })
  expect(after.find((r) => r.id === a2)).toMatchObject(row(a2, a.id, 'vn', 'fixture-a2', timeA2))
  const event = (targetId: string, createdAtIso: string, supersededFactId: string | null) => ({
    actorKind: 'USER',
    actorId: owner.userId,
    targetType: 'fact',
    targetId,
    createdAtIso,
    safeMetadata: { riskLevel: 'HIGH', supersededFactId, affectedConsumerCount: 0 },
  })
  expect(confirmations()).toMatchObject([event(b1, timeB, null), event(a1, timeA, null), event(a2, timeA2, a1)])
  expect(audit.verifyChainIntegrity()).toMatchObject({ intact: true, brokenAtSeq: null })
  expect(mail).not.toHaveBeenCalled()
  expect(screening).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
