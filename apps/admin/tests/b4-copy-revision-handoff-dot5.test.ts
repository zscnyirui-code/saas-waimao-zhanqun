// B4-02/06/07/13: two people edit one draft from independently read locale baselines.
// Re-entering the old English copy is a normal edit, not a product restore or a buyer publication.
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { MerchantProductCopy as Copy } from '@platform/db-repositories/merchant-product-copy'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as readAssets } from '../src/app/api/merchant/products/[productId]/assets/route'
import { GET, PUT } from '../src/app/api/merchant/products/[productId]/copy/[locale]/route'
import { GET as readDetail } from '../src/app/api/merchant/products/[productId]/route'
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
  admin = randomUUID(),
  productId = randomUUID(),
  assetId = randomUUID()
const origin = 'https://merchant.example.test'
const endpoint = origin + '/api/merchant/products/' + productId
const product = { id: productId, categoryId: null, sku: '0007-LT', modelNo: 'Desk-A', nameZh: '台灯样品', slug: 'lamp-draft', status: 'DRAFT' }
const en: Copy = { locale: 'en', title: 'Desk lamp', description: 'For reading', sellingPoints: ['Soft light'], applications: ['Office'] }
const zh: Copy = { locale: 'zh-CN', title: '台灯', description: null, sellingPoints: ['柔光'], applications: ['书房'] }
const editedEn: Copy = { ...en, title: 'Reading lamp', description: null, sellingPoints: ['Soft light', 'Adjustable head'], applications: ['Study', 'Office'] }
const editedZh: Copy = { ...zh, title: '阅读台灯', description: '适用于书桌', sellingPoints: ['可调灯头', '柔光'], applications: ['书房', '办公室'] }
const enId = randomUUID(),
  zhId = randomUUID()
const network = vi.fn(() => {
  throw new Error('No outbound requests in the local product fixture')
})
let fixture: TestDb

beforeAll(async () => {
  vi.stubGlobal('fetch', network)
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'b4-handoff','Fixture','示例','VN','lighting','1.0','ACTIVE')",
      [tenantId],
    )
    for (const [userId, role] of [
      [editor, 'EDITOR'],
      [admin, 'ADMIN'],
    ] as const) {
      await tx.query('INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,$3)', [userId, role.toLowerCase() + '@example.test', role])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,$3,'ACTIVE')", [tenantId, userId, role])
    }
    await tx.query('INSERT INTO product(tenant_id,id,sku,model_no,name_zh,slug,status) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
      tenantId,
      productId,
      product.sku,
      product.modelNo,
      product.nameZh,
      product.slug,
      product.status,
    ])
    for (const [id, copy] of [
      [enId, en],
      [zhId, zh],
    ] as const) {
      await tx.query(
        "INSERT INTO product_copy(tenant_id,product_id,id,locale,title,description,selling_points,applications,author_type) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'SYSTEM')",
        [tenantId, productId, id, copy.locale, copy.title, copy.description, copy.sellingPoints, copy.applications],
      )
    }
    await tx.query(
      "INSERT INTO asset(id,tenant_id,kind,origin,storage_key,mime_type,size_bytes,sha256,rights_note) VALUES ($1,$2,'IMAGE','UPLOADED','fixtures/desk.jpg','image/jpeg',512,$3,'Synthetic fixture')",
      [assetId, tenantId, 'a'.repeat(64)],
    )
    await tx.query("INSERT INTO product_asset(tenant_id,product_id,asset_id,role,sort_order,confirmed_by,confirmed_at) VALUES ($1,$2,$3,'MAIN',7,$4,now())", [
      tenantId,
      productId,
      assetId,
      editor,
    ])
  })
}, 120000)
afterAll(async () => {
  vi.unstubAllGlobals()
  await fixture?.close()
}, 30000)

async function login(userId: string) {
  const session = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
  cookie.mockImplementation((name: string) => (name === 'admin_session' ? { value: session.tokenHash } : undefined))
  expect(await currentSession()).toStrictEqual({ tenantId, userId })
}
async function check(response: Response, expected: unknown) {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  const body = await response.json()
  expect(body).toStrictEqual(expected)
  return body
}
async function read(copy: Copy): Promise<Copy> {
  const { locale } = copy
  const result = await check(await GET(new Request(endpoint + '/copy/' + locale), { params: Promise.resolve({ productId, locale }) }), { copy })
  return result.copy
}
async function put(expected: Copy, next: Copy, changed: boolean) {
  const { locale } = next
  const request = new Request(endpoint + '/copy/' + locale, {
    method: 'PUT',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ expected, next }),
  })
  await check(await PUT(request, { params: Promise.resolve({ productId, locale }) }), { changed })
}
async function inspectProduct() {
  const params = Promise.resolve({ productId })
  await check(await readDetail(new Request(endpoint), { params }), product)
  await check(await readAssets(new Request(endpoint + '/assets'), { params }), {
    items: [{ assetId, variantId: null, role: 'MAIN', sortOrder: 7, confirmed: true }],
    nextCursor: null,
  })
}

async function history() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const versions = (
      await tx.query(
        'SELECT revision,author_type,author_id,restored_from_revision,snapshot FROM product_revision WHERE tenant_id=$1 AND product_id=$2 ORDER BY revision',
        [tenantId, productId],
      )
    ).rows
    const audit = (
      await tx.query<{ id: string }>(
        "SELECT id,actor_type,actor_id,target_type,target_id,metadata FROM audit_log WHERE tenant_id=$1 AND action='product_copy.save' ORDER BY id",
        [tenantId],
      )
    ).rows
    const copies = (
      await tx.query('SELECT id,locale,author_type,edited_by,xmin::text AS version FROM product_copy WHERE tenant_id=$1 AND product_id=$2 ORDER BY locale', [
        tenantId,
        productId,
      ])
    ).rows
    const releases = (await tx.query('SELECT count(*)::int AS count FROM site_release')).rows
    expect(releases).toStrictEqual([{ count: 0 }])
    return { versions, audit, copies }
  })
}

it('英中编辑交接后手动改回英文，版本和审计只随三次实际修改追加，主数据与已确认主图保持不变', async () => {
  await login(editor)
  await inspectProduct()
  const firstEnglish = await read(en)
  await login(admin)
  const firstChinese = await read(zh)
  const initial = await history()
  expect(initial.versions).toEqual([])
  expect(initial.audit).toEqual([])
  const expectedVersions: unknown[] = []
  async function saveAndReplay(userId: string, expected: Copy, next: Copy, english: Copy, chinese: Copy) {
    await login(userId)
    const before = await history()
    await put(expected, next, true)
    await read(english)
    await read(chinese)
    await inspectProduct()
    const after = await history()
    expectedVersions.push({
      revision: expectedVersions.length + 1,
      author_type: 'USER',
      author_id: userId,
      restored_from_revision: null,
      snapshot: { schema: 1, product: { ...product, sortOrder: 0, priceDisplay: 'AUTO' }, copies: [english, chinese], variants: [], prices: [] },
    })
    expect(after.versions).toStrictEqual(expectedVersions)
    const target = next.locale === 'en' ? enId : zhId
    const other = next.locale === 'en' ? zhId : enId
    expect(after.copies.find((row) => row.id === target)).toMatchObject({ locale: next.locale, author_type: 'USER', edited_by: userId })
    expect(after.copies.find((row) => row.id === other)).toStrictEqual(before.copies.find((row) => row.id === other))
    expect(after.audit).toHaveLength(expectedVersions.length)
    expect(after.audit).toEqual(expect.arrayContaining(before.audit))
    expect(after.audit.filter((row) => !before.audit.some((previous) => previous.id === row.id))).toStrictEqual([
      { id: expect.any(String), actor_type: 'USER', actor_id: userId, target_type: 'PRODUCT_COPY', target_id: target, metadata: { locale: next.locale } },
    ])
    await put(expected, next, false)
    expect(await history()).toStrictEqual(after)
    await inspectProduct()
  }
  await saveAndReplay(editor, firstEnglish, editedEn, editedEn, zh)
  // This Chinese baseline is still the original read, made before the English save.
  await saveAndReplay(admin, firstChinese, editedZh, editedEn, editedZh)
  await login(editor)
  const latestEnglish = await read(editedEn)
  await saveAndReplay(editor, latestEnglish, firstEnglish, en, editedZh)
  await login(admin)
  await read(en)
  await read(editedZh)
  await inspectProduct()
  expect(network).not.toHaveBeenCalled()
}, 30000)
