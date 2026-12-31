// #2297, review round 1, on the server (no browser here, which is why it is a file of its own): real drafts, the real
// publish, menus, checklist, canvas and previews on PGlite; only the web server that receives the files is replaced.
// R3: a starter photo is published as a file of the release however its number is written.
// R4: one starter file that cannot be read stops what buyers or a preview would show, and nothing else.
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { STARTER_CC0_MEDIA, type StarterCc0MediaItem } from '@platform/renderer/example-content'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { idSchema, type PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '', role: 'OWNER' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

// A disk on which some starter files are gone or empty; every other file is the real one
const disk = vi.hoisted(() => {
  const broken = new Map<string, 'gone' | 'empty'>()
  const how = (file: unknown) =>
    broken.get(
      String(file instanceof URL ? file.pathname : file)
        .split('/')
        .pop() as string,
    )
  const gone = (file: unknown) => Object.assign(new Error(`ENOENT: no such file or directory, open '${String(file)}'`), { code: 'ENOENT' })
  return { broken, how, gone }
})
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  const readFile = async (file: never, ...rest: never[]) => {
    const kind = disk.how(file)
    if (kind === 'gone') throw disk.gone(file)
    return kind === 'empty' ? Buffer.alloc(0) : real.readFile(file, ...rest)
  }
  return { ...real, readFile, default: { ...real, readFile } }
})

import { previewAction } from '@/app/editor/actions'
import { toPuckData } from '@/editor/puck-data'
import { sampleProps } from '@/editor/section-catalog'
import { readCanvasSite } from '@/server/canvas-site'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { saveDraft } from '@/server/pages'
import { loadSiteMenus } from '@/server/site-menus'
import { createPreviewLink, openPreview } from '@/server/site-preview-links'
import { listDraftChecks } from '@/server/site-releases'

type Block = { type: string; props: Record<string, unknown> }
type Shop = { tenantId: string; userId: string; role: 'OWNER' }
let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
const asPlatform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})
beforeEach(() => {
  disk.broken.clear()
  // the links of a preview are signed with it
  vi.stubEnv('SESSION_SECRET', 'a-secret-for-this-test-only-0123456789')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  env.getDb.mockResolvedValue(db)
})

const PHOTOS = STARTER_CC0_MEDIA as readonly StarterCc0MediaItem[]
const photo = (n: number) => PHOTOS[n] as StarterCc0MediaItem
const section = (type: string, id: string, props: object): Block => {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(type)
  return { type, props: { ...(sampleProps(def, 'en') as object), ...props, id } }
}
const imageSection = (id: string, assetId: string, alt: string) => section('Image', id, { image: { assetId, alt } })

/** A shop whose saved home page starts with these sections */
async function openShop(added: Block[]) {
  const shop: Shop = { tenantId: randomUUID(), userId: randomUUID(), role: 'OWNER' }
  const slug = `round1-${shop.tenantId.slice(0, 8)}`
  await asPlatform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'Round Lighting', 'round', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [shop.tenantId, slug],
  )
  await asPlatform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'o')", [shop.userId, `owner@${slug}.test`])
  await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
  await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
  await asPlatform("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) ON CONFLICT (tenant_id) DO NOTHING", [shop.tenantId])
  env.session = shop
  await generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
  const [home] = await asPlatform<{ id: string; site_id: string; draft_version: number; page: PageData }>(
    "SELECT id, site_id, draft_version, draft_data -> 'locales' -> 'en' AS page FROM page WHERE tenant_id = $1 AND page_type = 'HOME'",
    [shop.tenantId],
  )
  if (!home) throw new Error('no home page')
  const data = toPuckData({ ...home.page, content: [...added, ...home.page.content] } as unknown as PageData)
  const saved = await saveDraft(db, shop, { pageId: home.id, locale: 'en', baseVersion: home.draft_version, data, requiredBlockIds: [] })
  expect(saved).toEqual({ ok: true, draftVersion: expect.any(Number) })
  const target = { siteId: home.site_id, pageId: home.id, expectedDraftVersion: (saved as { draftVersion: number }).draftVersion }

  const publish = async () => {
    const files = new Map<string, unknown>()
    const storefrontTarget = {
      siteEngine: {
        validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
        allocatePlatformSubdomain: (_t: string, label: string) => `${label}.sites.neutral-host.test`,
        publishStaticRelease: async (input: { tenantId: string; releaseId: string; files: Record<string, { content: unknown }> }) => {
          for (const [name, file] of Object.entries(input.files)) files.set(name, file.content)
          return { storagePrefix: `releases/${input.tenantId}/${input.releaseId}` }
        },
      },
    } as unknown as StorefrontPublishTarget
    // thrown or returned, a refusal is a refusal
    const result = await runPublishRelease(data, 'en', { target, storefrontTarget }).catch((error: unknown) => ({ ok: false as const, message: String(error) }))
    return { result, files, html: String(files.get('index.html') ?? '') }
  }
  return { shop, siteId: home.site_id, pageId: home.id, data, publish }
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const original = async (item: StarterCc0MediaItem) => {
  const { readFileSync } = await vi.importActual<typeof import('node:fs')>('node:fs')
  return sha256(readFileSync(path.resolve(import.meta.dirname, '../public/starter-media/cc0', item.file)))
}
const srcOfAlt = (html: string, alt: string): string | undefined =>
  html.match(new RegExp(`<img\\b[^>]*\\balt="${alt}"[^>]*>`))?.[0].match(/\bsrc="([^"]+)"/)?.[1]

describe('R3: the number of a starter photo in any spelling', () => {
  const upper = (n: number) => photo(n).assetId.toUpperCase()
  const mixed = (n: number) => photo(n).assetId.replace('cc', 'Cc')

  it('publishes the photo itself as a file of the release, alone, in a list and inside columns', async () => {
    for (const id of [upper(0), mixed(1), upper(2)]) {
      expect(idSchema.safeParse(id).success).toBe(true)
      expect(PHOTOS.map((item) => item.assetId)).not.toContain(id)
    }
    const [slot = '', ...otherSlots] = FULL_BLOCK_REGISTRY.get('Columns')?.slots ?? []
    const grid = section('CategoryGrid', 'grid', {})
    const items = (grid.props.items as object[]).map((item, n) => (n === 1 ? { ...item, image: { assetId: upper(2), alt: 'upper in a list' } } : item))
    const { publish } = await openShop([
      imageSection('upper', upper(0), 'upper alone'),
      imageSection('mixed', mixed(1), 'mixed alone'),
      { ...grid, props: { ...grid.props, items } },
      section('Columns', 'columns', {
        ...Object.fromEntries(otherSlots.map((key) => [key, []])),
        [slot]: [imageSection('inner', upper(3), 'upper in columns')],
      }),
      // the same photo written both ways on one page
      imageSection('lower', photo(0).assetId, 'lower beside it'),
    ])
    const { result, files, html } = await publish()
    expect(result).toMatchObject({ ok: true })
    const placed: [string, number][] = [
      ['upper alone', 0],
      ['mixed alone', 1],
      ['upper in a list', 2],
      ['upper in columns', 3],
      ['lower beside it', 0],
    ]
    const published = await Promise.all(
      placed.map(async ([alt, n]) => {
        const src = srcOfAlt(html, alt)
        const bytes = src && files.get(src.replace(/^\//, ''))
        return {
          alt,
          file: bytes instanceof Uint8Array && sha256(bytes) === (await original(photo(n))) ? 'the photo, in the release' : `${src} is not in the release`,
        }
      }),
    )
    expect(published).toEqual(placed.map(([alt]) => ({ alt, file: 'the photo, in the release' })))
    // the console's own address of these files does not exist on the buyer's site
    const leaking = [...files].filter(([, content]) => typeof content === 'string' && content.includes('/starter-media/')).map(([name]) => name)
    expect(leaking).toEqual([])
  }, 120_000)
})

describe.each(['gone', 'empty'] as const)('R4: a starter file on the page is %s', (kind) => {
  const BROKEN = photo(0)
  const open = async () => openShop([imageSection('broken', BROKEN.assetId, 'the broken one')])

  it('the menus open and are the same as ever', async () => {
    const { shop } = await open()
    const healthy = await loadSiteMenus(db, shop)
    expect(healthy?.pages.length).toBeGreaterThan(1)
    disk.broken.set(BROKEN.file, kind)
    expect(await loadSiteMenus(db, shop)).toEqual(healthy)
  }, 60_000)

  it('the checks before a publish, which read no files, still answer', async () => {
    const { shop } = await open()
    const healthy = await listDraftChecks(db, shop as never, 'en')
    disk.broken.set(BROKEN.file, kind)
    expect(await listDraftChecks(db, shop as never, 'en')).toEqual(healthy)
  }, 60_000)

  it('the canvas shows the records of the shop, and the failure is in the log with the name of the file', async () => {
    const { shop } = await open()
    const healthy = await readCanvasSite(shop as never, 'en')
    expect(healthy.records?.pages.length).toBeGreaterThan(1)
    disk.broken.set(BROKEN.file, kind)
    const logged: string[] = []
    for (const level of ['error', 'warn'] as const)
      vi.spyOn(console, level).mockImplementation(
        (...words: unknown[]) => void logged.push(words.map((one) => (one instanceof Error ? one.message : String(one))).join(' ')),
      )
    const read = await readCanvasSite(shop as never, 'en')
    expect(read.records).toEqual(healthy.records)
    expect(logged.join('\n')).toContain(BROKEN.file)
  }, 60_000)

  it('a publish still stops, names the file, and sends nothing out', async () => {
    const { publish } = await open()
    disk.broken.set(BROKEN.file, kind)
    const { result, files } = await publish()
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).toContain(BROKEN.file)
    expect([...files.keys()]).toEqual([])
  }, 60_000)

  it('both previews still stop and name the file', async () => {
    const { shop, siteId, pageId, data } = await open()
    expect(await previewAction(data, 'en', undefined, pageId)).toMatchObject({ ok: true })
    disk.broken.set(BROKEN.file, kind)
    expect(await previewAction(data, 'en', undefined, pageId)).toEqual({ ok: false, message: expect.stringContaining(BROKEN.file) })
    const link = await createPreviewLink(db, shop as never, siteId, { scope: 'draft', hours: 24, note: null }, 'https://console.test')
    await expect(openPreview(db, link.url.split('/').at(-1) as string)).rejects.toThrow(BROKEN.file)
  }, 60_000)
})
