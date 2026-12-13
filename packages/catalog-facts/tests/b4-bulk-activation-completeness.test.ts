// B4 批量上架：真正的单产品门禁作为对照；从同一工作室的导出重新读取状态，避免只测返回值。
import type { AuditEntry, AuditSink } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { type BrandAndCatalogStudio, createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

const tenantId = 'b4-bulk-fixture',
  owner = { type: 'USER', id: 'fixture-owner' } as const
type Action = Parameters<BrandAndCatalogStudio['batchOperateProducts']>[0]['action']
type Kind = 'ready' | 'below' | 'hero' | 'copy'
const pack = {
  unitLengthCm: 10,
  unitWidthCm: 10,
  unitHeightCm: 10,
  netWeightKg: 1,
  grossWeightKg: 1.5,
  pcsPerCarton: 2,
  cartonLengthCm: 30,
  cartonWidthCm: 20,
  cartonHeightCm: 20,
  cartonGrossWeightKg: 4,
}
function fixture() {
  const events: AuditEntry[] = []
  const audit: AuditSink = {
    async record(e) {
      events.push(e)
    },
  }
  const catalog = createCatalogFactsService({ audit }),
    studio = createBrandAndCatalogStudio({ catalogFacts: catalog, audit })
  const category = studio.upsertCategoryNode({ tenantId, code: 'fixture-other', names: { en: 'Other' }, parentId: null })
  function product(code: string, kind: Kind) {
    const side = kind === 'hero' ? 16 : 1600
    const hero = catalog.registerAsset({
      tenantId,
      sha256: 'fixture-image-' + code,
      width: side,
      height: side,
      origin: 'MERCHANT',
      hasThirdPartyWatermark: false,
    })
    const item = catalog.upsertProduct({
      tenantId,
      modelCode: code,
      categoryCode: 'lighting',
      variants: [{ sku: code + '-1', attributes: { output: { t: 'text', text: 'sample' } } }],
      primaryAssetId: hero.id,
    })
    if (kind !== 'copy')
      studio.upsertProductLocalizedCopy({
        tenantId,
        productId: item.id,
        primaryLocale: 'en',
        enabledLocales: ['en'],
        locale: 'en',
        copy: { title: 'Fixture', descriptionBody: 'Synthetic catalogue text.', bulletPoints: ['Test model'] },
      })
    if (kind !== 'below') studio.setProductPackagingAndLogistics(tenantId, item.id, pack)
    if (kind === 'below' || kind === 'hero' || kind === 'copy') studio.setProductPricePolicy(tenantId, item.id, { mode: 'INQUIRY_ONLY', currency: 'USD' })
    if (kind === 'hero' || kind === 'copy') studio.assignProductCategories(tenantId, item.id, [category.id])
    return item
  }
  const batch = (ids: readonly string[], action: Action = { kind: 'SET_STATUS', status: 'ACTIVE' }) =>
    studio.batchOperateProducts({ tenantId, actor: owner, productIds: ids, action })
  const csv = () => studio.exportProductsCatalogCsv(tenantId)
  // 测试夹具的这些字段中无逗号、引号或换行；不用待测返回值推断状态。
  const row = (id: string) => {
    const found = csv()
      .split(/\r?\n/)
      .slice(1)
      .map((line) => line.split(','))
      .find((parts) => parts[0] === id)
    if (!found) throw Error('目录中缺失夹具产品')
    return { category: found[2], status: found[3] }
  }
  return { events, category, studio, catalog, product, batch, csv, row }
}
const errorOf = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e,
  )
describe('B4 SET_STATUS/ACTIVE 与单产品完整度门禁一致', () => {
  it.each(['below', 'hero', 'copy'] as const)('单产品门禁和批量门禁都拒绝未就绪产品（%s），不记成功审计', async (kind) => {
    const f = fixture(),
      p = f.product('FIXTURE-A', kind)
    const ev = f.studio.evaluateProductCompleteness(tenantId, p.id)
    expect(ev.publishReady).toBe(false)
    if (kind === 'below') expect(ev.score).toBe(75)
    else expect(ev.missingItems).toContain(kind === 'hero' ? 'primary_image' : 'localized_copy')
    const before = f.csv(),
      audit = [...f.events]
    await expect(f.studio.activateProductWithGate(tenantId, owner, p.id)).rejects.toMatchObject({ code: 'gate_blocked' })
    expect.soft(await errorOf(f.batch([p.id]))).toMatchObject({ code: 'gate_blocked' })
    expect.soft(f.csv()).toBe(before)
    expect(f.events).toEqual(audit)
  })
  it.each(['ready-first', 'blocked-first'] as const)('混合批次全检后才允许写；顺序 %s 不影响原子性', async (order) => {
    const f = fixture(),
      good = f.product('FIXTURE-B', 'ready'),
      bad = f.product('FIXTURE-C', 'below')
    await f.batch([bad.id], { kind: 'SET_STATUS', status: 'ARCHIVED' })
    expect(f.row(bad.id).status).toBe('ARCHIVED')
    expect(f.studio.evaluateProductCompleteness(tenantId, good.id)).toMatchObject({ score: 80, publishReady: true })
    const before = f.csv(),
      audit = [...f.events]
    const ids = order === 'ready-first' ? [good.id, bad.id, good.id] : [bad.id, good.id, bad.id]
    expect.soft(await errorOf(f.batch(ids))).toMatchObject({ code: 'gate_blocked' })
    expect.soft(f.csv()).toBe(before)
    expect(f.events).toEqual(audit)
  })
  it('默认阈值恰好 80 的两个产品都上架，重复 ID 去重，只追加既有的一条批次审计', async () => {
    const f = fixture(),
      a = f.product('FIXTURE-D', 'ready'),
      b = f.product('FIXTURE-E', 'ready')
    for (const item of [a, b]) expect(f.studio.evaluateProductCompleteness(tenantId, item.id)).toMatchObject({ score: 80, publishReady: true })
    const count = f.events.length
    expect(await f.batch([a.id, b.id, a.id])).toEqual({ updatedCount: 2 })
    expect([f.row(a.id).status, f.row(b.id).status]).toEqual(['ACTIVE', 'ACTIVE'])
    expect(f.events.slice(count)).toEqual([
      {
        tenantId,
        actor: owner,
        action: 'catalog.product.batch_operate',
        targetType: 'product_batch',
        targetId: tenantId,
        metadata: { kind: 'SET_STATUS', updatedCount: 2 },
      },
    ])
  })
  it('已上架产品后续资料变得不完整，不会拦截同批次的合格新品', async () => {
    const f = fixture(),
      old = f.product('FIXTURE-F', 'ready'),
      next = f.product('FIXTURE-G', 'ready')
    expect((await f.studio.activateProductWithGate(tenantId, owner, old.id)).status).toBe('ACTIVE')
    f.catalog.upsertProduct({
      tenantId,
      productId: old.id,
      modelCode: old.modelCode,
      categoryCode: old.categoryCode,
      variants: old.variants,
      primaryAssetId: null,
    })
    expect(f.row(old.id).status).toBe('ACTIVE')
    expect(f.studio.evaluateProductCompleteness(tenantId, old.id).publishReady).toBe(false)
    const count = f.events.length
    expect(await f.batch([old.id, next.id, old.id])).toEqual({ updatedCount: 2 })
    expect([f.row(old.id).status, f.row(next.id).status]).toEqual(['ACTIVE', 'ACTIVE'])
    expect(f.events.slice(count).map((e) => e.action)).toEqual(['catalog.product.batch_operate'])
  })
  it('尚有下架产品不合格时，归档、移动分类、标记翻译仍沿用原行为', async () => {
    const f = fixture(),
      p = f.product('FIXTURE-H', 'below')
    expect(await f.batch([p.id, p.id], { kind: 'SET_STATUS', status: 'ARCHIVED' })).toEqual({ updatedCount: 1 })
    expect(await f.batch([p.id], { kind: 'MOVE_CATEGORY', categoryId: f.category.id })).toEqual({ updatedCount: 1 })
    expect(await f.batch([p.id], { kind: 'MARK_TRANSLATION_NEEDED', targetLocales: ['zh-TW'] })).toEqual({ updatedCount: 1 })
    expect(f.row(p.id)).toEqual({ status: 'ARCHIVED', category: f.category.code })
    const snapshot = f.studio.saveProductVersionSnapshot(tenantId, owner.id, p.id)
    expect(snapshot.staleLocales).toContain('zh-TW')
  })
  it('不存在的批次目标保持 not_found，所有产品及审计不变', async () => {
    const f = fixture(),
      p = f.product('FIXTURE-I', 'below'),
      q = f.product('FIXTURE-J', 'ready')
    const before = f.csv(),
      audit = [...f.events]
    await expect(f.batch([p.id, q.id, 'fixture-absent'])).rejects.toMatchObject({ code: 'not_found' })
    expect(f.csv()).toBe(before)
    expect(f.events).toEqual(audit)
  })
})
