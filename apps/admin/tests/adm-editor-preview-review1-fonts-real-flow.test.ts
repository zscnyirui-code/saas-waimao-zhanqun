// @vitest-environment happy-dom
// The fonts that a merchant chose, in the preview: the frame has no address, so the page opened first and every page behind a
// link carry the font files inside and ask nobody for them. Real migrations on PGlite, real compiler and server actions.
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
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { FILES_PAGE, openPreviewShop, type PreviewShop, SEARCH_PAGE } from './preview-shop-fixture'

let tdb: TestDb
let shop: PreviewShop
beforeAll(async () => {
  resetDefaultStorefrontPublishBundle()
  tdb = await createTestDb()
  const db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
  shop = await openPreviewShop(tdb, db, 'fonts')
  env.session = shop.session
}, 180_000)
afterAll(async () => {
  resetDefaultStorefrontPublishBundle()
  await tdb?.close()
})

const CHOSEN = { font: { heading: 'manrope', body: 'source-sans' } } as const

/** Every address that a browser would load for this page, without what the page carries itself */
function asked(html: string): string[] {
  const page = new DOMParser().parseFromString(html, 'text/html')
  const styles = [...page.querySelectorAll('style')].map((el) => el.textContent ?? '')
  return [
    ...styles.flatMap((css) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/url\(\s*["']?([^"')]+)/g)].map(([, address]) => address as string)),
    ...[...page.querySelectorAll('link[rel="stylesheet"], link[rel="preload"], script[src]')].map(
      (el) => el.getAttribute('href') ?? el.getAttribute('src') ?? '',
    ),
  ].filter((address) => !address.startsWith('data:') && !address.startsWith('#'))
}
function expectFontsInside(html: string, where: string): void {
  const faces = [...html.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, face]) => face as string)
  for (const family of ['Manrope', 'Source Sans 3']) {
    const own = faces.filter((face) => face.includes(`'${family}'`))
    expect(own.length, `${where}: ${family}`).toBeGreaterThan(0)
    for (const face of own) {
      const data = /url\(["']?data:font\/woff2;base64,([A-Za-z0-9+/=]+)["']?\)/.exec(face)?.[1]
      expect(data !== undefined, `${where}: a file of ${family} is not in the page`).toBe(true)
      const bytes = Buffer.from(data ?? '', 'base64')
      expect(bytes.subarray(0, 4).toString('latin1'), `${where}: ${family}`).toBe('wOF2')
      // the whole file: a woff2 names its own length
      expect(bytes.readUInt32BE(8), `${where}: ${family}`).toBe(bytes.length)
    }
  }
  expect(asked(html), where).toEqual([])
  expect(/<link[^>]+as="font"/.test(html), `${where}: a font is asked for early`).toBe(false)
}

it('the page opened first', async () => {
  const { page, pageId, version } = shop.opened
  const seen = await previewAction(page as PageData, 'en', CHOSEN, pageId, version)
  if (!seen.ok) throw new Error(seen.message)
  expectFontsInside(seen.html, 'opened')
}, 60_000)

it.each(['/', '/products', '/products/alpha-lamp', '/inquiry-basket', '/parts', SEARCH_PAGE, FILES_PAGE])(
  'the page %s behind a link',
  async (address) => {
    const { pageId, version } = shop.opened
    const seen = await previewLinkAction({ pageId, version, locale: 'en', overrides: CHOSEN, address })
    if (!seen.ok) throw new Error(`${address}: ${seen.reason}`)
    expectFontsInside(seen.html, address)
  },
  60_000,
)

it('without a choice no font file is carried', async () => {
  const { page, pageId, version } = shop.opened
  const seen = await previewAction(page as PageData, 'en', {}, pageId, version)
  if (!seen.ok) throw new Error(seen.message)
  expect(seen.html.includes('data:font/')).toBe(false)
  expect(asked(seen.html)).toEqual([])
}, 60_000)
