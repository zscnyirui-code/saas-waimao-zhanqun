// @vitest-environment happy-dom
// What a walk in a real browser found after the limits of texts were in: Preview, Publish and the AI edit of a page that was opened
// with a text that is too long; formatted text with more paragraphs than a page takes; and a refusal that is said twice.
// The server here is the real check of a page (`fromPuckData`, which every one of these actions calls first) without a database.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { richTextSchema } from '@platform/sitespec'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fromPuckData } from '@/editor/puck-data'
import { sectionName } from '@/editor/section-catalog'
import { boxText, enter, linesOf, paste as pasteHtml, section, text } from './c3-pr2299-review1-box.ts'
import { click, closeEditor, loadParts, openEditor, select, settle, store } from './c3-pr2299-window.ts'
import { cursor, defOf, type Field, fieldWith, insert, jsonOf, type Lang, panel, paste, propsOf, unfold } from './w2-limits-kit.ts'

const { save, publish, preview, propose } = vi.hoisted(() => ({ save: vi.fn(), publish: vi.fn(), preview: vi.fn(), propose: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: preview, publishAction: vi.fn(), aiProposeAction: propose }))
vi.mock('@/app/editor/preview-actions', () => ({ draftStateAction: async () => 'other', previewSiteAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: publish }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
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

const LANGS = ['en', 'zh-CN'] as const
const EDITORS = ['easy', 'advanced', 'phone'] as const
type Editor = (typeof EDITORS)[number]
const LONG = 'a'.repeat(85)
const ID = 'part-292'
const AUTOSAVE = 2_300
const block = (type: string, id: string, props: object) => ({ type, props: { ...structuredClone(defOf(type).defaults as object), ...props, id } })
const top = block('Heading', 'top', { text: 'Lamps' })
const pageOf = (...blocks: object[]) => ({ root: { props: { title: 'Home' } }, content: [top, ...blocks] })
const tooLongPage = () => pageOf(block('VariantSelector', ID, { title: LONG }))

const inOrder = () => pageOf(block('VariantSelector', ID, { title: 'Sizes' }))

const WORDS = {
  en: { save: 'Save draft', publish: 'Publish', preview: 'Preview', title: 'Title', parts: /too many (?:\w+ )?(?:parts|paragraphs|lines)/i, not: /\bnot\b/i },
  'zh-CN': { save: '保存草稿', publish: '发布', preview: '预览', title: '标题', parts: /(?:分段|段落|段|行)[^。]*(?:太多|过多)/, not: /未|没有/ },
} as const
/** What only the people who build the editor know */
const INTERNAL = /part-292|\/content|\/props|props\.|too big|too_big|expected (?:string|array)|<=\s*\d/gi

const nameOf = (type: string, editor: Editor, lang: Lang) => (editor === 'easy' ? sectionName(type, lang) : defOf(type).label[lang])
const screen = () => document.body.textContent ?? ''
const leaks = () => screen().match(INTERNAL) ?? []
const button = (words: string) => [...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === words)
const problem = () => document.querySelector<HTMLElement>('[data-save-problem]')
const status = () => document.querySelector<HTMLElement>('[data-autosave-status]')
/** What the person who pressed the button can read: an open dialog lies over everything else */
const answer = () => {
  const dialog = document.querySelector<HTMLElement>('dialog[open], [role="dialog"]:not(dialog)')
  const from = dialog ?? document.body
  return [...from.querySelectorAll('[role="alert"], [data-publish-line]')].map((one) => one.textContent ?? '').join('\n')
}
const open = (page: object, editor: Editor, lang: Lang) =>
  openEditor({ page, locale: lang, view: editor === 'advanced' ? 'advanced' : 'easy', width: editor === 'phone' ? 390 : 1440, props: { uiLocale: lang } })
/** An edit of a section that is in order */
const edit = async (editor: Editor) => {
  if (editor !== 'phone')
    return act(async () =>
      store().dispatch({
        type: 'replace',
        destinationIndex: 0,
        destinationZone: 'root:default-zone',
        data: { ...top, props: { ...top.props, text: 'Lamps for streets' } },
      }),
    )
  await click(document.querySelector('[aria-controls="edit-top"]'))
  const field = document.querySelector('#f-top-text') as Field
  await cursor(field, 'all')
  await insert(field, 'Lamps for streets')
}
const check = (data: unknown) => fromPuckData(JSON.parse(JSON.stringify(data)), FULL_BLOCK_REGISTRY)
const issuesOf = (data: unknown) => {
  const checked = check(data)
  return checked.ok ? null : checked.issues
}

beforeAll(loadParts, 60_000)
beforeEach(() => {
  let version = 7
  save.mockReset().mockImplementation(async (_page: string, _locale: string, _base: number, data: unknown) => {
    const issues = issuesOf(data)
    return issues ? { ok: false, issues } : { ok: true, draftVersion: ++version }
  })
  preview.mockReset().mockImplementation(async (data: unknown) => {
    const issues = issuesOf(data)
    return issues ? { ok: false, message: issues.join('; ') } : { ok: true, html: '<p>the page</p>' }
  })
  propose.mockReset().mockImplementation(async (data: unknown) => ({ ok: false, issues: issuesOf(data) ?? ['nothing to change'] }))
  publish.mockReset().mockImplementation(async () => ({ ok: false, code: 'validation_failed', issues: issuesOf(tooLongPage()) }))
  vi.stubGlobal('fetch', async () => Response.json({ siteId: 's', themeId: 'lighting-industrial', overrides: {}, updatedAt: 't', canEdit: true }))
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

describe.each(LANGS)('a page opened with a text that is too long, %s', (lang) => {
  const words = WORDS[lang]

  it.each(EDITORS)('Preview as the first thing pressed says which text: the %s editor', async (editor) => {
    await open(tooLongPage(), editor, lang)
    await click(button(words.preview))
    await settle(200)
    expect(save).not.toHaveBeenCalled()
    expect(leaks()).toEqual([])
    expect(answer()).toContain(nameOf('VariantSelector', editor, lang))
    expect(answer()).toContain(words.title)
  })

  it.each(EDITORS)('Publish as the first thing pressed says which text: the %s editor', async (editor) => {
    await open(tooLongPage(), editor, lang)
    await click(button(words.publish))
    await settle(300)
    expect(leaks()).toEqual([])
    expect(answer()).toContain(nameOf('VariantSelector', editor, lang))
    expect(answer()).toContain(words.title)
  })

  it.each(['advanced', 'phone'] as const)('the AI edit says which text: the %s editor', async (editor) => {
    await open(tooLongPage(), editor, lang)
    const wish = document.querySelector('#ai-instruction') as Field
    await cursor(wish, 'all')
    await insert(wish, 'Make it shorter')
    await act(async () => wish.form?.requestSubmit())
    await settle(200)
    expect(propose).toHaveBeenCalledTimes(1)
    expect(leaks()).toEqual([])
    expect(answer()).toContain(nameOf('VariantSelector', editor, lang))
    expect(answer()).toContain(words.title)
  })
})

describe('a refusal for another reason is still told as it came', () => {
  it.each(EDITORS)('by Preview: the %s editor', async (editor) => {
    preview.mockResolvedValue({ ok: false, message: 'the preview service is resting' })
    await open(inOrder(), editor, 'en')
    await click(button('Preview'))
    await settle(200)
    expect(answer()).toContain('the preview service is resting')
    expect(problem()).toBeNull()
  })

  it.each(EDITORS)('by Publish: the %s editor', async (editor) => {
    publish.mockResolvedValue({ ok: false, code: 'validation_failed', issues: ['a legal page is missing'] })
    await open(inOrder(), editor, 'en')
    await click(button('Publish'))
    await settle(300)
    expect(answer()).toContain('a legal page is missing')
    expect(problem()).toBeNull()
  })

  it.each(['advanced', 'phone'] as const)('by Publish, beside a text that is too long: the %s editor', async (editor) => {
    publish.mockResolvedValue({ ok: false, code: 'validation_failed', issues: [...(issuesOf(tooLongPage()) ?? []), 'a legal page is missing'] })
    await open(tooLongPage(), editor, 'en')
    await click(button('Publish'))
    await settle(300)
    expect(leaks()).toEqual([])
    expect(answer()).toContain('a legal page is missing')
    expect(answer()).toContain(nameOf('VariantSelector', editor, 'en'))
  })
})

// ---------------------------------------------------------------- formatted text

const MOST = (jsonOf(richTextSchema).properties?.blocks as { maxItems: number }).maxItems
const lines = (count: number) => Array.from({ length: count }, (_, n) => `Line ${n + 1}`)
const asHtml = (count: number) =>
  lines(count)
    .map((line) => `<p>${line}</p>`)
    .join('')
/** Everything said beside the field, not in the header or a toast */
const beside = (field: Element | null | undefined) => {
  const around = field?.closest('[data-field]')
  if (!around) throw new Error('the field is not in the panel')
  return [...around.querySelectorAll('[role="alert"], [role="status"]')].map((one) => one.textContent ?? '').join('\n')
}

describe.each(LANGS)('more paragraphs than a page takes, %s', (lang) => {
  const words = WORDS[lang]
  const article = () => pageOf(section('ArticleBody', ID, text('What was here')))
  const box = () => panel().querySelector('.ProseMirror')
  /** The header may only say "saved" while the field shows what is saved */
  const honest = () => expect([boxText().includes(`Line ${MOST + 1}`), status()?.dataset.autosaveStatus]).not.toEqual([true, 'saved'])

  it('the schema still has a highest number of paragraphs', () => {
    expect(richTextSchema.safeParse(text(...lines(MOST))).success).toBe(true)
    expect(richTextSchema.safeParse(text(...lines(MOST + 1))).success).toBe(false)
  })

  it('pasted into the box: said by the field, never "saved" in the header, and the old text stays', async () => {
    await open(article(), 'easy', lang)
    await select(1)
    await enter('all')
    await pasteHtml(asHtml(MOST + 1))
    expect(beside(box())).toMatch(words.parts)
    expect(beside(box())).toMatch(words.not)
    honest()
    expect(linesOf(propsOf(ID).content)).toEqual(['What was here'])
    // not after the autosave, a press of Save draft, or a look at another section either
    await settle(AUTOSAVE)
    honest()
    await click(button(words.save))
    await settle(200)
    honest()
    await edit('easy')
    await settle(AUTOSAVE)
    honest()
    expect(linesOf(propsOf(ID, save.mock.lastCall?.[3].content).content)).toEqual(['What was here'])
    expect(propsOf('top', save.mock.lastCall?.[3].content).text).toBe('Lamps for streets')
  })

  it('with the section closed the header still does not say "saved"; cut down, the text is saved and it does', async () => {
    await open(article(), 'easy', lang)
    await select(1)
    await enter('all')
    await pasteHtml(asHtml(MOST + 1))
    const shown = boxText().includes(`Line ${MOST + 1}`)
    await select(0)
    await settle(AUTOSAVE)
    expect([shown, status()?.dataset.autosaveStatus]).not.toEqual([true, 'saved'])
    await select(1)
    await enter('all')
    await pasteHtml(asHtml(MOST))
    await settle(AUTOSAVE)
    expect(beside(box())).toBe('')
    expect(linesOf(propsOf(ID, save.mock.lastCall?.[3].content).content)).toEqual(lines(MOST))
    expect(status()?.dataset.autosaveStatus).toBe('saved')
  })

  it('pasted into the answer of a question: said by the field, the page can still be saved, and the old answer stays', async () => {
    await open(pageOf(block('Faq', ID, { items: [{ question: 'How long?', answer: text('Two weeks') }] })), 'easy', lang)
    await select(1)
    await unfold()
    const field = fieldWith('Two weeks')
    await cursor(field, 'all')
    await paste(field, lines(MOST + 1).join('\n'))
    await settle(AUTOSAVE)
    const answerNow = (propsOf(ID).items as { answer: unknown }[])[0]?.answer
    expect(richTextSchema.safeParse(answerNow).success).toBe(true)
    expect(linesOf(answerNow)).toEqual(['Two weeks'])
    expect(beside(panel().querySelector('textarea'))).toMatch(words.parts)
    expect(beside(panel().querySelector('textarea'))).toMatch(words.not)
    const shown = [...panel().querySelectorAll('textarea')].some((one) => one.value.includes(`Line ${MOST + 1}`))
    expect([shown, status()?.dataset.autosaveStatus]).not.toEqual([true, 'saved'])
    expect(leaks()).toEqual([])
    await edit('easy')
    await settle(AUTOSAVE)
    await expect(save.mock.results.at(-1)?.value).resolves.toMatchObject({ ok: true })
  })
})

// ---------------------------------------------------------------- said once

describe.each(LANGS)('a refusal is said once, %s', (lang) => {
  const words = WORDS[lang]
  const TOO_LONG = lang === 'en' ? /too long/gi : /太长/g
  const NOT_SAVED = lang === 'en' ? /not saved|not be saved|save failed|autosave failed/gi : /未保存|没有保存|保存失败/g

  it.each(['the autosave', 'Save draft', 'both'] as const)('on the phone: by %s', async (how) => {
    await open(tooLongPage(), 'phone', lang)
    await edit('phone')
    if (how !== 'Save draft') await settle(AUTOSAVE)
    if (how !== 'the autosave') {
      await click(button(words.save))
      await settle(200)
    }
    expect(save).toHaveBeenCalled()
    expect(problem()?.textContent).toContain(nameOf('VariantSelector', 'phone', lang))
    expect(screen().match(TOO_LONG)).toHaveLength(1)
  })

  it('the refused Publish names the text and says once that it is not saved', async () => {
    await open(tooLongPage(), 'easy', lang)
    await edit('easy')
    await click(button(words.publish))
    await settle(300)
    expect(publish).not.toHaveBeenCalled()
    const line = document.querySelector('[data-publish-line]')?.textContent ?? ''
    expect(line).toContain(sectionName('VariantSelector', lang))
    expect(line).toContain(words.title)
    expect(line).not.toMatch(/could not be saved: Not saved|没有保存成功：未保存/)
    expect(line.match(NOT_SAVED)?.length ?? 0).toBeLessThanOrEqual(1)
  })
})
