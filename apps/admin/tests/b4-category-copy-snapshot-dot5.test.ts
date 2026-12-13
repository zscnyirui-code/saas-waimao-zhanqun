// B4-01/02/07/13: 商户改站点分类译名与商品草稿是两类独立保存；不触发站点发布。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { listMerchantProductCategoryTree } from '@platform/db-repositories/merchant-product-category-tree'
import type { MerchantProductCopy as Copy } from '@platform/db-repositories/merchant-product-copy'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as getCopy, PUT as putCopy } from '../src/app/api/merchant/products/[productId]/copy/[locale]/route'
import { GET as getDetail } from '../src/app/api/merchant/products/[productId]/route'
import { GET as getLabel, PATCH as patchLabel } from '../src/app/api/merchant/products/categories/[categoryId]/localized-labels/[locale]/route'
import { currentSession } from '../src/server/session'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))

const tenantId = randomUUID(),
  editor = randomUUID(),
  viewer = randomUUID()
const lighting = randomUUID(),
  ceiling = randomUUID(),
  wall = randomUUID(),
  leafA = randomUUID(),
  leafB = randomUUID()
const tree = [
  { id: lighting, parentId: null, depth: 1, nameZh: '灯具', slug: 'lights', sortOrder: 0, packCategoryCode: null },
  { id: ceiling, parentId: lighting, depth: 2, nameZh: '顶灯', slug: 'ceiling', sortOrder: 1, packCategoryCode: null },
  { id: wall, parentId: lighting, depth: 2, nameZh: '壁灯', slug: 'wall', sortOrder: 2, packCategoryCode: null },
  { id: leafA, parentId: ceiling, depth: 3, nameZh: '明装系列', slug: 'ceiling-surface', sortOrder: 1, packCategoryCode: null },
  { id: leafB, parentId: wall, depth: 3, nameZh: '明装系列', slug: 'wall-surface', sortOrder: 2, packCategoryCode: null },
]
const labels = { en: 'Surface mount', 'zh-CN': '明装' }
const a = { id: randomUUID(), categoryId: leafA, sku: 'CX-001', modelNo: 'CX', nameZh: '明装顶灯', slug: 'ceiling-cx', status: 'DRAFT' }
const b = { id: randomUUID(), categoryId: leafB, sku: 'WX-002', modelNo: 'WX', nameZh: '明装壁灯', slug: 'wall-wx', status: 'DRAFT' }
const original: Copy = { locale: 'en', title: 'Ceiling light', description: null, sellingPoints: [], applications: ['Home'] }
const sibling: Copy = { ...original, title: 'Wall light' }
const edited: Copy = { ...original, title: 'Surface ceiling light', sellingPoints: ['Surface mount'], applications: ['Home', 'Office'] }
const origin = 'https://merchant.example.test'
const base = origin + '/api/merchant/products/'
const network = vi.fn(() => {
  throw new Error('No external requests in this fixture')
})
let fixture: TestDb

beforeAll(async () => {
  vi.stubGlobal('fetch', network)
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'b4-category-copy','Fixture','示例','VN','lighting','1.0','ACTIVE')",
      [tenantId],
    )
    for (const [id, role] of [
      [editor, 'EDITOR'],
      [viewer, 'VIEWER'],
    ] as const) {
      await tx.query('INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,$3)', [id, role.toLowerCase() + '@example.test', role])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,$3,'ACTIVE')", [tenantId, id, role])
    }
    for (const c of tree) {
      await tx.query('INSERT INTO product_category(id,tenant_id,parent_id,name_zh,slug,sort_order,names) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)', [
        c.id,
        tenantId,
        c.parentId,
        c.nameZh,
        c.slug,
        c.sortOrder,
        JSON.stringify(c.depth === 3 ? labels : {}),
      ])
    }
    for (const [p, copy] of [
      [a, original],
      [b, sibling],
    ] as const) {
      await tx.query('INSERT INTO product(tenant_id,id,category_id,sku,model_no,name_zh,slug,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [
        tenantId,
        p.id,
        p.categoryId,
        p.sku,
        p.modelNo,
        p.nameZh,
        p.slug,
        p.status,
      ])
      await tx.query(
        "INSERT INTO product_copy(tenant_id,product_id,id,locale,title,description,selling_points,applications,author_type) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'SYSTEM')",
        [tenantId, p.id, randomUUID(), copy.locale, copy.title, copy.description, copy.sellingPoints, copy.applications],
      )
    }
  })
}, 120000)
afterAll(async () => {
  vi.unstubAllGlobals()
  await fixture?.close()
}, 30000)

async function enter(userId: string) {
  const session = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
  cookie.mockImplementation((name: string) => (name === 'admin_session' ? { value: session.tokenHash } : undefined))
  const member = await currentSession()
  expect(member).toStrictEqual({ tenantId, userId })
  if (!member) throw new Error('Missing synthetic merchant session')
  expect(await listMerchantProductCategoryTree(createEntryDb(fixture.appDriver, 'admin'), member)).toStrictEqual(tree)
}

function write(url: string, method: 'PATCH' | 'PUT', data: unknown) {
  return new Request(url, { method, headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(data) })
}
async function check(response: Response, expected: unknown) {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  const body = await response.json()
  expect(body).toStrictEqual(expected)
  return body
}
async function readProduct(product: typeof a, copy: Copy) {
  const productId = product.id,
    locale = copy.locale
  const detail = await check(await getDetail(new Request(base + productId), { params: Promise.resolve({ productId }) }), product)
  const current = await check(await getCopy(new Request(base + productId + '/copy/' + locale), { params: Promise.resolve({ productId, locale }) }), { copy })
  return { categoryId: detail.categoryId as string, copy: current.copy as Copy }
}
async function label(categoryId: string, locale: keyof typeof labels, name: string, expectedRevision?: string): Promise<string> {
  const url = base + 'categories/' + categoryId + '/localized-labels/' + locale
  const ctx = { params: Promise.resolve({ categoryId, locale }) }
  const response = expectedRevision ? await patchLabel(write(url, 'PATCH', { expectedRevision, name }), ctx) : await getLabel(new Request(url), ctx)
  const result = await check(response, { locale, name, revision: expect.stringMatching(/^[a-f0-9]{64}$/) })
  if (expectedRevision) expect(result.revision).not.toBe(expectedRevision)
  return result.revision
}
async function versions() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    expect((await tx.query('SELECT count(*)::int AS count FROM site_release')).rows).toStrictEqual([{ count: 0 }])
    return (
      await tx.query(
        'SELECT product_id,revision,author_type,author_id,restored_from_revision,snapshot FROM product_revision WHERE tenant_id=$1 ORDER BY revision',
        [tenantId],
      )
    ).rows
  })
}

it('从草稿详情识别同名三级分类，英简译名分开保存，只有中间的商品文案保存追加带原分类的商品快照', async () => {
  await enter(editor)
  const first = await readProduct(a, original)
  const other = await readProduct(b, sibling)
  const en = await label(first.categoryId, 'en', labels.en)
  const zh = await label(first.categoryId, 'zh-CN', labels['zh-CN'])
  const otherEn = await label(other.categoryId, 'en', labels.en)
  const otherZh = await label(other.categoryId, 'zh-CN', labels['zh-CN'])
  expect(await versions()).toStrictEqual([])

  const nextEn = await label(first.categoryId, 'en', 'Surface ceiling lights', en)
  expect(await versions()).toStrictEqual([])
  expect(await label(first.categoryId, 'zh-CN', labels['zh-CN'])).toBe(zh)
  const request = write(base + a.id + '/copy/en', 'PUT', { expected: first.copy, next: edited })
  await check(await putCopy(request, { params: Promise.resolve({ productId: a.id, locale: 'en' }) }), { changed: true })
  const saved = await versions()
  expect(saved).toStrictEqual([
    {
      product_id: a.id,
      revision: 1,
      author_type: 'USER',
      author_id: editor,
      restored_from_revision: null,
      snapshot: { schema: 1, product: { ...a, sortOrder: 0, priceDisplay: 'AUTO' }, copies: [edited], variants: [], prices: [] },
    },
  ])

  // 继续使用最初读到的简中版本；前两次保存都不应使它失效。
  const nextZh = await label(first.categoryId, 'zh-CN', '明装顶灯系列', zh)
  await enter(viewer)
  const updated = await readProduct(a, edited)
  const untouched = await readProduct(b, sibling)
  expect(await label(updated.categoryId, 'en', 'Surface ceiling lights')).toBe(nextEn)
  expect(await label(updated.categoryId, 'zh-CN', '明装顶灯系列')).toBe(nextZh)
  expect(await label(untouched.categoryId, 'en', labels.en)).toBe(otherEn)
  expect(await label(untouched.categoryId, 'zh-CN', labels['zh-CN'])).toBe(otherZh)
  expect(await versions()).toStrictEqual(saved)
  expect(network).not.toHaveBeenCalled()
}, 30000)
