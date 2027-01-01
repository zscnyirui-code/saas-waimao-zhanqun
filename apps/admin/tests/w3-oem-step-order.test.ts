// @vitest-environment happy-dom
// The steps of OemProcess in the editor: the canvas and the thumbnails number them by where they stand, as buyers read them,
// while every stored number stays as it is through moving, deleting, adding, saving and publishing. The box of the number stays
// (locked: w2-entries-links, w2-entries-review-places), so the settings say that the page counts the steps by their order.
import { randomUUID } from 'node:crypto'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { closeEditor, content, loadParts, openEditor, select } from './c3-pr2299-window.ts'
import { entriesAt, entryButton, messages, numberBoxes, only, open, pressOn } from './w2-entries-hands.ts'
import { LANGS, readable, refused, setting, stored, typeNumber } from './w2-entries-kit.ts'
import { defOf, type Lang, type Props } from './w2-limits-kit.ts'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: vi.fn(async () => ({ ok: true, draftVersion: 8 })), previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/preview-actions', () => ({ draftStateAction: async () => 'other', previewSiteAction: vi.fn() }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/canvas-site-action', () => ({ canvasSiteAction: async () => null }))
vi.mock('@/app/editor/photo-actions', () => ({ editorPhotosAction: async () => [] }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

import { fromPuckData, toPuckData } from '@/editor/puck-data'
import { thumbnailBlock, thumbnailHtml } from '@/editor/section-thumbnail'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft, saveDraft } from '@/server/pages'

const LOOKS = ['numbered', 'vertical', 'cards', 'arrows'] as const
const TITLES: Record<Lang, readonly string[]> = { en: ['Drawing', 'Sample', 'Packing', 'Shipping'], 'zh-CN': ['图纸', '样品', '包装', '发货'] }
const def = defOf('OemProcess')
const oem = (numbers: readonly number[], lang: Lang = 'en', own: Props = {}): Props => ({
  title: lang === 'en' ? 'Your own design' : '定制流程',
  layoutStyle: 'horizontal',
  showLeadTime: false,
  steps: numbers.map((stepNumber, n) => ({ stepNumber, title: TITLES[lang][n], description: lang === 'en' ? 'We check it with you.' : '我们与您核对。' })),
  ...own,
})
const inOrder = (titles: readonly unknown[]) => titles.map((title, n) => `${n + 1}. ${title}`)

/** What stands at the head of each step, one list for each section of steps */
const heads = (within: ParentNode): string[][] =>
  [...within.querySelectorAll('.block-oem')].map((section) =>
    [...section.querySelectorAll('li')].map((step) => (step.querySelector('strong')?.textContent ?? '').replace(/\s+/g, ' ').trim()),
  )
const headsOf = (html: string) => heads(new DOMParser().parseFromString(html, 'text/html'))
/** The drawn page of the editor, in the window or in its frame */
const canvas = (id: string): HTMLElement => {
  const all = [document, ...[...document.querySelectorAll('iframe')].map((frame) => frame.contentDocument)].filter((one) => one !== null)
  const found = all.flatMap((one) => [...one.querySelectorAll<HTMLElement>(`[data-puck-component="${id}"]`)])
  if (found.length !== 1) throw new Error(`${found.length} times ${id} on the canvas`)
  return found[0] as HTMLElement
}
/** The stored numbers of a block anywhere on the page */
const numbersOf = (id: string): unknown[] => {
  const find = (value: unknown): Props | undefined => {
    if (value === null || typeof value !== 'object') return undefined
    const { type, props } = value as { type?: string; props?: Props }
    if (type === 'OemProcess' && props?.id === id) return props
    for (const inner of Object.values(value)) {
      const found = find(inner)
      if (found) return found
    }
    return undefined
  }
  return ((find(content())?.steps ?? []) as Props[]).map(({ stepNumber }) => stepNumber)
}
const steps = (n = 0) => stored(n).steps as Props[]

beforeAll(async () => {
  await loadParts()
  vi.stubGlobal('fetch', async () => Response.json({ siteId: 's', themeId: 'lighting-industrial', overrides: {}, updatedAt: 't', canEdit: true }))
}, 60_000)
afterEach(closeEditor)
afterAll(() => vi.unstubAllGlobals())

// ---------------------------------------------------------------- the canvas

describe('the canvas', () => {
  it.each(LANGS)('numbers the steps by their order in every look, and leaves the stored numbers (%s)', async (lang) => {
    const numbers = [[2, 3, 4], [3, 1, 2], [1, 1, 5], [7]]
    const all = LOOKS.map((look, n) => oem(numbers[n] as number[], lang, { _variant: look }))
    await open(def, all, lang)
    for (const [n, look] of LOOKS.entries()) {
      expect(heads(canvas(`s${n}`)), look).toEqual([inOrder(TITLES[lang].slice(0, numbers[n]?.length))])
      expect(
        steps(n).map(({ stepNumber }) => stepNumber),
        look,
      ).toEqual(numbers[n])
    }
  })

  it.each([
    ['the first is deleted', 'remove', 0, [2, 3], [1, 2]],
    ['the middle one is deleted', 'remove', 1, [1, 3], [0, 2]],
    ['the first is moved down', 'move-down', 0, [2, 1, 3], [1, 0, 2]],
    ['the second is moved down', 'move-down', 1, [1, 3, 2], [0, 2, 1]],
  ] as const)('still reads 1, 2, 3 after %s, and no stored number changes', async (_what, button, at, numbers, order) => {
    await open(def, oem([1, 2, 3]))
    const before = steps()
    await pressOn(() => entryButton('steps', button, at))
    expect(steps()).toEqual(order.map((n) => before[n]))
    expect(steps().map(({ stepNumber }) => stepNumber)).toEqual(numbers)
    expect(heads(canvas('s0'))).toEqual([inOrder(order.map((n) => TITLES.en[n]))])
  })

  it('an added step stands as the next one, whatever number it gets', async () => {
    await open(def, oem([1, 2, 3]))
    await pressOn(() => entryButton('steps', 'remove', 0))
    await pressOn(() => entryButton('steps', 'add'))
    expect(steps().map(({ stepNumber }) => stepNumber)).toEqual([2, 3, 4])
    expect(heads(canvas('s0'))).toEqual([inOrder(steps().map(({ title }) => title))])
  })

  it('another number typed into the box is stored, and the page still counts', async () => {
    const before = oem([1, 2, 3])
    await open(def, before)
    await typeNumber(numberBoxes('steps')[1] as HTMLInputElement, '9')
    only(def, before, ['steps', 1, 'stepNumber'], 9)
    expect(heads(canvas('s0'))).toEqual([inOrder(TITLES.en.slice(0, 3))])
  })

  it.each([
    ['Section', (one: unknown[]) => ({ children: one })],
    ['Columns', (one: unknown[]) => ({ first: one.slice(0, 1), second: one.slice(1) })],
    ['Grid', (one: unknown[]) => ({ items: one })],
  ] as const)('counts each list of steps inside a %s by itself', async (type, slots) => {
    const inner = [
      { type: 'OemProcess', props: { ...oem([2, 3, 4]), id: 'a' } },
      { type: 'OemProcess', props: { ...oem([2, 1]), id: 'b' } },
    ]
    const holder = { type, props: { ...structuredClone(defOf(type).defaults as Props), ...slots(inner), id: 'holder' } }
    await openEditor({ page: { root: { props: { title: 'Home' } }, content: [holder] } })
    expect(heads(canvas('a'))).toEqual([inOrder(TITLES.en.slice(0, 3))])
    expect(heads(canvas('b'))).toEqual([inOrder(TITLES.en.slice(0, 2))])
    expect(numbersOf('a')).toEqual([2, 3, 4])
    expect(numbersOf('b')).toEqual([2, 1])
  })
})

// ---------------------------------------------------------------- thumbnails

describe.each(LANGS)('a thumbnail (%s)', (lang) => {
  it.each(LOOKS)('in the look %s numbers the merchant’s own steps by their order', (look) => {
    const own = oem([4, 1, 1, 9], lang)
    const kept = structuredClone(own)
    const block = thumbnailBlock('OemProcess', lang, { look, content: own })
    if (!block) throw new Error('no thumbnail')
    expect(headsOf(thumbnailHtml([block], lang))).toEqual([inOrder(TITLES[lang])])
    expect(own).toEqual(kept)
  })
})

// ---------------------------------------------------------------- what the settings say

/** What a merchant reads in the settings of a list: its words, and what its controls are described by; no buttons, no messages */
const notes = (key: string): string => {
  const within = setting(key)
  const described = [within, ...within.querySelectorAll('[aria-describedby]')].flatMap((one) => (one.getAttribute('aria-describedby') ?? '').split(/\s+/))
  const parts = [within, ...described.filter(Boolean).map((id) => document.getElementById(id))]
  return parts
    .map((part) => {
      const copy = part?.cloneNode(true) as Element | undefined
      for (const one of copy?.querySelectorAll('input, textarea, select, button, [hidden], [role="status"], [role="alert"]') ?? []) one.remove()
      return copy?.textContent ?? ''
    })
    .join('\n')
}
const SAYS: Record<Lang, RegExp> = { en: /\border\b/i, 'zh-CN': /顺序/ }

describe.each(LANGS)('the settings of the steps (%s)', (lang) => {
  it('say that the page numbers the steps by their order, and keep the number box', async () => {
    await open(def, oem([2, 3], lang), lang)
    await readable('steps')
    expect(numberBoxes('steps').map((box) => [box.value, box.disabled, box.readOnly])).toEqual([
      ['2', false, false],
      ['3', false, false],
    ])
    expect(notes('steps')).toMatch(SAYS[lang])
    // a standing note, not a message: a message stands only by a number that is not stored
    expect(messages(setting('steps'))).toEqual([])
  })

  it('say so only where steps are counted', async () => {
    const other = defOf('FeatureStrip')
    await open(other, { items: [{ icon: 'truck', title: 'Ships by sea', text: 'On pallets' }] }, lang)
    await readable('items')
    expect(notes('items')).not.toMatch(SAYS[lang])
  })
})

// ---------------------------------------------------------------- save, preview and publish

describe('with the real save, preview and publish', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const asPlatform = (sql: string, params: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(sql, params)
    })
  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    env.getDb.mockResolvedValue(db)
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it.each(LANGS)('moved and deleted steps are stored with their numbers, and buyers read 1, 2, 3 (%s)', { timeout: 120_000 }, async (lang) => {
    const session = { tenantId: randomUUID(), userId: randomUUID() }
    const slug = `steps-${session.tenantId.slice(0, 8)}`
    await asPlatform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Steps Lighting', 'steps', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [session.tenantId, slug],
    )
    await asPlatform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'o')", [session.userId, `owner@${slug}.test`])
    await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [session.tenantId, session.userId])
    await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [session.tenantId])
    await asPlatform('INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, $2, ARRAY[$2]) ON CONFLICT (tenant_id) DO NOTHING', [
      session.tenantId,
      lang,
    ])
    env.session = session
    await generateOnboardingDraft(db, session, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: lang })
    const load = async () => {
      const home = await loadHomeDraft(db, session, lang)
      if (home.status !== 'ok' || !home.page) throw new Error(home.status)
      return home as typeof home & { page: PageData; pageId: string; siteId: string; draftVersion: number }
    }
    const kept = ({ content: blocks }: { content: readonly unknown[] }) =>
      (blocks as { type: string; props: Props }[]).filter(({ type }) => type === 'OemProcess').map(({ props }) => props.steps as Props[])

    // four steps on the home page; the first is moved down, then the one that leads now is deleted
    const start = await load()
    const page = toPuckData(start.page) as { root: unknown; content: { type: string; props: Props }[] }
    const others = page.content.filter(({ type }) => type !== 'OemProcess')
    await openEditor({
      page: { ...page, content: [{ type: 'OemProcess', props: { ...oem([1, 2, 3, 4], lang), id: 'steps' } }, ...others] },
      locale: lang,
      props: { locale: lang },
    })
    await select(0)
    await pressOn(() => entryButton('steps', 'move-down', 1))
    await pressOn(() => entryButton('steps', 'remove', 0))
    expect(entriesAt('steps').map(({ stepNumber }) => stepNumber)).toEqual([3, 2, 4])
    expect(refused(def, stored())).toEqual([])
    const wanted = structuredClone(steps())
    const data = { ...page, content: structuredClone(content()) }
    const out = fromPuckData(JSON.parse(JSON.stringify(data)), FULL_BLOCK_REGISTRY)
    expect(out.ok).toBe(true)
    const saved = await saveDraft(db, session, {
      pageId: start.pageId,
      locale: lang,
      baseVersion: start.draftVersion,
      data: data as never,
      requiredBlockIds: [],
    })
    expect(saved).toEqual({ ok: true, draftVersion: expect.any(Number) })
    const draft = await load()
    expect(kept(draft.page)).toEqual([wanted])

    const reads = [inOrder([TITLES[lang][2], TITLES[lang][1], TITLES[lang][3]])]
    const actions = await vi.importActual<typeof import('@/app/editor/actions')>('@/app/editor/actions')
    const preview = await actions.previewAction(toPuckData(draft.page), lang, undefined, draft.pageId, draft.draftVersion)
    if (!preview.ok) throw new Error(preview.message)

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
    const target = { siteId: draft.siteId, pageId: draft.pageId, expectedDraftVersion: draft.draftVersion }
    expect(await runPublishRelease(toPuckData(draft.page), lang, { target, storefrontTarget })).toMatchObject({ ok: true })
    expect(kept((await load()).page)).toEqual([wanted])

    expect({ canvas: heads(canvas('steps')), preview: headsOf(preview.html), live: headsOf(files.get('index.html') ?? '') }).toEqual({
      canvas: reads,
      preview: reads,
      live: reads,
    })
  })
})
