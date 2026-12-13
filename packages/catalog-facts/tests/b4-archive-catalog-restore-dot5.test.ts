// B4-03/06/07/08/09/13 + B2-03: the product snapshot and the ledger have distinct histories.
// Local PIM only. The operator explicitly saves versions and supplies current ledger facts to the HTML generator.
import { afterEach, expect, it, vi } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type ProductVariantInput } from '../src/index.ts'

const tenantId = 'fixture-catalog'
const actor = { type: 'USER', id: 'fixture-operator' } as const
const locales = ['en', 'zh-CN'] as const
const original = { en: 'Desk lamp', 'zh-CN': '台灯' }
const revision = { en: 'Portable lamp', 'zh-CN': '便携灯' }
const unrelated = { en: 'Wall lamp', 'zh-CN': '壁灯' }

function variant(sku: string, cct: string): ProductVariantInput {
  return { sku, attributes: { color_temperature_cct: { t: 'list', items: [cct] } } }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it('从归档恢复首版目录、SKU 和双语文案时，规格书仍按最新确认光通量生成，另一商品不变', async () => {
  const outbound = vi.fn(() => {
    throw new Error('Only local catalogue services are used')
  })
  vi.stubGlobal('fetch', outbound)
  let time = '2026-12-13T09:00:00.000Z'
  const audit = { async record() {} }
  const ledger = createCatalogFactsService({ audit })
  const reader = ledger.readerForTenant(tenantId)
  const studio = createBrandAndCatalogStudio({ catalogFacts: ledger, audit, now: () => new Date(time) })
  const category = studio.upsertCategoryNode({ tenantId, code: 'lighting', names: { en: 'Lighting' }, parentId: null })
  function photo(hex: string) {
    return ledger.registerAsset({ tenantId, sha256: hex.repeat(64), width: 1600, height: 1600, origin: 'MERCHANT', hasThirdPartyWatermark: false }).id
  }
  function describeProduct(productId: string, titles: typeof original) {
    for (const locale of locales) {
      const title = titles[locale]
      studio.upsertProductLocalizedCopy({
        tenantId,
        productId,
        locale,
        primaryLocale: 'en',
        enabledLocales: locales,
        copy: { title, descriptionBody: title + ' · Fixture', bulletPoints: [title + ' · Studio'] },
      })
    }
  }
  async function activate(modelCode: string, primaryAssetId: string, variants: ProductVariantInput[], titles: typeof original) {
    const product = ledger.upsertProduct({ tenantId, modelCode, categoryCode: category.code, primaryAssetId, variants })
    describeProduct(product.id, titles)
    studio.assignProductCategories(tenantId, product.id, [category.id])
    studio.setProductPricePolicy(tenantId, product.id, { mode: 'INQUIRY_ONLY', currency: 'USD' })
    expect(studio.evaluateProductCompleteness(tenantId, product.id).publishReady).toBe(true)
    const active = await studio.activateProductWithGate(tenantId, actor, product.id)
    expect(active.status).toBe('ACTIVE')
    return active.id
  }
  async function confirmFlux(subjectId: string, n: number, predecessor: string | null = null) {
    const draft = await ledger.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId,
      attributeKey: 'luminous_flux',
      sourceKind: 'MERCHANT_INPUT',
      value: { t: 'number', n, unit: 'lm' },
    })
    const saved = await ledger.confirmFact({ tenantId, actor, factId: draft.id, confirmedAtIso: time })
    expect(saved).toMatchObject({ supersededFactId: predecessor, confirmed: { id: draft.id, status: 'CONFIRMED', subjectId, confirmedByUserId: actor.id } })
    return draft.id
  }
  const firstImage = photo('a'),
    secondImage = photo('b'),
    otherImage = photo('c')
  const a = await activate('Desk', firstImage, [variant('Desk-Warm', '3000 K'), variant('Desk-Cool', '4000 K')], original)
  const b = await activate('Wall', otherImage, [variant('Wall-Warm', '2700 K')], unrelated)
  const oldFlux = await confirmFlux(a, 760)
  const otherFlux = await confirmFlux(b, 540)
  const save = (productId: string) => studio.saveProductVersionSnapshot(tenantId, actor.id, productId)
  const first = save(a)
  const control = save(b)
  expect(first).toMatchObject({ version: 1, product: { status: 'ACTIVE', primaryAssetId: firstImage } })
  const catalogue = () => studio.exportProductsCatalogCsv(tenantId)
  const matrix = (productId: string) => studio.buildVariantComparisonMatrix(tenantId, productId)
  const firstExport = catalogue()
  // These synthetic identifiers contain no CSV delimiters. Match full rows, not the position of each product.
  const row = (productId: string) =>
    catalogue()
      .split(/\r?\n/)
      .find((line) => line.startsWith(productId + ','))
  expect(row(a)).toBe([a, 'Desk', 'lighting', 'ACTIVE', '2', 'Desk-Warm;Desk-Cool', firstImage].join(','))
  expect(row(b)).toBe([b, 'Wall', 'lighting', 'ACTIVE', '1', 'Wall-Warm', otherImage].join(','))
  const initialMatrix = matrix(a)
  expect(initialMatrix).toStrictEqual({
    columns: ['color_temperature_cct'],
    rows: [
      { sku: 'Desk-Warm', mergedAttributes: { color_temperature_cct: { t: 'list', items: ['3000 K'] } } },
      { sku: 'Desk-Cool', mergedAttributes: { color_temperature_cct: { t: 'list', items: ['4000 K'] } } },
    ],
    differingAttributeKeys: ['color_temperature_cct'],
  })
  async function sheets(productId: string, titles: typeof original, expectedId: string, lumens: number) {
    const confirmedFacts = await reader.confirmedFor('PRODUCT', productId)
    expect(confirmedFacts.map((fact) => fact.id)).toEqual([expectedId])
    const pages: string[] = []
    for (const locale of locales) {
      const { html } = studio.generateProductDatasheetHtml({
        tenantId,
        productId,
        locale,
        today: time.slice(0, 10),
        confirmedFacts,
        verificationUrl: 'https://fixture.example.test/verify/' + productId,
      })
      const title = titles[locale]
      expect(html).toContain('<html lang="' + locale + '">')
      expect(html).toContain('<h1>' + title + '</h1>')
      expect(html).toContain('<p>' + title + ' · Fixture</p>')
      expect(html).toContain('<li>' + title + ' · Studio</li>')
      const rows = [...html.matchAll(/<tr><th>([^<]+)<\/th><td>([^<]+)<\/td><\/tr>/g)]
      expect(rows.map(([, key, value]) => [key, value])).toStrictEqual([['luminous_flux', lumens + ' lm']])
      pages.push(html)
    }
    return pages
  }
  await sheets(a, original, oldFlux, 760)
  const secondProduct = { row: row(b), matrix: matrix(b), sheets: await sheets(b, unrelated, otherFlux, 540) }
  async function expectControlUnchanged() {
    expect({ row: row(b), matrix: matrix(b), sheets: await sheets(b, unrelated, otherFlux, 540) }).toStrictEqual(secondProduct)
    expect(studio.listProductVersions(tenantId, b)).toStrictEqual([control])
  }

  time = '2026-12-13T09:01:00.000Z'
  expect(await studio.batchOperateProducts({ tenantId, actor, productIds: [a], action: { kind: 'SET_STATUS', status: 'ARCHIVED' } })).toEqual({
    updatedCount: 1,
  })
  ledger.upsertProduct({
    tenantId,
    productId: a,
    modelCode: 'Desk',
    categoryCode: category.code,
    primaryAssetId: secondImage,
    variants: [variant('Desk-Daylight', '5000 K')],
  })
  describeProduct(a, revision)
  const second = save(a)
  expect(second).toMatchObject({ version: 2, product: { status: 'ARCHIVED', primaryAssetId: secondImage } })
  expect(row(a)).toBe([a, 'Desk', 'lighting', 'ARCHIVED', '1', 'Desk-Daylight', secondImage].join(','))
  expect(matrix(a).rows).toStrictEqual([{ sku: 'Desk-Daylight', mergedAttributes: { color_temperature_cct: { t: 'list', items: ['5000 K'] } } }])
  await sheets(a, revision, oldFlux, 760)

  // The corrected measurement post-dates BOTH snapshots. A catalogue restore must not undo it.
  time = '2026-12-13T09:02:00.000Z'
  const latestFlux = await confirmFlux(a, 840, oldFlux)
  await sheets(a, revision, latestFlux, 840)
  await expectControlUnchanged()
  time = '2026-12-13T09:03:00.000Z'
  studio.restoreProductVersion(tenantId, actor.id, a, first.version)
  expect(catalogue()).toBe(firstExport)
  expect(matrix(a)).toStrictEqual(initialMatrix)
  expect(studio.evaluateProductCompleteness(tenantId, a).publishReady).toBe(true)
  expect(studio.listProductVersions(tenantId, a).slice(0, 2)).toStrictEqual([first, second])
  expect((await reader.getMany([oldFlux])).get(oldFlux)?.status).toBe('SUPERSEDED')
  await sheets(a, original, latestFlux, 840)
  await expectControlUnchanged()
  expect(outbound).not.toHaveBeenCalled()
})
