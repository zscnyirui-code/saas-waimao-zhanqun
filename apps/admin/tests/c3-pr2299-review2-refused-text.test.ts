// @vitest-environment happy-dom
// PR #2299, review round 2: a text the site cannot take. S1: it counts wherever its section is, also inside other sections.
// S4: the advanced editor, which has no box for it, says where it can be put right. S5: Undo or another change of the same text
// does not take it away unsaid. S7: the word about a link that was left out goes with the next edit.
import { richTextSchema } from '@platform/sitespec'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/app/editor/window-messages/en.json'
import zhCN from '@/app/editor/window-messages/zh-CN.json'
import { sectionName } from '@/editor/section-catalog'
import { boxText, element, enter, hero, linesOf, PAUSE, pageOf, paste, reopen, section, stored, text, type } from './c3-pr2299-review1-box.ts'
import { type Block, click, closeEditor, content, dispatch, editorWindow, loadParts, openEditor, ROOT_ZONE, select, settle, until } from './c3-pr2299-window.ts'

const server = vi.hoisted(() => ({ save: vi.fn(), publish: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: server.save, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: server.publish }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

const NAME = sectionName('ArticleBody', 'en')
/** One line more than the schema has room for */
const LINES = Array.from({ length: 401 }, (_, n) => `Line ${n + 1}`)
const TOO_LONG = LINES.map((line) => `<p>${line}</p>`).join('')
const leave = vi.fn()
/** The part of the window with the settings says why the text is refused */
const reason = () =>
  [...(element().closest('[data-tiptap-editor]')?.parentElement?.querySelectorAll('[role="alert"], [role="status"]') ?? [])]
    .map((part) => part.textContent ?? '')
    .join(' ')
/** Everything that is said to someone who looks at the bar, a toast or a dialog, not at the settings of a section */
const announced = () =>
  [...document.querySelectorAll('[data-publish-line], [data-sonner-toast], [role="dialog"], [role="alertdialog"], [role="alert"]')]
    .filter((part) => !part.closest('[data-tiptap-editor]') && !part.querySelector('[data-tiptap-editor]'))
    .map((part) => part.textContent ?? '')
    .join('\n')
/** What the browser would ask on closing the tab */
const warnsOnLeaving = () => {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}
const publish = async () => {
  await click(editorWindow().querySelector('[data-prominent-cta="publish"]'))
  await settle(400)
}
const isLive = () => document.querySelector('[data-publish-line="live"]') !== null

beforeAll(loadParts, 60_000)
beforeEach(() => {
  leave.mockReset()
  server.save.mockReset().mockResolvedValue({ ok: true, draftVersion: 8 })
  server.publish.mockReset().mockResolvedValue({ ok: true, version: 3, releaseId: 'r', status: 'LIVE', storagePrefix: null, hostname: 'lamps.example.com' })
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

describe('a refused text in a section inside another one', () => {
  const inside = (id = 'inside') => section('ArticleBody', id, text('Inside'))
  const PLACES = [
    [
      'a Section',
      { type: 'Section', props: { id: 'out', background: 'default', width: 'container', padding: 'normal', children: [inside()] } },
      'out:children',
      ['children', 0],
    ],
    ...(['first', 'second', 'third'] as const).map(
      (column) =>
        [
          `the ${column} column`,
          { type: 'Columns', props: { id: 'out', count: 3, ratio: 'equal', gap: 'normal', first: [], second: [], third: [], [column]: [inside()] } },
          `out:${column}`,
          [column, 0],
        ] as const,
    ),
    [
      'a column in a Section',
      {
        type: 'Section',
        props: {
          id: 'top',
          background: 'default',
          width: 'container',
          padding: 'normal',
          children: [{ type: 'Columns', props: { id: 'out', count: 2, ratio: 'equal', gap: 'normal', first: [], second: [inside()], third: [] } }],
        },
      },
      'out:second',
      ['children', 0, 'second', 0],
    ],
  ] as const
  const selectInside = async (zone: string) => {
    await dispatch({ type: 'setUi', ui: { itemSelector: { index: 0, zone } } })
    await settle()
  }
  const storedInside = (path: readonly (string | number)[]) =>
    path.reduce<unknown>((node, key) => {
      const at = (node as Block).props ?? node
      return (at as Record<string | number, unknown>)[key]
    }, content()[1]) as Block
  const typeRefused = async (outer: unknown, zone: string) => {
    await openEditor({ page: pageOf(hero, outer), props: { onLeaveEditor: leave } })
    await selectInside(zone)
    expect(boxText()).toBe('Inside')
    await enter('all')
    await paste('<p>hello &lt;b&gt; world</p>')
    expect(boxText()).toBe('hello <b> world')
    expect(reason()).toContain(en.rtHtml)
  }

  it.each(PLACES)(
    '%s: stops Publish by name, warns on leaving, and is there again',
    async (_name, outer, zone, path) => {
      await typeRefused(outer, zone)
      expect(warnsOnLeaving()).toBe(true)
      await publish()
      expect(server.publish).not.toHaveBeenCalled()
      expect(announced()).toContain(NAME)
      await select(0)
      await selectInside(zone)
      expect(boxText()).toBe('hello <b> world')
      expect(storedInside(path).props.content).toEqual(text('Inside'))
    },
    30_000,
  )

  it('goes live once it is put right', async () => {
    const [, outer, zone, path] = PLACES[0]
    await typeRefused(outer, zone)
    await enter('all')
    await paste('<p>hello world</p>')
    expect(storedInside(path).props.content).toEqual(text('hello world'))
    await publish()
    await until(isLive, 'publishing')
  }, 30_000)

  it('holds nothing up after the section around it was deleted', async () => {
    const [, outer, zone] = PLACES[0]
    await typeRefused(outer, zone)
    await dispatch({ type: 'remove', index: 1, zone: ROOT_ZONE })
    await settle()
    expect(warnsOnLeaving()).toBe(true) // the page itself was changed
    await publish()
    await until(isLive, 'publishing')
  }, 30_000)
})

const AT = 1
const openPage = async (locale: 'en' | 'zh-CN' = 'en') => {
  await openEditor({ page: pageOf(hero, section('ArticleBody', 'first', text('First'))), locale, props: { uiLocale: locale, onLeaveEditor: leave } })
  await select(AT)
}
const refuse = async () => {
  await enter('all')
  await paste(TOO_LONG)
  expect(reason()).not.toBe('')
}

describe('a refused text and the advanced editor', () => {
  it.each([
    ['en', en],
    ['zh-CN', zhCN],
  ] as const)(
    'Publish there says where it can be put right, or lets it go: %s',
    async (locale, copy) => {
      await openPage(locale)
      await refuse()
      await click(editorWindow().querySelector('[data-editor-advanced]'))
      await until(() => document.querySelector('[data-editor-easy]') !== null, 'opening the advanced editor')
      await settle(200)
      const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
        (each) => each.textContent?.trim() === (locale === 'en' ? 'Publish' : '发布') && !each.closest('dialog'),
      )
      if (!button) throw new Error('no button to publish')
      await click(button)
      await settle(400)
      expect(server.publish).not.toHaveBeenCalled()
      const says = announced()
      expect(says).toContain(sectionName('ArticleBody', locale))
      const lets = [...document.querySelectorAll<HTMLButtonElement>('button')].find((each) =>
        (locale === 'en' ? /\b(discard|drop|remove) (this|the|my) (text|draft)/i : /(放弃|丢弃|删除)(这段|这份|该)?(文字|草稿)/).test(each.textContent ?? ''),
      )
      if (lets) {
        await click(lets)
        await settle()
        await click(button)
        await until(() => server.publish.mock.calls.length === 1, 'publishing without it')
        return
      }
      // the name of the way back, as it is written on its button
      expect(says).toContain(copy.simple)
      await click(document.querySelector('[data-editor-easy]'))
      await settle(200)
      await select(AT)
      expect(boxText().split('\n')).toEqual(LINES)
      expect(reason()).toContain(copy.rtTooLong)
    },
    40_000,
  )
})

describe('a refused text and a change of the stored text behind it', () => {
  /** Still there with its reason and in the way of Publish, or gone with a word about it that was not there before */
  const keptOrTold = async (before: string) => {
    const told = announced()
      .split('\n')
      .filter((line) => line.trim() && !before.split('\n').includes(line))
      .join(' ')
    if (told) return expect(told).toMatch(/text/i)
    await select(AT)
    expect(boxText().split('\n')).toEqual(LINES)
    expect(reason()).toContain(en.rtTooLong)
    await publish()
    expect(server.publish).not.toHaveBeenCalled()
  }
  const typedThenRefused = async () => {
    await openPage()
    await enter()
    await type('!', PAUSE)
    expect(stored(AT)).toEqual(text('First!'))
    await refuse()
    await settle(400)
  }

  it('Undo of the page', async () => {
    await typedThenRefused()
    const before = announced()
    await click(editorWindow().querySelector('[data-editor-undo]'))
    await settle(200)
    expect(stored(AT)).toEqual(text('First'))
    await keptOrTold(before)
  }, 30_000)

  it.each([
    ['while its section is open', AT],
    ['while another section is open', 0],
  ])(
    'an edit of the same text on the page, %s',
    async (_name, selected) => {
      await typedThenRefused()
      if (selected !== AT) await select(selected)
      const before = announced()
      const block = content()[AT] as Block
      // what a click on the page and typing there sends
      await dispatch({
        type: 'replace',
        destinationIndex: AT,
        destinationZone: ROOT_ZONE,
        data: { ...block, props: { ...block.props, content: text('On the page') } },
      })
      await settle(200)
      expect(stored(AT)).toEqual(text('On the page'))
      await keptOrTold(before)
    },
    30_000,
  )

  it('Undo of a change in another section leaves it alone', async () => {
    await openPage()
    await refuse()
    const block = content()[0] as Block
    await dispatch({ type: 'replace', destinationIndex: 0, destinationZone: ROOT_ZONE, data: { ...block, props: { ...block.props, headline: 'Changed' } } })
    await settle(400)
    await click(editorWindow().querySelector('[data-editor-undo]'))
    await settle(200)
    expect(content()[0]?.props.headline).toBe('Lamps')
    await reopen(AT)
    expect(boxText().split('\n')).toEqual(LINES)
    expect(reason()).toContain(en.rtTooLong)
  }, 30_000)
})

describe('the word about a link that was left out', () => {
  const pasteLink = async () => {
    await openPage()
    await enter()
    await paste('<p>Our <a href="http://example.com/x">catalogue</a></p>')
    expect(reason()).toContain(en.rtLinkLeftOut)
  }

  it('goes with the next letter, and the text stays', async () => {
    await pasteLink()
    await type('!', 100)
    expect(reason()).toBe('')
    expect(linesOf(stored(AT)).join('')).toContain('catalogue!')
    expect(richTextSchema.safeParse(stored(AT)).success).toBe(true)
  })

  it('goes with the next change by a button, too', async () => {
    await pasteLink()
    await act(async () => element().closest('[data-tiptap-editor]')?.querySelector<HTMLElement>(`[aria-label="${en.rtBullets}"]`)?.click())
    await settle()
    expect(JSON.stringify(stored(AT))).toContain('"ul"')
    expect(reason()).toBe('')
  })

  it('stays while the cursor only moves', async () => {
    await pasteLink()
    await enter('start')
    expect(reason()).toContain(en.rtLinkLeftOut)
  })
})
