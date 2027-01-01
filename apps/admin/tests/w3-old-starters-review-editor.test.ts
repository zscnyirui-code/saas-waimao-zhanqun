// @vitest-environment happy-dom
// Independent review of the old starters in the three editors: what is typed while the lock is still asked for, a page a colleague
// holds, Publish right after opening, what the note says and when it goes, and leaving. Real EditorClient and real Puck; the server
// functions are replaced, remember their calls, and the answer about the lock comes when the test says so.
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const server = vi.hoisted(() => ({ save: vi.fn(), publish: vi.fn(), preview: vi.fn(), lock: vi.fn() }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: server.save, previewAction: server.preview, publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: server.publish }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/preview-actions', async (original) => ({ ...(await original<object>()), draftStateAction: async () => 'kept' }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: server.lock,
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

import { AUTOSAVE_DEBOUNCE_MS } from '@/editor/autosave'
import { click, closeEditor, content, dispatch, loadParts, openEditor, ROOT_ZONE, settle, store, typeInto, until } from './c3-pr2299-window.ts'
import { type Block, blocksOf, pageOf, starter, today } from './w3-old-starters-kit.ts'

const HERO: Block = { type: 'Hero', props: { id: 'hero', headline: 'Lamps', align: 'start', media: { kind: 'none' } } }
const TYPED = 'Lamps for harbours'
const TYPED_HERO: Block = { type: 'Hero', props: { ...HERO.props, headline: TYPED } }
const PLAIN: Block = { type: 'StaticMap', props: { id: 'mine', title: 'Our yard', address: '12 Harbour Road' } }
const build = (one: (type: string, id: string) => Block) =>
  pageOf(
    HERO,
    one('Faq', 'faq'),
    PLAIN,
    { type: 'Section', props: { id: 'area', background: 'muted', children: [one('Heading', 'heading')] } },
    one('Pricing', 'pricing'),
  )
/** Three untouched old sections, one of them inside an area */
const STORED = build((type, id) => starter(type, id))
const CURRENT = build((type, id) => today(type, 'en', id))
/** A page without any: nothing about it may be different from before */
const NO_OLD = pageOf(HERO, PLAIN)
const HISTORY = 400

const VIEWS = { easy: { view: 'easy', width: 1440 }, advanced: { view: 'advanced', width: 1440 }, phone: { view: 'easy', width: 390 } } as const
type View = keyof typeof VIEWS
const ALL = Object.keys(VIEWS) as View[]
const DESKTOP = ['easy', 'advanced'] as const
const FULL_AND_PHONE = ['advanced', 'phone'] as const

const button = (words: string) => [...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === words)
const asksBeforeLeaving = () => {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}
const LOCK = { ok: true, holderUserId: 'u', holderName: 'Colleague', expiresAt: '2099-01-01T00:00:00Z' }
const sent = (call: number) => (server.save.mock.calls[call]?.[3] as { content: Block[] }).content
const byId = (blocks: readonly Block[], id: string) => blocks.find((one) => one.props.id === id)
/** The number the note says, or null when there is no note */
const noted = (): number | null => {
  const says = (one: Element) => /\d+ example sections?\b/i.exec(one.textContent ?? '')
  // the innermost place that says it: what stands before it on the screen may end in a number too
  const place = [...document.body.querySelectorAll('*')].find((one) => says(one) && ![...one.children].some(says))
  return place ? Number.parseInt(says(place)?.[0] ?? '', 10) : null
}

const replace = (index: number, data: Block) => dispatch({ type: 'replace', destinationIndex: index, destinationZone: ROOT_ZONE, data })
const headlineField = () => document.querySelector<HTMLInputElement>('#f-hero-headline')
/** The merchant gives the page another headline, with what the editor has for it */
async function typeHeadline(view: View) {
  if (view !== 'phone') return replace(0, TYPED_HERO)
  if (!headlineField()) await click(document.querySelector('[aria-controls="edit-hero"]'))
  await typeInto(headlineField() as HTMLInputElement, TYPED)
}
const headline = (view: View) => (view === 'phone' ? headlineField()?.value : byId(content(), 'hero')?.props.headline)

/** Opens the page and leaves the question about the lock without an answer; the function that comes back gives it */
async function openWaiting(view: View, page: unknown = STORED) {
  let answer: (value: object) => void = () => {}
  server.lock.mockReturnValueOnce(new Promise((done) => (answer = done)))
  await openEditor({ page, ...VIEWS[view] })
  return async (acquired: boolean) => {
    await act(async () => answer({ ...LOCK, acquired }))
    await settle(100)
    expect(document.querySelector('[data-edit-lock-readonly]') !== null).toBe(!acquired)
  }
}
async function checkLock() {
  server.lock.mockResolvedValueOnce({ ...LOCK, acquired: true })
  await click(button('Check lock'))
  await until(() => document.querySelector('[data-edit-lock-readonly]') === null, 'getting the lock')
}
/** The connection is back, which sends what an autosave could not store */
const online = () => act(async () => void window.dispatchEvent(new Event('online')))

beforeAll(async () => {
  await loadParts()
}, 120_000)
beforeEach(() => {
  vi.stubGlobal('fetch', async () => Response.json({}, { status: 404 }))
  let version = 7
  server.save.mockReset().mockImplementation(async () => ({ ok: true, draftVersion: ++version }))
  server.publish.mockReset().mockResolvedValue({ ok: true, version: 3, releaseId: 'r3', status: 'LIVE', storagePrefix: 'r/', hostname: 'shop.example.test' })
  server.preview.mockReset().mockResolvedValue({ ok: true, html: '<!doctype html><p>preview</p>' })
  server.lock.mockReset().mockResolvedValue({ ...LOCK, acquired: true })
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

describe('a colleague holds the page', () => {
  const PAGES = { 'a page without old sections': NO_OLD, 'an old page': STORED }
  describe.each(ALL)('%s', (view) => {
    it.each(Object.keys(PAGES) as (keyof typeof PAGES)[])(
      '%s: what was typed before the answer stays on the screen, and only that is ever stored',
      async (which) => {
        const answer = await openWaiting(view, PAGES[which])
        await typeHeadline(view)
        expect(headline(view)).toBe(TYPED)
        await answer(false)
        expect(headline(view), 'after the answer').toBe(TYPED)
        await settle(AUTOSAVE_DEBOUNCE_MS + 500)
        expect(headline(view), 'after the autosave had its turn').toBe(TYPED)
        await online()
        expect(server.save, 'while the colleague holds the page').not.toHaveBeenCalled()

        await checkLock()
        await online()
        await settle(AUTOSAVE_DEBOUNCE_MS + 500)
        expect(headline(view)).toBe(TYPED)
        // whatever was stored is the page on the screen
        for (const n of server.save.mock.calls.keys()) {
          expect(byId(sent(n), 'hero')).toEqual(TYPED_HERO)
          if (view !== 'phone') expect(sent(n)).toEqual(content())
        }
        // and it can be stored by hand
        if (server.save.mock.calls.length === 0) await click(button('Save draft'))
        await until(() => server.save.mock.calls.length > 0, 'the save')
        const stored = sent(server.save.mock.calls.length - 1)
        expect(byId(stored, 'hero')).toEqual(TYPED_HERO)
        expect(stored.map((one) => one.props.id)).toEqual(blocksOf(PAGES[which]).map((one) => one.props.id))
      },
      30_000,
    )

    it('an untouched page is shown as it is stored, and the samples do not come back when the lock is free', async () => {
      const answer = await openWaiting(view)
      expect(noted()).toBe(3)
      await answer(false)
      expect(noted()).toBeNull()
      expect(asksBeforeLeaving()).toBe(false)
      if (view !== 'phone') {
        expect(content()).toEqual(blocksOf(STORED))
        // a change that is refused puts the stored page back, not the samples
        await replace(0, TYPED_HERO)
        await settle(HISTORY)
        expect(content()).toEqual(blocksOf(STORED))
      }
      await checkLock()
      await online()
      await settle(AUTOSAVE_DEBOUNCE_MS + 500)
      expect(server.save).not.toHaveBeenCalled()
      if (view !== 'phone') expect(content()).toEqual(blocksOf(STORED))
      // the next change stores what is on the screen
      await typeHeadline(view)
      await until(() => server.save.mock.calls.length > 0, 'the save', AUTOSAVE_DEBOUNCE_MS + 2_000)
      expect(sent(0)).toEqual([TYPED_HERO, ...blocksOf(STORED).slice(1)])
    }, 30_000)
  })

  it.each(DESKTOP)(
    'words typed into a filled section stay too; the filled ones nobody touched are whole, %s',
    async (view) => {
      const answer = await openWaiting(view)
      const mine = today('Pricing', 'en', 'pricing', { title: 'Our prices' })
      await replace(4, mine)
      await answer(false)
      await settle(AUTOSAVE_DEBOUNCE_MS + 500)
      expect(content()[4]).toEqual(mine)
      expect(content()[2]).toEqual(PLAIN)
      for (const [block, type, id] of [
        [content()[1], 'Faq', 'faq'],
        [(content()[3]?.props.children as Block[])[0], 'Heading', 'heading'],
      ] as const)
        expect([starter(type, id), today(type, 'en', id)]).toContainEqual(block)
      expect(server.save).not.toHaveBeenCalled()
    },
    20_000,
  )

  it.each(ALL)(
    'samples that were saved before the answer stay on the screen: they are the stored page now, %s',
    async (view) => {
      const answer = await openWaiting(view)
      const price = () => document.querySelector<HTMLInputElement>('#f-pricing-title')?.value
      if (view === 'phone') await click(document.querySelector('[aria-controls="edit-pricing"]'))
      const shown = () => (view === 'phone' ? price() : content())
      const samples = view === 'phone' ? today('Pricing', 'en').props.title : blocksOf(CURRENT)
      expect(shown()).toEqual(samples)
      await click(button('Save draft'))
      await until(() => server.save.mock.calls.length > 0, 'the save')
      await settle(100)
      expect(sent(0)).toEqual(blocksOf(CURRENT))
      await answer(false)
      expect(shown(), 'after the answer').toEqual(samples)
      await settle(AUTOSAVE_DEBOUNCE_MS + 500)
      expect(shown()).toEqual(samples)
      expect(asksBeforeLeaving()).toBe(false)
      expect(server.save).toHaveBeenCalledTimes(1)
    },
    20_000,
  )

  it('the merchant has the lock: typing before the answer is stored with the samples, as ever', async () => {
    const answer = await openWaiting('easy')
    await typeHeadline('easy')
    await answer(true)
    await until(() => server.save.mock.calls.length > 0, 'the save', AUTOSAVE_DEBOUNCE_MS + 2_000)
    expect(sent(0)).toEqual([TYPED_HERO, ...blocksOf(CURRENT).slice(1)])
  }, 20_000)
})

describe.each(FULL_AND_PHONE)('Publish right after opening, %s', (view) => {
  const GUARD = { language: 'English', defaultLanguage: 'Chinese', switchHref: null }
  it.each(['at once', 'after the question about the other language'])(
    'saves the samples, then publishes that version, %s',
    async (how) => {
      await openEditor({ page: STORED, ...VIEWS[view], props: how === 'at once' ? {} : { publishGuard: GUARD as never } })
      await click(button('Publish'))
      if (how !== 'at once') {
        await until(() => button('Show English on /') !== undefined, 'the question')
        expect(server.publish).not.toHaveBeenCalled()
        await click(button('Show English on /'))
      }
      await until(() => server.publish.mock.calls.length > 0, 'the publish')
      expect(server.save).toHaveBeenCalledTimes(1)
      expect(sent(0)).toEqual(blocksOf(CURRENT))
      expect(server.save.mock.invocationCallOrder[0]).toBeLessThan(server.publish.mock.invocationCallOrder[0] as number)
      expect((server.publish.mock.calls[0]?.[0] as { content: Block[] }).content).toEqual(blocksOf(CURRENT))
      expect(server.publish.mock.calls[0]?.[2]).toMatchObject({ expectedDraftVersion: 8 })
      await settle(AUTOSAVE_DEBOUNCE_MS + 500)
      expect(server.save).toHaveBeenCalledTimes(1)
      expect(server.publish).toHaveBeenCalledTimes(1)
    },
    20_000,
  )

  it.each([
    ['the server refused it', async () => ({ ok: false, issues: ['storage is full'] }), /storage is full/],
    ['the connection broke', async () => Promise.reject(new Error('no connection')), /no connection/],
    ['someone else stored the page', async () => ({ ok: false, conflict: true, currentVersion: 9 }), /conflict|someone else|version 9|v9/i],
  ] as const)(
    'publishes nothing when the samples could not be saved, and says why: %s',
    async (_why, save, words) => {
      server.save.mockImplementation(save)
      await openEditor({ page: STORED, ...VIEWS[view] })
      expect(document.body.textContent).not.toMatch(words)
      await click(button('Publish'))
      await until(() => server.save.mock.calls.length > 0, 'the save')
      await settle(300)
      expect(server.publish).not.toHaveBeenCalled()
      const said = [...document.querySelectorAll('[role="alert"], [role="status"], [data-sonner-toast], dialog[open]')].map((one) => one.textContent ?? '')
      expect(said.join('\n')).toMatch(words)
      // the samples are not lost with it
      expect(noted()).toBe(3)
      // the button works again
      expect((button('Publish') as HTMLButtonElement).disabled).toBe(false)
    },
    20_000,
  )

  it('a page without old sections is published as before: nothing is saved first, edited or not', async () => {
    for (const edited of [false, true]) {
      await openEditor({ page: NO_OLD, ...VIEWS[view] })
      if (edited) await typeHeadline(view)
      await click(button('Publish'))
      await until(() => server.publish.mock.calls.length > 0, 'the publish')
      expect(server.save).not.toHaveBeenCalled()
      expect(server.publish.mock.calls[0]?.[2]).toMatchObject({ expectedDraftVersion: 7 })
      expect((server.publish.mock.calls[0]?.[0] as { content: Block[] }).content).toEqual([edited ? TYPED_HERO : HERO, PLAIN])
      server.publish.mockClear()
      await closeEditor()
    }
  }, 20_000)
})

describe('the note', () => {
  it.each(ALL)(
    'goes once the samples are saved, and when they are published, %s',
    async (view) => {
      for (const press of ['Save draft', 'Publish']) {
        await openEditor({ page: STORED, ...VIEWS[view] })
        await until(() => noted() === 3, 'the note')
        await click(button(press))
        await until(() => server.save.mock.calls.length > 0, 'the save')
        await settle(300)
        expect(noted(), press).toBeNull()
        server.save.mockClear()
        await closeEditor()
      }
    },
    30_000,
  )

  it('goes when a change of the merchant stored the samples by itself', async () => {
    await openEditor({ page: STORED })
    await until(() => noted() === 3, 'the note')
    await typeHeadline('easy')
    await settle(200)
    expect(noted(), 'before it is stored').toBe(3)
    await until(() => server.save.mock.calls.length > 0, 'the save', AUTOSAVE_DEBOUNCE_MS + 2_000)
    await settle(200)
    expect(noted()).toBeNull()
  }, 20_000)

  it.each(ALL)('stays when the save was refused, %s', async (view) => {
    server.save.mockResolvedValue({ ok: false, issues: ['storage is full'] })
    await openEditor({ page: STORED, ...VIEWS[view] })
    await click(button('Save draft'))
    await until(() => server.save.mock.calls.length > 0, 'the save')
    await settle(300)
    expect(noted()).toBe(3)
  })

  it.each(DESKTOP)('counts the sections that are still there, %s', async (view) => {
    await openEditor({ page: STORED, ...VIEWS[view] })
    await until(() => noted() === 3, 'the note')
    await dispatch({ type: 'remove', index: 4, zone: ROOT_ZONE })
    await until(() => noted() === 2, 'two sections')
    // the area goes with the section inside it
    await dispatch({ type: 'remove', index: 3, zone: ROOT_ZONE })
    await until(() => noted() === 1, 'one section')
    // one that is no old section changes nothing
    await dispatch({ type: 'remove', index: 2, zone: ROOT_ZONE })
    await settle(100)
    expect(noted()).toBe(1)
    await dispatch({ type: 'remove', index: 1, zone: ROOT_ZONE })
    await settle(200)
    expect(noted()).toBeNull()
  })

  it('does not count sections that are hidden, one by one or with the area they are in', async () => {
    const hidden = (one: Block): Block => ({ ...one, props: { ...one.props, hidden: true } })
    const [hero, faq, mine, area, pricing] = blocksOf(STORED) as [Block, Block, Block, Block, Block]
    for (const [blocks, count] of [
      [[hero, hidden(faq), mine, area, pricing], 2],
      [[hero, faq, mine, hidden(area), pricing], 2],
      [[hero, hidden(faq), mine, hidden(area), hidden(pricing)], null],
    ] as const) {
      await openEditor({ page: pageOf(...blocks) })
      await settle(300)
      expect(noted()).toBe(count)
      await closeEditor()
    }
    // and one the merchant hides now
    await openEditor({ page: STORED })
    await until(() => noted() === 3, 'the note')
    await replace(4, hidden(content()[4] as Block))
    await until(() => noted() === 2, 'two sections')
  }, 20_000)

  it.each(ALL)('is read out: its words come into a status that is on the page already, %s', async (view) => {
    const into: Node[] = []
    const watch = new MutationObserver((all) => {
      for (const one of all) {
        const text = one.type === 'characterData' ? one.target.textContent : [...one.addedNodes].map((node) => node.textContent ?? '').join('')
        if (/\d+ example sections?\b/i.test(text ?? '')) into.push(one.target)
      }
    })
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    await openEditor({ page: STORED, ...VIEWS[view] })
    await until(() => noted() === 3, 'the note')
    await settle(50)
    watch.disconnect()
    const status = into.map((node) => (node instanceof Element ? node : node.parentElement)?.closest('[role="status"]')).filter(Boolean)
    expect(status.length, 'the words were put into a status that stood there empty').toBeGreaterThan(0)
    expect(status[0]?.textContent).toMatch(/3 example sections/i)
  })

  it.each(DESKTOP)(
    'goes with Undo, which is one step back to the stored page, %s',
    async (view) => {
      await openEditor({ page: STORED, ...VIEWS[view] })
      await until(() => noted() === 3, 'the note')
      await settle(HISTORY)
      expect(store().history.histories).toHaveLength(2)
      await act(async () => store().history.back())
      await settle(HISTORY)
      expect(content()).toEqual(blocksOf(STORED))
      expect(noted()).toBeNull()
      await settle(AUTOSAVE_DEBOUNCE_MS + 500)
      for (const n of server.save.mock.calls.keys()) expect(sent(n)).toEqual(blocksOf(STORED))
      await act(async () => store().history.forward())
      await settle(HISTORY)
      expect(content()).toEqual(blocksOf(CURRENT))
    },
    20_000,
  )
})

describe('leaving', () => {
  it.each(ALL)(
    'asks nothing and stores nothing while only samples wait, and asks after a change of the merchant, %s',
    async (view) => {
      await openEditor({ page: STORED, ...VIEWS[view] })
      await until(() => noted() === 3, 'the note')
      expect(asksBeforeLeaving()).toBe(false)
      await settle(AUTOSAVE_DEBOUNCE_MS + 500)
      expect(asksBeforeLeaving()).toBe(false)
      expect(server.save).not.toHaveBeenCalled()
      await typeHeadline(view)
      expect(asksBeforeLeaving()).toBe(true)
      await until(() => server.save.mock.calls.length > 0, 'the save', AUTOSAVE_DEBOUNCE_MS + 2_000)
      await settle(100)
      expect(asksBeforeLeaving()).toBe(false)
    },
    20_000,
  )

  it('the Close button goes at once while only samples wait, and asks after a change', async () => {
    const left = vi.fn()
    const close = () => click(document.querySelector('[data-editor-close]'))
    const question = () => document.querySelector('dialog[role="alertdialog"][open]')
    await openEditor({ page: STORED, props: { onLeaveEditor: left } })
    await close()
    await settle(100)
    expect(question()).toBeNull()
    expect(left).toHaveBeenCalledTimes(1)
    expect(server.save).not.toHaveBeenCalled()
    await closeEditor()
    left.mockClear()
    await openEditor({ page: STORED, props: { onLeaveEditor: left } })
    await typeHeadline('easy')
    await close()
    await settle(100)
    expect(question()).not.toBeNull()
    expect(left).not.toHaveBeenCalled()
  }, 20_000)

  it('asks after a change that was refused', async () => {
    server.save.mockResolvedValue({ ok: false, issues: ['storage is full'] })
    await openEditor({ page: STORED })
    await typeHeadline('easy')
    await until(() => server.save.mock.calls.length > 0, 'the save', AUTOSAVE_DEBOUNCE_MS + 2_000)
    await settle(100)
    expect(asksBeforeLeaving()).toBe(true)
  }, 20_000)
})
