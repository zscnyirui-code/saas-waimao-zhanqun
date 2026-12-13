// B2-02/03/08/14: the wizard imports structured rows, not uploaded files.
// Resolve two products in the mounted merchant RPC, then compare its read model with the CSV ledger.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import type { FactConflictGroup, LedgerFactEntry, ProductCatalogItem } from '@platform/catalog-facts'
import type { FactRecord } from '@platform/core'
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

it('两款灯具各自选择不同表格的功率，商户事实列表和导出保留正确来源与未选草稿', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  const network = vi.fn(() => {
    throw new Error('Unexpected network request in the local catalogue fixture')
  })
  vi.stubGlobal('fetch', network)
  const confirmedAtIso = '2026-12-13T07:00:00.000Z'
  const now = () => new Date(confirmedAtIso)
  const runtime = createPlatformBackendRuntime({ now })
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.46'
  const otp = await runtime.tenancy.requestLoginOtp({ email: 'owner@lamp.example', ip })
  if (!otp.codeForLocalDevOnly) throw new Error('Expected a local sign-in fixture')
  const { tenant, owner } = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    userId: randomUUID(),
    tenantName: 'Fixture Lighting',
    tenantSlug: 'fixture-lamp-choice',
    idempotencyKey: 'register-fixture-lamp-choice',
    ip,
  })
  const session = { tenantId: tenant.id, userId: owner.userId }
  const sessionId = randomUUID()
  const apiServer = createPlatformApiServer({ runtime, resolveAdminSession: (id) => (id === sessionId ? session : null) })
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
    baseUrl: 'https://admin.platform.local',
    getBearerToken: () => sessionId,
    fetchImpl: (request) => apiServer.handleAdminFetch(request),
  })
  await client.call('onboarding.startOrResume', { industryCode: 'lighting' })
  await client.call('onboarding.advanceStep', { completedStep: 'SELECT_INDUSTRY' })
  const ctx = runtime.tenancy.switchTenantContext({ userId: owner.userId, targetTenantId: tenant.id, requestId: 'fixture-import-choice' })
  const createLamp = (modelCode: string) =>
    client.call<ProductCatalogItem>('products.upsert', { modelCode, categoryCode: 'commercial_lighting', variants: [{ sku: modelCode, attributes: {} }] })
  const desk = await createLamp('Desk-A')
  const wall = await createLamp('Wall-B')
  expect(desk.id).not.toBe(wall.id)

  const conflicts = () => client.call<FactConflictGroup[]>('facts.listConflicts')
  const list = (subjectId: string) => client.call<FactRecord[]>('facts.list', { subjectType: 'PRODUCT', subjectId })
  const row = (subjectId: string, rawValue: string) => ({ subjectType: 'PRODUCT' as const, subjectId, attributeKey: 'wattage', rawValue })
  async function importSheet(source: string, rawEntries: ReturnType<typeof row>[]) {
    const result = await runtime.orchestration.importExternalMaterialsInWizard(ctx, {
      tenantId: tenant.id,
      sourceKind: 'SPREADSHEET_EXPORT',
      sourceUrlOrRef: source,
      ownershipAttested: true,
      rawEntries,
    })
    expect(result.importedCandidateCount).toBe(2)
  }
  const catalogue = 'catalogue.csv'
  const workshop = 'workshop.csv'
  await importSheet(catalogue, [row(desk.id, '12 W'), row(wall.id, '18 W')])
  expect(await conflicts()).toEqual([])
  // The second sheet reverses the product order. Candidate identity must not depend on position.
  await importSheet(workshop, [row(wall.id, '24 W'), row(desk.id, '15 W')])
  const groups = await conflicts()
  expect(groups).toHaveLength(2)
  expect(await list(desk.id)).toEqual([])
  expect(await list(wall.id)).toEqual([])

  function candidate(subjectId: string, sourceFileId: string, n: number) {
    const group = groups.find((g) => g.subjectId === subjectId)
    expect(group).toMatchObject({ subjectType: 'PRODUCT', attributeKey: 'wattage' })
    expect(group?.candidates).toHaveLength(2)
    const fact = group?.candidates.find((item) => item.sourceFileId === sourceFileId)
    if (!fact) throw new Error('Missing product candidate from ' + sourceFileId)
    expect(fact).toMatchObject({
      subjectType: 'PRODUCT',
      subjectId,
      attributeKey: 'wattage',
      value: { t: 'number', n, unit: 'W' },
      sourceKind: 'FILE_EXTRACTED',
      status: 'DRAFT',
      confirmedByUserId: null,
    })
    return fact.id
  }
  const deskChoice = candidate(desk.id, catalogue, 12)
  const deskDraft = candidate(desk.id, workshop, 15)
  const wallChoice = candidate(wall.id, workshop, 24)
  const wallDraft = candidate(wall.id, catalogue, 18)
  expect(new Set([deskChoice, deskDraft, wallChoice, wallDraft]).size).toBe(4)

  async function choose(factId: string, sourceFileId: string) {
    const result = await client.call<{ confirmed: LedgerFactEntry; supersededFactId: string | null }>('facts.confirm', { factId, confirmedAtIso })
    expect(result.supersededFactId).toBeNull()
    expect(result.confirmed).toMatchObject({ id: factId, sourceFileId, status: 'CONFIRMED', confirmedByUserId: owner.userId, confirmedAtIso })
  }
  const active = (id: string, subjectId: string, n: number) => ({
    id,
    subjectId,
    subjectType: 'PRODUCT',
    attributeKey: 'wattage',
    status: 'CONFIRMED',
    value: { t: 'number', n, unit: 'W' },
  })
  await choose(deskChoice, catalogue)
  expect(await conflicts()).toEqual(groups.filter((g) => g.subjectId === wall.id))
  expect(await list(desk.id)).toMatchObject([active(deskChoice, desk.id, 12)])
  expect(await list(wall.id)).toEqual([])
  await choose(wallChoice, workshop)
  expect(await conflicts()).toEqual([])
  expect(await list(desk.id)).toMatchObject([active(deskChoice, desk.id, 12)])
  expect(await list(wall.id)).toMatchObject([active(wallChoice, wall.id, 24)])

  // All fixture fields are comma-free. Resolve CSV columns by name and rows by ID, not insertion order.
  const { csv } = await client.call<{ csv: string }>('facts.exportCsv')
  const [header, ...lines] = csv.trimEnd().split(/\r?\n/)
  if (!header) throw new Error('Expected the exported ledger header')
  const columns = header.split(',')
  expect(lines).toHaveLength(4)
  const records = lines.map((line) => {
    const cells = line.split(',')
    expect(cells).toHaveLength(columns.length)
    return Object.fromEntries(columns.map((column, i) => [column, cells[i]]))
  })
  function checkRow(id: string, subjectId: string, sourceFileId: string, value: string, status: 'DRAFT' | 'CONFIRMED') {
    expect(records.find((record) => record.id === id)).toMatchObject({
      tenantId: tenant.id,
      subjectType: 'PRODUCT',
      subjectId,
      attributeKey: 'wattage',
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId,
      value,
      status,
      confirmedByUserId: status === 'CONFIRMED' ? owner.userId : '',
      confirmedAtIso: status === 'CONFIRMED' ? confirmedAtIso : '',
    })
  }
  checkRow(deskChoice, desk.id, catalogue, '12 W', 'CONFIRMED')
  checkRow(deskDraft, desk.id, workshop, '15 W', 'DRAFT')
  checkRow(wallChoice, wall.id, workshop, '24 W', 'CONFIRMED')
  checkRow(wallDraft, wall.id, catalogue, '18 W', 'DRAFT')
  expect(network).not.toHaveBeenCalled()
})
