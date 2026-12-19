// B1-09 × B2-02/03/14 × B4-02/07/12. Explicit CSV → PIM handoff and HTML readback only.
// The merchant sets a review deadline for a fact, not an end date for any customer's warranty.
import { createBrandAndCatalogStudio, createCatalogFactsService, type LedgerFactEntry } from '@platform/catalog-facts'
import type { AuditEntry } from '@platform/core'
import { createDefaultIndustryRegistry } from '@platform/industry-packs'
import { createIntakeParserEngine } from '@platform/parser'
import { expect, it } from 'vitest'

const tenantId = 'lighting-fixture'
const actor = { type: 'USER', id: 'catalog-owner' } as const
const attributeKey = 'warranty_months'
const months = (n: number) => ({ t: 'number' as const, n, unit: 'months' })
const locales = ['en', 'zh-CN'] as const
const expiry = '2026-12-15'

it('逐款确认新表的质保期，双语规格书优先用有效型号特例，到期回退更新后的企业默认值', async () => {
  const events: AuditEntry[] = []
  const audit = {
    async record(event: AuditEntry) {
      events.push(event)
    },
  }
  const ledger = createCatalogFactsService({ audit })
  const reader = ledger.readerForTenant(tenantId)
  const studio = createBrandAndCatalogStudio({ catalogFacts: ledger, audit })
  const parser = createIntakeParserEngine()
  const registry = createDefaultIndustryRegistry()
  const categoryCode = 'commercial_lighting'
  const make = (modelCode: string) => ledger.upsertProduct({ tenantId, modelCode, categoryCode, variants: [{ sku: modelCode, attributes: {} }] })
  const a = make('Lamp-A')
  const b = make('Lamp-B')
  const products = [a, b]
  const heading = (model: string, locale: string) => model + (locale === 'en' ? ' Downlight' : ' 筒灯')
  for (const product of products) {
    studio.setProductParentAttributes(tenantId, product.id, { [attributeKey]: months(6) })
    for (const locale of locales) {
      const title = heading(product.modelCode, locale)
      studio.upsertProductLocalizedCopy({
        tenantId,
        productId: product.id,
        locale,
        enabledLocales: locales,
        primaryLocale: 'en',
        copy: { title, descriptionBody: title, bulletPoints: [title] },
      })
    }
  }

  async function proposeSheet(fileName: string, rows: string[], deadline?: string) {
    const header = 'Warranty (years)'
    const csvText = ['Model,' + header, ...rows].join('\r\n')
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
    const sheet = { registry, packCode: 'lighting', subcategoryCode: categoryCode, csvText }
    const key = parser.suggestTableColumnMappings(sheet).find((column) => column.headerName === header)?.suggestedAttributeKey
    if (key !== attributeKey) throw Error('Missing warranty column mapping')
    const parsed = parser.importProductTable({ ...sheet, tenantId, fileId: file.id, modelColumn: 'Model', confirmedMapping: { [header]: key } })
    const { accepted } = parser.filterValidCandidateFacts(parsed.modelGroups.flatMap((group) => group.facts))
    expect(accepted).toHaveLength(rows.length)
    const drafts = new Map<string, LedgerFactEntry>()
    for (const item of accepted) {
      const product = products.find((entry) => entry.modelCode === item.subjectRef)
      if (!product) throw Error('Unknown model')
      const line = rows.findIndex((row) => row.startsWith(product.modelCode + ',')) + 2
      expect(item.provenance).toMatchObject({ sourceKind: 'UPLOADED_FILE', sourceFileId: file.id, rowOrRegion: 'row:' + line + ':' + header })
      const draft = await ledger.createCandidateFact({
        tenantId,
        actor,
        subjectType: item.subjectType,
        subjectId: product.id,
        attributeKey: item.attributeKey,
        value: item.value,
        sourceKind: 'FILE_EXTRACTED',
        sourceFileId: item.provenance.sourceFileId,
        validUntil: product.id === a.id ? deadline : null,
      })
      expect(draft).toMatchObject({ status: 'DRAFT', subjectType: 'PRODUCT', attributeKey, sourceFileId: file.id, confirmedByUserId: null })
      drafts.set(product.id, draft)
    }
    return {
      fileId: file.id,
      forProduct(id: string, n: number) {
        const draft = drafts.get(id)
        if (!draft) throw Error('Missing draft')
        expect(draft.value).toEqual(months(n))
        return draft
      },
    }
  }

  const company = (n: number) =>
    ledger.createCandidateFact({
      tenantId,
      actor,
      attributeKey,
      subjectType: 'COMPANY',
      subjectId: null,
      sourceKind: 'MERCHANT_INPUT',
      value: months(n),
    })
  let time = Date.parse('2026-12-14T09:00:00Z')
  async function confirm(draft: LedgerFactEntry, previous: LedgerFactEntry | null) {
    time += 1000
    const confirmedAtIso = new Date(time).toISOString()
    const result = await ledger.confirmFact({ tenantId, actor, factId: draft.id, confirmedAtIso })
    expect(result.supersededFactId).toBe(previous?.id ?? null)
    expect(result.confirmed).toMatchObject({ ...draft, status: 'CONFIRMED', confirmedByUserId: actor.id, confirmedAtIso })
  }

  // Supply both scopes in both orders. The caller never picks the winner or filters out expired facts.
  async function sheets(expectedA: number, expectedB: number) {
    const defaults = await reader.confirmedFor('COMPANY', null)
    expect(defaults).toHaveLength(1)
    for (const [product, expected] of [
      [a, expectedA],
      [b, expectedB],
    ] as const) {
      const specific = await reader.confirmedFor('PRODUCT', product.id)
      for (const confirmedFacts of [
        [...defaults, ...specific],
        [...specific, ...defaults],
      ]) {
        for (const locale of locales) {
          const { html } = studio.generateProductDatasheetHtml({
            tenantId,
            productId: product.id,
            locale,
            today: new Date(time).toISOString().slice(0, 10),
            confirmedFacts,
            verificationUrl: 'https://catalog.example.invalid/' + product.id,
          })
          expect(html).toContain('<html lang="' + locale + '">')
          expect(html).toContain('<h1>' + heading(product.modelCode, locale) + '</h1>')
          const rows = Array.from(html.matchAll(/<tr><th>([^<]+)<\/th><td>([^<]+)<\/td><\/tr>/g), (match) => match.slice(1))
          expect(rows).toEqual([[attributeKey, expected + ' months']])
        }
      }
    }
  }

  const initialDefault = await company(12)
  await confirm(initialDefault, null)
  const first = await proposeSheet('spring.csv', ['Lamp-A,2'])
  const prior = first.forProduct(a.id, 24)
  await confirm(prior, null)
  await sheets(24, 12)
  const revised = await proposeSheet('autumn.csv', ['Lamp-B,42 months', 'Lamp-A,3'], expiry)
  expect(revised.fileId).not.toBe(first.fileId)
  const special = revised.forProduct(a.id, 36)
  const other = revised.forProduct(b.id, 42)
  await sheets(24, 12)
  const newDefault = await company(18)
  await confirm(newDefault, initialDefault)
  await sheets(24, 18)
  await confirm(special, prior)
  await sheets(36, 18)

  // Check the historical file and its replacement pointer, not just the text on the latest sheet.
  const exportRows = ledger.exportFactsCsv(tenantId).split(/\r?\n/)
  const columns = exportRows.shift()?.split(',') ?? []
  const byId = new Map(
    exportRows.map((line) => {
      const cells = line.split(',') // All fixture fields are single-line, comma-free values.
      expect(cells).toHaveLength(columns.length)
      const row = Object.fromEntries(columns.map((key, i) => [key, cells[i]]))
      return [row.id, row] as const
    }),
  )
  expect(byId.size).toBe(5)
  expect(byId.get(prior.id)).toMatchObject({ status: 'SUPERSEDED', sourceFileId: first.fileId, supersededByFactId: special.id, value: '24 months' })
  expect(byId.get(special.id)).toMatchObject({ status: 'CONFIRMED', sourceFileId: revised.fileId, subjectId: a.id, validUntil: expiry, value: '36 months' })
  expect(byId.get(other.id)).toMatchObject({ status: 'DRAFT', sourceFileId: revised.fileId, subjectId: b.id, confirmedByUserId: '', value: '42 months' })
  time = Date.parse(expiry + 'T00:00:00Z')
  expect(await reader.confirmedFor('PRODUCT', a.id)).toMatchObject([{ id: special.id, status: 'CONFIRMED', validUntil: expiry }])
  await sheets(18, 18)
  await confirm(other, null)
  await sheets(18, 42)
  expect(events.filter((e) => e.action === 'fact.confirm').map((e) => e.targetId)).toEqual([initialDefault.id, prior.id, newDefault.id, special.id, other.id])
})
