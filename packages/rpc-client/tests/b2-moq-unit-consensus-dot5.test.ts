// B2-01/03/08/14: equal counts in different units are not equivalent.
// Structured rows enter the local wizard directly; no file decoding, packing conversion or publishing.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import type { FactConflictGroup, LedgerFactEntry, ProductCatalogItem } from '@platform/catalog-facts'
import type { FactRecord, FactValue } from '@platform/core'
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

it.each(['sets', 'cartons'] as const)('同款起订量从 20 件改成 20 %s，保留独立箱规、另一款和未选来源', async (selected) => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  const outside = vi.fn(() => {
    throw Error('No external request in the moq fixture')
  })
  vi.stubGlobal('fetch', outside)
  let instant = Date.parse('2026-12-14T07:18:00Z')
  const now = () => new Date(instant)
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, adapters } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.73'
  const otp = await tenancy.requestLoginOtp({ email: 'editor@moq.example', ip })
  if (!otp.codeForLocalDevOnly) throw Error('Expected a local fixture')
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    userId: randomUUID(),
    tenantSlug: 'fixture-moq',
    tenantName: 'Fixture MOQ',
    idempotencyKey: 'register-fixture-moq',
    ip,
  })
  const tenantId = tenant.id,
    session = randomUUID()
  const apiServer = createPlatformApiServer({ runtime, resolveAdminSession: (key) => (key === session ? { tenantId, userId: owner.userId } : null) })
  const audit = runtime.growthOps.auditLedger
  mountExtendedDomainProcedures({
    runtime,
    apiServer,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps: runtime.growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [tenantId], now }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })
  const client = createAdminRpcClient({
    baseUrl: 'https://admin.platform.local',
    getBearerToken: () => session,
    fetchImpl: (req) => apiServer.handleAdminFetch(req),
  })

  await client.call('onboarding.startOrResume', { industryCode: 'lighting' })
  await client.call('onboarding.advanceStep', { completedStep: 'SELECT_INDUSTRY' })
  const ctx = tenancy.switchTenantContext({ userId: owner.userId, targetTenantId: tenantId, requestId: 'fixture-moq-wizard' })
  const lamp = (modelCode: string) =>
    client.call<ProductCatalogItem>('products.upsert', { modelCode, categoryCode: 'commercial_lighting', variants: [{ sku: modelCode, attributes: {} }] })
  const a = await lamp('Panel-A'),
    b = await lamp('Panel-B')
  expect(a.id).not.toBe(b.id)
  const subjectType = 'PRODUCT'
  const read = (subjectId: string) => client.call<FactRecord[]>('facts.list', { subjectType, subjectId })
  const conflicts = () => client.call<FactConflictGroup[]>('facts.listConflicts')
  const confirmations = () => audit.queryForTenant(tenantId).filter((e) => e.action === 'fact.confirm')
  const amount = (unit: string) => ({ t: 'number' as const, n: 20, unit })
  async function confirm(factId: string, prior: string | null) {
    instant += 1000
    const confirmedAtIso = now().toISOString()
    const receipt = await client.call<{ confirmed: LedgerFactEntry; supersededFactId: string | null }>('facts.confirm', { factId, confirmedAtIso })
    expect(receipt.supersededFactId).toBe(prior)
    expect(receipt.confirmed).toMatchObject({ id: factId, confirmedByUserId: owner.userId, confirmedAtIso, status: 'CONFIRMED' })
    return receipt.confirmed
  }
  async function baseline(subjectId: string, attributeKey: string, value: FactValue) {
    const draft = await client.call<LedgerFactEntry>('facts.createDraft', { subjectType, subjectId, attributeKey, value })
    return confirm(draft.id, null)
  }
  const original = await baseline(a.id, 'moq', amount('pcs'))
  const cartonText = '6 sets per carton'
  const packaging = await baseline(a.id, 'packaging_spec', { t: 'text', text: cartonText })
  const other = await baseline(b.id, 'moq', amount('sets'))
  const startingA = await read(a.id),
    startingB = await read(b.id)
  expect(startingA).toHaveLength(2)
  expect(startingA.find((f) => f.id === original.id)).toMatchObject({ attributeKey: 'moq', value: amount('pcs'), status: 'CONFIRMED' })
  const untouched = startingA.find((f) => f.id === packaging.id)
  expect(untouched).toMatchObject({ attributeKey: 'packaging_spec', value: { t: 'text', text: cartonText } })
  expect(startingB).toMatchObject([{ id: other.id, attributeKey: 'moq', value: amount('sets') }])

  // Import order stays fixed. Only the owner's choice changes between runs.
  const sources = { sets: 'office.csv', cartons: 'workshop.csv' }
  for (const unit of ['sets', 'cartons'] as const) {
    const result = await runtime.orchestration.importExternalMaterialsInWizard(ctx, {
      tenantId,
      sourceKind: 'SPREADSHEET_EXPORT',
      sourceUrlOrRef: sources[unit],
      ownershipAttested: true,
      rawEntries: [{ subjectType, subjectId: a.id, attributeKey: 'moq', rawValue: '20 ' + unit }],
    })
    expect(result.importedCandidateCount).toBe(1)
    expect(await read(a.id)).toEqual(startingA)
    expect(await read(b.id)).toEqual(startingB)
  }
  const groups = await conflicts()
  expect(groups).toMatchObject([{ subjectType, subjectId: a.id, attributeKey: 'moq' }])
  const candidates = groups[0]?.candidates
  expect(candidates).toHaveLength(2)
  function candidate(unit: keyof typeof sources) {
    const found = candidates?.find((f) => f.sourceFileId === sources[unit])
    if (!found) throw Error('Missing ' + unit + ' candidate')
    expect(found).toMatchObject({
      subjectId: a.id,
      attributeKey: 'moq',
      sourceKind: 'FILE_EXTRACTED',
      value: amount(unit),
      status: 'DRAFT',
      riskLevel: 'MEDIUM',
    })
    return found.id
  }
  const chosen = candidate(selected)
  const alternate = selected === 'sets' ? 'cartons' : 'sets'
  const unchosen = candidate(alternate)
  expect(new Set([original.id, packaging.id, other.id, chosen, unchosen]).size).toBe(5)

  // Only unquoted, single-line fields in this fixture. Compare by record id, never by CSV row order.
  async function ledger() {
    const { csv } = await client.call<{ csv: string }>('facts.exportCsv')
    const [header, ...lines] = csv.trimEnd().split(/\r?\n/)
    if (!header) throw Error('Missing CSV header')
    const columns = header.split(',')
    expect(lines).toHaveLength(5)
    return Object.fromEntries(
      lines.map((line) => {
        const fields = line.split(',')
        expect(fields).toHaveLength(columns.length)
        const record = Object.fromEntries(columns.map((key, index) => [key, fields[index]]))
        return [record.id, record] as const
      }),
    )
  }
  const pending = await ledger()
  expect(pending[original.id]).toMatchObject({ subjectId: a.id, value: '20 pcs', status: 'CONFIRMED', confirmedAtIso: original.confirmedAtIso })
  expect(pending[packaging.id]).toMatchObject({ subjectId: a.id, value: cartonText, status: 'CONFIRMED' })
  expect(pending[other.id]).toMatchObject({ subjectId: b.id, value: '20 sets', status: 'CONFIRMED' })
  const draftRow = (unit: keyof typeof sources) => ({
    subjectId: a.id,
    attributeKey: 'moq',
    value: '20 ' + unit,
    valueType: 'number',
    status: 'DRAFT',
    sourceFileId: sources[unit],
    confirmedByUserId: '',
    confirmedAtIso: '',
  })
  expect(pending[chosen]).toMatchObject(draftRow(selected))
  expect(pending[unchosen]).toMatchObject(draftRow(alternate))
  expect(confirmations()).toHaveLength(3)

  const updated = await confirm(chosen, original.id)
  expect(updated).toMatchObject({ subjectId: a.id, value: amount(selected), sourceFileId: sources[selected] })
  expect(await conflicts()).toEqual([])
  const current = await read(a.id)
  expect(current).toHaveLength(2)
  expect(current.find((f) => f.id === packaging.id)).toEqual(untouched)
  expect(current.find((f) => f.attributeKey === 'moq')).toMatchObject({ id: chosen, value: amount(selected), status: 'CONFIRMED' })
  expect(await read(b.id)).toEqual(startingB)
  expect(await ledger()).toEqual({
    ...pending,
    [original.id]: { ...pending[original.id], status: 'SUPERSEDED', supersededByFactId: chosen },
    [chosen]: { ...pending[chosen], status: 'CONFIRMED', confirmedByUserId: owner.userId, confirmedAtIso: updated.confirmedAtIso },
  })
  const events = confirmations()
  expect(events).toHaveLength(4)
  expect(events.at(-1)).toMatchObject({
    actorKind: 'USER',
    actorId: owner.userId,
    targetId: chosen,
    createdAtIso: updated.confirmedAtIso,
    safeMetadata: { supersededFactId: original.id },
  })
  expect(audit.verifyChainIntegrity().intact).toBe(true)
  expect(outside).not.toHaveBeenCalled()
})
