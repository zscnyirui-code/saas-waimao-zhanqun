// B1-08/09, B6-01/03, B2-02/03/08/14. Transfer parser candidates by exact model
// through local merchant RPC; not automatic ingestion, SQL storage or publication.
import { createHash, randomUUID } from 'node:crypto'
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

const confirmedAtIso = '2026-12-14T09:10:00.000Z'
const now = () => new Date(confirmedAtIso)
const categoryCode = 'cleaning_appliance'
const attributeKey = 'suction_power_pa'
const subjectType = 'PRODUCT'
type Row = readonly [product: ProductCatalogItem, raw: string, expected: number]

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function merchant() {
  const runtime = createPlatformBackendRuntime({ now })
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.89'
  const otp = await runtime.tenancy.requestLoginOtp({ email: 'owner@suction.example.test', ip })
  if (!otp.codeForLocalDevOnly) throw new Error('Local merchant session required')
  const { tenant, owner } = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    ip,
    userId: randomUUID(),
    tenantName: 'Suction Fixture',
    tenantSlug: 'suction-fixture',
    idempotencyKey: 'suction-fixture-register',
  })
  const session = { tenantId: tenant.id, userId: owner.userId }
  const ticket = randomUUID()
  const apiServer = createPlatformApiServer({ runtime, resolveAdminSession: (id) => (id === ticket ? session : null) })
  const audit = runtime.growthOps.auditLedger
  mountExtendedDomainProcedures({
    apiServer,
    runtime,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps: runtime.growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [tenant.id], now }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: runtime.adapters.mail, audit, now }),
  })
  const rpc = createAdminRpcClient({
    baseUrl: 'https://admin.platform.local',
    getBearerToken: () => ticket,
    fetchImpl: (req) => apiServer.handleAdminFetch(req),
  })
  await rpc.call('onboarding.startOrResume', { industryCode: 'appliance' })
  await rpc.call('onboarding.advanceStep', { completedStep: 'SELECT_INDUSTRY' })
  return { runtime, rpc, ...session }
}

it('同款表格与 CSV 的 kPa 和 Pa 一致，第三份 AW 需选源，确认只替换所选型号且保留其余来源', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('No network in this fixture')
  })
  vi.stubGlobal('fetch', outbound)
  const { runtime, rpc, tenantId, userId } = await merchant()
  const model = vi.spyOn(runtime.modelGateway, 'invoke')
  const { parser, industryRegistry } = runtime
  const createProduct = (modelCode: string) =>
    rpc.call<ProductCatalogItem>('products.upsert', {
      modelCode,
      categoryCode,
      variants: [{ sku: modelCode, attributes: {} }],
    })
  const a = await createProduct('VC-7')
  const b = await createProduct('VC-70')
  expect(a.id).not.toBe(b.id)
  const current = (product: ProductCatalogItem) => rpc.call<FactRecord[]>('facts.list', { subjectType, subjectId: product.id })
  const conflicts = () => rpc.call<FactConflictGroup[]>('facts.listConflicts')
  async function confirm(draft: LedgerFactEntry, previousId: string | null) {
    const result = await rpc.call<{ confirmed: LedgerFactEntry; supersededFactId: string | null }>('facts.confirm', { factId: draft.id, confirmedAtIso })
    expect(result.supersededFactId).toBe(previousId)
    expect(result.confirmed).toMatchObject({ ...draft, status: 'CONFIRMED', confirmedByUserId: userId, confirmedAtIso })
    return result.confirmed
  }
  async function baseline(product: ProductCatalogItem, n: number) {
    const value = { t: 'number', n, unit: 'Pa' }
    const draft = await rpc.call<LedgerFactEntry>('facts.createDraft', { subjectType, subjectId: product.id, attributeKey, value })
    const original = await confirm(draft, null)
    const saved = await current(product)
    expect(saved).toMatchObject([{ id: original.id, attributeKey, value, status: 'CONFIRMED' }])
    return { original, saved }
  }
  const initialA = await baseline(a, 18000)
  const initialB = await baseline(b, 19500)

  async function ingest(mode: 'csv' | 'rows', header: string, unit: 'Pa' | 'kPa' | 'AW', source: Row[]) {
    const rows = source.map(([p, raw]) => ({ SKU: p.modelCode, [header]: raw }))
    const csvText = ['SKU,' + header, ...rows.map((row) => row.SKU + ',' + row[header])].join('\r\n')
    const bytes = new TextEncoder().encode(csvText)
    const file = parser.inspectAndRegisterUpload({
      tenantId,
      fileName: unit + '.csv',
      declaredMime: 'text/csv',
      categoryHint: 'PRODUCT_CATALOG',
      sizeBytes: bytes.length,
      headerBytes: bytes,
      bodyTextOrBytes: bytes,
    })
    expect(file).toMatchObject({ detectedFormat: 'csv', sha256: createHash('sha256').update(bytes).digest('hex'), deduplicatedOfFileId: null })
    const category = { registry: industryRegistry, packCode: 'appliance', subcategoryCode: categoryCode }
    const hint = parser
      .suggestTableColumnMappings({ ...category, ...(mode === 'csv' ? { csvText } : { headers: ['SKU', header] }) })
      .find((h) => h.headerName === header)
    expect(hint).toMatchObject({ suggestedAttributeKey: attributeKey, detectedUnit: unit, targetStandardUnit: 'Pa' })
    if (!hint?.suggestedAttributeKey) throw Error('Missing suction mapping')
    const parsed = parser.importProductTable({
      ...category,
      tenantId,
      fileId: file.id,
      modelColumn: 'SKU',
      confirmedMapping: { [header]: hint.suggestedAttributeKey },
      ...(mode === 'csv' ? { csvText } : { rows }),
    })
    const screened = parser.filterValidCandidateFacts(parsed.modelGroups.flatMap((g) => g.facts))
    expect(screened.discardedCount).toBe(0)
    expect(screened.accepted).toHaveLength(source.length)
    const drafts = new Map<string, LedgerFactEntry>()
    for (const [index, [product, , expected]] of source.entries()) {
      const item = screened.accepted.find((f) => f.subjectRef === product.modelCode)
      if (!item) throw Error('Missing candidate for ' + product.modelCode)
      const line = index + (mode === 'csv' ? 2 : 1)
      expect(item).toMatchObject({
        tenantId,
        subjectType,
        attributeKey,
        value: { t: 'number', n: expected, unit: unit === 'AW' ? 'AW' : 'Pa' },
        provenance: { sourceKind: 'UPLOADED_FILE', sourceFileId: file.id, rowOrRegion: 'row:' + line + ':' + header },
      })
      // Pass through the typed value and file ID unchanged. Rows are not joined by position.
      const input = {
        subjectType: item.subjectType,
        subjectId: product.id,
        attributeKey: item.attributeKey,
        value: item.value,
        sourceKind: 'FILE_EXTRACTED',
        sourceFileId: item.provenance.sourceFileId,
      }
      const draft = await rpc.call<LedgerFactEntry>('facts.createDraft', input)
      expect(draft).toMatchObject({ ...input, tenantId, status: 'DRAFT', confirmedByUserId: null })
      drafts.set(product.id, draft)
    }
    return (product: ProductCatalogItem) => {
      const draft = drafts.get(product.id)
      if (!draft) throw Error('Missing source for ' + product.modelCode)
      return draft
    }
  }

  const supplier = await ingest('csv', '最大吸力（kPa）', 'kPa', [
    [b, '19.5', 19500],
    [a, '21', 21000],
  ])
  const catalog = await ingest('rows', 'Suction Power (Pa)', 'Pa', [
    [a, '21000', 21000],
    [b, '19500', 19500],
  ])
  expect(await conflicts()).toEqual([])
  expect(await current(a)).toEqual(initialA.saved)
  const chosen = (await ingest('csv', 'Suction Power (AW)', 'AW', [[a, '120', 120]]))(a)
  expect(new Set([supplier(a).sourceFileId, catalog(a).sourceFileId, chosen.sourceFileId]).size).toBe(3)
  const groups = await conflicts()
  expect(groups).toEqual([{ subjectType, subjectId: a.id, attributeKey, candidates: expect.arrayContaining([supplier(a), catalog(a), chosen]) }])
  expect(groups[0]?.candidates).toHaveLength(3)
  expect(await current(a)).toEqual(initialA.saved)
  expect(await current(b)).toEqual(initialB.saved)
  await confirm(chosen, initialA.original.id)
  expect(await current(a)).toMatchObject([{ id: chosen.id, status: 'CONFIRMED', attributeKey, value: { t: 'number', n: 120, unit: 'AW' } }])
  expect(await current(b)).toEqual(initialB.saved)
  expect(await conflicts()).toEqual([])

  // All fixture fields are comma-free. Check both supersession and retained drafts by ledger ID.
  const { csv } = await rpc.call<{ csv: string }>('facts.exportCsv')
  const [header, ...lines] = csv.trimEnd().split(/\r?\n/)
  if (!header) throw Error('Missing export header')
  const columns = header.split(',')
  expect(lines).toHaveLength(7)
  const records = lines.map((line) => {
    const fields = line.split(',')
    expect(fields).toHaveLength(columns.length)
    return Object.fromEntries(columns.map((key, i) => [key, fields[i]]))
  })
  expect(records.find((r) => r.id === initialA.original.id)).toMatchObject({
    subjectId: a.id,
    value: '18000 Pa',
    status: 'SUPERSEDED',
    supersededByFactId: chosen.id,
  })
  expect(records.find((r) => r.id === initialB.original.id)).toMatchObject({ subjectId: b.id, value: '19500 Pa', status: 'CONFIRMED', supersededByFactId: '' })
  const imports = [supplier(a), catalog(a), supplier(b), catalog(b), chosen]
  expect(new Set(imports.map((d) => d.id)).size).toBe(5)
  for (const draft of imports) {
    const selected = draft.id === chosen.id
    expect(records.find((r) => r.id === draft.id)).toMatchObject({
      subjectType,
      subjectId: draft.subjectId,
      attributeKey,
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: draft.sourceFileId,
      value: selected ? '120 AW' : draft.subjectId === a.id ? '21000 Pa' : '19500 Pa',
      status: selected ? 'CONFIRMED' : 'DRAFT',
      confirmedByUserId: selected ? userId : '',
    })
  }
  const events = runtime.growthOps.auditLedger.queryForTenant(tenantId).filter((e) => e.action === 'fact.confirm')
  expect(events).toHaveLength(3)
  expect(events.at(-1)).toMatchObject({ actorId: userId, targetId: chosen.id, safeMetadata: { supersededFactId: initialA.original.id } })
  expect(outbound).not.toHaveBeenCalled()
  expect(model).not.toHaveBeenCalled()
})
