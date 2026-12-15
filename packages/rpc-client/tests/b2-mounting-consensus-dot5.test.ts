// B1-09 / B6-01/02 / B2-02/03/08/14. This fixture passes the parser's typed
// values and file IDs to the merchant RPC explicitly. No automatic ingestion.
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

const confirmedAtIso = '2026-12-14T05:00:00.000Z'
const now = () => new Date(confirmedAtIso)
const categoryCode = 'commercial_lighting'
const attributeKey = 'mounting_method'
type Row = readonly [product: ProductCatalogItem, label: string, code: string]

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function merchant() {
  const runtime = createPlatformBackendRuntime({ now })
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.89'
  const otp = await runtime.tenancy.requestLoginOtp({ email: 'owner@mounting.example.test', ip })
  if (!otp.codeForLocalDevOnly) throw new Error('Local merchant session required')
  const { tenant, owner } = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    ip,
    userId: randomUUID(),
    tenantName: 'Mounting Fixture',
    tenantSlug: 'mounting-fixture',
    idempotencyKey: 'mounting-fixture-register',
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
  await rpc.call('onboarding.startOrResume', { industryCode: 'lighting' })
  await rpc.call('onboarding.advanceStep', { completedStep: 'SELECT_INDUSTRY' })
  return { runtime, rpc, ...session }
}

it('商照目录中同义的两款不报冲突，只有安装方式不同的第三款需要选源，六条来源可追溯', async () => {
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
  const lamp = (modelCode: string) =>
    rpc.call<ProductCatalogItem>('products.upsert', { modelCode, categoryCode, variants: [{ sku: modelCode, attributes: {} }] })
  const a = await lamp('L-01'),
    b = await lamp('L-02'),
    c = await lamp('L-03')
  expect(new Set([a.id, b.id, c.id]).size).toBe(3)
  const conflicts = () => rpc.call<FactConflictGroup[]>('facts.listConflicts')
  const current = (product: ProductCatalogItem) => rpc.call<FactRecord[]>('facts.list', { subjectType: 'PRODUCT', subjectId: product.id })

  async function sheet(fileName: string, modelColumn: string, header: string, rows: Row[]) {
    const csvText = [modelColumn + ',' + header, ...rows.map(([p, label]) => p.modelCode + ',' + label)].join('\r\n')
    const bytes = new TextEncoder().encode(csvText)
    const file = parser.inspectAndRegisterUpload({
      tenantId,
      fileName,
      declaredMime: 'text/csv',
      categoryHint: 'PRODUCT_CATALOG',
      sizeBytes: bytes.length,
      headerBytes: bytes,
      bodyTextOrBytes: bytes,
    })
    expect(file).toMatchObject({ detectedFormat: 'csv', sha256: createHash('sha256').update(bytes).digest('hex'), deduplicatedOfFileId: null })
    const options = { registry: industryRegistry, packCode: 'lighting', subcategoryCode: categoryCode, csvText: new TextDecoder().decode(bytes) }
    const hint = parser.suggestTableColumnMappings(options).find((h) => h.headerName === header)
    expect(hint?.suggestedAttributeKey).toBe(attributeKey)
    const result = parser.importProductTable({ ...options, tenantId, fileId: file.id, modelColumn, confirmedMapping: { [header]: attributeKey } })
    const screened = parser.filterValidCandidateFacts(result.modelGroups.flatMap((g) => g.facts))
    expect(screened.discardedCount).toBe(0)
    expect(screened.accepted).toHaveLength(rows.length)
    const receipts = new Map<string, LedgerFactEntry>()
    for (const [index, [product, , code]] of rows.entries()) {
      const item = screened.accepted.find((f) => f.subjectRef === product.modelCode)
      if (!item) throw new Error('Missing candidate for ' + product.modelCode)
      expect(item).toMatchObject({
        tenantId,
        subjectType: 'PRODUCT',
        attributeKey,
        value: { t: 'enum', code },
        provenance: { sourceKind: 'UPLOADED_FILE', sourceFileId: file.id, rowOrRegion: 'row:' + (index + 2) + ':' + header },
      })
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
      receipts.set(product.id, draft)
    }
    return (product: ProductCatalogItem) => {
      const draft = receipts.get(product.id)
      if (!draft) throw new Error('Missing source receipt')
      return draft
    }
  }
  const zh = await sheet('supplier.csv', '型号', '安装方式', [
    [a, '吸顶明装', 'surface'],
    [b, '导轨式', 'track'],
    [c, '吊装', 'suspended'],
  ])
  expect(await conflicts()).toEqual([])
  const en = await sheet('catalogue.csv', 'Model', 'Mounting Type', [
    [c, 'Recessed', 'recessed'],
    [b, 'Track Mounted', 'track'],
    [a, 'Surface Mounted', 'surface'],
  ])
  expect(zh(c).sourceFileId).not.toBe(en(c).sourceFileId)
  const drafts = [zh(a), zh(b), zh(c), en(a), en(b), en(c)]
  expect(new Set(drafts.map((d) => d.id)).size).toBe(6)
  const disputed = await conflicts()
  expect(disputed).toEqual([{ subjectType: 'PRODUCT', subjectId: c.id, attributeKey, candidates: expect.arrayContaining([zh(c), en(c)]) }])
  expect(disputed[0]?.candidates).toHaveLength(2)
  for (const product of [a, b, c]) expect(await current(product)).toEqual([])

  async function choose(product: ProductCatalogItem, draft: LedgerFactEntry) {
    const receipt = await rpc.call<{ confirmed: LedgerFactEntry; supersededFactId: string | null }>('facts.confirm', { factId: draft.id, confirmedAtIso })
    expect(receipt.supersededFactId).toBeNull()
    expect(receipt.confirmed).toMatchObject({ ...draft, status: 'CONFIRMED', confirmedByUserId: userId, confirmedAtIso })
    const list = await current(product)
    expect(list).toMatchObject([{ id: draft.id, subjectId: product.id, attributeKey, value: draft.value, status: 'CONFIRMED' }])
    return list
  }
  const beforeA = await choose(a, zh(a))
  const beforeB = await choose(b, en(b))
  expect(await conflicts()).toEqual(disputed)
  expect(await current(c)).toEqual([])
  await choose(c, en(c))
  expect(await conflicts()).toEqual([])
  expect(await current(a)).toEqual(beforeA)
  expect(await current(b)).toEqual(beforeB)

  // The fixture's export fields are all comma-free. Match by ledger ID, not language or row order.
  const { csv } = await rpc.call<{ csv: string }>('facts.exportCsv')
  const [header, ...lines] = csv.trimEnd().split(/\r?\n/)
  if (!header) throw new Error('No ledger header')
  const columns = header.split(',')
  expect(lines).toHaveLength(6)
  const selected = new Set([zh(a).id, en(b).id, en(c).id])
  const records = lines.map((line) => {
    const cells = line.split(',')
    expect(cells).toHaveLength(columns.length)
    return Object.fromEntries(columns.map((key, i) => [key, cells[i]]))
  })
  for (const d of drafts) {
    if (d.value.t !== 'enum') throw new Error('Expected a typed mounting option')
    const chosen = selected.has(d.id)
    expect(records.find((r) => r.id === d.id)).toMatchObject({
      tenantId,
      subjectType: 'PRODUCT',
      subjectId: d.subjectId,
      attributeKey,
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: d.sourceFileId,
      valueType: 'enum',
      value: d.value.code,
      status: chosen ? 'CONFIRMED' : 'DRAFT',
      confirmedByUserId: chosen ? userId : '',
      confirmedAtIso: chosen ? confirmedAtIso : '',
    })
  }
  expect(outbound).not.toHaveBeenCalled()
  expect(model).not.toHaveBeenCalled()
})
