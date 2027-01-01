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
import { backspace, cursor, defOf, type Field, fieldWith, insert, jsonOf, type Lang, notTaken, panel, paste, propsOf, unfold } from './w2-limits-kit.ts'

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

  it('pasted into the answer of a question: the lines stay in the field, which says why; the header never says "saved", and the old answer stays', async () => {
    await open(pageOf(block('Faq', ID, { items: [{ question: 'How long?', answer: text('Two weeks') }] })), 'easy', lang)
    await select(1)
    await unfold()
    const field = fieldWith('Two weeks')
    const pasted = lines(MOST + 1).join('\n')
    const answerNow = () => (propsOf(ID).items as { answer: unknown }[])[0]?.answer
    /** The field that held the answer still holds what was pasted, says why, and the header does not say "saved" */
    const waits = () => {
      const now = fieldWith(pasted)
      expect(beside(now)).toMatch(words.parts)
      expect(beside(now)).toMatch(words.not)
      expect(status()?.dataset.autosaveStatus).not.toBe('saved')
      expect(linesOf(answerNow())).toEqual(['Two weeks'])
    }
    await cursor(field, 'all')
    await paste(field, pasted)
    waits()
    await settle(AUTOSAVE)
    waits()
    await click(button(words.save))
    await settle(200)
    waits()
    await edit('easy')
    await settle(AUTOSAVE)
    waits()
    expect(leaks()).toEqual([])
    // the rest of the page is saved meanwhile
    await expect(save.mock.results.at(-1)?.value).resolves.toMatchObject({ ok: true })
    expect(propsOf('top', save.mock.lastCall?.[3].content).text).toBe('Lamps for streets')

    await cursor(fieldWith(pasted), 'all')
    await paste(fieldWith(pasted), lines(MOST).join('\n'))
    await settle(AUTOSAVE)
    expect(linesOf(answerNow())).toEqual(lines(MOST))
    expect(beside(fieldWith(lines(MOST).join('\n')))).toBe('')
    expect(status()?.dataset.autosaveStatus).toBe('saved')
  })
})

// ---------------------------------------------------------------- said once

describe.each(LANGS)('a refusal is said once, %s', (lang) => {
  const words = WORDS[lang]
  const TOO_LONG = lang === 'en' ? /too long/gi : /太长/g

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

  it('by the refused Publish: the red box with its button names the text, and the banner does not repeat it', async () => {
    await open(tooLongPage(), 'easy', lang)
    await edit('easy')
    await click(button(words.publish))
    await settle(300)
    expect(publish).not.toHaveBeenCalled()
    expect(problem()?.textContent).toContain(sectionName('VariantSelector', lang))
    expect(problem()?.textContent).toContain(words.title)
    expect(problem()?.querySelector('button')).not.toBeNull()
    const line = document.querySelector('[data-publish-line]')?.textContent ?? ''
    expect(line).toMatch(lang === 'en' ? /not published/i : /没有发布/)
    expect(line).not.toMatch(/could not be saved: Not saved|没有保存成功：未保存/)
    expect(screen().match(TOO_LONG)).toHaveLength(1)
  })
})

// A browser refuses to focus what is not visible, and the settings are still hidden when the button has just been pressed. happy-dom
// focuses anything, so this does what a browser does; how long the panel stays hidden there only a real browser shows.
describe.each(LANGS)('the button waits for settings that are not visible yet, %s', (lang) => {
  const pageTitle = 't'.repeat(125)
  it.each([
    ['the settings of the page', pageTitle, () => ({ ...pageOf(), root: { props: { title: pageTitle } } })],
    ['the settings of a section', LONG, () => tooLongPage()],
  ] as const)('%s', async (_what, long, page) => {
    await open(page(), 'easy', lang)
    await edit('easy')
    await settle(AUTOSAVE)
    const go = problem()?.querySelector('button') as HTMLButtonElement
    const hide = document.head.appendChild(document.createElement('style'))
    hide.textContent = 'form[class*="PuckFields"], form[class*="PuckFields"] * { visibility: hidden }'
    const own = HTMLElement.prototype.focus
    HTMLElement.prototype.focus = function (this: HTMLElement, ...how) {
      if (!hide.isConnected || !this.closest('form[class*="PuckFields"]')) own.apply(this, how)
    }
    try {
      go.focus()
      expect(document.activeElement).toBe(go)
      await click(go)
      await settle(250)
      hide.remove()
      await settle(600)
      expect((document.activeElement as Field).value).toBe(long)
      expect(panel().contains(document.activeElement)).toBe(true)
    } finally {
      HTMLElement.prototype.focus = own
      hide.remove()
    }
  })
})

// ---------------------------------------------------------------- the message beside other reasons, and on the phone

describe.each(['advanced', 'phone'] as const)('a save refused for another reason too: the %s editor', (editor) => {
  const saveBy = {
    autosave: async () => {
      await edit(editor)
      await settle(AUTOSAVE)
    },
    'Save draft': async (lang: Lang) => {
      await click(button(WORDS[lang].save))
      await settle(200)
    },
  }
  const WAYS = Object.keys(saveBy) as (keyof typeof saveBy)[]
  const TOO_LONG = /too long|太长/i
  const cases = LANGS.flatMap((lang) => WAYS.map((way) => [lang, way] as const))

  it.each(cases)('only for that: it is told, and nothing of a text that is too long (%s, %s)', async (lang, way) => {
    save.mockResolvedValue({ ok: false, issues: ['page not found'] })
    await open(tooLongPage(), editor, lang)
    await saveBy[way](lang)
    expect(save).toHaveBeenCalledTimes(1)
    expect(screen()).toContain('page not found')
    expect(screen()).not.toMatch(TOO_LONG)
    expect(problem()).toBeNull()
  })

  it.each(cases)('beside a text that is too long: the plain sentence and what is left (%s, %s)', async (lang, way) => {
    const heading = { ...top, props: { ...top.props, level: 9 } }
    const page = { root: { props: { title: 'Home' } }, content: [heading, block('VariantSelector', ID, { title: LONG })] }
    const left = issuesOf({ ...page, content: [heading] }) ?? []
    expect(left).toHaveLength(1)
    await open(page, editor, lang)
    // the edit must leave the heading as it is
    if (way === 'autosave' && editor === 'advanced')
      await act(async () =>
        store().dispatch({
          type: 'replace',
          destinationIndex: 0,
          destinationZone: 'root:default-zone',
          data: { ...heading, props: { ...heading.props, text: 'Lamps for streets' } },
        }),
      )
    if (way === 'autosave' && editor === 'advanced') await settle(AUTOSAVE)
    else await saveBy[way](lang)
    expect(save).toHaveBeenCalledTimes(1)
    await expect(save.mock.results[0]?.value).resolves.toMatchObject({ issues: [left[0], expect.stringContaining(ID)] })
    expect(screen()).toContain(nameOf('VariantSelector', editor, lang))
    expect(problem()?.textContent).toMatch(TOO_LONG)
    expect(problem()?.textContent).toContain(WORDS[lang].title)
    expect(screen()).toContain(left[0])
    expect(screen()).not.toContain(ID)
  })

  it('the next save refused only for that takes the message about the text away', async () => {
    await open(tooLongPage(), editor, 'en')
    await saveBy['Save draft']('en')
    expect(problem()).not.toBeNull()
    save.mockResolvedValue({ ok: false, issues: ['page not found'] })
    await saveBy['Save draft']('en')
    expect(screen()).toContain('page not found')
    expect(screen()).not.toMatch(TOO_LONG)
  })
})

describe.each(LANGS)('the message on the phone, %s', (lang) => {
  const sentence = () => (problem()?.querySelector('p')?.textContent ?? '').trim()
  const LOUD = '[role="alert"], [aria-live="assertive"]'
  const loud = () => [...document.querySelectorAll(LOUD)].filter((one) => !one.parentElement?.closest(LOUD) && one.textContent?.includes(sentence()))

  it('is read out once, and typing in its field changes nothing that is read out at once', async () => {
    await open(tooLongPage(), 'phone', lang)
    await click(button(WORDS[lang].save))
    await settle(200)
    expect(sentence()).toContain(WORDS[lang].title)
    expect(loud()).toHaveLength(1)
    const [said, field] = [sentence(), fieldWith(LONG, problem() as HTMLElement)]
    const changed: string[] = []
    const watch = new MutationObserver((records) => {
      for (const { target, type } of records) {
        const one = target instanceof Element ? target : target.parentElement
        if (one?.closest(LOUD)) changed.push(`${type} in ${one.tagName.toLowerCase()}`)
      }
    })
    watch.observe(document.body, { subtree: true, childList: true, characterData: true })
    await cursor(field, 'end')
    await backspace(field)
    await backspace(field)
    await settle()
    // cut, which is said politely
    await paste(field, 'bcd')
    watch.disconnect()
    expect(field.value).toBe(LONG.slice(2))
    expect(problem()?.querySelector('[data-text-count]')?.textContent).toMatch(/83/)
    expect(changed).toEqual([])
    expect(field.closest(LOUD)).toBeNull()
    expect(sentence()).toBe(said)
    expect(loud()).toHaveLength(1)
  })

  it('says by its field why a letter is not taken, once', async () => {
    await open(tooLongPage(), 'phone', lang)
    await click(button(WORDS[lang].save))
    await settle(200)
    const field = fieldWith(LONG, problem() as HTMLElement)
    await cursor(field, 'end')
    await notTaken({ key: () => insert(field, 'b'), words: () => field.value, within: () => [problem() as HTMLElement], limit: 80, lang })
  })

  /** The AI edit takes the section away: on the phone there is no other way */
  const takeAway = async (page: { content: object[] }) => {
    propose.mockResolvedValue({
      ok: true,
      mode: 'sandbox',
      fallbackReason: 'missing_key',
      proposal: {},
      summary: 'Removed a section',
      data: { ...page, content: page.content.filter((one) => (one as typeof top).props.id !== ID) },
      changed: [],
      removed: [{ id: ID, type: 'VariantSelector', label: 'Sizes' }],
      rootChanged: false,
    })
    const wish = document.querySelector('#ai-instruction') as Field
    await cursor(wish, 'all')
    await insert(wish, 'Take the sizes away')
    await act(async () => wish.form?.requestSubmit())
    await settle(100)
    await click(button(lang === 'en' ? 'Apply' : '应用'))
    await settle(100)
    expect(document.querySelector(`[aria-controls="edit-${ID}"]`)).toBeNull()
  }

  it('goes at once with the section it is about', async () => {
    const page = tooLongPage()
    await open(page, 'phone', lang)
    await click(button(WORDS[lang].save))
    await settle(200)
    expect(problem()).not.toBeNull()
    await takeAway(page)
    // before anything was saved again
    expect(save).toHaveBeenCalledTimes(1)
    expect(problem()).toBeNull()
  })

  it('turns to the next text when the section it is about is gone', async () => {
    const next = 'n'.repeat(141)
    const items = [
      { icon: 'award', title: 'One', text: next },
      { icon: 'award', title: 'Two' },
    ]
    const page = pageOf(block('VariantSelector', ID, { title: LONG }), block('FeatureStrip', 'later', { items }))
    expect(issuesOf(page)).toEqual([expect.stringMatching(/props\.title .*<=80 /), expect.stringMatching(/props\.items\.0\.text .*<=140 /)])
    await open(page, 'phone', lang)
    await click(button(WORDS[lang].save))
    await settle(200)
    expect(fieldWith(LONG, problem() as HTMLElement)).toBeDefined()
    await takeAway(page)
    expect(save).toHaveBeenCalledTimes(1)
    expect(sentence()).toContain(defOf('FeatureStrip').label[lang])
    expect(sentence()).not.toContain(defOf('VariantSelector').label[lang])
    expect(fieldWith(next, problem() as HTMLElement)).toBeDefined()
  })
})
