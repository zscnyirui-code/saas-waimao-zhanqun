// Preview shows a stored version, and such versions are cleared again. Real actions, real migrations (PGlite with row level
// security), the real compiler.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { previewAction, publishReleaseAction, saveDraftAction } from '@/app/editor/actions'
import { previewLinkAction } from '@/app/editor/preview-actions'
import { selfContained } from '@/server/editor-saved-preview'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft } from '@/server/pages'

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
  resetDefaultStorefrontPublishBundle()
}, 120_000)
afterAll(async () => {
  resetDefaultStorefrontPublishBundle()
  await tdb?.close()
})

const asOwner = <T>(work: (query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>) => Promise<T>) =>
  tdb.admin.transaction((tx) => work((sql, params) => tx.query<Record<string, unknown>>(sql, params)))

async function openShop(slug: string) {
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  await asOwner(async (query) => {
    await query('SET LOCAL ROLE app_platform')
    await query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Preview Lighting', 'Preview Lighting', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [session.tenantId, slug],
    )
    await query("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')", [session.userId, `owner@${slug}.test`])
    await query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [session.tenantId, session.userId])
    await query('INSERT INTO company_profile (tenant_id) VALUES ($1)', [session.tenantId])
  })
  env.session = session
  await generateOnboardingDraft(db, session, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
  const loaded = await loadHomeDraft(db, session, 'en')
  if (loaded.status !== 'ok' || !loaded.page) throw new Error('no draft')
  let version = loaded.draftVersion
  /** the page with this headline, stored in the ordinary way or because Preview was pressed */
  const save = async (headline: string, forPreview?: true) => {
    const page = structuredClone(loaded.page) as PageData
    const hero = page.content.find((block) => block.type === 'Hero')
    if (!hero) throw new Error('no hero')
    hero.props.headline = headline
    const saved = await saveDraftAction(loaded.pageId, 'en', version, page, forPreview)
    if (!saved.ok) throw new Error(JSON.stringify(saved))
    version = saved.draftVersion
    return { page, version }
  }
  const stored = () =>
    asOwner(async (query) => {
      await query('SET LOCAL ROLE app_platform')
      const { rows } = await query('SELECT version, for_preview FROM page_version WHERE page_id = $1 ORDER BY version', [loaded.pageId])
      return rows.map((row) => `${row.version}${row.for_preview ? 'p' : ''}`)
    })
  return { session, pageId: loaded.pageId, first: version, save, stored }
}

it('draws the stored version, whatever the canvas sent along, and the pages behind its links', async () => {
  const shop = await openShop('saved-preview')
  const older = await shop.save('Headline of the older version')
  const newer = await shop.save('Headline of the newer version', true)
  const color = { color: { primary: '#123456' } }
  const seen = await previewAction(newer.page, 'en', color, shop.pageId, older.version)
  if (!seen.ok) throw new Error(seen.message)
  expect(seen.version).toBe(older.version)
  expect(seen.html).toContain('Headline of the older version')
  expect(seen.html).not.toContain('Headline of the newer version')
  expect(seen.html).toContain('#123456')
  // nothing is left that the frame would have to fetch: styles, scripts and the motion script are inside
  expect(seen.html).not.toMatch(/<link[^>]+rel="stylesheet"|<script[^>]+src="\/assets|site-motion-layer" content/)
  expect(seen.html).toContain('data-in-view')

  const follow = (address: string, version = newer.version) => previewLinkAction({ pageId: shop.pageId, version, locale: 'en', overrides: color, address })
  const home = await follow('/')
  if (!home.ok) throw new Error(home.reason)
  expect(home.html).toContain('Headline of the newer version')
  const contact = await follow('/contact')
  if (!contact.ok) throw new Error(contact.reason)
  expect(contact.html).toContain('#123456')
  expect(contact.html).not.toMatch(/<link[^>]+rel="stylesheet"|<script[^>]+src="\/assets/)
  expect(await follow('/no-such-page')).toEqual({ ok: false, reason: 'no_page' })
  expect(await follow('/../secret')).toEqual({ ok: false, reason: 'no_page' })
  expect(await follow('https://example.com/')).toEqual({ ok: false, reason: 'failed' })
  expect(await follow('/', 999)).toEqual({ ok: false, reason: 'failed' })

  // another shop sees neither
  await openShop('saved-preview-other')
  expect(await follow('/')).toEqual({ ok: false, reason: 'failed' })
  expect((await previewAction(newer.page, 'en', {}, shop.pageId, newer.version)).ok).toBe(false)
}, 60_000)

it('keeps the newest five preview versions of a page and every ordinary one', async () => {
  const shop = await openShop('preview-rule')
  const start = await shop.stored()
  const ordinary = [await shop.save('Ordinary 1')]
  const previews: number[] = []
  for (let n = 1; n <= 7; n++) previews.push((await shop.save(`Preview ${n}`, true)).version)
  ordinary.push(await shop.save('Ordinary 2'))
  const kept = (versions: number[]) => [
    ...start,
    ...[...ordinary.map((o) => String(o.version)), ...versions.map((v) => `${v}p`)].sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10)),
  ]
  expect(await shop.stored()).toEqual(kept(previews.slice(-5)))

  // the version that is the draft right now stays, however old it is; other old ones go with the next save
  const draft = await shop.save('Preview 8', true)
  await asOwner(async (query) => {
    await query('ALTER TABLE page_version DISABLE TRIGGER page_version_immutable')
    await query('ALTER TABLE page_version NO FORCE ROW LEVEL SECURITY')
    await query("UPDATE page_version SET created_at = now() - interval '8 days' WHERE page_id = $1", [shop.pageId])
    await query('ALTER TABLE page_version FORCE ROW LEVEL SECURITY')
    await query('ALTER TABLE page_version ENABLE TRIGGER page_version_immutable')
  })
  await db.asTenant({ ...shop.session, actor: 'MEMBER' }, (tx) => tx.query('SELECT c3_clear_preview_versions()'))
  expect(await shop.stored()).toEqual(kept([draft.version]))
  ordinary.push(await shop.save('Ordinary 3'))
  expect(await shop.stored()).toEqual(kept([]))
}, 60_000)

it('never clears a version that went online, nor one a translation was made from', async () => {
  const shop = await openShop('preview-online')
  const online = await shop.save('Went online', true)
  const published = await publishReleaseAction(online.page, 'en')
  expect(published, JSON.stringify(published)).toMatchObject({ ok: true })
  const source = await shop.save('Translated from', true)
  await asOwner(async (query) => {
    await query('SET LOCAL ROLE app_platform')
    await query(
      `INSERT INTO translation_status (tenant_id, page_id, locale, source_locale, status, source_version_id)
       SELECT tenant_id, page_id, 'ar', 'en', 'UP_TO_DATE', id FROM page_version WHERE page_id = $1 AND version = $2`,
      [shop.pageId, source.version],
    )
  })
  for (let n = 1; n <= 6; n++) await shop.save(`Later ${n}`, true)
  const left = await shop.stored()
  expect(left).toContain(`${online.version}p`)
  expect(left).toContain(`${source.version}p`)
  expect(left.filter((v) => v.endsWith('p'))).toHaveLength(7)
}, 90_000)

it('lets nobody clear versions without the right to edit pages', async () => {
  const shop = await openShop('preview-viewer')
  await asOwner(async (query) => {
    await query('SET LOCAL ROLE app_platform')
    await query("UPDATE membership SET role = 'VIEWER' WHERE tenant_id = $1", [shop.session.tenantId])
  })
  await expect(db.asTenant({ ...shop.session, actor: 'MEMBER' }, (tx) => tx.query('SELECT c3_clear_preview_versions()'))).rejects.toMatchObject({
    code: '42501',
  })
})

it('puts photos and the motion script into the page', () => {
  const files: Record<string, { content: string | Uint8Array; contentType: string }> = {
    'assets/a.css': { content: '.x{}', contentType: 'text/css' },
    'assets/motion.1.js': { content: 'moves()', contentType: 'application/javascript' },
    'assets/products/photo.1.webp': { content: new Uint8Array([1, 2, 3]), contentType: 'image/webp' },
  }
  const html = selfContained(
    '<head><link rel="stylesheet" href="/assets/a.css"><meta name="site-motion-layer" content="/assets/motion.1.js"></head><body><img src="/assets/products/photo.1.webp" srcset="/assets/products/photo.1.webp 1x"><img src="/assets/gone.png"></body>',
    (path) => files[path],
  )
  expect(html).toBe(
    '<head><style>.x{}</style></head><body><img src="data:image/webp;base64,AQID" srcset="data:image/webp;base64,AQID 1x"><img src="/assets/gone.png"><script>moves()</script></body>',
  )
})
