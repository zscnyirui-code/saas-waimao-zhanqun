// @vitest-environment happy-dom
// A page that holds a text longer than its field allows cannot be saved. The merchant is told which section and which field, in
// plain words and in both languages, by the autosave and by every button that saves first, and a button leads there.
// The server here is the real check of a save (`fromPuckData`, which saveDraft calls) without a database.
// For the implementer:
//   [data-save-problem], role="alert": section name, field label, how many more, one button. No path, id or text of the schema.
//   Needs nothing new from the server: the editor holds the page and the registry. `issues: string[]` stays; if a structured part is
//   added all the same, add it to what fromPuckData answers, and this test passes it on as it is.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fromPuckData } from '@/editor/puck-data'
import { sectionName } from '@/editor/section-catalog'
import { click, closeEditor, content, loadParts, openEditor, settle, store } from './c3-pr2299-window.ts'
import { cursor, defOf, type Field, fieldsIn, insert, type Lang, panel, propsOf } from './w2-limits-kit.ts'

const { save, publish } = vi.hoisted(() => ({ save: vi.fn(), publish: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/preview-actions', () => ({ draftStateAction: async () => 'other', previewSiteAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: publish }))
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

const LONG = 'a'.repeat(85)
const ID = 'part-292'
const block = (type: string, id: string, props: object) => ({ type, props: { ...structuredClone(defOf(type).defaults as object), ...props, id } })
const first = block('Heading', 'top', { text: 'Lamps' })
const sizes = (title = LONG) => block('VariantSelector', ID, { title })
const pageOf = (...blocks: object[]) => ({ root: { props: { title: 'Home' } }, content: [first, ...blocks] })
const nested = (items: object[]) => block('Section', 'area', { children: [block('FeatureStrip', ID, { items })] })

const WORDS = {
  en: { save: 'Save draft', publish: 'Publish', preview: 'Preview', title: 'Title', saved: 'Draft saved', problem: 'Not saved yet. Press Save draft.' },
  'zh-CN': { save: '保存草稿', publish: '发布', preview: '预览', title: '标题', saved: '草稿已保存', problem: '' },
} as const
/** What only the people who build the editor know */
const INTERNAL = /part-292|\/content|\/props|props\.|too big|too_big|expected string|<=\s*\d/i

const button = (words: string, within: ParentNode = document) => [...within.querySelectorAll('button')].find((one) => one.textContent?.trim() === words)
const problem = () => document.querySelector<HTMLElement>('[data-save-problem]')
const told = () => problem()?.textContent ?? ''
/** Everything in the window but the page itself and the fields */
const screen = () => document.body.textContent ?? ''
const leaks = () => screen().match(new RegExp(INTERNAL, 'gi')) ?? []
/** An edit somewhere else on the page */
const edit = async (words = 'Lamps for streets') => {
  await act(async () =>
    store().dispatch({
      type: 'replace',
      destinationIndex: 0,
      destinationZone: 'root:default-zone',
      data: { ...first, props: { ...first.props, text: words } },
    }),
  )
}
const AUTOSAVE = 2_300
const open = async (page: object, lang: Lang = 'en', options: Partial<Parameters<typeof openEditor>[0]> = {}) => {
  await openEditor({ page, locale: lang, ...options, props: { uiLocale: lang, ...options.props } })
}
const focused = () => document.activeElement as Field

beforeAll(loadParts, 60_000)
beforeEach(() => {
  let version = 7
  save.mockReset().mockImplementation(async (_page: string, _locale: string, _base: number, data: unknown) => {
    const { page: _stored, ...answer } = { page: undefined, ...fromPuckData(JSON.parse(JSON.stringify(data)), FULL_BLOCK_REGISTRY) }
    return answer.ok ? { ok: true, draftVersion: ++version } : answer
  })
  publish.mockReset()
  vi.stubGlobal('fetch', async () => Response.json({ siteId: 's', themeId: 'lighting-industrial', overrides: {}, updatedAt: 't', canEdit: true }))
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

it('the limits and the answer of the server stay as they are', () => {
  const answer = (title: string) => fromPuckData(pageOf(sizes(title)), FULL_BLOCK_REGISTRY)
  expect(answer('a'.repeat(80))).toMatchObject({ ok: true })
  expect(answer('a'.repeat(81))).toMatchObject({ ok: false, issues: [expect.stringMatching(/^block part-292 .*<=80 characters$/)] })
})

describe.each(['en', 'zh-CN'] as const)('the easy editor, %s', (lang) => {
  const words = WORDS[lang]

  it('the autosave names the section and the field, and the button goes there; shortened, the page is saved and the message goes', async () => {
    await open(pageOf(sizes()), lang)
    expect(problem()).toBeNull()
    await edit()
    await settle(AUTOSAVE)
    expect(save).toHaveBeenCalledTimes(1)
    expect(told()).toContain(sectionName('VariantSelector', lang))
    expect(told()).toContain(words.title)
    expect(problem()?.closest('[role="alert"]') ?? problem()?.querySelector('[role="alert"]')).toBeTruthy()
    expect(leaks()).toEqual([])

    const go = problem()?.querySelectorAll('button') ?? []
    expect(go).toHaveLength(1)
    await click(go[0])
    await settle(300)
    expect((store().state.ui.itemSelector as { index: number } | null)?.index).toBe(1)
    expect(panel().contains(focused())).toBe(true)
    expect(focused().value).toBe(LONG)

    await cursor(focused(), 'all')
    await insert(focused(), 'Sizes')
    await settle(AUTOSAVE)
    expect(propsOf(ID, save.mock.lastCall?.[3].content).title).toBe('Sizes')
    expect(propsOf('top', save.mock.lastCall?.[3].content).text).toBe('Lamps for streets')
    expect(problem()).toBeNull()
    expect(document.querySelector('[data-autosave-status]')?.textContent).toBe(words.saved)
  })

  it.each(['save', 'publish', 'preview'] as const)('%s says the same', async (which) => {
    await open(pageOf(sizes()), lang)
    await edit()
    await click(button(words[which]))
    await settle(200)
    expect(save).toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
    expect(told()).toContain(sectionName('VariantSelector', lang))
    expect(told()).toContain(words.title)
    expect(leaks()).toEqual([])
  })

  it('with several, names the first on the page and counts the others', async () => {
    const two = nested([
      { icon: 'award', title: 'Short' },
      { icon: 'award', title: 'b'.repeat(51), text: 'c'.repeat(141) },
    ])
    await open(pageOf(two, block('VariantSelector', 'later', { title: LONG })), lang)
    await edit()
    await settle(AUTOSAVE)
    expect(told()).toContain(sectionName('FeatureStrip', lang))
    expect(told()).not.toContain(sectionName('VariantSelector', lang))
    expect(told()).toMatch(lang === 'en' ? /\b2 (more|other)/i : /(还有|另有|另外)\s*2/)
    await click(problem()?.querySelector('button'))
    await settle(300)
    expect(store().state.ui.itemSelector).toMatchObject({ index: 0, zone: 'area:children' })
    expect(focused().value).toBe('b'.repeat(51))
  })
})

describe('the easy editor', () => {
  it('opens a folded list to the entry that is too long', async () => {
    await open(pageOf(block('DataTable', ID, { headers: ['Size', 'h'.repeat(61)], rows: [] })))
    await edit()
    await settle(AUTOSAVE)
    expect(told()).toContain(sectionName('DataTable', 'en'))
    expect(told()).toContain('Column headings')
    await click(problem()?.querySelector('button'))
    await settle(300)
    expect(panel().querySelector('[data-field="headers"]')?.contains(focused())).toBe(true)
    expect(fieldsIn(panel()).map((field) => field.value)).toContain('h'.repeat(61))
  })

  it('keeps what it shows for a refusal that is not about length', async () => {
    save.mockResolvedValue({ ok: false, issues: ['fixture validation'] })
    await open(pageOf(sizes('Sizes')))
    await edit()
    await settle(AUTOSAVE)
    expect(document.querySelector('[data-autosave-status]')?.textContent).toBe(WORDS.en.problem)
    expect(problem()).toBeNull()
    expect(screen()).not.toContain('fixture validation')
    expect(content()).toHaveLength(2)
  })
})

// both show the name of a section that the registry has
describe.each(['en', 'zh-CN'] as const)('the other editors, %s', (lang) => {
  const name = defOf('VariantSelector').label[lang]

  it('the advanced editor: autosave and Save draft', async () => {
    await open(pageOf(sizes()), lang, { view: 'advanced' })
    await edit()
    await settle(AUTOSAVE)
    expect(told()).toContain(name)
    expect(leaks()).toEqual([])
    await click(button(WORDS[lang].save))
    await settle(200)
    expect(save).toHaveBeenCalledTimes(2)
    expect(told()).toContain(WORDS[lang].title)
    expect(leaks()).toEqual([])
    await click(problem()?.querySelector('button'))
    await settle(300)
    expect(focused().value).toBe(LONG)
  })

  it('the editor for phones: Save draft, and the button opens the field', async () => {
    await open(pageOf(sizes()), lang, { width: 390 })
    const text = document.querySelector<HTMLElement>('[aria-controls="edit-top"]')
    await click(text)
    const field = document.querySelector('#f-top-text') as Field
    await cursor(field, 'all')
    await insert(field, 'Lamps for streets')
    await click(button(WORDS[lang].save))
    await settle(200)
    expect(save).toHaveBeenCalled()
    expect(told()).toContain(name)
    expect(told()).toContain(WORDS[lang].title)
    expect(leaks()).toEqual([])
    await click(problem()?.querySelector('button'))
    await settle(300)
    expect(focused().value).toBe(LONG)
  })
})
