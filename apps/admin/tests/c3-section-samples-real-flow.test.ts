// Every section, put on the home page as the library adds it, goes live as it is: real draft, real publish with its own
// checks, real buyer page. A shop that already had untouched examples on its pages keeps them off its site.
import { createHash, randomUUID } from 'node:crypto'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

import { toPuckData } from '@/editor/puck-data'
import { SECTION_TYPES, sampleProps, sectionNeeds, startingPictures } from '@/editor/section-catalog'
import { runPublishRelease } from '@/server/editor-publish'
import { listEditorPhotos } from '@/server/merchant-assets'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { saveDraft } from '@/server/pages'

type Block = { type: string; props: Record<string, unknown> }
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
const sample = (type: string, locale: 'en' | 'zh-CN') => {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(type)
  return withIds({ type, props: sampleProps(def, locale) }, `new-${type.toLowerCase()}`)
}

async function publish(locale: 'en' | 'zh-CN', added: Block[]) {
  const shop = { tenantId: randomUUID(), userId: randomUUID() }
  const slug = `samples-${shop.tenantId.slice(0, 8)}`
  await asPlatform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'Samples Lighting', 'samples', 'MY', 'lighting', '1.0', 'ACTIVE')`,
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
  const [home] = await asPlatform<{ id: string; site_id: string; draft_version: number; page: PageData }>(
    "SELECT id, site_id, draft_version, draft_data -> 'locales' -> $2::text AS page FROM page WHERE tenant_id = $1 AND page_type = 'HOME'",
    [shop.tenantId, locale],
  )
  const page = home?.page as PageData
  const files = new Map<string, string>()
  const storefrontTarget = {
    siteEngine: {
      validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
      allocatePlatformSubdomain: (_t: string, label: string) => `${label}.sites.neutral-host.test`,
      publishStaticRelease: async (input: { tenantId: string; releaseId: string; files: Record<string, { content: unknown }> }) => {
        for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
        return { storagePrefix: `releases/${input.tenantId}/${input.releaseId}` }
      },
    },
  } as unknown as StorefrontPublishTarget
  const data = { ...page, content: [...added, ...page.content] } as unknown as PageData
  const saved = await saveDraft(db, shop, {
    pageId: home?.id as string,
    locale,
    baseVersion: home?.draft_version as number,
    data: toPuckData(data),
    requiredBlockIds: [],
  })
  expect(saved).toEqual({ ok: true, draftVersion: expect.any(Number) })
  const { draftVersion } = saved as { draftVersion: number }
  const result = await runPublishRelease(toPuckData(data), locale, {
    target: { siteId: home?.site_id as string, pageId: home?.id as string, expectedDraftVersion: draftVersion },
    storefrontTarget,
  })
  return { result, html: files.get('index.html') ?? '', files }
}

const escaped = (text: string) => text.replaceAll('&', '&amp;').replaceAll("'", '&#39;')

it.each(['en', 'zh-CN'] as const)(
  '%s: a page with every sample on it is published whole',
  async (locale) => {
    const added = SECTION_TYPES.filter((type) => sectionNeeds(type) !== 'own').map((type) => sample(type, locale))
    const { result, html, files } = await publish(locale, added)
    expect(result).toMatchObject({ ok: true })
    // the questions stay on the page they were added to: no page of their own, and nothing in the menu
    expect([...files.keys()].filter((path) => path.includes('downloads'))).toEqual([])
    expect(html).not.toContain('/downloads"')
    expect((result as { notices?: { text: string }[] }).notices?.filter((n) => /example|示例/.test(n.text)) ?? []).toEqual([])
    for (const { type, props } of added) {
      // these show the shop's own pictures and products, and this shop has none yet
      if (type === 'Image' || type === 'ProductGallery' || type === 'ProductGrid') continue
      const first = ['headline', 'title', 'text', 'label', 'brandName', 'homeLabel', 'companySummary', 'message']
        .map((key) => props[key])
        .find((value) => typeof value === 'string')
      if (first) expect(html, type).toContain(escaped(first as string))
    }
  },
  120_000,
)

it('questions of the shop itself still get their page, without the ones the editor started with', async () => {
  const faq = sample('Faq', 'en')
  const own = { question: 'Do you ship to Kenya?', answer: { blocks: [{ type: 'p', children: [{ text: 'Yes, by sea.' }] }] } }
  const { files } = await publish('en', [{ ...faq, props: { ...faq.props, items: [...(faq.props.items as object[]), own] } }])
  const page = files.get('downloads/index.html') ?? ''
  expect(page).toContain('Do you ship to Kenya?')
  expect(page).not.toContain('How do I ask for a quote?')
}, 120_000)

it('an example that was on a page before stays off the site', async () => {
  const old = ['Announcement', 'AboutStory', 'FeatureStrip', 'OemProcess'].map((type) =>
    withIds({ type, props: structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults) as Record<string, unknown> }, `old-${type.toLowerCase()}`),
  )
  const { result, html } = await publish('en', old)
  expect(result).toMatchObject({ ok: true })
  for (const claim of ['Free samples available this month', 'Dedicated OEM and ODM manufacturer', 'On-time delivery', 'Specification Review']) {
    expect(html).not.toContain(claim)
  }
}, 120_000)

it('a photo of a live product names the product, so that new sections can start with it; a logo and a draft do not', async () => {
  const shop = { tenantId: randomUUID(), userId: randomUUID() }
  await asPlatform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'photo-shop', 'Photo Shop', 'photo', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [shop.tenantId],
  )
  await asPlatform("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@photo-shop.test', 'o')", [shop.userId])
  await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
  const photo = async (name: string, status?: 'ACTIVE' | 'DRAFT') => {
    const [asset] = await asPlatform<{ id: string }>(
      `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256)
       VALUES ($1, 'IMAGE', 'UPLOADED', $2, 'image/png', 40, $3) RETURNING id`,
      [shop.tenantId, `${shop.tenantId}/${name}.png`, createHash('sha256').update(name).digest('hex')],
    )
    if (!status) return
    const [product] = await asPlatform<{ id: string }>(
      "INSERT INTO product (tenant_id, sku, model_no, name_zh, slug, status) VALUES ($1, $2, $2, '灯', $3, $4) RETURNING id",
      [shop.tenantId, `SKU-${name}`, name, status],
    )
    await asPlatform("INSERT INTO product_asset (tenant_id, product_id, asset_id, role) VALUES ($1, $2, $3, 'MAIN')", [shop.tenantId, product?.id, asset?.id])
  }
  await photo('logo')
  await photo('live', 'ACTIVE')
  await photo('draft', 'DRAFT')
  const photos = await listEditorPhotos(db, shop, 'en')
  expect(photos).toHaveLength(3)
  expect(photos.flatMap((p) => p.skuCode ?? [])).toEqual(['SKU-live'])
  // still only one that buyers may see
  expect(startingPictures(photos)).toEqual([])
  expect(startingPictures(photos.map((p) => ({ ...p, publicReady: true })))).toHaveLength(1)
}, 60_000)
