// @vitest-environment happy-dom
// Every ready-made combination is published whole, exactly as it was added. Ten at a time are put on the home page of a shop that
// has nothing of its own yet, saved untouched and really published. Each section must then say and show the buyer what it
// said and showed on the canvas. The look of a combination is saved in the shop's own settings, under the accent it names.
import { randomUUID } from 'node:crypto'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { type Data, Puck } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

import { withCombination } from '@/editor/editor-plugins'
import { PRESET_COMBINATIONS, presetBlocks, presetLook, presetTypes } from '@/editor/preset-combinations'
import { buildPuckConfig } from '@/editor/puck-config'
import { fromPuckData, toPuckData } from '@/editor/puck-data'
import { CanvasSiteProvider } from '@/editor/storefront-block'
import { readCanvasSite } from '@/server/canvas-site'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { saveDraft } from '@/server/pages'
import { loadTemplateSnapshot, saveSiteTemplate } from '@/server/site-template-switch'

type Locale = 'en' | 'zh-CN'
type Shop = { tenantId: string; userId: string }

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
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width: 1440, height: 900 })
})
afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

async function newShop(locale: Locale): Promise<Shop> {
  const shop = { tenantId: randomUUID(), userId: randomUUID() }
  const slug = `every-${shop.tenantId.slice(0, 8)}`
  await asPlatform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'Every Lighting', 'every', 'MY', 'lighting', '1.0', 'ACTIVE')`,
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
  return shop
}

const settle = (ms: number) => act(async () => new Promise((done) => setTimeout(done, ms)))
/** What a reader gets from a section: its words, and which pictures it shows by their descriptions. Spaces between two tags do not count. */
const seen = (element: Element) => ({
  words: (element.textContent ?? '').replace(/\s+/g, ''),
  pictures: [...element.querySelectorAll('img')].map((img) => img.getAttribute('alt')),
  controls: element.querySelectorAll('a, button, input, select, textarea, hr, svg').length,
})

// a page holds at most 120 sections, and all 20 together have more
it.each([
  ['en', 0],
  ['en', 10],
  ['zh-CN', 0],
  ['zh-CN', 10],
] as const)(
  '%s: ten of them, after the first %i, reach buyers whole and as they were added',
  async (locale, from) => {
    const ten = PRESET_COMBINATIONS.slice(from, from + 10)
    const shop = await newShop(locale)
    const [home] = await asPlatform<{ id: string; site_id: string; draft_version: number; page: PageData }>(
      "SELECT id, site_id, draft_version, draft_data -> 'locales' -> $2::text AS page FROM page WHERE tenant_id = $1 AND page_type = 'HOME'",
      [shop.tenantId, locale],
    )
    if (!home) throw new Error('no home page')
    const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale: locale, sampleContent: true })

    // ---- add all of them, the way both lists in the editor do
    let data = toPuckData(home.page) as Data
    const own = data.content.length
    for (const item of ten) {
      const next = withCombination(data, presetBlocks(item, config), data.content.length - own, config, [])
      if (!next) throw new Error(`no room for ${item.id}`)
      data = next.data
    }
    const added = data.content.slice(0, data.content.length - own)
    expect(added.map((block) => block.type)).toEqual(ten.flatMap(presetTypes))
    expect(new Set(added.map((block) => block.props.id)).size).toBe(added.length)

    // ---- the canvas
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const load = () => readCanvasSite({ ...shop, role: 'OWNER' } as never, locale)
    await act(async () =>
      root.render(
        h(
          CanvasSiteProvider,
          { locale, load } as never,
          h(Puck, { config, data, iframe: { enabled: false } } as never, h('div', { id: 'canvas' }, h(Puck.Preview))),
        ),
      ),
    )
    await settle(3_000)
    const canvas = added.map((block) => {
      const element = host.querySelector(`#canvas [data-puck-component="${block.props.id}"]`) as HTMLElement
      expect(element?.querySelector('[data-example-mark], [data-block-empty]'), `${block.type} has a note on the canvas`).toBeNull()
      return seen(element)
    })
    await act(async () => root.unmount())

    // ---- save and publish untouched
    const read = fromPuckData(data, FULL_BLOCK_REGISTRY)
    if (!read.ok) throw new Error(read.issues.join('\n'))
    const stored = toPuckData(read.page)
    const saved = await saveDraft(db, shop, { pageId: home.id, locale, baseVersion: home.draft_version, data: stored, requiredBlockIds: [] })
    expect(saved).toEqual({ ok: true, draftVersion: expect.any(Number) })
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
    const result = await runPublishRelease(stored, locale, {
      target: { siteId: home.site_id, pageId: home.id, expectedDraftVersion: (saved as { draftVersion: number }).draftVersion },
      storefrontTarget,
    })
    expect(result).toMatchObject({ ok: true, status: 'LIVE' })
    expect((result as { notices?: { text: string }[] }).notices ?? []).toEqual([])

    // ---- compare, section by section and in order
    const site = new DOMParser().parseFromString((files.get('index.html') ?? '').replace(/<link rel="stylesheet"[^>]*>/g, ''), 'text/html')
    const sections = added.map(({ props: { id } }) => site.getElementById(String(id)) ?? site.querySelector(`[data-block-id="${id}"]`))
    expect(sections.map((element, n) => [added[n]?.type, element ? seen(element) : 'not on the page'])).toEqual(
      canvas.map((shown, n) => [added[n]?.type, shown]),
    )
    for (const [n, element] of sections.entries()) {
      expect(canvas[n]?.words.length, added[n]?.type).toBeGreaterThan(0)
      if (n > 0) expect((sections[n - 1] as Element).compareDocumentPosition(element as Element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    const sources = sections.flatMap((element) => [...(element as Element).querySelectorAll('img')]).map((img) => img.getAttribute('src') ?? '')
    expect(sources.length).toBeGreaterThan(40)
    for (const src of sources) expect(src).toMatch(/^data:image\/svg\+xml,%3Csvg/)
  },
  240_000,
)

it('a site takes the look of each, and nothing on its pages moves', async () => {
  const shop = await newShop('en')
  const pages = () => asPlatform('SELECT id, draft_data, draft_version FROM page WHERE tenant_id = $1 ORDER BY id', [shop.tenantId])
  const before = await pages()
  for (const item of PRESET_COMBINATIONS) {
    const { siteId, updatedAt } = await loadTemplateSnapshot(db, shop as never)
    const look = presetLook(item)
    await saveSiteTemplate(db, shop as never, siteId, {
      ...look,
      mode: 'switch_template',
      inquiryAccentPreset: 'indigo',
      applyScope: 'draft_only',
      rearrangeBlocks: false,
      publish: false,
      baseUpdatedAt: updatedAt,
    })
    expect(await loadTemplateSnapshot(db, shop as never), item.id).toMatchObject({ ...look, inquiryAccentPreset: item.accent })
  }
  expect(await pages()).toEqual(before)
}, 60_000)
