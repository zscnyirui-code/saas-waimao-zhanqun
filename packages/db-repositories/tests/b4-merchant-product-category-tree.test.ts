// B4-01 / 0330: a merchant reads the stored parent chain, not localized site labels or the pack template.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const key = (group: number, n: number) => `b401000${group}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => key(1, n)
const user = (n: number) => key(2, n)
const category = (n: number) => key(3, n)
const member = (tn: number, un: number) => ({ tenantId: tenant(tn), userId: user(un) })
const repository = () => import('../src/merchant-product-category-tree.ts')
let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [index, status] of ['ACTIVE', 'ONBOARDING', 'ACTIVE', 'SUSPENDED', 'CLOSED'].entries()) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0',$3)",
        [tenant(index + 1), 'b4-tree-' + index, status],
      )
    }
    for (const n of [1, 2, 3, 4, 5, 6]) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [user(n), 'tree-' + n + '@example.test'])
    }
    for (const [tn, un, role] of [
      [1, 1, 'EDITOR'],
      [1, 2, 'VIEWER'],
      [1, 3, 'SALES'],
      [1, 4, 'FINANCE'],
      [1, 5, 'EDITOR'],
      [2, 1, 'OWNER'],
      [3, 6, 'ADMIN'],
      [4, 1, 'OWNER'],
      [5, 1, 'OWNER'],
    ] as const) {
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES ($1,$2,$3,$4,CASE WHEN $4='SUSPENDED' THEN now() END)", [
        tenant(tn),
        user(un),
        role,
        un === 5 ? 'SUSPENDED' : 'ACTIVE',
      ])
    }
    // Reverse ties at two levels. The same session user also belongs to tenant 2 with a matching slug.
    for (const [tn, id, parent, name, slug, code, sort] of [
      [1, 4, null, '轨道灯', 'track-light', 'track_lighting', 4],
      [1, 3, null, '线条灯', 'linear-light', null, 4],
      [1, 6, null, '筒灯', 'spot', 'downlight', -1],
      [1, 5, 6, '明装', 'surface', null, 2],
      [1, 7, 3, '嵌入', 'recessed', 'linear_inset', -9],
      [1, 2, 4, '明装', 'rail-surface', 'rail_fixed', 2],
      [1, 1, 7, '窄边', 'narrow', null, -17],
      [2, 8, null, '乙类灯', 'track-light', 'other_pack', 0],
    ] as const) {
      await tx.query(
        `INSERT INTO product_category(tenant_id,id,parent_id,name_zh,slug,pack_category_code,sort_order,names)
    VALUES ($1,$2,$3,$4,$5,$6,$7,'{"en":"Site-only name"}')`,
        [tenant(tn), category(id), parent === null ? null : category(parent), name, slug, code, sort],
      )
    }
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

const row = (n: number, parent: number | null, depth: number, nameZh: string, slug: string, packCategoryCode: string | null, sortOrder: number) => ({
  id: category(n),
  parentId: parent === null ? null : category(parent),
  depth,
  nameZh,
  slug,
  packCategoryCode,
  sortOrder,
})
const tree = [
  row(6, null, 1, '筒灯', 'spot', 'downlight', -1),
  row(3, null, 1, '线条灯', 'linear-light', null, 4),
  row(4, null, 1, '轨道灯', 'track-light', 'track_lighting', 4),
  row(7, 3, 2, '嵌入', 'recessed', 'linear_inset', -9),
  row(2, 4, 2, '明装', 'rail-surface', 'rail_fixed', 2),
  row(5, 6, 2, '明装', 'surface', null, 2),
  row(1, 7, 3, '窄边', 'narrow', null, -17),
]
async function snapshot() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
    ARRAY(SELECT concat(id,':',xmin::text) FROM product_category ORDER BY id) AS categories,
    ARRAY(SELECT concat(id,':',xmin::text) FROM product ORDER BY id) AS products,
    ARRAY(SELECT concat(id,':',xmin::text) FROM audit_log ORDER BY id) AS audits`)
    ).rows
  })
}

it('keeps all three levels, parent ids and exact merchant fields in depth, sort order and UUID order', async () => {
  const { listMerchantProductCategoryTree: list } = await repository()
  expect(await list(t.db, member(1, 1))).toStrictEqual(tree)
  expect(await list(t.db, member(2, 1))).toStrictEqual([row(8, null, 1, '乙类灯', 'track-light', 'other_pack', 0)])
  expect(await list(t.db, member(3, 6))).toStrictEqual([])
})
it('uses a read-only MEMBER context for viewers and sales without modifying the tree, products or audits', async () => {
  const { listMerchantProductCategoryTree: list } = await repository()
  const before = await snapshot()
  const scope = vi.spyOn(t.db, 'asTenant')
  try {
    for (const un of [2, 3]) {
      const identity = member(1, un)
      scope.mockClear()
      expect(await list(t.db, identity)).toStrictEqual(tree)
      expect(scope).toHaveBeenCalled()
      for (const [ctx] of scope.mock.calls) expect(ctx).toMatchObject({ ...identity, actor: 'MEMBER', readOnly: true })
    }
  } finally {
    scope.mockRestore()
  }
  expect(await snapshot()).toEqual(before)
})
it('denies finance, inactive or nonmembers and owners of suspended or closed tenants even if the tree is empty', async () => {
  const { listMerchantProductCategoryTree: list } = await repository()
  for (const [tn, un] of [
    [1, 4],
    [1, 5],
    [1, 6],
    [4, 1],
    [5, 1],
  ] as const)
    await expect(list(t.db, member(tn, un))).rejects.toMatchObject({ code: 'forbidden' })
})
it('rejects malformed tenant or user identifiers', async () => {
  const { listMerchantProductCategoryTree: list } = await repository()
  await expect(list(t.db, { tenantId: 'invalid', userId: user(1) })).rejects.toMatchObject({ code: 'invalid_input' })
  await expect(list(t.db, { tenantId: tenant(1), userId: 'invalid' })).rejects.toMatchObject({ code: 'invalid_input' })
})
