// @vitest-environment happy-dom
// A merchant's own approved photo in the preview: the frame has no address that could answer for /assets/..., so the page
// opened first and the pages behind its links carry the picture inside, once for each place that shows it and not again in
// tags nobody sees. Real migrations on PGlite, real compiler and server actions.
import { createHash, randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { previewAction } from '@/app/editor/actions'
import { previewLinkAction } from '@/app/editor/preview-actions'
import { selfContained } from '@/server/editor-saved-preview'
import { getDefaultStorefrontPublishBundle, resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { openPreviewShop, type PreviewShop } from './preview-shop-fixture'

let tdb: TestDb
let shop: PreviewShop
const photo = new TextEncoder().encode('the website copy of the photo of the Alpha lamp')
const inside = `data:image/png;base64,${Buffer.from(photo).toString('base64')}`

beforeAll(async () => {
  resetDefaultStorefrontPublishBundle()
  tdb = await createTestDb()
  const db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
  shop = await openPreviewShop(tdb, db, 'photos')
  env.session = shop.session
  const { tenantId, userId } = shop.session
  const original = `tenants/${tenantId}/originals/alpha.png`
  const rendition = `tenants/${tenantId}/renditions/alpha-960.png`
  const storage = getDefaultStorefrontPublishBundle()?.storage
  await storage?.putObject({ tenantId, path: rendition, body: photo, contentType: 'image/png' })
  const [sourceFileId, assetId] = [randomUUID(), randomUUID()]
  const sha = createHash('sha256').update(original).digest('hex')
  await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
    await tx.query(
      `INSERT INTO source_file (id, tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by,
                                data_level, data_level_confirmed_by, data_level_confirmed_at, scan_status)
       VALUES ($1, $2, 'IMAGE', 'alpha.png', 'image/png', 9, $3, $4, $5, 'PUBLIC', $5, now(), 'CLEAN')`,
      [sourceFileId, tenantId, sha, original, userId],
    )
    await tx.query(
      `INSERT INTO asset (id, tenant_id, kind, origin, is_factual_depiction, storage_key, mime_type, size_bytes, sha256,
                          source_file_id, alt_text, rights_issues)
       VALUES ($1, $2, 'IMAGE', 'UPLOADED', true, $3, 'image/png', 9, $4, $5, '{"en":"Alpha lamp front"}', '{}')`,
      [assetId, tenantId, original, sha, sourceFileId],
    )
    await tx.query(
      `INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, width, height, storage_key, mime_type, size_bytes)
       VALUES ($1, $2, 'RESPONSIVE', 'PNG', 960, 720, $3, 'image/png', $4)`,
      [tenantId, assetId, rendition, photo.byteLength],
    )
    await tx.query(
      `INSERT INTO product_asset (tenant_id, product_id, asset_id, role, sort_order, match_method, confirmed_by, confirmed_at)
       SELECT tenant_id, id, $2, 'MAIN', 0, 'MANUAL', $3, now() FROM product WHERE tenant_id = $1 AND sku = 'AL-100'`,
      [tenantId, assetId, userId],
    )
  })
}, 180_000)
afterAll(async () => {
  resetDefaultStorefrontPublishBundle()
  await tdb?.close()
})

/** What the frame would have to fetch, and what it carries */
function expectPictureInside(html: string): void {
  const page = new DOMParser().parseFromString(html, 'text/html')
  const shown = [...page.querySelectorAll('img')].filter((img) => img.getAttribute('src') === inside)
  expect(shown.length, 'the photo is on the page').toBeGreaterThan(0)
  const asked = [...page.querySelectorAll('[src], [srcset], [poster], [style], link[rel="preload"]')].flatMap((el) =>
    ['src', 'srcset', 'poster', 'style', 'href'].map((name) => el.getAttribute(name) ?? '').filter((value) => /(^|[\s,('"])\/assets\//.test(value)),
  )
  expect(asked).toEqual([])
  // one copy for each element that shows it, none in share or search tags
  expect(html.split(inside).length - 1).toBe(shown.length)
  expect(html).not.toContain('preview.invaliddata:')
}

it('the page opened first and a page behind a link show the photo', async () => {
  const { page, pageId, version } = shop.opened
  const grid = {
    type: 'ProductGrid',
    props: { id: 'grid', _v: 1, title: 'Our products', source: { kind: 'all' }, limit: 12, columns: 3, showInquiryButton: true },
  }
  const withGrid = { ...page, content: [...page.content, grid] } as unknown as PageData
  const first = await previewAction(withGrid, 'en', {}, pageId)
  if (!first.ok) throw new Error(first.message)
  expectPictureInside(first.html)
  const linked = await previewLinkAction({ pageId, version, locale: 'en', overrides: {}, address: '/products' })
  if (!linked.ok) throw new Error(linked.reason)
  expectPictureInside(linked.html)
}, 90_000)

it('a picture offered in several sizes is carried once, also in a poster and an inline style', () => {
  const files: Record<string, { content: Uint8Array; contentType: string }> = {
    'assets/products/big.webp': { content: new Uint8Array([1, 2, 3]), contentType: 'image/webp' },
    'assets/products/small.webp': { content: new Uint8Array([4]), contentType: 'image/webp' },
  }
  const html = selfContained(
    '<meta property="og:image" content="https://a.preview.invalid/assets/products/big.webp"><picture><source type="image/webp" srcset="/assets/products/small.webp 400w, /assets/products/big.webp 800w"><img src="/assets/products/big.webp" srcset="/assets/products/small.webp 400w, /assets/products/big.webp 800w" sizes="100vw"></picture><video poster="/assets/products/big.webp"></video><div style="background-image:url(\'/assets/products/big.webp\')"></div>',
    (path) => files[path],
  )
  expect(html).toBe(
    '<meta property="og:image" content="https://a.preview.invalid/assets/products/big.webp"><picture><img src="data:image/webp;base64,AQID" sizes="100vw"></picture><video poster="data:image/webp;base64,AQID"></video><div style="background-image:url(\'data:image/webp;base64,AQID\')"></div>',
  )
})
