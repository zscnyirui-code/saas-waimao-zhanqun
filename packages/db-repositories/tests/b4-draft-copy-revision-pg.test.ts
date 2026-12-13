// B4-07/13: the merchant write still returns only a boolean. Inspect the internal
// revision solely inside this disposable database, using artificial products and prices.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { type MerchantProductCopy as Copy, readMerchantProductCopy as read } from '../src/merchant-product-copy.ts'
import { saveMerchantDraftProductCopy as save } from '../src/merchant-product-copy-write.ts'

const id = (n: number) => 'b4130000-0000-4000-8000-' + String(n).padStart(12, '0')
const tenantId = id(1),
  userId = id(2),
  member = { tenantId, userId }
const rich = id(10),
  empty = id(11),
  full = id(12)
const original: Copy = { locale: 'en', title: 'Fixture title', description: 'Original', sellingPoints: [], applications: [] }
const updated: Copy = { ...original, title: 'Fresh draft', description: null, sellingPoints: ['Second', 'First', 'Second'], applications: ['Y', 'X'] }
const chinese: Copy = { locale: 'zh-CN', title: '示例', description: null, sellingPoints: [], applications: [] }
const traditional: Copy = { ...chinese, locale: 'zh-TW', title: '範例' }
const db = () => createDb(t.appDriver, { entry: 'admin' })
let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
   VALUES ($1,'b4-revision','Fixture','示例','VN','lighting','1.0','ACTIVE')`,
      [tenantId],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'b413@example.test','Fixture')", [userId])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'EDITOR','ACTIVE')", [tenantId, userId])
    await tx.query("INSERT INTO product_category(id,tenant_id,name_zh,slug) VALUES ($1,$2,'分类','category')", [id(3), tenantId])
    await tx.query(
      `INSERT INTO product(tenant_id,id,category_id,sku,model_no,name_zh,slug,sort_order,price_display)
    VALUES ($1,$2,$3,'S1','M1','样本','rich',7,'INQUIRY')`,
      [tenantId, rich, id(3)],
    )
    await tx.query(
      `INSERT INTO product(tenant_id,id,name_zh,slug)
    VALUES ($1,$2,'空白','empty'),($1,$3,'保留','full')`,
      [tenantId, empty, full],
    )
    await tx.query(
      `INSERT INTO product_copy(tenant_id,product_id,locale,title,description,author_type)
    VALUES ($1,$2,'zh-TW','範例',null,'SYSTEM'),($1,$2,'en','Fixture title','Original','SYSTEM'),($1,$3,'en','Fixture title','Original','SYSTEM')`,
      [tenantId, rich, full],
    )
    await tx.query(
      `INSERT INTO product_variant(tenant_id,product_id,id,model_no,sku,option_values,sort_order)
    VALUES ($1,$2,$3,'A',null,'{}',3),($1,$2,$4,'C','C1','{"color":"blue"}',1),($1,$2,$5,'B','B1','{"color":"red"}',1)`,
      [tenantId, rich, id(21), id(23), id(22)],
    )
    await tx.query(
      `INSERT INTO fact(id,tenant_id,subject_type,subject_id,attribute_key,value,origin)
    VALUES ($1,$2,'PRODUCT',$3,'price_tiers','{"t":"list","items":["Fixture tier"]}','OWNER_INPUT')`,
      [id(4), tenantId, rich],
    )
    await tx.query(
      `INSERT INTO price_tier(tenant_id,product_id,id,variant_id,kind,currency,min_qty,price_minor,price_max_minor,fact_id)
    VALUES ($1,$2,$3,$7,'COST','USD',null,81,null,null),
           ($1,$2,$4,null,'RANGE','EUR',null,100,9007199254740995,null),
           ($1,$2,$5,null,'TIER','USD',9007199254740993,9007199254740997,null,$8),
           ($1,$2,$6,null,'FLOOR','USD',null,90,null,null)`,
      [tenantId, rich, id(34), id(31), id(33), id(32), id(22), id(4)],
    )
    // Arbitrary older version and a separate product with no remaining int revision number.
    await tx.query(
      `INSERT INTO product_revision(tenant_id,product_id,revision,snapshot,author_type)
    VALUES ($1,$2,7,'{"fixture":"old"}','SYSTEM'),($1,$3,2147483647,'{"fixture":"last"}','SYSTEM')`,
      [tenantId, rich, full],
    )
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

const state = (productId: string) =>
  t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const copies = await tx.query(
      `SELECT id,locale,title,description,edited_by,author_type,xmin::text AS version
    FROM product_copy WHERE tenant_id=$1 AND product_id=$2 ORDER BY locale`,
      [tenantId, productId],
    )
    const versions = await tx.query(
      `SELECT revision,author_type,author_id,restored_from_revision,snapshot
    FROM product_revision WHERE tenant_id=$1 AND product_id=$2 ORDER BY revision`,
      [tenantId, productId],
    )
    const audit = await tx.query(`SELECT id,actor_id,action,metadata FROM audit_log WHERE tenant_id=$1 AND action='product_copy.save' ORDER BY id`, [tenantId])
    return { copies: copies.rows, versions: versions.rows, audit: audit.rows }
  })
const version = (revision: number, snapshot: unknown) => ({ revision, author_type: 'USER', author_id: userId, restored_from_revision: null, snapshot })

it('starts at revision one even while other products have history, without pulling in their rows', async () => {
  const auth = db()
  const scope = vi.spyOn(auth, 'asTenant')
  expect(await save(auth, member, empty, null, chinese)).toBe(true)
  expect(scope).toHaveBeenCalledWith(expect.objectContaining({ ...member, actor: 'MEMBER' }), expect.any(Function))
  const after = await state(empty)
  expect(after.versions).toStrictEqual([
    version(1, {
      schema: 1,
      product: { id: empty, categoryId: null, sku: null, modelNo: null, nameZh: '空白', slug: 'empty', status: 'DRAFT', sortOrder: 0, priceDisplay: 'AUTO' },
      copies: [chinese],
      variants: [],
      prices: [],
    }),
  ])
})

it('appends exact post-write snapshots in order and leaves past versions, retries and conflicts untouched', async () => {
  const auth = db()
  const baseline = await read(auth, member, rich, 'en')
  expect(baseline).toStrictEqual(original)
  const before = await state(rich)
  expect(await save(auth, member, rich, baseline, updated)).toBe(true)
  const first = await state(rich)
  expect(first.audit).toHaveLength(before.audit.length + 1)
  expect(first.audit.filter((row) => !before.audit.some((prev) => prev.id === row.id))).toMatchObject([{ actor_id: userId, metadata: { locale: 'en' } }])
  expect(JSON.stringify(first.audit)).not.toMatch(/Fresh draft|9007199254740997|FLOOR|COST/)
  expect(await save(auth, member, rich, baseline, updated)).toBe(false)
  await expect(save(auth, member, rich, baseline, { ...original, title: 'Stale edit' })).rejects.toMatchObject({ code: 'conflict' })
  expect(await state(rich)).toStrictEqual(first)
  const snapshot = {
    schema: 1,
    product: { id: rich, categoryId: id(3), sku: 'S1', modelNo: 'M1', nameZh: '样本', slug: 'rich', status: 'DRAFT', sortOrder: 7, priceDisplay: 'INQUIRY' },
    copies: [updated, traditional],
    variants: [
      { id: id(22), modelNo: 'B', sku: 'B1', optionValues: { color: 'red' }, sortOrder: 1 },
      { id: id(23), modelNo: 'C', sku: 'C1', optionValues: { color: 'blue' }, sortOrder: 1 },
      { id: id(21), modelNo: 'A', sku: null, optionValues: {}, sortOrder: 3 },
    ],
    prices: [
      { id: id(31), variantId: null, kind: 'RANGE', currency: 'EUR', minQty: null, priceMinor: '100', priceMaxMinor: '9007199254740995', factId: null },
      { id: id(32), variantId: null, kind: 'FLOOR', currency: 'USD', minQty: null, priceMinor: '90', priceMaxMinor: null, factId: null },
      {
        id: id(33),
        variantId: null,
        kind: 'TIER',
        currency: 'USD',
        minQty: '9007199254740993',
        priceMinor: '9007199254740997',
        priceMaxMinor: null,
        factId: id(4),
      },
      { id: id(34), variantId: id(22), kind: 'COST', currency: 'USD', minQty: null, priceMinor: '81', priceMaxMinor: null, factId: null },
    ],
  }
  expect(first.versions).toStrictEqual([...before.versions, version(8, snapshot)])
  expect(await save(auth, member, rich, null, chinese)).toBe(true)
  const second = await state(rich)
  expect(second.versions).toStrictEqual([...first.versions, version(9, { ...snapshot, copies: [updated, chinese, traditional] })])
  expect(second.audit).toHaveLength(first.audit.length + 1)
})

it('rolls back the copy and audit together if the next revision cannot be recorded', async () => {
  const auth = db()
  const before = await state(full)
  expect(await read(auth, member, full, 'en')).toStrictEqual(original)
  await expect.soft(save(auth, member, full, original, updated)).rejects.toThrow()
  expect(await state(full)).toStrictEqual(before)
  expect(await read(auth, member, full, 'en')).toStrictEqual(original)
})
