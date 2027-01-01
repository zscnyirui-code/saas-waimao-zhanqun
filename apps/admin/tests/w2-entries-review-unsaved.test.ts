// @vitest-environment happy-dom
// From the review of the lists inside an entry: nothing says "saved", goes live or is left without a question while a number of an
// entry is not stored.
import { describe, expect, it, vi } from 'vitest'
import { sectionName } from '@/editor/section-catalog'
import { click, dispatch, editorWindow, openEditor, ROOT_ZONE, select, settle, until } from './c3-pr2299-window.ts'
import {
  AUTOSAVE,
  announced,
  type Entry,
  entryButton,
  messages,
  numberBoxes,
  numbers,
  press,
  pressOn,
  publishNow,
  SAVE,
  SAVED,
  saved,
  status,
  warnsOnLeaving,
  withServer,
} from './w2-entries-hands.ts'
import { at, exampleWith, LANGS, leave, pageOf, setting, stored, typeNumber } from './w2-entries-kit.ts'
import { defOf, type Lang } from './w2-limits-kit.ts'

const { save, publish } = vi.hoisted(() => ({ save: vi.fn(), publish: vi.fn() }))
// two of the thirty starter photos: each picture of each entry draws them all again after every key
vi.mock('@platform/renderer/example-content', async (original) => {
  const real = await original<typeof import('@platform/renderer/example-content')>()
  return { ...real, STARTER_CC0_MEDIA: real.STARTER_CC0_MEDIA.slice(0, 2) }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: publish }))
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

withServer(save, publish)

// ---------------------------------------------------------------- nothing says "saved" while a number is not

describe.each(numbers)('%s: a number that is not stored', (_name, def, list, key, schema) => {
  const TOO_MUCH = String((schema.maximum ?? 99) + 5)
  const first = { type: 'Heading', props: { ...structuredClone(defOf('Heading').defaults as object), text: 'Lamps', id: 'top' } }
  const onLeave = vi.fn()
  const begin = async (lang: Lang = 'en', numbersThere = [2, 3]) => {
    onLeave.mockReset()
    const { props, entry } = exampleWith(def, list, key)
    const one = at(props, entry) as Entry
    const made = { ...props, [list]: numbersThere.map((number) => ({ ...structuredClone(one), [key]: number })) }
    const page = pageOf(def, made)
    await openEditor({ page: { ...page, content: [first, ...page.content] }, locale: lang, props: { uiLocale: lang, onLeaveEditor: onLeave } })
    await select(1)
    expect(status()?.textContent).toBe(SAVED[lang])
  }
  const typed = async (text: string, n = 0) => {
    await typeNumber(numberBoxes(list)[n] as HTMLInputElement, text)
    await settle()
  }
  const now = () => ((at(stored(1), [list]) ?? []) as Entry[]).map((entry) => entry[key])
  const waits = (lang: Lang = 'en') => {
    expect(status()?.textContent).not.toBe(SAVED[lang])
    expect(status()?.getAttribute('data-autosave-status')).toBe('problem')
  }
  const normal = (lang: Lang = 'en') => {
    expect(status()?.textContent).toBe(SAVED[lang])
    expect(status()?.getAttribute('data-autosave-status')).toBe('saved')
    expect(warnsOnLeaving()).toBe(false)
  }

  it.each(LANGS.flatMap((lang) => [TOO_MUCH, '0', ''].map((text) => [text, lang] as const)))(
    '"%s": the header does not say that the draft is saved (%s)',
    async (text, lang) => {
      await begin(lang)
      await typed(text)
      expect(now()).toEqual([2, 3])
      expect(messages(setting(list))).toHaveLength(1)
      waits(lang)
      // the number that was there: nothing is left to save
      await typed('2')
      normal(lang)
    },
  )

  it('stays so after a save, by hand or by itself', async () => {
    await begin()
    await typed(TOO_MUCH)
    await leave()
    await press(SAVE.en)
    await settle(200)
    waits()
    await dispatch({
      type: 'replace',
      destinationIndex: 0,
      destinationZone: ROOT_ZONE,
      data: { ...first, props: { ...first.props, text: 'Lamps for streets' } },
    })
    await settle(AUTOSAVE)
    expect(JSON.stringify(save.mock.lastCall?.[3])).toContain('Lamps for streets')
    expect(numberBoxes(list)[0]?.value).toBe(TOO_MUCH)
    waits()
  })

  it('stops Publish with the name of its section, and leaving asks first', async () => {
    await begin()
    await typed(TOO_MUCH)
    expect(warnsOnLeaving()).toBe(true)
    await publishNow()
    expect(publish).not.toHaveBeenCalled()
    expect(announced()).toContain(sectionName(def.type, 'en'))
    await click(editorWindow().querySelector('[data-editor-close]'))
    await settle()
    expect(onLeave).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).not.toBeNull()
  })

  it.each([
    ['a valid number', async () => typed('4'), [4, 3]],
    ['its entry was deleted', async () => pressOn(() => entryButton(list, 'remove')), [3]],
  ] as const)('after %s the page is saved, published and left as ever', async (_what, putRight, after) => {
    await begin()
    await typed(TOO_MUCH)
    waits()
    await putRight()
    await saved()
    expect(now()).toEqual(after)
    expect(messages(setting(list))).toEqual([])
    normal()
    await publishNow()
    await until(() => document.querySelector('[data-publish-line="live"]') !== null, 'publishing')
    expect(publish).toHaveBeenCalledTimes(1)
    const sent = publish.mock.calls[0]?.[0].content[1].props[list] as Entry[]
    expect(sent.map((entry) => entry[key])).toEqual(after)
    await click(editorWindow().querySelector('[data-editor-close]'))
    await until(() => onLeave.mock.calls.length > 0, 'leaving')
  })

  it('two of them: the header waits until both are put right', async () => {
    await begin()
    await typed(TOO_MUCH, 0)
    await typed(TOO_MUCH, 1)
    await typed('2', 0)
    waits()
    await typed('3', 1)
    normal()
  })

  it('nothing waits for a section that was deleted', async () => {
    await begin()
    await typed(TOO_MUCH)
    waits()
    await leave()
    await dispatch({ type: 'remove', index: 1, zone: ROOT_ZONE })
    await saved()
    normal()
  })

  it.each([
    [
      'its section was closed and opened again',
      async () => {
        await select(0)
        const closed = status()?.getAttribute('data-autosave-status')
        await select(1)
        return closed
      },
    ],
    [
      'its entry was moved',
      async () => {
        await pressOn(() => entryButton(list, 'move-down'))
        await settle(AUTOSAVE)
        return status()?.getAttribute('data-autosave-status')
      },
    ],
  ])('the header and the boxes agree after %s', async (_what, act) => {
    await begin()
    await typed(TOO_MUCH)
    waits()
    await leave()
    const said = await act()
    const shown = numberBoxes(list).map((box) => box.value)
    const open = shown.some((text, n) => text !== String(now()[n]))
    expect(said).toBe(open ? 'problem' : 'saved')
    expect(messages(setting(list))).toHaveLength(open ? 1 : 0)
    if (open) waits()
    else normal()
  })
})
