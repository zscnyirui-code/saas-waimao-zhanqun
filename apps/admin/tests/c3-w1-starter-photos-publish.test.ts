// #2297, points 1 and 5: every section goes live as it comes from the library, a starter photo stays wherever it stands
// (factual sections and sections inside columns too), and a starter photo that cannot be read is never published as a hole.
// Real draft, real publish on PGlite; only the web server that receives the files is replaced.
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { exampleDrawing, STARTER_CC0_MEDIA, starterCc0ById } from '@platform/renderer/example-content'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

// A disk on which one starter photo is gone or empty; every other file is the real one.
const disk = vi.hoisted(() => {
  const state = { broken: new Map<string, 'gone' | 'empty'>(), asked: [] as string[] }
  const how = (file: unknown) => {
    const name = String(file instanceof URL ? file.pathname : file)
      .split('/')
      .pop() as string
    const kind = state.broken.get(name)
    if (kind) state.asked.push(name)
    return kind
  }
  const gone = (file: unknown) => Object.assign(new Error(`ENOENT: no such file or directory, open '${String(file)}'`), { code: 'ENOENT' })
  return { state, how, gone }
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
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const readFileSync = (file: never, ...rest: never[]) => {
    const kind = disk.how(file)
    if (kind === 'gone') throw disk.gone(file)
    return kind === 'empty' ? Buffer.alloc(0) : real.readFileSync(file, ...rest)
  }
  const promises = { ...real.promises, readFile: (await import('node:fs/promises')).readFile }
  return { ...real, readFileSync, promises, default: { ...real, readFileSync, promises } }
})

import { toPuckData } from '@/editor/puck-data'
import { SECTION_TYPES, sampleProps, sectionNeeds } from '@/editor/section-catalog'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { saveDraft } from '@/server/pages'

type Block = { type: string; props: Record<string, unknown> }
type Picture = { assetId: string; alt: string }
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
  disk.state.broken.clear()
  disk.state.asked.length = 0
})

// as Puck names a block that is put on a page
const withIds = (block: Block, id: string): Block => ({
  type: block.type,
  props: {
    ...Object.fromEntries(
      Object.entries(block.props).map(([key, value]) => [
        key,
        Array.isArray(value) ? value.map((v, n) => (v?.props ? withIds(v, `${id}-${key}-${n}`) : v)) : value,
      ]),
    ),
    id,
  },
})
const sample = (type: string, locale: 'en' | 'zh-CN'): Block => {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(type)
  return withIds({ type, props: sampleProps(def, locale) }, `new-${type.toLowerCase()}`)
}

/** Every picture in a value; by name of the property, since the database keeps those in an order of its own */
const picturesIn = (value: unknown): Picture[] => {
  if (!value || typeof value !== 'object') return []
  if (typeof (value as Picture).assetId === 'string') return [value as Picture]
  if (Array.isArray(value)) return value.flatMap(picturesIn)
  return Object.entries(value)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([, inner]) => picturesIn(inner))
}

async function publish(locale: 'en' | 'zh-CN', added: Block[]) {
  const shop = { tenantId: randomUUID(), userId: randomUUID() }
  const slug = `starter-${shop.tenantId.slice(0, 8)}`
  await asPlatform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'Starter Lighting', 'starter', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [shop.tenantId, slug],
  )
  await asPlatform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'o')", [shop.userId, `owner@${slug}.test`])
  await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
  await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
  await asPlatform('INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, $2, ARRAY[$2]) ON CONFLICT (tenant_id) DO NOTHING', [
    shop.tenantId,
    locale,
  ])
  env.session = shop
  await generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale })
  const readHome = async () =>
    (
      await asPlatform<{ id: string; site_id: string; draft_version: number; page: PageData }>(
        "SELECT id, site_id, draft_version, draft_data -> 'locales' -> $2::text AS page FROM page WHERE tenant_id = $1 AND page_type = 'HOME'",
        [shop.tenantId, locale],
      )
    )[0] as { id: string; site_id: string; draft_version: number; page: PageData }
  const home = await readHome()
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
  const data = { ...home.page, content: [...added, ...home.page.content] } as unknown as PageData
  const saved = await saveDraft(db, shop, { pageId: home.id, locale, baseVersion: home.draft_version, data: toPuckData(data), requiredBlockIds: [] })
  expect(saved).toEqual({ ok: true, draftVersion: expect.any(Number) })
  const stored = (await readHome()).page
  const settled = await runPublishRelease(toPuckData(data), locale, {
    target: { siteId: home.site_id, pageId: home.id, expectedDraftVersion: (saved as { draftVersion: number }).draftVersion },
    storefrontTarget,
  }).then(
    (result) => ({ result, error: undefined }),
    (error: unknown) => ({ result: undefined, error }),
  )
  return { ...settled, stored, html: files.has('index.html') ? String(files.get('index.html')) : undefined, files }
}

const notices = (result: unknown) => (result as { notices?: { text: string }[] }).notices ?? []
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const count = (text: string, part: string) => text.split(part).length - 1
/** The address of the picture that carries this description */
const srcOfAlt = (html: string, alt: string): string | undefined =>
  html.match(new RegExp(`<img\\b[^>]*\\balt="${alt}"[^>]*>`))?.[0].match(/\bsrc="([^"]+)"/)?.[1]

/** The section with a starter photo of its own in every place that holds a picture */
const withStarterPhotos = (block: Block, from: number): Block => {
  const next = structuredClone(block)
  picturesIn(next.props).forEach((picture, n) => {
    picture.assetId = STARTER_CC0_MEDIA[(from + n) % STARTER_CC0_MEDIA.length]?.assetId as string
    picture.alt = `starter in ${block.type} ${n}`
  })
  return next
}

/** Sections with looks that show no picture: the look, or looks, in which each of their pictures is on the page */
const LOOKS_WITH_PICTURES: Record<string, readonly string[]> = {
  PageHeader: ['image'],
  Consult: ['regional-sales'],
  OverlayPanel: ['lightbox'],
  Showcase: ['logo-marquee', 'before-after'],
}

it.each(['en', 'zh-CN'] as const)(
  '%s: all 67 sections, the 17 with sample facts included, go live with every picture they came with and without a notice',
  async (locale) => {
    expect(SECTION_TYPES).toHaveLength(67)
    expect(SECTION_TYPES.filter((type) => sectionNeeds(type) === 'own')).toHaveLength(17)
    const added = SECTION_TYPES.map((type) => sample(type, locale))
    const bare = await publish(locale, [])
    const { result, html = '', stored } = await publish(locale, added)
    expect(result).toMatchObject({ ok: true })
    expect((stored.content as unknown as Block[]).slice(0, added.length).map((b) => b.type)).toEqual([...SECTION_TYPES])
    expect(picturesIn((stored.content as unknown as Block[]).slice(0, added.length))).toEqual(picturesIn(added))

    const wanted = new Map<string, number>()
    for (const { assetId } of picturesIn(added.filter(({ type }) => !LOOKS_WITH_PICTURES[type]))) wanted.set(assetId, (wanted.get(assetId) ?? 0) + 1)
    expect(wanted.size).toBeGreaterThan(5)
    for (const [assetId, times] of wanted) {
      const src = exampleDrawing(assetId)?.src as string
      expect(src, assetId).toBeTruthy()
      expect(count(html, src) - count(bare.html ?? '', src), assetId).toBeGreaterThanOrEqual(times)
    }
    expect(notices(result)).toEqual(notices(bare.result))
  },
  180_000,
)

it('a starter photo in every picture place of every section, and inside columns, is on the live page as its own file, without a notice', async () => {
  const blocks = SECTION_TYPES.map((type) => sample(type, 'en')).filter((block) => picturesIn(block.props).length > 0)
  const types = blocks.map((block) => block.type)
  for (const type of ['Hero', 'Image', 'ProductGallery', 'CategoryGrid', 'Purchase', 'Video', 'ArticleList', 'SocialFeed']) expect(types).toContain(type)
  for (const type of ['FactoryGallery', 'TeamGrid', 'CustomerLogos', 'CaseStudies']) expect(types).toContain(type)
  let used = 0
  const added = blocks.flatMap((block) => {
    const next = withStarterPhotos(block, used)
    used += picturesIn(next.props).length
    return (LOOKS_WITH_PICTURES[block.type] ?? [undefined]).map((look, n) =>
      look ? { ...next, props: { ...next.props, _variant: look, id: `${next.props.id}-look-${n}` } } : next,
    )
  })
  // the places a sample leaves empty
  const image = (n: number, alt: string): Picture => ({ assetId: STARTER_CC0_MEDIA[n]?.assetId as string, alt })
  const about = sample('AboutStory', 'en')
  added.push({ ...about, props: { ...about.props, image: image(0, 'starter in AboutStory 0') } })
  const catalog = sample('Catalog', 'en')
  added.push({
    ...catalog,
    props: { ...catalog.props, items: (catalog.props.items as object[]).map((item, n) => ({ ...item, image: image(n + 1, `starter in Catalog ${n}`) })) },
  })
  // the same factual section one level down
  const columns = sample('Columns', 'en')
  const slot = FULL_BLOCK_REGISTRY.get('Columns')?.slots?.[0] as string
  const inner = withStarterPhotos(sample('FactoryGallery', 'en'), 7)
  picturesIn(inner.props).forEach((picture, n) => {
    picture.alt = `starter in columns ${n}`
  })
  inner.props.id = 'nested-factory'
  added.push({ ...columns, props: { ...columns.props, id: 'columns-with-photos', [slot]: [inner] } })

  const bare = await publish('en', [])
  const { result, html = '', files, stored } = await publish('en', added)
  expect(result).toMatchObject({ ok: true })
  const placed = picturesIn(added)
  expect(placed.length).toBeGreaterThan(45)
  expect(picturesIn(stored.content).slice(0, placed.length)).toEqual(placed)

  const lost: string[] = []
  for (const { assetId, alt } of placed) {
    const src = srcOfAlt(html, alt)
    if (!src) {
      lost.push(alt)
      continue
    }
    const file = files.get(src.replace(/^\//, '')) as Uint8Array | undefined
    expect(file, `${alt}: ${src} is not in the release`).toBeInstanceOf(Uint8Array)
    const { file: name } = starterCc0ById(assetId) as { file: string }
    const { readFileSync } = await vi.importActual<typeof import('node:fs')>('node:fs')
    const original = readFileSync(path.resolve(import.meta.dirname, '../public/starter-media/cc0', name))
    expect(sha256(file as Uint8Array), alt).toBe(sha256(original))
  }
  expect(lost).toEqual([])
  expect(notices(result)).toEqual(notices(bare.result))
}, 180_000)

it.each(['gone', 'empty'] as const)(
  'a starter photo whose file is %s stops the publish or still shows; it is never a hole on the live page',
  async (kind) => {
    const photo = STARTER_CC0_MEDIA[0]
    if (!photo) throw new Error('no starter photo')
    const section = sample('Image', 'en')
    const added = [{ ...section, props: { ...section.props, image: { assetId: photo.assetId, alt: 'the broken one' } } }]
    disk.state.broken.set(photo.file, kind)
    const { result, error, html, files } = await publish('en', added)

    if (result?.ok) {
      // allowed only when the photo reached the page another way
      const src = srcOfAlt(html ?? '', 'the broken one')
      expect(src, 'published without the picture and without a word').toBeTruthy()
      if (!src?.startsWith('data:image/')) {
        const bytes = files.get((src as string).replace(/^\//, '')) as Uint8Array | undefined
        expect(bytes?.byteLength ?? 0, `the live page asks for ${src}, which is not in the release`).toBeGreaterThan(0)
      }
    } else {
      // it was this photo that stopped it, and nothing went out
      expect(JSON.stringify(result ?? String(error))).toMatch(/photo|picture|image|starter|file/i)
      expect(disk.state.asked).toContain(photo.file)
      expect([...files.keys()]).toEqual([])
    }
  },
  120_000,
)
