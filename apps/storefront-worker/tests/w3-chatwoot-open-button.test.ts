// A section that opens the chat, on a page of a shop whose chat goes through Chatwoot. The page was published with the
// built-in window, which is hidden there: its button must open Chatwoot, never a window nobody can see, which would leave
// the whole page dead. The page is the compiler's, and the two scripts are the ones a browser gets.
//
// happy-dom knows neither invoker buttons (command="show-modal" commandfor="...") nor key presses on a button. Both are
// played here as the HTML standard has them: a key makes a click; a click that nobody prevented sends the cancelable event
// "command" to the window, and if nobody prevents that either, the window opens as a modal. Older browsers do without.
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addChatwootWidget, CHATWOOT_BOOTSTRAP_PATH, CHATWOOT_BOOTSTRAP_SCRIPT } from '../src/chatwoot-widget.ts'
import { files, published } from './w3-chat-pages.ts'

const CHATWOOT = 'https://inbox.neutral-host.test'
const TOKEN = 'open-button-test-token'

// This app is checked without the types of a browser: what is used of one here
interface Part {
  readonly id: string
  readonly parentElement: Part | null
  readonly open?: boolean
  readonly src?: string
  disabled?: boolean
  innerHTML: string
  close(): void
  closest(part: string): Part | null
  append(part: Part): void
  getAttribute(name: string): string | null
  setAttribute(name: string, value: string): void
  hasAttribute(name: string): boolean
  dispatchEvent(event: object): boolean
}
interface Page {
  readonly document: {
    readonly body: Part
    write(html: string): void
    createElement(name: string): Part
    getElementById(id: string): Part | null
    querySelector(parts: string): Part | null
    querySelectorAll(parts: string): Iterable<Part>
  }
  $chatwoot?: { hasLoaded: boolean; toggle: (to?: string) => void }
  chatwootSDK?: { run: (options: object) => void }
  getComputedStyle(part: Part): { readonly display: string }
  addEventListener(name: string, listener: (event: { message?: string }) => void): void
  dispatchEvent(event: object): boolean
  happyDOM: { abort(): Promise<void> }
}
const { Window: PageWindow } = createRequire(import.meta.resolve('vitest'))('happy-dom') as {
  Window: new (options: { url: string; settings: Record<string, unknown> }) => Page
}

type Browser = 'a browser with invoker buttons' | 'an older browser'
type Order = 'the built-in script first' | 'the Chatwoot script first'
const BUILT_IN = Object.entries(files).find(([name]) => /buyer-chat-widget\..*\.js$/.test(name))?.[1].content as string

const open: Page[] = []
/** happy-dom shares the classes of elements between its windows: what one test adds to them is taken back */
const undo: (() => void)[] = []
afterEach(async () => {
  for (const back of undo.splice(0).reverse()) back()
  for (const page of open.splice(0)) await page.happyDOM.abort()
})

function openPage(browser: Browser, order: Order, chatwoot = true) {
  const page = published('talk/index.html')
  const html = chatwoot ? addChatwootWidget(page, CHATWOOT, TOKEN) : page
  const window = new PageWindow({ url: 'https://shop.neutral-host.test/talk', settings: { disableCSSFileLoading: true } })
  open.push(window)
  const { document } = window
  document.write(html.replace(/<link rel="stylesheet" href="\/([^"]+)">/g, (_tag, file: string) => `<style>${published(file)}</style>`))

  const errors: unknown[] = []
  window.addEventListener('error', (event) => void errors.push(event.message ?? 'an error'))
  window.addEventListener('unhandledrejection', () => void errors.push('a rejection'))
  const guarded = (work: () => void) => {
    try {
      work()
    } catch (error) {
      errors.push(error)
    }
  }

  const classes = window as unknown as Record<string, { prototype: Record<string, unknown> }>
  const invokers = browser === 'a browser with invoker buttons'
  const buttonClass = classes.HTMLButtonElement?.prototype as Record<string, unknown>
  if (invokers) {
    Object.defineProperty(buttonClass, 'commandForElement', { configurable: true, value: null })
    undo.push(() => void delete buttonClass.commandForElement)
  }
  expect('commandForElement' in buttonClass).toBe(invokers)
  // whoever opens a window as a modal is noted: an unseen one leaves the page dead even if it is closed again
  const modals: string[] = []
  const dialogs = classes.HTMLDialogElement?.prototype as { showModal: () => void }
  const showModal = dialogs.showModal
  undo.push(() => {
    dialogs.showModal = showModal
  })
  dialogs.showModal = function (this: Part) {
    modals.push(this.id)
    showModal.call(this)
  }

  // happy-dom loads no script and says at once that it failed. Here sdk.js arrives or fails when the test says so
  const scriptClass = classes.HTMLScriptElement?.prototype as { dispatchEvent?: (event: object) => boolean }
  const dispatch = scriptClass.dispatchEvent as (event: object) => boolean
  const inherited = !Object.hasOwn(scriptClass, 'dispatchEvent')
  let told = false
  scriptClass.dispatchEvent = function (this: Part, sent: object) {
    return !told && ['load', 'error'].includes((sent as { type: string }).type) ? true : dispatch.call(this, sent)
  }
  undo.push(() => {
    if (inherited) delete scriptClass.dispatchEvent
    else scriptClass.dispatchEvent = dispatch
  })
  const tell = (type: 'load' | 'error') =>
    guarded(() => {
      told = true
      sdk()[0]?.dispatchEvent(event(type))
      told = false
    })

  /** Runs a script as the page would: its names are those of this window */
  const names = Object.getOwnPropertyNames(window).filter(
    (name) => /^[A-Za-z$_][\w$]*$/.test(name) && !['window', 'document', 'eval', 'undefined', 'NaN', 'Infinity'].includes(name),
  )
  const own = window as unknown as Record<string, unknown>
  const run = (script: string, element: Part | null) =>
    guarded(() => {
      Object.defineProperty(document, 'currentScript', { configurable: true, value: element })
      const given = names.map((name) =>
        typeof own[name] === 'function' && /^[a-z]/.test(name) ? (own[name] as (...args: unknown[]) => unknown).bind(window) : own[name],
      )
      new Function('window', 'document', ...names, script)(window, document, ...given)
      Object.defineProperty(document, 'currentScript', { configurable: true, value: null })
    })
  const builtIn = () => run(BUILT_IN, document.querySelector('script[src*="buyer-chat-widget"]'))
  const bootstrap = () => run(CHATWOOT_BOOTSTRAP_SCRIPT, document.querySelector(`script[src="${CHATWOOT_BOOTSTRAP_PATH}"]`))
  const scripts = chatwoot ? [builtIn, bootstrap] : [builtIn]
  if (order === 'the Chatwoot script first') scripts.reverse()
  for (const script of scripts) script()

  const event = (type: string, cancelable = false, more: object = {}) =>
    Object.assign(
      new (window as unknown as { Event: new (type: string, init: object) => object }).Event(type, { bubbles: type !== 'error', cancelable, composed: true }),
      more,
    )
  const click = (target: Part) =>
    guarded(() => {
      const button = target.closest('button') as Part
      if (button.disabled) return
      const Mouse = (window as unknown as { MouseEvent: new (type: string, init: object) => object }).MouseEvent
      if (!target.dispatchEvent(new Mouse('click', { bubbles: true, cancelable: true, composed: true })) || !invokers) return
      const dialog = document.getElementById(button.getAttribute('commandfor') ?? '') as (Part & { showModal(): void }) | null
      const command = button.getAttribute('command')
      if (!dialog || !command) return
      const sent = new (window as unknown as { Event: new (type: string, init: object) => object }).Event('command', { cancelable: true })
      if (!dialog.dispatchEvent(Object.assign(sent, { command, source: button }))) return
      if (command === 'show-modal' && !dialog.hasAttribute('open')) dialog.showModal()
      if (command === 'close') dialog.close()
    })
  const press = (target: Part, key: string) =>
    guarded(() => {
      const Keyboard = (window as unknown as { KeyboardEvent: new (type: string, init: object) => object }).KeyboardEvent
      // Enter clicks when it goes down, the space bar when it comes up
      const down = target.dispatchEvent(new Keyboard('keydown', { key, bubbles: true, cancelable: true }))
      if (key === 'Enter' && down) click(target)
      const up = target.dispatchEvent(new Keyboard('keyup', { key, bubbles: true, cancelable: true }))
      if (key === ' ' && down && up) click(target)
    })

  const sdk = () => [...document.querySelectorAll('script')].filter((script) => script.getAttribute('src') === `${CHATWOOT}/packs/js/sdk.js`)
  const toggle = vi.fn<(to?: string) => void>()
  const ran: object[] = []
  const shown = (part: Part | null): boolean => part === null || (window.getComputedStyle(part).display !== 'none' && shown(part.parentElement))
  const one = (parts: string) => document.querySelector(parts) as Part
  return {
    document,
    errors,
    modals,
    toggle,
    ran,
    sdk,
    click,
    press,
    run,
    sections: () => [...document.querySelectorAll('.block-chat-launcher')],
    buttons: () => [...document.querySelectorAll('.block-chat-launcher [data-chat-open]')],
    dialog: () => one('#buyer-chat-dialog'),
    fab: () => one('.buyer-chat-fab'),
    shown,
    /** sdk.js arrives: it gives chatwootSDK, whose run() makes $chatwoot, which is of use only after "chatwoot:ready" */
    arrive: () => {
      window.chatwootSDK = {
        run: (options) => {
          ran.push(options)
          window.$chatwoot = { hasLoaded: false, toggle }
        },
      }
      tell('load')
    },
    ready: () => {
      if (window.$chatwoot) window.$chatwoot.hasLoaded = true
      guarded(() => void window.dispatchEvent(event('chatwoot:ready')))
    },
    fail: () => tell('error'),
  }
}
type Opened = ReturnType<typeof openPage>

/** The built-in window was never opened, so the page can be used */
function expectAlive(page: Opened): void {
  expect(page.dialog().hasAttribute('open')).toBe(false)
  expect(page.modals).toEqual([])
  expect(page.errors).toEqual([])
}

const BROWSERS: Browser[] = ['a browser with invoker buttons', 'an older browser']
const ORDERS: Order[] = ['the built-in script first', 'the Chatwoot script first']
const PLACES = BROWSERS.flatMap((browser) => ORDERS.map((order) => [browser, order] as const))

it('Chatwoot goes before the last </body>, not before one that is only text in a script or in a page within the page', () => {
  const start = `<!doctype html><html><body><script>var text = "</body>"</script><iframe srcdoc="<body>inner</body>"></iframe><p>Talk to us</p>`
  const end = '</body></html>'
  const html = addChatwootWidget(start + end, CHATWOOT, TOKEN)
  expect(html.startsWith(start)).toBe(true)
  expect(html.endsWith(end)).toBe(true)
  expect(html.slice(start.length, -end.length)).toMatch(
    new RegExp(`^<style[^]*src="${CHATWOOT_BOOTSTRAP_PATH}"[^]*data-chatwoot-token="${TOKEN}"[^]*</script>$`),
  )
})

it.each(BROWSERS)('what is played here works: in a shop with the built-in chat each button opens its window, in %s', (browser) => {
  const page = openPage(browser, 'the built-in script first', false)
  const ways = [page.click, (b: Part) => page.press(b, 'Enter'), (b: Part) => page.press(b, ' ')]
  for (const button of [...page.buttons(), page.fab()])
    for (const way of ways) {
      way(button)
      expect(page.dialog().hasAttribute('open')).toBe(true)
      expect(page.shown(page.dialog())).toBe(true)
      page.click(page.document.querySelector('.buyer-chat-close') as Part)
      expect(page.dialog().hasAttribute('open')).toBe(false)
    }
  expect(page.modals).toHaveLength(9)
  expect(page.errors).toEqual([])
})

describe.each(PLACES)('the button of a section that opens the chat, in %s, %s', (browser, order) => {
  const at = () => openPage(browser, order)

  it('opens Chatwoot once it is there, by mouse and by keyboard, and never the built-in window', () => {
    const page = at()
    page.arrive()
    page.ready()
    expect(page.ran).toEqual([{ websiteToken: TOKEN, baseUrl: CHATWOOT }])
    expect(page.toggle).not.toHaveBeenCalled()
    const ways = [page.click, (b: Part) => page.press(b, 'Enter'), (b: Part) => page.press(b, ' ')]
    let pressed = 0
    for (const button of page.buttons())
      for (const way of ways) {
        way(button)
        // each press asks it to open, never to close what is open
        expect(page.toggle.mock.calls).toEqual(Array(++pressed).fill(['open']))
        expectAlive(page)
      }
  })

  it.each([1, 3])('pressed %i times before Chatwoot is there, opens it once when it is', (times) => {
    const page = at()
    for (let i = 0; i < times; i++) page.click(page.buttons()[i % 2] as Part)
    expectAlive(page)
    page.arrive()
    page.click(page.buttons()[0] as Part)
    // loaded, but not ready to be told anything
    expect(page.toggle).not.toHaveBeenCalled()
    page.ready()
    expect(page.toggle.mock.calls).toEqual([['open']])
    expectAlive(page)
    // ready again (Chatwoot says so after a reset) does not open it by itself
    page.ready()
    expect(page.toggle).toHaveBeenCalledTimes(1)
  })

  it('works for a button that came later, also when the press lands on something inside it', () => {
    const page = at()
    const later = page.document.createElement('button')
    later.setAttribute('type', 'button')
    later.setAttribute('data-chat-open', 'true')
    later.setAttribute('command', 'show-modal')
    later.setAttribute('commandfor', 'buyer-chat-dialog')
    later.innerHTML = '<span id="inside">Chat</span>'
    page.document.body.append(later)
    page.arrive()
    page.ready()
    page.click(page.document.getElementById('inside') as Part)
    expect(page.toggle.mock.calls).toEqual([['open']])
    expectAlive(page)
  })

  it('leaves the section in sight and the built-in window out of it', () => {
    const page = at()
    const check = () => {
      expect(page.sections()).toHaveLength(2)
      for (const part of [...page.sections(), ...page.buttons()]) expect(page.shown(part)).toBe(true)
      expect(page.shown(page.fab())).toBe(false)
    }
    check()
    page.arrive()
    page.ready()
    check()
    expect(page.errors).toEqual([])
  })

  it('loads Chatwoot once, also when its script is on the page twice', () => {
    const page = at()
    page.run(CHATWOOT_BOOTSTRAP_SCRIPT, page.document.querySelector(`script[src="${CHATWOOT_BOOTSTRAP_PATH}"]`))
    expect(page.sdk()).toHaveLength(1)
    page.arrive()
    page.ready()
    page.click(page.buttons()[0] as Part)
    expect(page.toggle.mock.calls).toEqual([['open']])
    expectAlive(page)
  })

  describe('when Chatwoot cannot be loaded', () => {
    /** The built-in window is open where the visitor can see it */
    const expectBuiltIn = (page: Opened) => {
      expect(page.dialog().hasAttribute('open')).toBe(true)
      expect(page.shown(page.dialog())).toBe(true)
      expect(page.shown(page.fab())).toBe(true)
      expect(page.toggle).not.toHaveBeenCalled()
      expect(page.errors).toEqual([])
    }

    it('the built-in window is back, and each button opens it in sight, as often as it is closed', () => {
      const page = at()
      page.fail()
      expect(page.shown(page.fab())).toBe(true)
      expect(page.dialog().hasAttribute('open')).toBe(false)
      for (const button of [...page.buttons(), page.fab()]) {
        page.click(button)
        expectBuiltIn(page)
        page.dialog().close()
        expect(page.dialog().hasAttribute('open')).toBe(false)
      }
      expect(page.modals).toEqual(Array(3).fill('buyer-chat-dialog'))
    })

    it.each([1, 3])('a visitor who pressed %i times meanwhile gets the built-in window then', (times) => {
      const page = at()
      for (let i = 0; i < times; i++) page.click(page.buttons()[0] as Part)
      expectAlive(page)
      page.fail()
      expectBuiltIn(page)
      expect(page.modals).toEqual(['buyer-chat-dialog'])
    })
  })
})
