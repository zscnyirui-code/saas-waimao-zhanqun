// B4-06 / B1-10: stored product links only. A merchant confirmation is not a public-use verdict.
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const key = (kind: number, n: number) => `b406000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => key(1, n)
const user = (n: number) => key(2, n)
const product = (n: number) => key(3, n)
const variant = (n: number) => key(4, n)
let t: TestDb

const asset = (n: number) => key(5, n)
const empty = { items: [], nextCursor: null }

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.exec(`
   SET ROLE app_platform;
   INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
   ('${tenant(1)}','b4-links-a','A','甲','VN','lighting','1.0','ACTIVE'),
   ('${tenant(2)}','b4-links-b','B','乙','VN','lighting','1.0','ONBOARDING'),
   ('${tenant(3)}','b4-links-c','C','丙','VN','lighting','1.0','SUSPENDED'),('${tenant(4)}','b4-links-d','D','丁','VN','lighting','1.0','CLOSED');
   INSERT INTO user_account(id,email,display_name)
   SELECT ('b4060002-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid, 'b406-'||i||'@example.test','Fixture '||i FROM generate_series(1,7) AS i;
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

   INSERT INTO product_variant(id,tenant_id,product_id,model_no) VALUES ('${variant(1)}','${tenant(1)}','${product(1)}','Lamp-UK');
   INSERT INTO asset(id,tenant_id,kind,origin,storage_key,mime_type,size_bytes,sha256,rights_note)
   SELECT ('b4060005-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,
     CASE WHEN i=55 THEN '${tenant(2)}' ELSE '${tenant(1)}' END::uuid,
     CASE WHEN i=2 THEN 'VIDEO' WHEN i IN (3,4,5) THEN 'DOCUMENT' ELSE 'IMAGE' END,
     'UPLOADED','internal-fixture/'||i,
     CASE WHEN i=2 THEN 'video/mp4' WHEN i IN (3,4) THEN 'application/pdf' WHEN i=5 THEN 'application/octet-stream' ELSE 'image/jpeg' END,
     42,lpad(to_hex(i),64,'0'),'internal test note'
   FROM generate_series(1,56) AS i;
   INSERT INTO product_asset(tenant_id,product_id,asset_id,variant_id,role,sort_order,confirmed_by,confirmed_at,match_method,match_confidence)
   SELECT '${tenant(1)}','${product(1)}',('b4060005-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,
      CASE WHEN i=53 THEN '${variant(1)}'::uuid END,
      CASE WHEN i>=52 THEN 'MAIN' WHEN i=2 THEN 'VIDEO' WHEN i=3 THEN 'DATASHEET' WHEN i=4 THEN 'MANUAL'
        WHEN i=5 THEN 'PHOTOMETRIC' WHEN i=6 THEN 'CERTIFICATE' ELSE 'GALLERY' END,
      CASE WHEN i>=52 THEN -2 WHEN i=1 THEN 3 ELSE 0 END,
      CASE WHEN i IN (2,52) THEN '${user(1)}'::uuid END,CASE WHEN i IN (2,52) THEN now() END,'FILENAME',0.98
   FROM generate_series(53,1,-1) AS i;
   INSERT INTO product_asset(tenant_id,product_id,asset_id,role,sort_order) VALUES
     ('${tenant(1)}','${product(2)}','${asset(49)}','MAIN',-9),
     ('${tenant(1)}','${product(2)}','${asset(54)}','GALLERY',-8),
     ('${tenant(2)}','${product(4)}','${asset(55)}','MAIN',1);
   RESET ROLE;
 `)
}, 120_000)
afterAll(async () => {
  await t?.close()
})

const member = (tn: number, un: number) => ({ tenantId: tenant(tn), userId: user(un) })
const editor = member(1, 1)
const ownerB = member(2, 5)
const entry = () => import('../src/merchant-product-asset-links.ts')

async function denied(request: Promise<unknown>, code: 'invalid_input' | 'not_found' | 'forbidden') {
  await expect(request).rejects.toBeInstanceOf(AppError)
  await expect(request).rejects.toMatchObject({ code })
}

async function versions() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
    ARRAY(SELECT concat(product_id,':',asset_id,':',xmin::text) FROM product_asset ORDER BY product_id,asset_id) AS links,
    ARRAY(SELECT concat(id,':',xmin::text) FROM asset ORDER BY id) AS assets,
    ARRAY(SELECT concat(id,':',xmin::text) FROM product ORDER BY id) AS products,
    ARRAY(SELECT concat(id,':',xmin::text) FROM audit_log ORDER BY id) AS audits`)
    ).rows
  })
}

describe('B4-06 merchant product asset links', () => {
  it('returns exactly five fields per stored association, retaining variants and unconfirmed suggestions across tied pages', async () => {
    const { listMerchantProductAssetLinks: list } = await entry()
    const roles: Record<number, string> = { 2: 'VIDEO', 3: 'DATASHEET', 4: 'MANUAL', 5: 'PHOTOMETRIC', 6: 'CERTIFICATE', 52: 'MAIN', 53: 'MAIN' }
    // Same product and variant MAIN, then a long tie, then the smallest UUID at a higher sort order.
    const ordered = [52, 53, ...Array.from({ length: 50 }, (_, i) => i + 2), 1].map((i) => ({
      assetId: asset(i),
      variantId: i === 53 ? variant(1) : null,
      role: roles[i] ?? 'GALLERY',
      sortOrder: i >= 52 ? -2 : i === 1 ? 3 : 0,
      confirmed: i === 2 || i === 52,
    }))
    const first = await list(t.db, editor, product(1))
    expect(first).toStrictEqual({ items: ordered.slice(0, 50), nextCursor: asset(49) })
    expect(await list(t.db, editor, product(1), first.nextCursor)).toStrictEqual({ items: ordered.slice(50), nextCursor: null })
    expect(await list(t.db, editor, product(1), asset(2))).toStrictEqual({ items: ordered.slice(3), nextCursor: null })
    expect(await list(t.db, editor, product(1), asset(1))).toStrictEqual(empty)
  })
  it('anchors a shared asset to the requested product and uses the current member read-only without changing data', async () => {
    const { listMerchantProductAssetLinks: list } = await entry()
    const expected = [
      { assetId: asset(49), variantId: null, role: 'MAIN', sortOrder: -9, confirmed: false },
      { assetId: asset(54), variantId: null, role: 'GALLERY', sortOrder: -8, confirmed: false },
    ]
    const before = await versions()
    const scope = vi.spyOn(t.db, 'asTenant')
    try {
      for (const un of [1, 2, 7]) {
        const identity = member(1, un)
        scope.mockClear()
        expect(await list(t.db, identity, product(2), null)).toStrictEqual({ items: expected, nextCursor: null })
        expect(await list(t.db, identity, product(2), asset(49))).toStrictEqual({ items: expected.slice(1), nextCursor: null })
        expect(scope).toHaveBeenCalled()
        for (const [ctx] of scope.mock.calls) expect(ctx).toMatchObject({ ...identity, actor: 'MEMBER', readOnly: true })
      }
    } finally {
      scope.mockRestore()
    }
    expect(await versions()).toEqual(before)
  })
  it('distinguishes an empty product from missing or foreign products and permits the onboarding owner to read their product', async () => {
    const { listMerchantProductAssetLinks: list } = await entry()
    expect(await list(t.db, editor, product(3))).toStrictEqual(empty)
    for (const n of [4, 99]) await denied(list(t.db, editor, product(n)), 'not_found')
    await denied(list(t.db, ownerB, product(1)), 'not_found')
    expect(await list(t.db, ownerB, product(4))).toStrictEqual({
      items: [{ assetId: asset(55), variantId: null, role: 'MAIN', sortOrder: 1, confirmed: false }],
      nextCursor: null,
    })
  })
  it('accepts only valid identifiers and cursors linked to this exact product', async () => {
    const { listMerchantProductAssetLinks: list } = await entry()
    // Other product, other tenant, unattached asset, missing asset.
    for (const cursor of ['', 'bad', asset(54), asset(55), asset(56), asset(99)]) await denied(list(t.db, editor, product(1), cursor), 'invalid_input')
    await denied(list(t.db, editor, 'bad'), 'invalid_input')
    await denied(list(t.db, { ...editor, userId: 'bad' }, product(1)), 'invalid_input')
    await denied(list(t.db, { ...editor, tenantId: 'bad' }, product(1)), 'invalid_input')
  })
  it('denies finance, inactive and non-members, and active owners of suspended or closed tenants', async () => {
    const { listMerchantProductAssetLinks: list } = await entry()
    for (const [tn, un, pn] of [
      [1, 3, 1],
      [1, 4, 1],
      [1, 5, 1],
      [3, 6, 5],
      [4, 6, 6],
    ] as const)
      await denied(list(t.db, member(tn, un), product(pn)), 'forbidden')
  })
})
