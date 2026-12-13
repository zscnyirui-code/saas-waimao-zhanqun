// B4-03 / 0330: merchant variants are stored combinations, not confirmed public facts.
// Use the real route + migrated SQL; only the logged-in identity and DB connection are fixtures.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const key = (kind: number, n: number) => `b403000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => key(1, n)
const user = (n: number) => key(2, n)
const product = (n: number) => key(3, n)
const variant = (n: number) => key(4, n)
let t: TestDb

function login(tn: number, un: number) {
  currentSession.mockResolvedValue({ tenantId: tenant(tn), userId: user(un) })
}

async function read(productId: string, query = '', status = 200) {
  const path = '../src/app/api/merchant/products/[productId]/variants/route'
  const { GET } = (await import(path)) as { GET: (request: Request, ctx: { params: Promise<{ productId: string }> }) => Promise<Response> }
  const request = new Request(`https://merchant.example.test/api/merchant/products/${productId}/variants${query}`)
  const response = await GET(request, { params: Promise.resolve({ productId }) })
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
  return response.json()
}

const item = (n: number) => ({
  id: variant(n),
  modelNo: 'V-' + n,
  sku: n === 1 ? null : 'SKU-' + n,
  optionValues: n === 1 ? {} : { power_w: n, plug_type: 'EU' },
  sortOrder: n >= 52 ? -2 : n === 1 ? 3 : 0,
})
const empty = { items: [], nextCursor: null }
const cursorQuery = (n: number) => '?after=' + variant(n)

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
   ('${tenant(3)}','b4-variants-c','C','丙','VN','lighting','1.0','SUSPENDED');
   INSERT INTO user_account(id,email,display_name)
   SELECT ('b4030002-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid, 'b403-'||i||'@example.test','Fixture '||i FROM generate_series(1,7) AS i;
   INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
   ('${tenant(1)}','${user(1)}','EDITOR','ACTIVE',NULL),
   ('${tenant(1)}','${user(2)}','VIEWER','ACTIVE',NULL),
   ('${tenant(1)}','${user(3)}','FINANCE','ACTIVE',NULL),
   ('${tenant(1)}','${user(4)}','EDITOR','SUSPENDED',now()),
   ('${tenant(2)}','${user(5)}','OWNER','ACTIVE',NULL),
   ('${tenant(3)}','${user(6)}','OWNER','ACTIVE',NULL),
   ('${tenant(1)}','${user(7)}','SALES','ACTIVE',NULL);
   INSERT INTO product(id,tenant_id,name_zh,slug) VALUES
   ('${product(1)}','${tenant(1)}','甲一','matrix-a'),
   ('${product(2)}','${tenant(1)}','甲二','matrix-b'),
   ('${product(3)}','${tenant(1)}','空','matrix-c'),
   ('${product(4)}','${tenant(2)}','乙','matrix-a'),
   ('${product(5)}','${tenant(3)}','丙','matrix-a');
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
beforeEach(() => {
  getDb.mockReset().mockResolvedValue(t.db)
  currentSession.mockReset()
  login(1, 1)
})

describe('B4-03 merchant product variant inventory', () => {
  it('orders by sortOrder then id, continues inside a tie and includes the smaller id with a higher sortOrder', async () => {
    // Reverse insertion. The 50th and 51st rows tie; the smallest UUID belongs on the final page.
    const ordered = [52, 53, ...Array.from({ length: 50 }, (_, n) => n + 2), 1].map(item)
    const first = await read(product(1))
    expect(first).toEqual({ items: ordered.slice(0, 50), nextCursor: variant(49) })
    expect(await read(product(1), '?after=' + first.nextCursor)).toEqual({ items: ordered.slice(50), nextCursor: null })
    expect(await read(product(1), cursorQuery(2))).toEqual({ items: ordered.slice(3), nextCursor: null })
    expect(await read(product(1), cursorQuery(1))).toEqual(empty)
  })
  it('reads the current product as the session member in a read-only transaction, without creating facts or rewriting data', async () => {
    const before = await versions()
    const scope = vi.spyOn(t.db, 'asTenant')
    try {
      for (const un of [1, 2, 7]) {
        login(1, un)
        scope.mockClear()
        expect(await read(product(2))).toEqual({
          items: [{ id: variant(61), modelNo: 'V-2', sku: null, optionValues: { color: 'red' }, sortOrder: -7 }],
          nextCursor: null,
        })
        expect(scope).toHaveBeenCalled()
        for (const [ctx] of scope.mock.calls) expect(ctx).toMatchObject({ tenantId: tenant(1), userId: user(un), actor: 'MEMBER', readOnly: true })
      }
    } finally {
      scope.mockRestore()
    }
    expect(await versions()).toEqual(before)
  })
  it('distinguishes an empty product from missing/foreign products and permits the onboarding tenant to see only its own row', async () => {
    expect(await read(product(3))).toEqual(empty)
    const absent = await read(product(99), '', 404)
    expect(absent).toEqual({ error: 'not_found' })
    expect(await read(product(4), '', 404)).toEqual(absent)
    login(2, 5)
    expect(await read(product(1), '', 404)).toEqual(absent)
    expect(await read(product(4))).toEqual({
      items: [{ id: variant(62), modelNo: 'V-2', sku: 'SKU-2', optionValues: { color: 'blue' }, sortOrder: -7 }],
      nextCursor: null,
    })
  })
  it('rejects cursors from a different product, another tenant or no row identically', async () => {
    for (const n of [61, 62, 99]) expect(await read(product(1), cursorQuery(n), 400)).toEqual({ error: 'invalid_input' })
  })
  it('rejects malformed ids, duplicate cursors and query overrides', async () => {
    expect(await read('invalid', '', 400)).toEqual({ error: 'invalid_input' })
    for (const query of ['?after=', '?after=bad', cursorQuery(2) + '&after=' + variant(3), '?tenantId=' + tenant(2), '?userId=' + user(5)]) {
      expect(await read(product(1), query, 400)).toEqual({ error: 'invalid_input' })
    }
  })
  it('denies finance, inactive membership, nonmembership and a suspended tenant', async () => {
    for (const [tn, un, pn] of [
      [1, 3, 1],
      [1, 4, 1],
      [1, 5, 1],
      [3, 6, 5],
    ] as const) {
      login(tn, un)
      expect(await read(product(pn), '', 403)).toEqual({ error: 'forbidden' })
    }
  })
  it('requires a merchant session before opening the database', async () => {
    currentSession.mockResolvedValue(null)
    expect(await read(product(1), '', 401)).toEqual({ error: 'unauthenticated' })
    expect(getDb).not.toHaveBeenCalled()
  })
})
