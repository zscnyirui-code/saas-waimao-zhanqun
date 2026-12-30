// @vitest-environment happy-dom
// The owner's decision: every section of the library is published exactly as it was inserted. All of them are put on the
// home page in a real Puck, saved untouched and really published, in a shop that has nothing of its own yet. Each one must
// then say and show the buyer what it said and showed on the canvas.
import { randomUUID } from 'node:crypto'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { type Data, Puck } from '@puckeditor/core'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

import { makeImageField } from '@/editor/fields'
import { buildPuckConfig } from '@/editor/puck-config'
import { fromPuckData, toPuckData } from '@/editor/puck-data'
import { SECTION_TYPES } from '@/editor/section-catalog'
import { CanvasSiteProvider } from '@/editor/storefront-block'
import { missingPictures, namedPictures } from '@/server/asset-uses'
import { readCanvasSite } from '@/server/canvas-site'
import { runPublishRelease } from '@/server/editor-publish'
import { readMerchantAsset } from '@/server/merchant-assets'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft, saveDraft } from '@/server/pages'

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
const appStore = () =>
  (
    window as unknown as {
      __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (a: unknown) => void; state: { data: Data } } } }
    }
  ).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()

/** What a reader gets from a section: its words, and which pictures it shows by their descriptions. Spaces between two tags do not count. */
const seen = (element: Element) => ({
  words: (element.textContent ?? '').replace(/\s+/g, ''),
  pictures: [...element.querySelectorAll('img')].map((img) => img.getAttribute('alt')),
  controls: element.querySelectorAll('a, button, input, select, textarea, hr, svg').length,
})

it.each(['en', 'zh-CN'] as const)(
  '%s: every section of the library reaches buyers as it was inserted',
  async (locale) => {
    const shop = await newShop(locale)
    const [home] = await asPlatform<{ id: string; site_id: string; draft_version: number; page: PageData }>(
      "SELECT id, site_id, draft_version, draft_data -> 'locales' -> $2::text AS page FROM page WHERE tenant_id = $1 AND page_type = 'HOME'",
      [shop.tenantId, locale],
    )
    if (!home) throw new Error('no home page')

    // ---- insert, as the library does
    const host = document.body.appendChild(document.createElement('div'))
    const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale: locale, sampleContent: true })
    const root = createRoot(host)
    const load = () => readCanvasSite({ ...shop, role: 'OWNER' } as never, locale)
    await act(async () =>
      root.render(
        h(
          CanvasSiteProvider,
          { locale, load } as never,
          h(Puck, { config, data: toPuckData(home.page) as Data, iframe: { enabled: false } } as never, h('div', { id: 'canvas' }, h(Puck.Preview))),
        ),
      ),
    )
    for (const [index, type] of SECTION_TYPES.entries()) {
      await act(async () =>
        appStore().dispatch({
          type: 'insert',
          componentType: type,
          destinationIndex: index,
          destinationZone: 'root:default-zone',
          id: `new-${type.toLowerCase()}`,
        }),
      )
    }
    await settle(3_000)

    const data = structuredClone(appStore().state.data)
    const added = data.content.slice(0, SECTION_TYPES.length)
    expect(added.map((block) => block.type)).toEqual(SECTION_TYPES)
    const canvas = new Map(
      added.map((block) => {
        const id = String(block.props.id)
        const element = host.querySelector(`#canvas [data-puck-component="${id}"]`) as HTMLElement
        expect(element?.querySelector('[data-example-mark], [data-block-empty]'), `${block.type} has a note on the canvas`).toBeNull()
        // the names of the drop zones are only on screen while one is empty
        for (const label of element.querySelectorAll('.ec-slot-label')) label.remove()
        return [id, seen(element)] as const
      }),
    )
    await act(async () => root.unmount())

    // ---- save and publish it untouched
    const read = fromPuckData(data, FULL_BLOCK_REGISTRY)
    if (!read.ok) throw new Error(read.issues.join('\n'))
    const { page } = read
    const saved = await saveDraft(db, shop, {
      pageId: home.id,
      locale,
      baseVersion: home.draft_version,
      data: toPuckData(page),
      requiredBlockIds: [],
    })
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
    const result = await runPublishRelease(toPuckData(page), locale, {
      target: { siteId: home.site_id, pageId: home.id, expectedDraftVersion: (saved as { draftVersion: number }).draftVersion },
      storefrontTarget,
    })
    expect(result).toMatchObject({ ok: true, status: 'LIVE' })
    expect((result as { notices?: { text: string }[] }).notices ?? []).toEqual([])

    // ---- compare
    const site = new DOMParser().parseFromString((files.get('index.html') ?? '').replace(/<link rel="stylesheet"[^>]*>/g, ''), 'text/html')
    const buyers = Object.fromEntries(
      added.map((block) => {
        const id = String(block.props.id)
        const element = site.getElementById(id) ?? site.querySelector(`[data-block-id="${id}"]`)
        return [block.type, element ? seen(element) : 'not on the page']
      }),
    )
    expect(buyers).toEqual(Object.fromEntries(added.map((block) => [block.type, canvas.get(String(block.props.id))])))

    // every one of them shows something, and every picture can be loaded by buyers and in the editor
    for (const block of added) {
      if (['Spacer', 'Divider'].includes(block.type)) continue
      const { words, pictures } = canvas.get(String(block.props.id)) as ReturnType<typeof seen>
      expect(words.length + pictures.length + (block.type === 'Icon' ? 1 : 0), block.type).toBeGreaterThan(0)
    }
    const sources = [...site.querySelectorAll('[id^="new-"] img')].map((img) => img.getAttribute('src') ?? '')
    expect(sources.length).toBeGreaterThan(30)
    for (const src of sources) expect(src).toMatch(/^data:image\/svg\+xml,%3Csvg/)
    const ids = new Set(JSON.stringify(added).match(/(?<="assetId":")[^"]+/g))
    expect(ids.size).toBeGreaterThan(5)
    for (const id of ids) expect((await readMerchantAsset(db, shop as never, id.replaceAll('-', '')))?.mimeType).toBe('image/svg+xml')

    // ---- open the page again: nothing says that a picture is gone, unless one really is
    const again = await loadHomeDraft(db, shop as never, locale)
    if (again.status !== 'ok' || !again.page) throw new Error(again.status)
    const reopened = again.page
    const missing = (doc: unknown) => db.asTenant({ ...shop, actor: 'MEMBER', readOnly: true }, (tx) => missingPictures(tx, shop.tenantId, doc))
    expect(new Set(namedPictures(reopened))).toEqual(ids)
    expect(await missing(reopened)).toEqual([])
    const gone = '11111111-1111-4111-8111-111111111111'
    expect(await missing([reopened, { image: { assetId: gone, alt: '' } }])).toEqual([gone])
    const settingsOf = (assetId: string) => {
      const field = makeImageField('en', { allowClear: true, mediaAssets: [] }) as unknown as { render: (props: object) => ReactElement }
      return renderToStaticMarkup(field.render({ value: { assetId, alt: '' }, onChange: () => {}, name: 'image', id: 'image', field: {} }))
    }
    for (const id of ids) expect(settingsOf(id)).not.toContain('data-photo-missing')
    expect(settingsOf(gone)).toContain('data-photo-missing')
  },
  240_000,
)
