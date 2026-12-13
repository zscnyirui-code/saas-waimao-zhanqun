// B4-03/07/13. Read stored combinations with the merchant GET, then compare the full matrix
// with each actual draft-copy revision. Changing the source data below is SQL fixture setup,
// not a merchant variant-writing API, an automatic revision trigger or a public product release.
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { MerchantProductCopy as Copy } from '@platform/db-repositories/merchant-product-copy'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT, GET as readCopy } from '../src/app/api/merchant/products/[productId]/copy/[locale]/route'
import { GET as readVariants } from '../src/app/api/merchant/products/[productId]/variants/route'
import { currentSession } from '../src/server/session'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))

const shop = () => ({ tenantId: randomUUID(), productId: randomUUID(), viewer: randomUUID() })
const a = shop(),
  b = shop(),
  editor = randomUUID()
type Shop = ReturnType<typeof shop>
const origin = 'https://merchant.example.test'
const endpoint = (shop: Shop) => origin + '/api/merchant/products/' + shop.productId
const network = vi.fn().mockRejectedValue(new Error('Local fixture only'))
let fixture: TestDb

function variant(n: number) {
  return {
    id: 'b4000003-0000-4000-8000-' + String(n).padStart(12, '0'),
    modelNo: 'Lamp-' + n,
    sku: 'LED-' + String(n).padStart(4, '0'),
    optionValues: { power_w: n, plug_type: 'EU' },
    sortOrder: 0,
  }
}
type Variant = ReturnType<typeof variant>
// 50 and 51 start tied across the page boundary, deliberately inserted in reverse order.
const original = Array.from({ length: 52 }, (_, i) => variant(i + 1))
const tail = variant(51)
const corrected = { ...tail, optionValues: { power_w: 51, plug_type: 'UK' }, sortOrder: -1 }
const revised = [corrected, ...original.filter((v) => v.id !== tail.id)]
const neighbor = { ...tail, id: randomUUID(), optionValues: { power_w: 51, plug_type: 'US' } }
const first: Copy = { locale: 'en', title: 'Fixture desk lamps', description: null, sellingPoints: ['Adjustable shade'], applications: ['Office'] }
const second: Copy = { ...first, description: 'UK plug option available' }

beforeAll(async () => {
  vi.stubGlobal('fetch', network)
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [shop, slug, items] of [
      [a, 'lamp-a', original],
      [b, 'lamp-b', [neighbor]],
    ] as const) {
      const { tenantId, productId } = shop
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0','ACTIVE')",
        [tenantId, slug],
      )
      await tx.query("INSERT INTO product(id,tenant_id,name_zh,slug,status) VALUES ($1,$2,'台灯','desk-lamp','DRAFT')", [productId, tenantId])
      for (const v of [...items].reverse()) {
        await tx.query('INSERT INTO product_variant(id,tenant_id,product_id,model_no,sku,option_values,sort_order) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)', [
          v.id,
          tenantId,
          productId,
          v.modelNo,
          v.sku,
          JSON.stringify(v.optionValues),
          v.sortOrder,
        ])
      }
    }
    for (const [shop, userId, role, name] of [
      [a, a.viewer, 'VIEWER', 'shop-a'],
      [a, editor, 'EDITOR', 'editor-a'],
      [b, b.viewer, 'VIEWER', 'shop-b'],
    ] as const) {
      await tx.query('INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,$3)', [userId, name + '@example.test', name])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,$3,'ACTIVE')", [shop.tenantId, userId, role])
    }
  })
}, 120000)
afterAll(async () => {
  vi.unstubAllGlobals()
  await fixture?.close()
}, 30000)

async function login({ tenantId }: Shop, userId: string) {
  const session = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
  cookie.mockImplementation((name: string) => (name === 'admin_session' ? { value: session.tokenHash } : undefined))
  expect(await currentSession()).toStrictEqual({ tenantId, userId })
}

async function body(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return response.json()
}

async function matrix(shop: Shop, expected: Variant[]) {
  await login(shop, shop.viewer)
  const joined: Variant[] = []
  let after: string | null = null
  for (let i = 0; i < expected.length; i += 50) {
    const url = new URL(endpoint(shop) + '/variants')
    if (after) url.searchParams.set('after', after)
    const response = await readVariants(new Request(url), { params: Promise.resolve({ productId: shop.productId }) })
    const page = (await body(response)) as { items: Variant[]; nextCursor: string | null }
    expect(page).toStrictEqual({ items: expected.slice(i, i + 50), nextCursor: expected[i + 50] ? expected[i + 49]?.id : null })
    joined.push(...page.items)
    after = page.nextCursor
  }
  expect(after).toBeNull()
  expect(new Set(joined.map((v) => v.id)).size).toBe(expected.length)
  return joined
}

const params = () => ({ params: Promise.resolve({ productId: a.productId, locale: 'en' }) })
const url = endpoint(a) + '/copy/en'
async function copy(expected: Copy | null) {
  const value = await body(await readCopy(new Request(url), params()))
  expect(value).toStrictEqual({ copy: expected })
  return value.copy as Copy | null
}
async function save(expected: Copy | null, next: Copy, changed: boolean) {
  const request = new Request(url, { method: 'PUT', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ expected, next }) })
  expect(await body(await PUT(request, params()))).toStrictEqual({ changed })
}

async function history() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const versions = (await tx.query('SELECT tenant_id, product_id, revision, author_id, snapshot FROM product_revision ORDER BY revision')).rows
    const saves = (await tx.query("SELECT tenant_id,actor_id,metadata FROM audit_log WHERE action='product_copy.save' ORDER BY id")).rows
    expect(saves).toStrictEqual(versions.map(() => ({ tenant_id: a.tenantId, actor_id: editor, metadata: { locale: 'en' } })))
    expect((await tx.query('SELECT id FROM site_release')).rows).toHaveLength(0)
    return versions
  })
}

it('VIEWER 核对的两页变体与 EDITOR 每次保存的整版规格一致；尾页变体调整后旧版及同 SKU 旁户不变', async () => {
  const other = await matrix(b, [neighbor])
  const seen = await matrix(a, original)
  await login(a, editor)
  const empty = await copy(null)
  await save(empty, first, true)
  await copy(first)
  const [old] = await history()
  expect(old).toMatchObject({ tenant_id: a.tenantId, product_id: a.productId, revision: 1, author_id: editor, snapshot: { copies: [first], variants: seen } })
  await save(empty, first, false)
  expect(await history()).toStrictEqual([old])

  // Commit one synthetic change between complete reads. Start a new traversal, never
  // assume an existing cursor freezes the order when a merchant changes a combination.
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const result = await tx.query(
      'UPDATE product_variant SET option_values=$4::jsonb, sort_order=$5 WHERE tenant_id=$1 AND product_id=$2 AND id=$3 RETURNING id',
      [a.tenantId, a.productId, tail.id, JSON.stringify(corrected.optionValues), corrected.sortOrder],
    )
    expect(result.rows).toStrictEqual([{ id: tail.id }])
  })
  const fresh = await matrix(a, revised)
  expect(fresh[0]?.id).toBe(seen[50]?.id)
  expect(await history()).toStrictEqual([old])

  await login(a, editor)
  const baseline = await copy(first)
  await save(baseline, second, true)
  await copy(second)
  const versions = await history()
  expect(versions).toHaveLength(2)
  expect(versions[0]).toStrictEqual(old)
  expect(versions[1]).toMatchObject({
    tenant_id: a.tenantId,
    product_id: a.productId,
    revision: 2,
    author_id: editor,
    snapshot: { copies: [second], variants: fresh },
  })
  await save(baseline, second, false)
  expect(await matrix(a, revised)).toStrictEqual(fresh)
  expect(await matrix(b, [neighbor])).toStrictEqual(other)
  expect(await history()).toStrictEqual(versions)
  expect(network).not.toHaveBeenCalled()
}, 30000)
