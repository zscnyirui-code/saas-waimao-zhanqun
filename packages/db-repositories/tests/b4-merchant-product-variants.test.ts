// B4-03: the repository itself must enforce the member/tenant/product boundary before any HTTP adapter.
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const key = (kind: number, n: number) => `b403000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => key(1, n)
const user = (n: number) => key(2, n)
const product = (n: number) => key(3, n)
const variant = (n: number) => key(4, n)
let t: TestDb

const item = (n: number) => ({
  id: variant(n),
  modelNo: 'V-' + n,
  sku: n === 1 ? null : 'SKU-' + n,
  optionValues: n === 1 ? {} : { power_w: n, plug_type: 'EU' },
  sortOrder: n >= 52 ? -2 : n === 1 ? 3 : 0,
})
const empty = { items: [], nextCursor: null }
async function versions() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
   ARRAY(SELECT concat(id,':',xmin::text) FROM product ORDER BY id) AS products,
   ARRAY(SELECT concat(id,':',xmin::text) FROM product_variant ORDER BY id) AS variants,
   ARRAY(SELECT concat(id,':',xmin::text) FROM product_revision ORDER BY id) AS revisions,
   ARRAY(SELECT concat(id,':',xmin::text) FROM fact ORDER BY id) AS facts,
   ARRAY(SELECT concat(id,':',xmin::text) FROM audit_log ORDER BY id) AS audits`)
    ).rows
  })
}

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.exec(`
   SET ROLE app_platform;
   INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
   ('${tenant(1)}','b4-variants-a','A','甲','VN','lighting','1.0','ACTIVE'),
   ('${tenant(2)}','b4-variants-b','B','乙','VN','lighting','1.0','ONBOARDING'),
   ('${tenant(3)}','b4-variants-c','C','丙','VN','lighting','1.0','SUSPENDED'),('${tenant(4)}','b4-variants-d','D','丁','VN','lighting','1.0','CLOSED');
   INSERT INTO user_account(id,email,display_name)
   SELECT ('b4030002-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid, 'b403-'||i||'@example.test','Fixture '||i FROM generate_series(1,7) AS i;
   INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
   ('${tenant(1)}','${user(1)}','EDITOR','ACTIVE',NULL),
   ('${tenant(1)}','${user(2)}','VIEWER','ACTIVE',NULL),
   ('${tenant(1)}','${user(3)}','FINANCE','ACTIVE',NULL),
   ('${tenant(1)}','${user(4)}','EDITOR','SUSPENDED',now()),
   ('${tenant(2)}','${user(5)}','OWNER','ACTIVE',NULL),
   ('${tenant(3)}','${user(6)}','OWNER','ACTIVE',NULL),('${tenant(4)}','${user(6)}','OWNER','ACTIVE',NULL),
   ('${tenant(1)}','${user(7)}','SALES','ACTIVE',NULL);
   INSERT INTO product(id,tenant_id,name_zh,slug) VALUES
   ('${product(1)}','${tenant(1)}','甲一','matrix-a'),
   ('${product(2)}','${tenant(1)}','甲二','matrix-b'),
   ('${product(3)}','${tenant(1)}','空','matrix-c'),
   ('${product(4)}','${tenant(2)}','乙','matrix-a'),
   ('${product(5)}','${tenant(3)}','丙','matrix-a'),('${product(6)}','${tenant(4)}','丁','matrix-a');
   INSERT INTO product_variant(id,tenant_id,product_id,model_no,sku,option_values,sort_order)
   SELECT ('b4030004-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,'${tenant(1)}','${product(1)}','V-'||i,
      CASE WHEN i<>1 THEN 'SKU-'||i END,
      CASE WHEN i=1 THEN '{}'::jsonb ELSE jsonb_build_object('power_w',i,'plug_type','EU') END,
      CASE WHEN i>=52 THEN -2 WHEN i=1 THEN 3 ELSE 0 END
   FROM generate_series(53,1,-1) AS i;
   INSERT INTO product_variant(id,tenant_id,product_id,model_no,sku,option_values,sort_order) VALUES
   ('${variant(61)}','${tenant(1)}','${product(2)}','V-2',NULL,'{"color":"red"}',-7),
   ('${variant(62)}','${tenant(2)}','${product(4)}','V-2','SKU-2','{"color":"blue"}',-7),
   ('${variant(63)}','${tenant(3)}','${product(5)}','V-2','SKU-2','{"color":"green"}',-7);
   RESET ROLE;
 `)
}, 120_000)
afterAll(async () => {
  await t?.close()
})

const member = (tn: number, un: number) => ({ tenantId: tenant(tn), userId: user(un) })
const editor = member(1, 1)
const ownerB = member(2, 5)
const entry = () => import('../src/merchant-product-variants.ts')

async function denied(request: Promise<unknown>, code: 'invalid_input' | 'not_found' | 'forbidden') {
  await expect(request).rejects.toBeInstanceOf(AppError)
  await expect(request).rejects.toMatchObject({ code })
}

describe('B4-03 · listMerchantProductVariants · stored merchant combinations only', () => {
  it('resumes a tied sort group and then includes the lower UUID at a higher sort order', async () => {
    const { listMerchantProductVariants: list } = await entry()
    // Seeded backwards. Positions 50 and 51 have the same sort order; id=1 sorts last.
    const ordered = [52, 53, ...Array.from({ length: 50 }, (_, i) => i + 2), 1].map(item)
    const first = await list(t.db, editor, product(1))
    expect(first).toEqual({ items: ordered.slice(0, 50), nextCursor: variant(49) })
    expect(await list(t.db, editor, product(1), first.nextCursor)).toEqual({ items: ordered.slice(50), nextCursor: null })
    expect(await list(t.db, editor, product(1), variant(2))).toEqual({ items: ordered.slice(3), nextCursor: null })
    expect(await list(t.db, editor, product(1), variant(1))).toEqual(empty)
  })
  it('does not rewrite variants, products, revisions, facts or audits and always uses a read-only MEMBER context', async () => {
    const { listMerchantProductVariants: list } = await entry()
    const before = await versions()
    const scope = vi.spyOn(t.db, 'asTenant')
    try {
      for (const un of [1, 2, 7]) {
        scope.mockClear()
        const identity = member(1, un)
        expect(await list(t.db, identity, product(2), null)).toEqual({
          items: [{ id: variant(61), modelNo: 'V-2', sku: null, optionValues: { color: 'red' }, sortOrder: -7 }],
          nextCursor: null,
        })
        expect(scope).toHaveBeenCalled()
        for (const [ctx] of scope.mock.calls) expect(ctx).toMatchObject({ ...identity, actor: 'MEMBER', readOnly: true })
      }
    } finally {
      scope.mockRestore()
    }
    expect(await versions()).toEqual(before)
  })
  it('distinguishes an empty product from an absent or foreign product; the other onboarding tenant can read only its own data', async () => {
    const { listMerchantProductVariants: list } = await entry()
    expect(await list(t.db, editor, product(3))).toEqual(empty)
    for (const n of [4, 99]) await denied(list(t.db, editor, product(n)), 'not_found')
    await denied(list(t.db, ownerB, product(1)), 'not_found')
    expect(await list(t.db, ownerB, product(4))).toEqual({
      items: [{ id: variant(62), modelNo: 'V-2', sku: 'SKU-2', optionValues: { color: 'blue' }, sortOrder: -7 }],
      nextCursor: null,
    })
  })
  it('requires a valid cursor belonging to this exact product and tenant', async () => {
    const { listMerchantProductVariants: list } = await entry()
    for (const cursor of ['', 'bad', variant(61), variant(62), variant(99)]) await denied(list(t.db, editor, product(1), cursor), 'invalid_input')
  })
  it('rejects malformed identity and product UUIDs', async () => {
    const { listMerchantProductVariants: list } = await entry()
    await denied(list(t.db, editor, 'bad'), 'invalid_input')
    await denied(list(t.db, { ...editor, userId: 'bad' }, product(1)), 'invalid_input')
    await denied(list(t.db, { ...editor, tenantId: 'bad' }, product(1)), 'invalid_input')
  })
  it('denies finance, suspended members, nonmembers, and active owners of suspended or closed tenants', async () => {
    const { listMerchantProductVariants: list } = await entry()
    for (const [tn, un, pn] of [
      [1, 3, 1],
      [1, 4, 1],
      [1, 5, 1],
      [3, 6, 5],
      [4, 6, 6],
    ] as const) {
      await denied(list(t.db, member(tn, un), product(pn)), 'forbidden')
    }
  })
})
