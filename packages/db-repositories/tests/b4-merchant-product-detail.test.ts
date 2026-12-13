// B4-02: stored merchant product identity and lifecycle only, not a buyer projection.
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const key = (kind: number, n: number) => `b402000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const member = (tenant: number, user: number) => ({ tenantId: key(1, tenant), userId: key(2, user) })
const product = (n: number) => key(3, n)
const category = (n: number) => key(4, n)
const repository = () => import('../src/merchant-product-detail.ts')
let t: TestDb
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, status] of ['ACTIVE', 'ONBOARDING', 'SUSPENDED', 'CLOSED'].entries()) {
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
    VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0',$3)`,
        [key(1, i + 1), 'b4-detail-' + i, status],
      )
    }
    for (const n of [1, 2, 3, 4, 5, 6])
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [key(2, n), 'b4detail-' + n + '@example.test'])
    for (const [tn, un, role] of [
      [1, 1, 'EDITOR'],
      [1, 2, 'VIEWER'],
      [1, 3, 'SALES'],
      [1, 4, 'FINANCE'],
      [1, 5, 'EDITOR'],
      [2, 1, 'OWNER'],
      [3, 6, 'OWNER'],
      [4, 6, 'OWNER'],
    ] as const) {
      await tx.query(
        `INSERT INTO membership(tenant_id,user_id,role,status,suspended_at)
     VALUES ($1,$2,$3,$4,CASE WHEN $4='SUSPENDED' THEN now() END)`,
        [key(1, tn), key(2, un), role, un === 5 ? 'SUSPENDED' : 'ACTIVE'],
      )
    }
    for (const n of [1, 2]) await tx.query("INSERT INTO product_category(id,tenant_id,name_zh,slug) VALUES ($1,$2,'分类','fixture')", [category(n), key(1, n)])
    // Two tenants share the slug and SKU, never the product or category identity.
    for (const [tn, pn, cn, sku, model, name, slug, status] of [
      [1, 1, 1, 'SKU-L', 'MOD-01', '甲灯', 'lamp', 'ACTIVE'],
      [1, 2, null, null, null, '草稿灯', 'draft', 'DRAFT'],
      [1, 3, null, 'OLD', null, '停产灯', 'old', 'DISCONTINUED'],
      [2, 4, 2, 'SKU-L', 'MOD-02', '乙灯', 'lamp', 'DRAFT'],
      [3, 5, null, null, null, '暂停', 'suspended', 'DRAFT'],
      [4, 6, null, null, null, '关闭', 'closed', 'DRAFT'],
    ] as const) {
      await tx.query(
        `INSERT INTO product(id,tenant_id,category_id,sku,model_no,name_zh,slug,status,sort_order)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,25)`,
        [product(pn), key(1, tn), cn === null ? null : category(cn), sku, model, name, slug, status],
      )
    }
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

const admin = () => createDb(t.appDriver, { entry: 'admin' })
const lamp = { id: product(1), categoryId: category(1), sku: 'SKU-L', modelNo: 'MOD-01', nameZh: '甲灯', slug: 'lamp', status: 'ACTIVE' }

it('returns exactly the seven merchant fields and preserves nulls across all three stored product states', async () => {
  const { readMerchantProductDetail: read } = await repository()
  const db = admin()
  const editor = member(1, 1)
  expect(await read(db, editor, product(1))).toStrictEqual(lamp)
  expect(await read(db, editor, product(2))).toStrictEqual({
    id: product(2),
    categoryId: null,
    sku: null,
    modelNo: null,
    nameZh: '草稿灯',
    slug: 'draft',
    status: 'DRAFT',
  })
  expect(await read(db, editor, product(3))).toStrictEqual({
    id: product(3),
    categoryId: null,
    sku: 'OLD',
    modelNo: null,
    nameZh: '停产灯',
    slug: 'old',
    status: 'DISCONTINUED',
  })
})

it('uses read-only MEMBER access for sales and viewer roles with product.manage read but not write', async () => {
  const { readMerchantProductDetail: read } = await repository()
  const db = admin()
  const scope = vi.spyOn(db, 'asTenant')
  for (const who of [member(1, 2), member(1, 3)]) {
    scope.mockClear()
    expect(await read(db, who, product(1))).toStrictEqual(lamp)
    expect(scope).toHaveBeenCalled()
    for (const [ctx] of scope.mock.calls) expect(ctx).toMatchObject({ ...who, actor: 'MEMBER', readOnly: true })
  }
})

it('selects the correct tenant for a shared member and gives the same not_found for absent and foreign products', async () => {
  const { readMerchantProductDetail: read } = await repository()
  const db = admin()
  expect(await read(db, member(2, 1), product(4))).toStrictEqual({
    id: product(4),
    categoryId: category(2),
    sku: 'SKU-L',
    modelNo: 'MOD-02',
    nameZh: '乙灯',
    slug: 'lamp',
    status: 'DRAFT',
  })
  const missing = async (tn: number, pn: number) => {
    try {
      await read(db, member(tn, 1), product(pn))
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      expect(error.code).toBe('not_found')
      return error.toJSON()
    }
    throw new Error('Expected product not_found')
  }
  expect(await missing(1, 4)).toStrictEqual(await missing(1, 99))
  expect(await missing(2, 1)).toStrictEqual(await missing(2, 99))
})

it('denies finance, suspended or absent members, and owners of suspended or closed tenants', async () => {
  const { readMerchantProductDetail: read } = await repository()
  const db = admin()
  for (const [tn, un, pn] of [
    [1, 4, 1],
    [1, 4, 99],
    [1, 5, 1],
    [1, 6, 1],
    [3, 6, 5],
    [4, 6, 6],
  ] as const)
    await expect(read(db, member(tn, un), product(pn))).rejects.toMatchObject({ name: 'AppError', code: 'forbidden' })
})

it('rejects an invalid product or session UUID', async () => {
  const { readMerchantProductDetail: read } = await repository()
  const db = admin()
  const editor = member(1, 1)
  for (const [ctx, id] of [
    [editor, 'bad'],
    [{ ...editor, tenantId: 'bad' }, product(1)],
    [{ ...editor, userId: 'bad' }, product(1)],
  ] as const)
    await expect(async () => read(db, ctx, id)).rejects.toMatchObject({ name: 'AppError', code: 'invalid_input' })
})
