// @vitest-environment happy-dom
// "Save draft" takes a while, and the merchant goes on: what is typed meanwhile is stored as every edit is, and the editor never
// takes a save of its own for somebody else's. Preview shows the newest words or says that they are not saved. The real editor;
// the server here is a small one that keeps versions and refuses an old base, as the real one does.
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'

const { actions, lifecycle, linked } = vi.hoisted(() => ({
  actions: {
    previewAction: vi.fn(),
    saveDraftAction: vi.fn(),
    publishAction: vi.fn(),
    loadThemeAction: vi.fn(),
    themeEditAction: vi.fn(),
    saveThemeAction: vi.fn(),
  },
  lifecycle: {
    acquireLockAction: vi.fn(),
    releaseLockAction: vi.fn(),
    renewLockAction: vi.fn(),
    lockStatusAction: vi.fn(),
    listPagesAction: vi.fn(),
    versionHistoryAction: vi.fn(),
  },
  linked: { previewLinkAction: vi.fn(), draftStateAction: vi.fn() },
}))
vi.mock('@/app/editor/actions', () => actions)
vi.mock('@/app/editor/preview-actions', () => linked)
vi.mock('@/app/editor/lifecycle-actions', () => lifecycle)
vi.mock('@/app/editor/lifecycle-panel', () => ({ LifecyclePanel: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

const siteId = 'c3080000-0000-4000-8000-000000000099'
const pageId = 'c3080000-0000-4000-8000-000000000001'

const page = (title: string): PageData => ({
  root: { props: { title: 'Connected page' } },
  content: [
    {
      type: 'InquiryForm',
      props: {
        id: 'inquiry',
        title,
        extraFields: ['phone'],
        submitLabel: 'Request a quote',
        consentText: 'Reply to this request.',
        successMessage: 'Thank you.',
      },
    },
  ],
})

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width: 390, height: 844 })
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  lifecycle.acquireLockAction.mockResolvedValue({ ok: true, acquired: true, holderUserId: 'me', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' })
  lifecycle.releaseLockAction.mockResolvedValue({ ok: true, released: true })
  lifecycle.renewLockAction.mockResolvedValue({ ok: true, renewed: true })
  lifecycle.listPagesAction.mockResolvedValue({ ok: true, pages: [] })
  lifecycle.versionHistoryAction.mockResolvedValue({ ok: true, versions: [], currentDraftVersion: 5, nextBefore: null })
  startServer()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

type Answer = { ok: true; draftVersion: number } | { ok: false; conflict: true; currentVersion: number } | { ok: false; issues: string[] }
/** What the server has stored, version by version, and how it answers */
let server: {
  versions: Map<number, { title: string; kept: boolean; by: 'me' | 'someone else' }>
  newest: number
  /** how long an answer takes; 'held' until the test lets it go */
  takes: number | 'held'
  held: (() => void)[]
  /** what the next saves are answered instead, before anything is stored */
  instead: (Answer | Error)[]
  refused: number
}
const titleOf = (data: unknown) => (data as { content: { props: { title: string } }[] }).content[0]?.props.title as string
function startServer() {
  server = { versions: new Map([[5, { title: 'Original', kept: true, by: 'me' }]]), newest: 5, takes: 300, held: [], instead: [], refused: 0 }
  const answer = <T>(make: () => T) =>
    new Promise<T>((done, fail) => {
      const go = () => {
        try {
          done(make())
        } catch (e) {
          fail(e)
        }
      }
      if (server.takes === 'held') server.held.push(go)
      else setTimeout(go, server.takes)
    })
  actions.saveDraftAction.mockImplementation((_page: string, _locale: string, base: number, data: unknown, forPreview?: boolean) => {
    // as it was sent
    const title = titleOf(structuredClone(data))
    return answer((): Answer => {
      const other = server.instead.shift()
      if (other instanceof Error) throw other
      if (other) return other
      if (base !== server.newest) {
        server.refused++
        return { ok: false, conflict: true, currentVersion: server.newest }
      }
      server.versions.set(++server.newest, { title, kept: !forPreview, by: 'me' })
      return { ok: true, draftVersion: server.newest }
    })
  })
  linked.draftStateAction.mockImplementation((_page: string, version: number) =>
    answer(() => (version !== server.newest ? 'other' : server.versions.get(version)?.kept ? 'kept' : 'preview')),
  )
  actions.previewAction.mockImplementation(async (...asked: unknown[]) => {
    const version = asked[4] as number
    const html = `<html><head></head><body>Shows: ${server.versions.get(version)?.title}.</body></html>`
    return { ok: true, html, version, ...(version < server.newest ? { older: true } : {}) }
  })
}
const someoneElseSaves = () => {
  server.versions.set(++server.newest, { title: 'Words of someone else', kept: true, by: 'someone else' })
}
const stored = () => server.versions.get(server.newest)?.title

async function openEditor(locale: EnabledAdminLocale) {
  const messages = MESSAGES[locale]
  const children = h(EditorClient, {
    locale,
    initialPage: page('Original'),
    requiredBlockIds: ['inquiry'],
    persisted: { siteId, pageId, draftVersion: 5 },
    currentRoute: '/',
  })
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC', children })))
  return createTranslator({ locale, messages, namespace: 'editor' })
}
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const button = (label: string): HTMLButtonElement => {
  const found = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  if (!found) throw new Error(`no button: ${label}`)
  return found
}
const press = async (label: string) => {
  expect(button(label).disabled, label).toBe(false)
  await act(async () => button(label).click())
  await wait(0)
}
const title = () => host.querySelector('#f-inquiry-title') as HTMLInputElement
const type = (value: string) =>
  act(async () => {
    const proto = title() instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(title(), value)
    title().dispatchEvent(new Event('input', { bubbles: true }))
  })
/** Presses it and does not wait for the answer */
const begin = (label: string) => act(async () => button(label).click())
/** Types and lets the held answer arrive in the same moment: the editor has not been drawn again in between */
const typeAsTheAnswerArrives = (value: string) =>
  act(async () => {
    const proto = title() instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(title(), value)
    title().dispatchEvent(new Event('input', { bubbles: true }))
    server.takes = 300
    expect(server.held).toHaveLength(1)
    server.held.shift()?.()
    for (let n = 0; n < 20; n++) await Promise.resolve()
  })
const dialog = () => host.querySelector('dialog') as HTMLDialogElement

const conflictShown = () => host.querySelector('[data-edit-conflict], [data-autosave-status="conflict"]') !== null

/** Preview: these words, and called the draft; or, when that is allowed, that the last changes are not saved */
async function expectPreview(t: Awaited<ReturnType<typeof openEditor>>, words: string, orNotSaved = false) {
  await press(t('preview'))
  await wait(2000)
  const said = dialog().textContent ?? ''
  if (orNotSaved && /changes could not be saved/i.test(said)) {
    expect(dialog().querySelector('iframe')).toBeNull()
    return
  }
  expect(said).not.toMatch(/could not be saved/i)
  expect(dialog().querySelector('iframe')?.getAttribute('srcdoc')).toContain(`Shows: ${words}.`)
  expect(said).toContain(`your saved draft, version ${server.newest}`)
}
/** The Close button of the dialog: the editor behind it has one of its own */
const closePreview = () => act(async () => dialog().querySelector('button')?.click())
const open = async () => {
  const t = await openEditor('en')
  await press(t('editText'))
  return t
}

describe('typed while Save draft waits', () => {
  const branches = [
    ['the page was stored already', async () => {}],
    [
      'the page is stored now',
      async () => {
        await type('First words')
      },
    ],
  ] as const

  describe.each(branches)('%s', (_name, prepare) => {
    it('is stored by itself soon after', async () => {
      const t = await open()
      await prepare()
      await begin(t('saveDraft'))
      await wait(100)
      await type('Second words')
      await wait(10_000)
      expect(stored()).toBe('Second words')
      expect(server.refused).toBe(0)
      expect(conflictShown()).toBe(false)
      await expectPreview(t, 'Second words')
    })

    it('is in a preview that is asked for as soon as the answer is there', async () => {
      const t = await open()
      await prepare()
      await begin(t('saveDraft'))
      await wait(100)
      await type('Second words')
      await wait(200)
      await expectPreview(t, 'Second words', true)
      await wait(10_000)
      expect(stored()).toBe('Second words')
    })

    it('is stored too when it is typed in the moment the answer arrives', async () => {
      const t = await open()
      await prepare()
      server.takes = 'held'
      await begin(t('saveDraft'))
      await typeAsTheAnswerArrives('Second words')
      await wait(10_000)
      expect(stored()).toBe('Second words')
      expect(conflictShown()).toBe(false)
      await expectPreview(t, 'Second words')
    })

    it('typed in the moment the answer arrives, it is in a preview asked for at once', async () => {
      const t = await open()
      await prepare()
      server.takes = 'held'
      await begin(t('saveDraft'))
      await typeAsTheAnswerArrives('Second words')
      await expectPreview(t, 'Second words', true)
      await wait(10_000)
      expect(stored()).toBe('Second words')
    })

    it('is stored once, and no conflict, when the answer takes longer than the editor waits to save by itself', async () => {
      const t = await open()
      await prepare()
      server.takes = 5000
      await begin(t('saveDraft'))
      await wait(100)
      await type('Second words')
      await wait(30_000)
      expect([...server.versions.values()].filter(({ title: words }) => words === 'Second words')).toHaveLength(1)
      expect(stored()).toBe('Second words')
      expect(server.refused).toBe(0)
      expect(conflictShown()).toBe(false)
      server.takes = 300
      await expectPreview(t, 'Second words')
    })
  })

  it('and taken back again: what is stored is what is on the page, so nothing more is stored', async () => {
    const t = await open()
    await type('First words')
    await begin(t('saveDraft'))
    await wait(100)
    await type('Second words')
    await type('First words')
    await wait(10_000)
    expect(stored()).toBe('First words')
    expect(server.newest).toBe(6)
    await expectPreview(t, 'First words')
    expect(server.newest).toBe(6)
  })

  it('and the save fails: the newest words are stored with the next chance', async () => {
    const t = await open()
    await type('First words')
    server.instead = [{ ok: false, issues: ['down'] }]
    await begin(t('saveDraft'))
    await wait(100)
    await type('Second words')
    await wait(200)
    await expectPreview(t, 'Second words', true)
    await wait(10_000)
    expect(stored()).toBe('Second words')
  })
})

describe('Save draft while the editor is saving by itself', () => {
  /** Typed, and two seconds later on its way to the server */
  async function autosaving(t: Awaited<ReturnType<typeof openEditor>>) {
    server.takes = 3000
    await type('First words')
    await wait(2100)
    expect(actions.saveDraftAction).toHaveBeenCalledTimes(1)
    await begin(t('saveDraft'))
  }

  it('waits for that save: no conflict with oneself', async () => {
    const t = await open()
    await autosaving(t)
    await wait(20_000)
    expect(server.refused).toBe(0)
    expect(conflictShown()).toBe(false)
    expect(host.textContent).not.toContain('Someone just saved a newer version')
    expect(stored()).toBe('First words')
    expect(button(t('saveDraft')).disabled).toBe(false)
    server.takes = 300
    await expectPreview(t, 'First words')
    // the next edit goes its usual way
    await closePreview()
    await type('Third words')
    await wait(10_000)
    expect(stored()).toBe('Third words')
    expect(conflictShown()).toBe(false)
  })

  it('with words typed since then: they are stored too', async () => {
    const t = await open()
    server.takes = 3000
    await type('First words')
    await wait(2100)
    await type('Second words')
    await begin(t('saveDraft'))
    await wait(20_000)
    expect(server.refused).toBe(0)
    expect(conflictShown()).toBe(false)
    expect(stored()).toBe('Second words')
    server.takes = 300
    await expectPreview(t, 'Second words')
  })

  it.each([
    ['an answer that says so', { ok: false as const, issues: ['down'] }],
    ['no answer', new Error('Failed to fetch')],
  ])('that save fails with %s: Save draft stores the page', async (_name, failure) => {
    const t = await open()
    server.instead = [failure]
    await autosaving(t)
    await wait(20_000)
    expect(stored()).toBe('First words')
    expect(server.newest).toBe(6)
    expect(conflictShown()).toBe(false)
    server.takes = 300
    await expectPreview(t, 'First words')
  })

  async function expectBlocked(t: Awaited<ReturnType<typeof openEditor>>) {
    expect(stored()).toBe('Words of someone else')
    expect(host.querySelector('[data-edit-conflict]')).not.toBeNull()
    server.takes = 300
    await press(t('preview'))
    await wait(2000)
    expect(dialog().textContent).toMatch(/changes could not be saved/i)
    expect(dialog().querySelector('iframe')).toBeNull()
    await closePreview()
    // neither pressing it again nor typing on writes over the other person's page
    await press(t('saveDraft'))
    await wait(5000)
    await type('Typed on')
    await wait(10_000)
    expect(stored()).toBe('Words of someone else')
    expect(host.querySelector('[data-edit-conflict]')).not.toBeNull()
  }

  it('someone else had saved before it: the conflict is shown and their page stays', async () => {
    const t = await open()
    await autosaving(t)
    someoneElseSaves()
    await wait(20_000)
    await expectBlocked(t)
  })

  it('someone else saves right after it: the same', async () => {
    const t = await open()
    await autosaving(t)
    await wait(2950)
    expect(stored()).toBe('First words')
    someoneElseSaves()
    await wait(20_000)
    await expectBlocked(t)
  })
})

describe('a conflict that Save draft was told', () => {
  /** The server refuses once, and takes the next save on the same version */
  async function refusedOnce(t: Awaited<ReturnType<typeof openEditor>>) {
    server.instead = [{ ok: false, conflict: true, currentVersion: 6 }]
    await type('First words')
    await begin(t('saveDraft'))
    await wait(1000)
    expect(host.querySelector('[data-edit-conflict]')).not.toBeNull()
  }

  it('is over when the editor could save by itself', async () => {
    const t = await open()
    await refusedOnce(t)
    await type('Second words')
    await wait(10_000)
    // whether the editor goes on saving after a refusal is not said here; when it does, and it worked, there is no conflict
    if (server.newest === 5) return expect(conflictShown()).toBe(true)
    expect(stored()).toBe('Second words')
    expect(conflictShown()).toBe(false)
    await expectPreview(t, 'Second words')
  })

  it('is over when Save draft stored the page', async () => {
    const t = await open()
    await refusedOnce(t)
    await begin(t('saveDraft'))
    await wait(1000)
    expect(stored()).toBe('First words')
    expect(conflictShown()).toBe(false)
    await expectPreview(t, 'First words')
  })

  it('is over when Save draft finds the page stored already', async () => {
    const t = await open()
    // the draft could not be told once, so the unchanged page was sent, and refused
    linked.draftStateAction.mockResolvedValueOnce('other')
    server.instead = [{ ok: false, conflict: true, currentVersion: 6 }]
    await begin(t('saveDraft'))
    await wait(1000)
    expect(host.querySelector('[data-edit-conflict]')).not.toBeNull()
    await begin(t('saveDraft'))
    await wait(1000)
    expect(server.newest).toBe(5)
    expect(conflictShown()).toBe(false)
    await expectPreview(t, 'Original')
  })
})
