// B5-01/03 + B4-06. Repository writes, then actual merchant GET handlers.
// Temporary metadata only. The role changes are separate commits, not an atomic swap or a release.
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import { afterEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as getAlt } from '../src/app/api/merchant/assets/[assetId]/alt/[locale]/route'
import { GET as getLinks } from '../src/app/api/merchant/products/[productId]/assets/route'
import { GET as getDetail } from '../src/app/api/merchant/products/[productId]/route'
import { currentSession } from '../src/server/session'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))

const base = 'https://merchant.example.test/api/merchant/'
const member = { tenantId: randomUUID(), userId: randomUUID() }
const { tenantId, userId } = member
const locales = ['en', 'zh-CN'] as const

afterEach(() => {
  vi.unstubAllGlobals()
  cookie.mockReset()
  getDb.mockReset()
})

it('两款灯具共用正面图和侧面图，只换第一款主图：商品关联独立，双语图注跟随素材', { timeout: 120_000 }, async () => {
  const network = vi.fn(() => {
    throw new Error('Local database and route handlers only')
  })
  vi.stubGlobal('fetch', network)
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'fixture-photo-roles','Example','示例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'fixture-images@example.test','Fixture owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
    })
    const session = await auth.createSession({ ...member, ttlSec: 3600 })
    cookie.mockImplementation((name: string) => (name === 'admin_session' ? { value: session.tokenHash } : undefined))
    expect(await currentSession()).toStrictEqual(member)
    const db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    const repo = createExtendedPgRepositories(db)
    async function product(modelNo: string, nameZh: string) {
      const input = { categoryId: null, slug: 'panel-' + modelNo.toLowerCase(), sku: 'SKU-' + modelNo, modelNo, nameZh, status: 'DRAFT' as const }
      const { id } = await repo.upsertProductInDb({ ...member, ...input })
      return { id, ...input }
    }
    const small = await product('P20', '小号面板灯')
    const large = await product('P40', '大号面板灯')
    expect(small.id).not.toBe(large.id)
    async function photo(name: string, hex: string, en: string, zh: string) {
      const row = await repo.insertAssetInDb({
        ...member,
        kind: 'IMAGE',
        origin: 'UPLOADED',
        isFactualDepiction: true,
        storageKey: 'tenants/' + tenantId + '/assets/' + name + '.png',
        mimeType: 'image/png',
        sizeBytes: 1800,
        sha256: hex.repeat(64),
      })
      expect(row).toMatchObject({ tenantId, kind: 'IMAGE', origin: 'UPLOADED', isFactualDepiction: true })
      const text = { en, 'zh-CN': zh }
      // Existing merchant captions are fixtures. The read route is not a caption editor.
      await fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query('UPDATE asset SET alt_text=$3::jsonb WHERE tenant_id=$1 AND id=$2', [tenantId, row.id, JSON.stringify(text)])
      })
      return { id: row.id, text }
    }
    const front = await photo('front', 'a', 'White panel, front view', '白色面板灯正面')
    const side = await photo('side', 'b', 'Slim frame, side view', '薄边框侧面')
    expect(front.id).not.toBe(side.id)
    type Photo = typeof front
    const bind = (productId: string, picture: Photo, role: 'MAIN' | 'GALLERY') => repo.bindProductAssetInDb({ ...member, productId, assetId: picture.id, role })
    for (const item of [small, large]) {
      await bind(item.id, front, 'MAIN')
      await bind(item.id, side, 'GALLERY')
    }

    let reads = 0
    async function read(pending: Promise<Response>) {
      const response = await pending
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      reads++
      return response.json()
    }
    async function check(item: typeof small, main: Photo | null) {
      const url = base + 'products/' + item.id
      const params = Promise.resolve({ productId: item.id })
      expect(await read(getDetail(new Request(url), { params }))).toStrictEqual(item)
      const page = await read(getLinks(new Request(url + '/assets'), { params }))
      const expected = [front, side]
        .map((p) => ({
          assetId: p.id,
          variantId: null,
          role: p.id === main?.id ? 'MAIN' : 'GALLERY',
          sortOrder: 0,
          confirmed: false,
        }))
        .sort((a, b) => a.assetId.localeCompare(b.assetId))
      expect(page).toStrictEqual({ items: expected, nextCursor: null })
      // Resolve captions from the returned asset IDs, not a main/gallery slot or original ordering.
      for (const { assetId } of page.items) {
        const picture = assetId === front.id ? front : side
        for (const locale of locales) {
          const request = new Request(base + 'assets/' + assetId + '/alt/' + locale)
          const body = await read(getAlt(request, { params: Promise.resolve({ assetId, locale }) }))
          expect(body).toStrictEqual({ alt: picture.text[locale] })
        }
      }
    }
    async function checkBoth(main: Photo | null) {
      await check(small, main)
      await check(large, front)
    }
    await checkBoth(front)
    await bind(small.id, front, 'GALLERY')
    await checkBoth(null)
    await bind(small.id, side, 'MAIN')
    await checkBoth(side)
    await bind(small.id, front, 'GALLERY')
    await bind(small.id, side, 'MAIN')
    await checkBoth(side)
    expect(reads).toBe(48)
    expect(network).not.toHaveBeenCalled()
  } finally {
    await fixture.close()
  }
})
