// @vitest-environment happy-dom
// What a merchant sees in the preview when they use a part that only the published site can answer: chat, catalog filter,
// the two product searches, the basket and a file. A real shop on PGlite, the real compiler and server actions, the real
// PreviewFrame; the page in its frame runs its own scripts in a window that, like the sandboxed frame, reaches no server.
import { createRequire } from 'node:module'
import type { PageData } from '@platform/sitespec'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { previewAction } from '@/app/editor/actions'
import { PreviewFrame, previewCopy } from '@/app/editor/preview-frame'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { FILES_PAGE, openPreviewShop, type PreviewShop, SEARCH_PAGE } from './preview-shop-fixture'

const { Window: PageWindow } = createRequire(import.meta.resolve('vitest'))('happy-dom') as {
  Window: new (options: { url: string; settings: Record<string, unknown> }) => Window & typeof globalThis & { happyDOM: { abort(): Promise<void> } }
}

let tdb: TestDb
let shop: PreviewShop
let openedHtml: string
let host: HTMLDivElement
let root: Root

beforeAll(async () => {
  resetDefaultStorefrontPublishBundle()
  tdb = await createTestDb()
  const db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
  shop = await openPreviewShop(tdb, db, 'live-parts')
  env.session = shop.session
  const { page, pageId, version } = shop.opened
  const seen = await previewAction(page as PageData, 'en', {}, pageId, version)
  if (!seen.ok) throw new Error(seen.message)
  openedHtml = seen.html
}, 180_000)
afterAll(async () => {
  resetDefaultStorefrontPublishBundle()
  await tdb?.close()
})

// ---------------------------------------------------------------- the frame, as far as a test without a browser has one

type InnerPage = InstanceType<typeof PageWindow>
let inner: { of: string; window: InnerPage } | null = null
/** everything the pages in the frame asked a server for */
let requests: string[]
/** forms that nobody answered: a browser would now load their address in the frame */
let unanswered: string[]

const frame = () => host.querySelector('iframe') as HTMLIFrameElement
/** what the page has said to the console and the console has not heard yet: a message arrives after the page's own work */
let mail: (() => void)[]
const settle = (ms = 30) =>
  act(async () => {
    await new Promise((done) => setTimeout(done, ms))
    for (const deliver of mail.splice(0)) deliver()
    await new Promise((done) => setTimeout(done, ms))
  })

/** The page in the frame, loaded once for every document that the frame shows */
async function page(): Promise<InnerPage> {
  const html = frame().getAttribute('srcdoc') ?? ''
  if (inner?.of === html) return inner.window
  await inner?.window.happyDOM.abort()
  const window = new PageWindow({
    url: 'about:srcdoc',
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      disableJavaScriptFileLoading: true,
      handleDisabledFileLoadingAsSuccess: true,
      navigation: { disableMainFrameNavigation: true, disableChildFrameNavigation: true, disableChildPageNavigation: true, disableFallbackToSetURL: true },
    },
  })
  inner = { of: html, window }
  const source = frame().contentWindow
  const refuse = (what: string) => {
    requests.push(what)
    return Promise.reject(new TypeError('Failed to fetch'))
  }
  const own = (name: string, value: unknown) => Object.defineProperty(window, name, { configurable: true, value })
  own('fetch', (input: unknown) => refuse(String(input)))
  own('XMLHttpRequest', function refused() {
    return { open: (_method: string, url: string) => void refuse(url).catch(() => {}), send() {}, setRequestHeader() {}, addEventListener() {} }
  })
  own('parent', {
    postMessage: (data: unknown) => {
      const event = new MessageEvent('message', { data })
      Object.defineProperty(event, 'source', { value: source })
      mail.push(() => void globalThis.window.dispatchEvent(event))
    },
  })
  window.document.write(html)
  window.document.close()
  window.addEventListener('submit', (event) => {
    if (!event.defaultPrevented) unanswered.push((event.target as HTMLFormElement).outerHTML.slice(0, 120))
    event.preventDefault()
  })
  await settle()
  return window
}

/** The pieces of text that are on the page now: nothing hidden, closed or for machines */
function pieces(window: InnerPage): string[] {
  const out: string[] = []
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      const words = node.textContent?.replace(/\s+/g, ' ').trim()
      if (words) out.push(words)
      return
    }
    if (node.nodeType !== 1) return
    const el = node as HTMLElement
    if (['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'].includes(el.tagName) || el.hasAttribute('hidden') || el.style.display === 'none') return
    if (el.tagName === 'DIALOG' && !el.hasAttribute('open')) return
    for (const child of el.childNodes) walk(child as unknown as Node)
  }
  walk(window.document.body)
  return out
}
const note = () => host.querySelector('[data-preview-note]')?.textContent ?? ''

/** Does it, waits, and gives back what is said that was not said before, in the page or above it */
async function saidAfter(what: (window: InnerPage) => void): Promise<string> {
  const window = await page()
  const before = pieces(window)
  const noteBefore = note()
  await act(async () => what(window))
  await settle(60)
  for (let wait = 0; wait < 400 && host.querySelector('[data-preview-note="opening"]'); wait++) await settle(25)
  await settle()
  const now = await page()
  const left = [...before]
  const fresh = pieces(now).filter((words) => {
    const at = left.indexOf(words)
    if (at >= 0) left.splice(at, 1)
    return at < 0
  })
  return [...fresh, note() === noteBefore ? '' : note()].filter(Boolean).join('\n')
}

const find = <T extends Element = HTMLElement>(window: InnerPage, selector: string): T => {
  const found = window.document.querySelector(selector)
  if (!found) throw new Error(`the page has no ${selector}`)
  return found as unknown as T
}
const type = (window: InnerPage, input: HTMLInputElement, value: string) => {
  input.value = value
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
}
/** Presses the button that sends the form, as a person does */
const send = (form: HTMLFormElement) => (form.querySelector('button[type="submit"], button:not([type])') as HTMLButtonElement).click()
async function follow(address: string): Promise<void> {
  // through a link of the page, so that the way there is the one the merchant takes
  await saidAfter((window) => {
    const link = window.document.createElement('a')
    link.setAttribute('href', address)
    window.document.body.append(link)
    link.click()
  })
  expect(note(), address).toBe('')
}

/** The words that belong to an inquiry and to nothing else */
const INQUIRY = /inquir|form check|your form works|test submissions/i
const ON_THE_LIVE_SITE = /\b(live|publish(ed|ing)?)\b/i

async function show(html = openedHtml, zh = false) {
  const { pageId, version } = shop.opened
  await act(async () =>
    root.render(
      h(PreviewFrame, {
        zh,
        title: 'Preview',
        html,
        source: { pageId, version, locale: 'en', overrides: {} },
        stale: false,
        refreshing: false,
        onRefresh: () => {},
        onClose: () => {},
      }),
    ),
  )
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  requests = []
  unanswered = []
  mail = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await show()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  await inner?.window.happyDOM.abort()
  inner = null
  vi.unstubAllGlobals()
})

describe('chat', () => {
  const open = async () => find(await page(), '#buyer-chat-dialog').setAttribute('open', '')
  const write = (window: InnerPage) => {
    const form = find<HTMLFormElement>(window, '[data-chat-form]')
    type(window, find<HTMLInputElement>(window, '[data-chat-input]'), 'Do you ship to Oslo?')
    send(form)
  }
  const expectChatNote = async (said: string) => {
    expect(said).toMatch(/\bchat\b/i)
    expect(said).toMatch(ON_THE_LIVE_SITE)
    // and that the question went nowhere
    expect(said).toMatch(/(not|n't|nothing|no)\b[^.]*\b(sent|send|sends|deliver\w*|reach\w*|answer\w*|repl\w*)/i)
    expect(said).not.toMatch(INQUIRY)
    const window = await page()
    const chat = find(window, '#buyer-chat-dialog').textContent ?? ''
    const widget = find(window, '[data-buyer-chat-widget]')
    expect(chat).not.toContain('Network error')
    expect(find(window, '[data-chat-status]').textContent).not.toBe(widget.getAttribute('data-msg-sending'))
    expect(find<HTMLButtonElement>(window, '[data-chat-send]').disabled).toBe(false)
    expect(requests).toEqual([])
    expect(unanswered).toEqual([])
  }

  it('on the opened page: says that chat works on the live site and that nothing was sent, and asks no server', async () => {
    // what the chat looks like and does comes with the page: the frame cannot load it
    expect(openedHtml.match(/<(?:link|script)[^>]+(?:href|src)="\/assets\/[^>]*>/g) ?? []).toEqual([])
    await open()
    await expectChatNote(await saidAfter(write))
  })

  it('on a page behind a link: the same', async () => {
    await follow('/parts')
    await open()
    await expectChatNote(await saidAfter(write))
  })

  it('says it again for a second question', async () => {
    await follow('/parts')
    await open()
    await saidAfter(write)
    await saidAfter(write)
    const all = `${pieces(await page()).join('\n')}\n${note()}`
    expect(all.split('\n').filter((line) => /\bchat\b/i.test(line) && ON_THE_LIVE_SITE.test(line))).not.toEqual([])
    expect(all).not.toContain('Network error')
    expect(requests).toEqual([])
  })
})

describe('forms that only look something up', () => {
  const card = (window: InnerPage, name: string) => {
    const found = [...window.document.querySelectorAll('.catalog-card')].find((el) => el.querySelector('h3')?.textContent === name)
    return found !== undefined && (found as unknown as HTMLElement).style.display !== 'none' && !found.hasAttribute('hidden')
  }

  it('the catalog filter filters, or says that it does on the live site; it is not an inquiry', async () => {
    const said = await saidAfter((window) => {
      find<HTMLInputElement>(window, 'form[data-catalog-filter] input[value="Brass"]').checked = true
      send(find<HTMLFormElement>(window, 'form[data-catalog-filter]'))
    })
    expect(`${said}\n${note()}`).not.toMatch(INQUIRY)
    const window = await page()
    const filtered = card(window, 'Lamp one') && !card(window, 'Lamp two')
    const explained = /filter/i.test(said) && ON_THE_LIVE_SITE.test(said)
    expect({ filtered, explained, said }).toMatchObject(filtered ? { filtered: true } : { explained: true })
    expect(requests).toEqual([])
    expect(unanswered).toEqual([])
  })

  const foundLamp = (window: InnerPage) =>
    [...window.document.querySelectorAll('[data-search-results] a')].some((a) => /\/products\/alpha-lamp$/.test(a.getAttribute('href') ?? ''))
  const expectSearch = async (said: string) => {
    const window = await page()
    const all = `${pieces(window).join('\n')}\n${note()}`
    // the shop sells this lamp: "nothing found" would be untrue
    expect(all).not.toContain('No matching results found')
    expect(said).not.toMatch(INQUIRY)
    const found = foundLamp(window)
    const explained = /search/i.test(said) && ON_THE_LIVE_SITE.test(said)
    expect({ found, explained, said }).toMatchObject(found ? { found: true } : { explained: true })
    expect(requests).toEqual([])
    expect(unanswered).toEqual([])
  }

  it('the search page finds a product of the shop, or says that search works on the live site', async () => {
    await follow(SEARCH_PAGE)
    await expectSearch(
      await saidAfter((window) => {
        const form = find<HTMLFormElement>(window, 'form[data-search-form]')
        type(window, find<HTMLInputElement>(window, 'form[data-search-form] input[name="q"]'), 'alpha')
        send(form)
      }),
    )
  })

  it('the search page does not deny the product while it is typed either', async () => {
    await follow(SEARCH_PAGE)
    await expectSearch(await saidAfter((window) => type(window, find<HTMLInputElement>(window, 'form[data-search-form] input[name="q"]'), 'alpha')))
  })

  it('the search field in a header leads to the results, or says that search works on the live site', async () => {
    await expectSearch(
      await saidAfter((window) => {
        const form = find<HTMLFormElement>(window, '.header-with-search form')
        type(window, find<HTMLInputElement>(window, '.header-with-search input[name="q"]'), 'alpha')
        send(form)
      }),
    )
  })

  it('the inquiry form still says what happens to an inquiry', async () => {
    const said = await saidAfter((window) => {
      const form = find<HTMLFormElement>(window, 'form[data-inquiry-form]')
      for (const field of form.querySelectorAll<HTMLInputElement>('input, textarea')) {
        if (field.type === 'checkbox') field.checked = true
        else if (field.type === 'email') field.value = 'buyer@example.test'
        else if (field.type !== 'hidden') field.value = 'Oslo'
      }
      send(form)
    })
    expect(said).toMatch(/inquir/i)
    expect(note()).toBe(previewCopy(false).form)
    expect(requests).toEqual([])
    expect(unanswered).toEqual([])
  })
})

describe('basket', () => {
  const lines = (window: InnerPage) => [...window.document.querySelectorAll('[data-basket-item]')].map((el) => el.getAttribute('data-basket-item'))
  const add = (sku: string) => saidAfter((window) => find<HTMLAnchorElement>(window, `a[href="/inquiry-basket?add=${sku}"]`).click())

  it('"add" opens the basket with that product in it, and with no other', async () => {
    await follow('/products')
    await add('BT-200')
    expect(note()).toBe('')
    const window = await page()
    expect(lines(window)).toEqual(['BT-200'])
    expect(find(window, '[data-basket-submit-btn]').textContent).toMatch(/\(1\)$/)
    expect(find(window, '[data-basket-item="BT-200"]').textContent).toContain('BT-200')
  })

  it('the basket opened by itself has nothing in it, and a product the shop does not offer is not added', async () => {
    await follow('/inquiry-basket')
    expect(lines(await page())).toEqual([])
    await follow('/inquiry-basket?add=OTHER-900')
    expect(lines(await page())).toEqual([])
    await follow(`/inquiry-basket?add=${encodeURIComponent('"><img src=x onerror=alert(1)>')}`)
    const window = await page()
    expect(lines(window)).toEqual([])
    expect(window.document.querySelector('img[src="x"]')).toBeNull()
  })
})

describe('a file to download', () => {
  it('says that the file opens on the live site, not that the page is missing', async () => {
    await follow(FILES_PAGE)
    const link = find<HTMLAnchorElement>(await page(), 'a[data-track-download]').getAttribute('href') ?? ''
    expect(link).toMatch(/\/lamp-spec\.pdf$/)
    const shown = frame().getAttribute('srcdoc')
    const said = await saidAfter((window) => find<HTMLAnchorElement>(window, 'a[data-track-download]').click())
    expect(said).toMatch(/\bfiles?\b/i)
    expect(said).toMatch(ON_THE_LIVE_SITE)
    expect(said).not.toBe(previewCopy(false).noPage)
    // the page with the link stays where it is
    expect(frame().getAttribute('srcdoc')).toBe(shown)
  })

  it('an address without a page still says so', async () => {
    const said = await saidAfter((window) => {
      const link = window.document.createElement('a')
      link.setAttribute('href', '/no-such-page')
      window.document.body.append(link)
      link.click()
    })
    expect(said).toContain(previewCopy(false).noPage)
  })
})

describe('in Chinese', () => {
  it.each([
    ['chat', '[data-chat-form]', /客服|聊天|对话|咨询/],
    ['filter', 'form[data-catalog-filter]', /筛选/],
    ['search', '.header-with-search form', /搜索/],
  ])('the line above the page about %s, when there is one, is Chinese and about that', async (_part, selector, topic) => {
    await act(async () => root.unmount())
    root = createRoot(host)
    await show(openedHtml, true)
    await saidAfter((window) => {
      const field = window.document.querySelector(`${selector} input:not([type="checkbox"])`)
      if (field) type(window, field as unknown as HTMLInputElement, 'alpha')
      send(find<HTMLFormElement>(window, selector))
    })
    if (note() === '') return
    expect(note()).toMatch(topic)
    expect(note()).toMatch(/发布/)
    expect(note()).not.toMatch(/询盘|表单/)
  })
})

it('the frame may run scripts and send forms, and nothing else: not the console it stands in', async () => {
  for (const address of [null, SEARCH_PAGE]) {
    if (address) await follow(address)
    expect([...frame().sandbox].sort()).toEqual(['allow-forms', 'allow-scripts'])
    expect(frame().hasAttribute('src')).toBe(false)
  }
})
