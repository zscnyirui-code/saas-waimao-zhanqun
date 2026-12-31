// @vitest-environment happy-dom
// PR #2299, review round 1, R3: a text the site cannot take is not lost and not passed over. It waits in its own section with
// the reason beside it, nothing goes live without it unnoticed, and once it is put right nothing of that is left.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { richTextSchema } from '@platform/sitespec'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/app/editor/window-messages/en.json'
import { sectionName } from '@/editor/section-catalog'
import { box, boxText, element, enter, hero, linesOf, pageOf, paste, reopen, section, stored, text, type } from './c3-pr2299-review1-box.ts'
import { click, closeEditor, content, dispatch, editorWindow, loadParts, openEditor, ROOT_ZONE, select, settle, until } from './c3-pr2299-window.ts'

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

const FIRST = 1
const SECOND = 2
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
const publish = async () => {
  await click(editorWindow().querySelector('[data-prominent-cta="publish"]'))
  await settle(400)
}
/** What the browser would ask on closing the tab */
const warnsOnLeaving = () => {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}
const open = async () => {
  await openEditor({
    page: pageOf(hero, section('ArticleBody', 'first', text('First')), section('RichText', 'second', text('Second'))),
    props: { onLeaveEditor: leave },
  })
  await select(FIRST)
}
const refuse = async () => {
  await enter('all')
  await paste(TOO_LONG)
  expect(boxText().split('\n')).toHaveLength(LINES.length)
  expect(reason()).toContain(en.rtTooLong)
}
/** Puts a refused text right */
const correct = async () => {
  await enter('all')
  await paste('<p>Short again</p>')
}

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

it('the sections of these tests hold a formatted text called content', () => {
  for (const name of ['ArticleBody', 'RichText'])
    expect(richTextSchema.safeParse((FULL_BLOCK_REGISTRY.get(name)?.defaults as { content?: unknown }).content).success).toBe(true)
  expect(NAME).not.toBe(sectionName('RichText', 'en'))
})

describe('a refused text', () => {
  it('is there again, with its reason, when the section is opened again', async () => {
    await open()
    await refuse()
    expect(stored(FIRST)).toEqual(text('First'))
    await reopen(FIRST)
    expect(boxText().split('\n')).toEqual(LINES)
    expect(reason()).toContain(en.rtTooLong)
    expect(richTextSchema.safeParse(stored(FIRST)).success).toBe(true)
  }, 30_000)

  it('stays with its own section', async () => {
    await open()
    await refuse()
    await select(SECOND)
    expect(boxText()).toBe('Second')
    expect(reason()).toBe('')
    await enter()
    await type('!')
    expect(stored(SECOND)).toEqual(text('Second!'))
    await enter('all')
    await paste(`<p>Other</p>${TOO_LONG}`)
    await select(FIRST)
    expect(boxText().split('\n')).toEqual(LINES)
    await select(SECOND)
    expect(boxText().split('\n')).toEqual(['Other', ...LINES])
    expect(reason()).toContain(en.rtTooLong)
  }, 40_000)

  it.each([
    ['while its section is open', FIRST],
    ['from another section', SECOND],
    ['with nothing selected', null],
  ])(
    'stops Publish %s, and the message names the section',
    async (_name, selected) => {
      await open()
      await refuse()
      if (selected !== FIRST) await select(selected)
      await publish()
      expect(server.publish).not.toHaveBeenCalled()
      expect(announced()).toContain(NAME)
      // it is still there to be put right
      await reopen(FIRST)
      expect(boxText().split('\n')).toEqual(LINES)
    },
    30_000,
  )

  it('makes leaving the editor ask first', async () => {
    await open()
    await refuse()
    expect(warnsOnLeaving()).toBe(true)
    await click(editorWindow().querySelector('[data-editor-close]'))
    await settle()
    expect(leave).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).not.toBeNull()
  }, 30_000)

  it('leaves nothing behind once it is put right', async () => {
    await open()
    await refuse()
    await reopen(FIRST)
    await correct()
    expect(stored(FIRST)).toEqual(text('Short again'))
    expect(reason()).toBe('')
    await reopen(FIRST)
    expect(boxText()).toBe('Short again')
    expect(reason()).toBe('')
    await publish()
    await until(() => document.querySelector('[data-publish-line="live"]') !== null, 'publishing')
    expect(server.publish).toHaveBeenCalledTimes(1)
    expect(linesOf(server.publish.mock.calls[0]?.[0].content[FIRST].props.content)).toEqual(['Short again'])
    expect(announced()).not.toContain(NAME)
    expect(warnsOnLeaving()).toBe(false)
    await click(editorWindow().querySelector('[data-editor-close]'))
    await until(() => leave.mock.calls.length > 0, 'leaving')
  }, 40_000)

  it('does not hold up Publish after its section was deleted', async () => {
    await open()
    await refuse()
    await dispatch({ type: 'remove', index: FIRST, zone: ROOT_ZONE })
    await settle()
    expect(content().map((block) => block.type)).toEqual(['Hero', 'RichText'])
    await publish()
    await until(() => document.querySelector('[data-publish-line="live"]') !== null, 'publishing')
  }, 30_000)
})

describe('a sign that only looks like code', () => {
  const WORDS = 'sizes <M and >L'

  it('is kept as it was typed: stored as it is, or refused aloud', async () => {
    await open()
    await enter('all')
    await type(WORDS)
    const isStored = linesOf(stored(FIRST)).join('\n') === WORDS
    await reopen(FIRST)
    expect(boxText()).toBe(WORDS)
    if (!isStored) expect(reason()).not.toBe('')
    await publish()
    // never published with something else in its place
    if (isStored) expect(linesOf(server.publish.mock.calls[0]?.[0].content[FIRST].props.content)).toEqual([WORDS])
    else {
      expect(server.publish).not.toHaveBeenCalled()
      expect(announced()).toContain(NAME)
    }
    expect(richTextSchema.safeParse(stored(FIRST)).success).toBe(true)
  }, 30_000)

  it('is ordinary text when only one of the signs is there', async () => {
    await open()
    await enter('all')
    await type('sizes under <M, or 5 cm')
    expect(stored(FIRST)).toEqual(text('sizes under <M, or 5 cm'))
    expect(reason()).toBe('')
  })
})

it('an ordinary text is published without a question', async () => {
  await open()
  await enter()
  await type('!')
  expect(box().getText()).toBe('First!')
  await publish()
  await until(() => document.querySelector('[data-publish-line="live"]') !== null, 'publishing')
  expect(linesOf(server.publish.mock.calls[0]?.[0].content[FIRST].props.content)).toEqual(['First!'])
}, 20_000)
