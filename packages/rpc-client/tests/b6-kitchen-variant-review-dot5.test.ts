// B6-03/06, B1-09, B4-03, B2-03/05/14. Synthetic, local, no material certification or publication.
// The parser groups by model. The fixture explicitly picks each variant by the SKU cell on that row.
// There is no automatic parser → PIM bridge or persisted row locator asserted here.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import type { LedgerFactEntry, ProductCatalogItem } from '@platform/catalog-facts'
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

it('同款两种货号逆序补表：一个只改主体，另一个只改食品接触清单，分开采纳且不动对照款', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  const outside = vi.fn(() => {
    throw Error('No external request in the kitchen fixture')
  })
  vi.stubGlobal('fetch', outside)
  const now = () => new Date('2026-12-14T06:18:00Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, parser, industryRegistry: registry, adapters } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.73'
  const otp = await tenancy.requestLoginOtp({ email: 'editor@kitchen.example', ip })
  if (!otp.codeForLocalDevOnly) throw Error('Expected a local fixture')
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    userId: randomUUID(),
    tenantSlug: 'fixture-kitchen',
    tenantName: 'Fixture Kitchen',
    idempotencyKey: 'register-fixture-kitchen',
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
  const categoryCode = 'kitchen_appliance'
  const body = 'material',
    contact = 'food_contact_material'
  function readFile(fileName: string, rows: string[], cellCount: number) {
    const csvText = ['型号,SKU,主体材质,接触食品材质', ...rows].join('\r\n')
    const bytes = new TextEncoder().encode(csvText)
    const file = parser.inspectAndRegisterUpload({
      tenantId,
      fileName,
      declaredMime: 'text/csv',
      categoryHint: 'PRODUCT_CATALOG',
      headerBytes: bytes,
      sizeBytes: bytes.length,
      bodyTextOrBytes: bytes,
    })
    const input = { registry, packCode: 'appliance', subcategoryCode: categoryCode, csvText }
    const suggestions = parser.suggestTableColumnMappings(input)
    const confirmedMapping = { SKU: 'model_number', 主体材质: body, 接触食品材质: contact }
    expect(Object.fromEntries(suggestions.map((c) => [c.headerName, c.suggestedAttributeKey]))).toMatchObject(confirmedMapping)
    const parsed = parser.importProductTable({ ...input, tenantId, fileId: file.id, modelColumn: '型号', confirmedMapping })
    expect(parsed.discardedWithoutProvenance).toBe(0)
    const { accepted, discardedCount } = parser.filterValidCandidateFacts(parsed.modelGroups.flatMap((g) => g.facts))
    expect(discardedCount).toBe(0)
    expect(accepted).toHaveLength(cellCount)
    const skus = accepted.filter((f) => f.attributeKey === 'model_number')
    function pick(sku: string, key: string) {
      const skuCell = skus.find((f) => f.value.t === 'text' && f.value.text === sku)
      const row = skuCell?.provenance.rowOrRegion?.match(/^row:(\d+):SKU$/)?.[1]
      if (!skuCell || !row) throw Error('Missing SKU: ' + sku)
      const column = key === body ? '主体材质' : '接触食品材质'
      const cell = accepted.find((f) => f.provenance.rowOrRegion === 'row:' + row + ':' + column)
      if (!cell) throw Error('Missing ' + column + ' for ' + sku)
      expect(cell).toMatchObject({ subjectRef: skuCell.subjectRef, attributeKey: key, provenance: { sourceFileId: file.id } })
      return cell
    }
    return { pick, skus, groups: parsed.modelGroups, fileId: file.id }
  }
  const first = readFile('kitchen.csv', ['Duo,DU-A,Aluminium,"Glass, Silicone"', 'Solo,SO-C,Ceramic,Glass', 'Duo,DU-B,Steel,Borosilicate；Silicone'], 9)
  const products: ProductCatalogItem[] = []
  for (const group of first.groups) {
    const variants = first.skus
      .filter((s) => s.subjectRef === group.modelCode)
      .map((s) => {
        if (s.value.t !== 'text') throw Error('Text SKU required')
        return { sku: s.value.text, attributes: {} }
      })
    expect(variants).toHaveLength(group.variantCount)
    products.push(await client.call<ProductCatalogItem>('products.upsert', { modelCode: group.modelCode, categoryCode, variants }))
  }
  expect(products.map((p) => [p.modelCode, p.variants.map((v) => v.sku)])).toEqual([
    ['Duo', ['DU-A', 'DU-B']],
    ['Solo', ['SO-C']],
  ])
  async function propose(sheet: typeof first, sku: string, key: string, expected: FactValue) {
    const cell = sheet.pick(sku, key)
    expect(products.find((p) => p.modelCode === cell.subjectRef)?.variants.map((v) => v.sku)).toContain(sku)
    expect(cell.value).toEqual(expected)
    const input = { subjectType: 'VARIANT', subjectId: sku, attributeKey: key, value: cell.value, sourceKind: 'FILE_EXTRACTED', sourceFileId: sheet.fileId }
    const draft = await client.call<LedgerFactEntry>('facts.createDraft', input)
    expect(draft).toMatchObject({ ...input, status: 'DRAFT', riskLevel: key === contact ? 'HIGH' : 'MEDIUM', evidence: null })
    return draft
  }
  async function approve(draft: LedgerFactEntry, proof: string | null, prior?: LedgerFactEntry) {
    const evidence = proof ? { evidenceFileId: proof, modelMatched: true, holderMatched: true } : null
    const result = await client.call<{ confirmed: LedgerFactEntry; supersededFactId: string | null }>('facts.confirm', {
      factId: draft.id,
      confirmedAtIso: now().toISOString(),
      ...(evidence ? { evidence } : {}),
    })
    expect(result.supersededFactId).toBe(prior?.id ?? null)
    expect(result.confirmed).toMatchObject({ ...draft, status: 'CONFIRMED', confirmedByUserId: owner.userId, confirmedAtIso: now().toISOString(), evidence })
  }
  const text = (value: string): FactValue => ({ t: 'text', text: value })
  const list = (...items: string[]): FactValue => ({ t: 'list', items })
  const a = await propose(first, 'DU-A', body, text('Aluminium'))
  const aFood = await propose(first, 'DU-A', contact, list('Glass', 'Silicone'))
  const b = await propose(first, 'DU-B', body, text('Steel'))
  const bFood = await propose(first, 'DU-B', contact, list('Borosilicate', 'Silicone'))
  const c = await propose(first, 'SO-C', body, text('Ceramic'))
  const cFood = await propose(first, 'SO-C', contact, list('Glass'))
  for (const item of [a, b, c]) await approve(item, null)
  for (const item of [aFood, bFood, cFood]) await approve(item, 'report-' + item.subjectId)
  async function current(...facts: LedgerFactEntry[]) {
    const subjectId = facts[0]?.subjectId
    const actual = await client.call<FactRecord[]>('facts.list', { subjectType: 'VARIANT', subjectId })
    expect(actual).toHaveLength(facts.length)
    for (const f of facts)
      expect(actual.find((v) => v.id === f.id)).toMatchObject({
        status: 'CONFIRMED',
        subjectId,
        attributeKey: f.attributeKey,
        value: f.value,
        riskLevel: f.riskLevel,
      })
  }
  const patch = readFile('changes.csv', ['Duo,DU-B,,Glass；Rubber', 'Duo,DU-A,Steel,'], 4)
  expect(patch.fileId).not.toEqual(first.fileId)
  const changeB = await propose(patch, 'DU-B', contact, list('Glass', 'Rubber'))
  const changeA = await propose(patch, 'DU-A', body, text('Steel'))
  await current(a, aFood)
  await current(b, bFood)
  await approve(changeA, null, a)
  await current(changeA, aFood)
  await current(b, bFood)
  await approve(changeB, 'revised-DU-B', bFood)
  await current(changeA, aFood)
  await current(b, changeB)
  await current(c, cFood)
  for (const p of products) expect(await client.call('facts.list', { subjectType: 'PRODUCT', subjectId: p.id })).toEqual([])
  // These exported fixture values contain no CSV delimiters: lists are joined with semicolon-space.
  const { csv } = await client.call<{ csv: string }>('facts.exportCsv')
  const [header, ...lines] = csv.trimEnd().split(/\r?\n/)
  if (!header) throw Error('Missing ledger')
  const cols = header.split(',')
  const entries = lines.map((line) => Object.fromEntries(line.split(',').map((v, i) => [cols[i], v])))
  expect(entries).toHaveLength(8)
  function check(f: LedgerFactEntry, value: string, proof: string, next?: LedgerFactEntry) {
    expect(entries.find((row) => row.id === f.id)).toMatchObject({
      subjectId: f.subjectId,
      subjectType: 'VARIANT',
      attributeKey: f.attributeKey,
      value,
      sourceFileId: f.sourceFileId,
      evidenceFileId: proof,
      confirmedByUserId: owner.userId,
      status: next ? 'SUPERSEDED' : 'CONFIRMED',
      supersededByFactId: next?.id ?? '',
    })
  }
  check(a, 'Aluminium', '', changeA)
  check(aFood, 'Glass; Silicone', 'report-DU-A')
  check(b, 'Steel', '')
  check(bFood, 'Borosilicate; Silicone', 'report-DU-B', changeB)
  check(c, 'Ceramic', '')
  check(cFood, 'Glass', 'report-SO-C')
  check(changeA, 'Steel', '')
  check(changeB, 'Glass; Rubber', 'revised-DU-B')
  expect(outside).not.toHaveBeenCalled()
})
