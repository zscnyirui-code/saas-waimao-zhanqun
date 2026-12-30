// @vitest-environment happy-dom
// Sample content belongs to a section that is being added. One that is on the page already is drawn, listed in the
// settings and saved with exactly what it holds. Real Puck, real library, real save, load and publish.
import { randomUUID } from 'node:crypto'
import { FULL_BUILTIN_SITE_TEMPLATES } from '@platform/renderer/builtin-site-templates'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { exampleMarks, withoutUnfilledExamples } from '@platform/renderer/unfilled-examples'
import type { PageData } from '@platform/sitespec'
import { type Data, Puck } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))

import { EditorWindowProvider } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { fromPuckData, toPuckData } from '@/editor/puck-data'
import { SECTION_TYPES, sampleProps } from '@/editor/section-catalog'
import { SectionLibrary } from '@/editor/section-library'
import { thumbnailHtml } from '@/editor/section-thumbnail'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft, saveDraft } from '@/server/pages'
import { loadTemplateSnapshot, saveSiteTemplate } from '@/server/site-template-switch'

type Props = Record<string, unknown>
type Block = { type: string; props: Props & { id: string } }
const block = (type: string, id: string, props: Props = {}): Block => ({ type, props: { ...props, id } })
const FORM = block('InquiryForm', 'form', { title: 'Ask us', extraFields: [], submitLabel: 'Send', consentText: 'Ok.', successMessage: 'Sent.' })
const definition = (type: string) => {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(type)
  return def
}

/** Every string a value holds that a reader could see */
const words = (value: unknown, key = ''): string[] => {
  if (typeof value === 'string') return ['type', 'kind', 'level', 'align', 'icon', 'size', 'aspect', 'position'].includes(key) ? [] : [value]
  if (value === null || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([k, v]) => words(v, Array.isArray(value) ? key : k))
}

let host: HTMLDivElement
let root: Root | undefined
let changed: Data | undefined
const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))

async function open(data: unknown, library = false) {
  const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale: 'en', sampleContent: true })
  const place = { uiLocale: 'en', contentLocale: 'en', canEdit: true, siteId: null, pageId: null, requiredBlockIds: ['form'] } as const
  const value = {
    ...place,
    tool: 'add',
    openTool: vi.fn(),
    insertPlace: 'sensible',
    openLibraryAt: vi.fn(),
    device: 'desktop',
    saveNow: async () => true,
    notify: vi.fn(),
  } as const
  changed = undefined
  root = createRoot(host)
  await act(async () =>
    root?.render(
      h(
        EditorWindowProvider,
        { value } as never,
        h(
          Puck,
          { config, data: structuredClone(data) as Data, iframe: { enabled: false }, onChange: (next: Data) => void (changed = next) },
          h('div', null, library ? h(SectionLibrary, place) : null, h('div', { id: 'canvas' }, h(Puck.Preview)), h('div', { id: 'settings' }, h(Puck.Fields))),
        ),
      ),
    ),
  )
  await settle()
}
const close = async () => {
  await act(async () => root?.unmount())
  root = undefined
}
const store = () =>
  (
    window as unknown as {
      __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (a: unknown) => void; state: { data: Data } } } }
    }
  ).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const page = () => store().state.data
const canvas = (id: string) => host.querySelector(`#canvas [data-puck-component="${id}"]`) as HTMLElement
const select = async (index: number) => {
  await act(async () => store().dispatch({ type: 'setUi', ui: { itemSelector: { index, zone: 'root:default-zone' } } }))
  await settle()
}
const settings = () => {
  const panel = host.querySelector('#settings') as HTMLElement
  const typed = [...panel.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')].map((field) => field.value)
  return [...typed, panel.textContent ?? ''].join('\n')
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', undefined)
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width: 1440, height: 900 })
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(async () => {
  await close()
  host.remove()
  vi.unstubAllGlobals()
})

// ---------------------------------------------------------------- a section that is on the page already

/** Each section with only what its schema insists on, and a word of the merchant's own in place of every example */
const OWN = 'Penang 1998'
const barest = (type: string): Props => {
  const def = definition(type)
  const props = structuredClone(def.defaults) as Props
  for (const key of Object.keys(props)) {
    const without = Object.fromEntries(Object.entries(props).filter(([k]) => k !== key))
    if (def.props.safeParse(without).success) delete props[key]
  }
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'string' && def.props.safeParse({ ...props, [key]: OWN }).success) props[key] = OWN
  }
  return props
}

describe('a section on the page', () => {
  const HERO = block('Hero', 'hero', { headline: 'Lamps from Penang', media: { kind: 'none' }, align: 'start' })

  it('shows no sample words or buttons in the fields its owner left empty', async () => {
    await open({ root: { props: { title: 'Home' } }, content: [HERO, FORM] })
    expect(canvas('hero').textContent).toContain('Lamps from Penang')
    expect(canvas('hero').querySelectorAll('a, button')).toHaveLength(0)
    const samples = words(Object.fromEntries(Object.entries(sampleProps(definition('Hero'), 'en')).filter(([key]) => !(key in HERO.props))))
    expect(samples.length).toBeGreaterThan(1)
    await select(0)
    for (const text of samples) {
      expect(canvas('hero').textContent).not.toContain(text)
      expect(settings()).not.toContain(text)
    }
    expect(settings()).toContain('Lamps from Penang')
  })

  it('still says that an untouched example is not published', async () => {
    const announcement = block('Announcement', 'old', structuredClone(definition('Announcement').defaults) as Props)
    await open({ root: { props: { title: 'Home' } }, content: [announcement, FORM] })
    expect(canvas('old').querySelector('[data-example-mark]')).not.toBeNull()
  })

  it('follows a change at once, and an emptied field stays empty', async () => {
    await open({ root: { props: { title: 'Home' } }, content: [{ ...HERO, props: { ...HERO.props, subheadline: 'Since 1998' } }, FORM] })
    expect(canvas('hero').textContent).toContain('Since 1998')
    await act(async () => store().dispatch({ type: 'replace', destinationIndex: 0, destinationZone: 'root:default-zone', data: HERO }))
    await settle()
    expect(canvas('hero').textContent).toContain('Lamps from Penang')
    expect(canvas('hero').textContent).not.toContain('Since 1998')
    expect(canvas('hero').textContent).not.toContain(sampleProps(definition('Hero'), 'en').subheadline as string)
  })

  it('keeps the drop zones of a section that holds others, and adds no samples to them', async () => {
    const inner = block('Heading', 'inner', { text: 'Our workshop', level: 'h2', align: 'start' })
    const holder = (id: string, children: Block[]) => block('Section', id, { background: 'default', width: 'container', padding: 'normal', children })
    await open({ root: { props: { title: 'Home' } }, content: [holder('full', [inner]), holder('empty', []), FORM] })
    expect(canvas('inner').textContent).toContain('Our workshop')
    expect(canvas('empty').querySelector('[data-puck-dropzone]')).not.toBeNull()
    expect(canvas('empty').querySelector('[data-puck-component]')).toBeNull()
  })

  it.each(SECTION_TYPES.filter((type) => type !== 'InquiryForm'))('%s: no sample appears that it does not hold, and saving adds none', async (type) => {
    const stored = block(type, 'stored', barest(type))
    const data = { root: { props: { title: 'Home' } }, content: [stored, FORM] }
    await open(data)
    // what the storefront itself draws for this content: some of its own labels are ordinary words too
    const storefront = document.createElement('div')
    storefront.innerHTML = thumbnailHtml([stored], 'en')
    const samples = words(sampleProps(definition(type), 'en')).filter((text) => text.length > 3 && !storefront.textContent?.includes(text))
    for (const text of samples) expect(canvas('stored').textContent, text).not.toContain(text)
    await select(0)
    expect(page().content).toEqual(data.content)
    if (changed) expect((changed as Data).content).toEqual(data.content)
  })
})

// ---------------------------------------------------------------- save, load and publish

describe('with the real save, load and publish', () => {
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

  async function shop() {
    const session = { tenantId: randomUUID(), userId: randomUUID() }
    const slug = `stored-${session.tenantId.slice(0, 8)}`
    await asPlatform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Stored Lighting', 'stored', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [session.tenantId, slug],
    )
    await asPlatform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'o')", [session.userId, `owner@${slug}.test`])
    await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [session.tenantId, session.userId])
    await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [session.tenantId])
    env.session = session
    await generateOnboardingDraft(db, session, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    const load = async () => {
      const home = await loadHomeDraft(db, session, 'en')
      if (home.status !== 'ok' || !home.page) throw new Error(home.status)
      return home as typeof home & { page: PageData; pageId: string; siteId: string; draftVersion: number }
    }
    const save = async (data: unknown) => {
      const { pageId, draftVersion } = await load()
      const saved = await saveDraft(db, session, { pageId, locale: 'en', baseVersion: draftVersion, data: data as Data, requiredBlockIds: [] })
      expect(saved).toEqual({ ok: true, draftVersion: expect.any(Number) })
    }
    const publish = async () => {
      const { page: stored, pageId, siteId, draftVersion } = await load()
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
      const result = await runPublishRelease(toPuckData(stored), 'en', { target: { siteId, pageId, expectedDraftVersion: draftVersion }, storefrontTarget })
      expect(result).toMatchObject({ ok: true })
      return files.get('index.html') ?? ''
    }
    return { load, save, publish }
  }

  const OLD_EXAMPLES = [
    ['Showcase', 'logo-marquee'],
    ['Showcase', 'event-countdown'],
    ['GlobalTrade', 'export-map'],
  ] as const

  it('each section of the ten templates that buyers will not get says so, and no other does', async () => {
    const noted = new Set<string>()
    for (const template of FULL_BUILTIN_SITE_TEMPLATES) {
      const { load } = await shop()
      const session = env.session as Parameters<typeof loadTemplateSnapshot>[1]
      const current = await loadTemplateSnapshot(db, session)
      await saveSiteTemplate(db, session, current.siteId, {
        themeId: template.themeId,
        mode: 'switch_template',
        inquiryAccentPreset: 'indigo',
        applyScope: 'draft_only',
        rearrangeBlocks: true,
        publish: false,
        baseUpdatedAt: current.updatedAt,
      })
      const { page: stored } = await load()
      const live = new Set(withoutUnfilledExamples(stored, 'en').content.map((item) => item.props.id))
      // and three sections as a template left them before the samples: nobody has touched them, so buyers do not get them
      const old = OLD_EXAMPLES.map(([type, look], n) => ({
        type,
        props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults), _variant: look, id: `tpl-old-${n}`, _v: 1 },
      })) as unknown as typeof stored.content
      const page = { ...stored, content: [...stored.content, ...old] }
      expect(exampleMarks(page, 'en').filter((mark) => mark.left && mark.id.startsWith('tpl-old-'))).toHaveLength(OLD_EXAMPLES.length)
      await open(toPuckData(page))
      for (const { type, props } of page.content) {
        const said = canvas(props.id).querySelector('[data-example-mark]') !== null
        expect(said, `${template.id} ${type} ${props._variant}`).toBe(!live.has(props.id))
        if (said) noted.add(`${type} ${props._variant}`)
      }
      await close()
    }
    for (const [type, look] of OLD_EXAMPLES) expect(noted).toContain(`${type} ${look}`)
  }, 240_000)

  it('sections added from the library keep their samples after a save and a reload, and go live with them', async () => {
    const { load, save, publish } = await shop()
    const added = ['Hero', 'Announcement', 'Faq', 'FeatureStrip', 'CtaBanner', 'Section']
    await open(toPuckData((await load()).page), true)
    const before = page().content.map((item) => item.props.id)
    for (const type of added) {
      await act(async () => (host.querySelector(`[data-section-card="${type}"] [role="button"]`) as HTMLElement).click())
      await settle()
    }
    const fresh = page().content.filter((item) => !before.includes(item.props.id))
    expect(fresh.map((item) => item.type).sort()).toEqual([...added].sort())
    const shown = new Map(fresh.map((item) => [item.props.id, canvas(item.props.id).textContent]))
    await save(page())
    await close()

    const reloaded = await load()
    await open(toPuckData(reloaded.page))
    const html = await publish()
    for (const { type, props } of fresh) {
      const again = page().content.find((item) => item.props.id === props.id)
      expect(again?.props, type).toEqual(props)
      expect(canvas(props.id).textContent, type).toBe(shown.get(props.id))
      const { children: _children, ...sample } = sampleProps(definition(type), 'en')
      expect(props).toMatchObject(sample)
      const first = [props.headline, props.text, props.title].find((text) => typeof text === 'string')
      if (first) {
        expect(canvas(props.id).textContent, type).toContain(first)
        expect(html, type).toContain(first)
      }
    }
  }, 120_000)

  it('opening and saving a page adds nothing to it, and buyers see what the editor shows', async () => {
    const { load, save, publish } = await shop()
    const start = (await load()).page
    const bare = block('Hero', 'bare-hero', { _v: 1, headline: 'Lamps from Penang', media: { kind: 'none' }, align: 'start' })
    await save({ ...toPuckData(start), content: [bare, ...toPuckData(start).content] })
    const stored = (await load()).page
    await open(toPuckData(stored))
    await select(0)
    expect(page().content).toEqual(toPuckData(stored).content)
    const out = fromPuckData(page(), FULL_BLOCK_REGISTRY)
    expect(out.ok && out.page.content).toEqual(stored.content)
    await save(page())
    expect((await load()).page.content).toEqual(stored.content)
    const html = await publish()
    const sample = sampleProps(definition('Hero'), 'en')
    for (const text of words({ subheadline: sample.subheadline, primaryAction: sample.primaryAction })) {
      expect(canvas('bare-hero').textContent).not.toContain(text)
      expect(/<section id="bare-hero"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '').not.toContain(text)
    }
    expect(html).toContain('Lamps from Penang')
  }, 120_000)
})
