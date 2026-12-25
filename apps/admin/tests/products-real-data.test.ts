// #74 #75 #77 #78：计数来自实际条数；新建 SKU 填的参数落成事实；内容状态页读本租户产品、备注可存、租户隔离。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadContentSkus } from '@/app/products/content-states/load-skus'
import { buildDraftFactInputs, createEmptyNewSkuDraft } from '@/app/products/new-sku/new-sku-model'
import {
  createFactDraftSchema,
  createMerchantDraftFact,
  createMerchantProduct,
  patchProductBasicSchema,
  updateMerchantProductBasic,
} from '@/server/merchant-catalog-ledger'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'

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
    for (const input of inputs) {
      await createMerchantDraftFact(db, a, createFactDraftSchema.parse({ subjectType: 'PRODUCT', subjectId: product.id, ...input }))
    }
    await updateMerchantProductBasic(db, a, product.id, patchProductBasicSchema.parse({ status: 'ACTIVE', draftNote: 'first listing' }))
    await updateMerchantProductBasic(db, a, product.id, patchProductBasicSchema.parse({ nameZh: '筒灯二代', draftNote: 'renamed' }))

    const mine = await loadContentSkus(db, a)
    expect(mine.canWrite).toBe(true)
    expect(mine.skus).toHaveLength(1)
    expect(mine.skus[0]).toMatchObject({ sku: 'DL-1', draftNote: 'renamed', lifecycleState: 'ACTIVE', validUntil: null })
    expect(mine.skus[0]?.specs).toMatchObject([{ key: 'wattage', valueEn: '18 W', sourceStatus: 'MANUAL_PENDING_EVIDENCE' }])
    expect(mine.skus[0]?.packaging).toMatchObject({ grossWeightKg: 4.5, outerCartonDimensionsMm: { lengthMm: 400, widthMm: 300, heightMm: 200 } })

    expect((await loadContentSkus(db, b)).skus).toEqual([])
    await expect(updateMerchantProductBasic(db, b, product.id, { draftNote: 'x' })).rejects.toMatchObject({ code: 'not_found' })
  })
})
