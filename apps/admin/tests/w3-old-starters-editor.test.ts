// @vitest-environment happy-dom
// A page made before today's samples is opened in the editor: its untouched old sections show today's samples, and the merchant
// is told once. Opening stores and publishes nothing, however long the page stays open: it is a change like any other, to be
// saved, published or taken back. Real EditorClient and real Puck; the server functions are replaced and remember their calls.
import type { PageData } from '@platform/sitespec'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const server = vi.hoisted(() => ({ save: vi.fn(), publish: vi.fn(), preview: vi.fn() }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: server.save, previewAction: server.preview, publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: server.publish }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
// the stored page was saved to stay: a Save that only compares with what is on the canvas would do nothing
vi.mock('@/app/editor/preview-actions', async (original) => ({ ...(await original<object>()), draftStateAction: async () => 'kept' }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

import { AUTOSAVE_DEBOUNCE_MS } from '@/editor/autosave'
import { click, closeEditor, content, editorWindow, loadParts, openEditor, settle, store, until } from './c3-pr2299-window.ts'
import { type Block, blocksOf, type PageLocale, pageOf, starter, today } from './w3-old-starters-kit.ts'

const HERO: Block = { type: 'Hero', props: { id: 'hero', headline: 'Lamps', align: 'start', media: { kind: 'none' } } }
const EDITED = starter('StaticMap', 'edited', { address: '12 Harbour Road' })
const build = (one: (type: string, id: string) => Block) =>
  pageOf(
    HERO,
    one('Faq', 'faq'),
    EDITED,
    { type: 'Section', props: { id: 'area', background: 'muted', children: [one('Heading', 'heading')] } },
    one('Pricing', 'pricing'),
  )
/** As it is stored: three old sections, one of them inside an area, and one the merchant has edited */
const STORED = build((type, id) => starter(type, id))
const filled = (locale: PageLocale) => build((type, id) => today(type, locale, id))
const CURRENT = filled('en')

// Puck writes its history 250 ms after a change
const HISTORY = 400
const button = (...names: string[]) => [...document.querySelectorAll('button')].find((one) => names.includes(one.textContent?.trim() ?? ''))
const SAVE = ['Save draft', '保存草稿']
/** Whether the browser would ask before the page is left */
const asksBeforeLeaving = () => {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}
/** Says how many example sections were filled in */
const NOTE = {
  en: (n: number) => new RegExp(`(?<!\\d)${n} example sections?\\b`, 'i'),
  'zh-CN': (n: number) => new RegExp(`(?<!\\d)${n}\\s*个[^。]{0,12}示例|示例[^。]{0,12}(?<!\\d)${n}\\s*个`),
}
/** Every place on the screen that says it, with the words beside it: that they go live with the next publish, once saved */
const notes = (ui: 'en' | 'zh-CN', n: number): string[] => {
  const says = (one: Element) => NOTE[ui](n).test(one.textContent ?? '')
  const innermost = [...document.body.querySelectorAll('*')].filter((one) => says(one) && ![...one.children].some(says))
  // a title and the line under it are one note
  return innermost.map((one) => (/publish|发布/i.test(one.textContent ?? '') ? one : one.parentElement)?.textContent ?? '')
}
const sentContent = (call: number) => (server.save.mock.calls[call]?.[3] as { content: Block[] }).content

beforeAll(async () => {
  await loadParts()
}, 120_000)
beforeEach(() => {
  // the colours and looks of the site, which these tests do not use
  vi.stubGlobal('fetch', async () => Response.json({}, { status: 404 }))
  let version = 7
  server.save.mockReset().mockImplementation(async () => ({ ok: true, draftVersion: ++version }))
  server.publish.mockReset().mockResolvedValue({ ok: true, version: 3, releaseId: 'r3', status: 'LIVE', storagePrefix: 'r/', hostname: 'shop.example.test' })
  server.preview.mockReset().mockResolvedValue({ ok: true, html: '<!doctype html><p>preview</p>' })
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

describe('opening', () => {
  it.each(['en', 'zh-CN'] as const)('shows the samples in the language of the page and says so once, %s', async (locale) => {
    await openEditor({ page: STORED, locale, props: { locale, uiLocale: locale } })
    await until(() => notes(locale, 3).length > 0, 'the note')
    expect(content()).toEqual(blocksOf(filled(locale)))
    expect(notes(locale, 3)).toHaveLength(1)
    const [note] = notes(locale, 3)
    expect(note).toMatch(locale === 'en' ? /\bsav(e|ed|ing)\b/i : /保存/)
    expect(note).toMatch(locale === 'en' ? /\bpublish/i : /发布/)
    // the words of a person who makes no websites
    expect(note).not.toMatch(/starter|default|placeholder|block|component|registry|区块|组件|占位/i)
  })

  it('speaks the language of the console, and fills in the language of the page', async () => {
    await openEditor({ page: STORED, locale: 'zh-CN', props: { locale: 'en', uiLocale: 'zh-CN' } })
    await until(() => notes('zh-CN', 3).length > 0, 'the note')
    expect(notes('en', 3)).toEqual([])
    expect(content()).toEqual(blocksOf(CURRENT))
  })

  it('counts one section as one', async () => {
    await openEditor({ page: pageOf(HERO, starter('Faq', 'faq')) })
    await until(() => notes('en', 1).length > 0, 'the note')
    expect(notes('en', 1)[0]).toMatch(/(?<!\d)1 example section\b/i)
  })

  it('stores and publishes nothing by itself, and holds nobody back who only looked', async () => {
    await openEditor({ page: STORED })
    expect(content()).toEqual(blocksOf(CURRENT))
    // longer than the autosave waits after a change
    await settle(AUTOSAVE_DEBOUNCE_MS + 800)
    // nothing of the merchant's own would be lost
    expect(asksBeforeLeaving()).toBe(false)
    await closeEditor()
    await settle(50)
    expect(server.save).not.toHaveBeenCalled()
    expect(server.publish).not.toHaveBeenCalled()
  }, 20_000)

  it('has the same page in the advanced editor and on a phone, with the note', async () => {
    for (const view of [{ view: 'advanced' as const }, { width: 390 }]) {
      await openEditor({ page: STORED, ...view })
      await until(() => notes('en', 3).length > 0, `the note, ${JSON.stringify(view)}`)
      await settle(AUTOSAVE_DEBOUNCE_MS + 500)
      expect(server.save).not.toHaveBeenCalled()
      await click(button(...SAVE))
      await until(() => server.save.mock.calls.length > 0, `the save, ${JSON.stringify(view)}`)
      expect(sentContent(0)).toEqual(blocksOf(CURRENT))
      server.save.mockClear()
      await closeEditor()
    }
  }, 30_000)

  it('says and changes nothing on a page without old sections', async () => {
    for (const page of [CURRENT, pageOf(HERO, EDITED)]) {
      await openEditor({ page })
      await settle(AUTOSAVE_DEBOUNCE_MS + 500)
      expect(content()).toEqual(blocksOf(page))
      expect(document.body.textContent).not.toMatch(/\d+ example sections?/i)
      expect(asksBeforeLeaving()).toBe(false)
      expect(server.save).not.toHaveBeenCalled()
      await closeEditor()
    }
  }, 20_000)

  it('asks a member who may only look for nothing', async () => {
    await openEditor({ page: STORED, props: { canEdit: false, canPublish: false } })
    await settle(AUTOSAVE_DEBOUNCE_MS + 500)
    expect(asksBeforeLeaving()).toBe(false)
    expect(server.save).not.toHaveBeenCalled()
  }, 20_000)
})

describe('then', () => {
  it('Save draft stores the samples once, over the version that was opened', async () => {
    await openEditor({ page: STORED })
    await click(button(...SAVE))
    await until(() => server.save.mock.calls.length > 0, 'the save')
    await settle(AUTOSAVE_DEBOUNCE_MS + 500)
    expect(server.save).toHaveBeenCalledTimes(1)
    expect(server.save.mock.calls[0]?.[2]).toBe(7)
    expect(sentContent(0)).toEqual(blocksOf(CURRENT))
    expect(asksBeforeLeaving()).toBe(false)
    expect(server.publish).not.toHaveBeenCalled()
  }, 20_000)

  it('Publish stores the samples first and publishes that version', async () => {
    await openEditor({ page: STORED })
    await click(button('Publish'))
    await until(() => server.publish.mock.calls.length > 0, 'the publish')
    expect(server.save).toHaveBeenCalledTimes(1)
    expect(sentContent(0)).toEqual(blocksOf(CURRENT))
    expect((server.publish.mock.calls[0]?.[0] as { content: Block[] }).content).toEqual(blocksOf(CURRENT))
    expect(server.publish.mock.calls[0]?.[2]).toMatchObject({ expectedDraftVersion: 8 })
  })

  it('Preview shows what is on the page, so it stores it first, as after any change', async () => {
    await openEditor({ page: STORED })
    await click(button('Preview'))
    await until(() => server.preview.mock.calls.length > 0, 'the preview')
    expect(server.save).toHaveBeenCalledTimes(1)
    expect(sentContent(0)).toEqual(blocksOf(CURRENT))
    expect((server.preview.mock.calls[0]?.[0] as { content: Block[] }).content).toEqual(blocksOf(CURRENT))
    expect(server.preview.mock.calls[0]?.[4]).toBe(8)
  })

  it('a change of the merchant is stored by itself, with the samples', async () => {
    await openEditor({ page: STORED })
    const data = { type: 'Hero', props: { ...HERO.props, headline: 'Bright lamps' } }
    await act(async () => store().dispatch({ type: 'replace', destinationIndex: 0, destinationZone: 'root:default-zone', data }))
    await until(() => server.save.mock.calls.length > 0, 'the save', AUTOSAVE_DEBOUNCE_MS + 2_000)
    expect(sentContent(0)).toEqual([data, ...blocksOf(CURRENT).slice(1)])
  }, 20_000)

  it('Undo brings back the page as it is stored, and Redo the samples', async () => {
    await openEditor({ page: STORED })
    await settle(HISTORY)
    const undo = () => editorWindow().querySelector<HTMLButtonElement>('[data-editor-undo]')
    expect(undo()?.disabled).toBe(false)
    await click(undo())
    await settle(HISTORY)
    expect(content()).toEqual(blocksOf(STORED))
    expect(undo()?.disabled, 'one step, not one for each section').toBe(true)
    // the samples do not come back by themselves, and whatever is stored is the page as it was
    await settle(AUTOSAVE_DEBOUNCE_MS + 800)
    expect(content()).toEqual(blocksOf(STORED))
    for (const n of server.save.mock.calls.keys()) expect(sentContent(n)).toEqual(blocksOf(STORED))
    await act(async () => store().history.forward())
    await settle(HISTORY)
    expect(content()).toEqual(blocksOf(CURRENT))
  }, 20_000)

  it('the note does not come again after a save and a change', async () => {
    await openEditor({ page: STORED })
    await until(() => notes('en', 3).length > 0, 'the note')
    await click(button(...SAVE))
    await until(() => server.save.mock.calls.length > 0, 'the save')
    await act(async () =>
      store().dispatch({
        type: 'replace',
        destinationIndex: 0,
        destinationZone: 'root:default-zone',
        data: { type: 'Hero', props: { ...HERO.props, headline: 'Bright lamps' } },
      }),
    )
    await settle(300)
    expect(notes('en', 3).length).toBeLessThanOrEqual(1)
    await closeEditor()
    // and not at all once the page is stored with its samples
    await openEditor({ page: { ...STORED, content: sentContent(0) } as unknown as PageData })
    await settle(300)
    expect(notes('en', 3)).toEqual([])
  }, 20_000)
})
