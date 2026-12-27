// #74 #75 #77 #78：计数来自实际条数；新建 SKU 填的参数落成事实；内容状态页读本租户产品、备注可存、租户隔离。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PATCH } from '@/app/api/merchant/products/[productId]/basic/route'
import { POST } from '@/app/api/merchant/products/route'
import { loadContentSkus } from '@/app/products/content-states/load-skus'
import { buildDraftFactInputs, createEmptyNewSkuDraft } from '@/app/products/new-sku/new-sku-model'
import { unconfirmedSpecsText } from '@/lib/product-listing-refusal'
import {
  confirmMerchantDraftFact,
  createFactDraftSchema,
  createMerchantDraftFact,
  createMerchantProduct,
  patchProductBasicSchema,
  rejectMerchantDraftFact,
  updateMerchantProductBasic,
} from '@/server/merchant-catalog-ledger'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'

const mocks = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => mocks.session, requireSession: async () => mocks.session }))

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
const owners: { tenantId: string; userId: string }[] = []

async function id(sql: string, params: unknown[] = []): Promise<string> {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return String((await tx.query<{ id: string }>(sql, params)).rows[0]?.id)
  })
}

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  mocks.getDb.mockResolvedValue(db)
  for (const slug of ['shop-pa', 'shop-pb']) {
    const tenantId = await id(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`o@${slug}.test`])
    await id("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE') RETURNING id", [tenantId, userId])
    owners.push({ tenantId, userId })
  }
}, 120_000)
afterAll(() => tdb?.close())

describe('products pages on real data', () => {
  it('stores the new-SKU parameters as facts and shows them, with the saved note, only to the owning tenant', async () => {
    const [a, b] = owners
    if (!a || !b) throw new Error('seed')
    const product = await createMerchantProduct(db, a, { nameZh: '筒灯', slug: 'dl-1', sku: 'DL-1', status: 'DRAFT' })
    const inputs = buildDraftFactInputs({ ...createEmptyNewSkuDraft(), specs: { wattage: '18' }, grossWeightKg: '4.5', cartonDimensionsMm: '400x300x200' })
    const facts = []
    for (const input of inputs) {
      facts.push(await createMerchantDraftFact(db, a, createFactDraftSchema.parse({ subjectType: 'PRODUCT', subjectId: product.id, ...input })))
    }
    // D-27: no page can put it live while a spec is still waiting for confirmation, whatever form asks
    mocks.session = a
    const list = () =>
      PATCH(
        new Request('https://admin.neutral-host.test/api/x', {
          method: 'PATCH',
          headers: { origin: 'https://admin.neutral-host.test', 'content-type': 'application/json' },
          body: JSON.stringify({ status: 'ACTIVE' }),
        }),
        { params: Promise.resolve({ productId: product.id }) },
      )
    const refused = await list()
    expect(refused.status).toBe(409)
    expect(await refused.clone().json()).toMatchObject({ reason: 'specs_unconfirmed', specs: expect.arrayContaining(['wattage']) })
    expect(await unconfirmedSpecsText(refused, 'en')).toContain('Rated Wattage')
    const waiting = (await loadContentSkus(db, a)).skus[0]
    expect(waiting?.lifecycleState).toBe('DRAFT_OFFLINE')
    expect(waiting?.specs).toMatchObject([{ key: 'wattage', valueEn: '18 W', sourceStatus: 'MANUAL_PENDING_EVIDENCE' }])
    for (const fact of facts.slice(1)) await confirmMerchantDraftFact(db, a, fact.id)
    expect((await list()).status).toBe(409)
    await rejectMerchantDraftFact(db, a, facts[0]?.id ?? '', 'typo')
    const [again] = inputs
    if (!again) throw new Error('no spec')
    const corrected = await createMerchantDraftFact(db, a, createFactDraftSchema.parse({ subjectType: 'PRODUCT', subjectId: product.id, ...again }))
    await confirmMerchantDraftFact(db, a, corrected.id)
    await updateMerchantProductBasic(db, a, product.id, patchProductBasicSchema.parse({ status: 'ACTIVE', draftNote: 'first listing' }))
    await updateMerchantProductBasic(db, a, product.id, patchProductBasicSchema.parse({ nameZh: '筒灯二代', draftNote: 'renamed' }))

    const mine = await loadContentSkus(db, a)
    expect(mine.canWrite).toBe(true)
    expect(mine.skus).toHaveLength(1)
    expect(mine.skus[0]).toMatchObject({ sku: 'DL-1', draftNote: 'renamed', lifecycleState: 'ACTIVE', validUntil: null })
    expect(mine.skus[0]?.specs).toMatchObject([{ key: 'wattage', valueEn: '18 W', sourceStatus: 'VERIFIED_FACT' }])
    expect(mine.skus[0]?.packaging).toMatchObject({ grossWeightKg: 4.5, outerCartonDimensionsMm: { lengthMm: 400, widthMm: 300, heightMm: 200 } })

    expect((await loadContentSkus(db, b)).skus).toEqual([])
    await expect(updateMerchantProductBasic(db, b, product.id, { draftNote: 'x' })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('D-27: a product without a confirmed spec can be neither created live nor put live', async () => {
    const [a] = owners
    if (!a) throw new Error('seed')
    mocks.session = a
    const call = (method: string, body: unknown) =>
      new Request('https://admin.neutral-host.test/api/x', {
        method,
        headers: { origin: 'https://admin.neutral-host.test', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const count = () => id("SELECT count(*)::text AS id FROM product WHERE slug LIKE 'bare-%'")
    const created = await POST(call('POST', { nameZh: '空产品', slug: 'bare-1', status: 'ACTIVE' }))
    expect(created.status).toBe(409)
    expect(await created.clone().json()).toMatchObject({ reason: 'specs_unconfirmed', specs: [] })
    expect(await unconfirmedSpecsText(created, 'en')).toContain('no confirmed specs')
    expect(await count()).toBe('0')

    const draft = await POST(call('POST', { nameZh: '空产品', slug: 'bare-2' }))
    expect(draft.status).toBe(201)
    const { product } = (await draft.json()) as { product: { id: string } }
    const list = () => PATCH(call('PATCH', { status: 'ACTIVE' }), { params: Promise.resolve({ productId: product.id }) })
    const status = () => id('SELECT status AS id FROM product WHERE id = $1', [product.id])
    expect((await list()).status).toBe(409)
    // a title and description, all the product form can save, do not stand in for a spec
    await id(
      "INSERT INTO product_copy (tenant_id, product_id, locale, title, description, author_type, edited_by) VALUES ($1, $2, 'en', 'Lamp', 'A lamp', 'USER', $3) RETURNING product_id AS id",
      [a.tenantId, product.id, a.userId],
    )
    expect((await list()).status).toBe(409)
    // a confirmed price says nothing about the product itself
    const confirm = async (attributeKey: string, value: unknown) =>
      confirmMerchantDraftFact(
        db,
        a,
        (await createMerchantDraftFact(db, a, createFactDraftSchema.parse({ subjectType: 'PRODUCT', subjectId: product.id, attributeKey, value }))).id,
      )
    await confirm('public_price', { t: 'number', n: 9 })
    expect((await list()).status).toBe(409)
    expect(await status()).toBe('DRAFT')
    await confirm('wattage', { t: 'number', n: 9, unit: 'W' })
    expect((await list()).status).toBe(200)
    expect(await status()).toBe('ACTIVE')
  })
})
