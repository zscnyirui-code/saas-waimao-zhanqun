// Real-browser acceptance of the full editor (Puck) on a narrow screen: Undo, Redo, Save draft and Publish stay on the
// screen, whichever panel under the canvas is open, and nothing in the header or the bar of tabs is cut off.
//
// Only a browser can prove it. Below 638 px Puck 0.24 gives its header a row of height 0 as soon as a panel is open, and
// keeps Undo, Redo and the page's own buttons in a menu that is as wide as its content. happy-dom has no layout and sees
// neither; what it can see of it is in tests/w3-phone-editor.test.ts.
//
// Environment, as in editor-beginner.spec.ts: E2E_BASE_URL, E2E_EDITOR_PAGE_ID, and E2E_ADMIN_SESSION or E2E_STORAGE_STATE.
// The session has to be allowed to publish.
//
// Nothing is stored or published: every request that carries the page (save, preview, publish) is kept in the browser and
// never answered, so this may run on a shop that others use.
import { type BrowserContext, test as base, type CDPSession, expect, type Locator, type Page } from '@playwright/test'

const pageId = process.env.E2E_EDITOR_PAGE_ID ?? ''
const session = process.env.E2E_ADMIN_SESSION

type Lang = 'en' | 'zh-CN'
const WORDS = {
  en: {
    visual: 'Switch to visual editing',
    undo: /^undo$/i,
    redo: /^redo$/i,
    publish: /^Publish$/,
    save: /^Save draft$/,
    preview: /^Preview$/,
    copy: /^Duplicate$/i,
  },
  'zh-CN': { visual: '切换到可视化编辑', undo: /^撤销$/, redo: /^重做$/, publish: /^发布$/, save: /^保存草稿$/, preview: /^预览$/, copy: /^复制$/ },
} as const
/** always on the screen */
const ALWAYS = ['undo', 'redo', 'save', 'publish'] as const
/** reached with the keyboard; Preview may stand in a menu */
const BY_KEY = ['save', 'preview'] as const
type Control = (typeof ALWAYS)[number] | (typeof BY_KEY)[number]

const WIDTHS = [320, 360, 390, 430] as const
const TALL = 844
/** the same phone with its keyboard up */
const SHORT = 500
const TARGET = 44
const BOX = '[class*="_PuckLayout-inner_"]'
const PANEL = '[class*="_Sidebar--left_"]'
const CANVAS = '[class*="_PuckCanvas_"]'
const HEADER = '[class*="_PuckLayout-header_"]'
const HEADER_PARTS = 'button, h2'
const NAV = '[class*="_PuckLayout-nav_"]'
/** the button beside the tabs that enlarges the open panel, and makes it small again */
const ENLARGE = '[class*="_Nav-mobileActions_"] button'
const TAB = '[class*="_NavItem-link_"]'

interface Spot {
  name: string
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
  /** what a finger on its middle meets: 'itself', or the element that lies over it */
  meets: string
}

class PhoneEditor {
  /** bodies of the requests that were kept back */
  readonly kept: string[] = []
  /** how often Save draft asked whether this version is stored already, which is all it does on a page without a change */
  asked = 0
  private finger?: CDPSession

  constructor(
    readonly page: Page,
    readonly lang: Lang,
  ) {}

  async open(): Promise<void> {
    await this.page.route('**/*', async (route) => {
      const request = route.request()
      const body = request.method() === 'POST' ? (request.postData() ?? '') : ''
      // the lists, the lock and the theme are asked for with an id or less; what carries the page is long
      if (body.length > 200) {
        this.kept.push(body)
        return
      }
      if (/^\["[0-9a-f-]{36}",\d+\]$/.test(body)) this.asked++
      await route.continue()
    })
    await this.page.goto(`/editor?pageId=${pageId}&view=advanced`)
  }

  async openOnPhone(touch = true): Promise<void> {
    await this.open()
    // a phone begins with the list; the full editor is one button away
    const visual = this.page.getByRole('button', { name: WORDS[this.lang].visual, exact: true })
    await (touch ? visual.tap({ timeout: 45_000 }) : visual.click({ timeout: 45_000 }))
    await this.ready()
  }

  async ready(): Promise<void> {
    await expect(this.sections().first()).toBeVisible({ timeout: 45_000 })
    await this.toEditor()
  }

  sections(): Locator {
    return this.page.frameLocator('#preview-frame').locator('[data-puck-component]')
  }

  /** As a person scrolls: until the editor fills the screen from its top edge down. */
  async toEditor(): Promise<void> {
    await this.page.locator(BOX).evaluate((box) => {
      box.scrollIntoView({ block: 'start', behavior: 'instant' })
      // from the left edge, where a page begins
      scrollTo({ left: 0, behavior: 'instant' })
    })
    await this.still()
  }

  /** the rows of the editor glide to their new height */
  async still(): Promise<void> {
    let before = ''
    await expect
      .poll(
        async () => {
          const now = await this.page
            .locator(BOX)
            .evaluate((box) => JSON.stringify([...box.children, box].map((e) => [e.getBoundingClientRect().top, e.getBoundingClientRect().height])))
          const same = now === before
          before = now
          return same
        },
        { intervals: [200], timeout: 10_000 },
      )
      .toBe(true)
  }

  /** Opens the settings (the last tab) or the blocks (the first) under the canvas. */
  async openPanel(which: 'settings' | 'blocks'): Promise<void> {
    const tab = which === 'settings' ? this.page.locator(TAB).last() : this.page.locator(TAB).first()
    const open = () => tab.evaluate((e) => /_NavItem--active_/.test(e.parentElement?.className ?? ''))
    if (!(await open())) await tab.tap()
    await expect.poll(open, { message: 'the tab is the open one' }).toBe(true)
    await expect.poll(async () => (await this.page.locator(PANEL).boundingBox())?.height ?? 0, { message: 'the panel is open' }).toBeGreaterThan(80)
    await this.toEditor()
  }

  /** Chooses the first section in the canvas and shows its settings. */
  async openSettings(): Promise<void> {
    await this.sections().first().tap()
    await this.openPanel('settings')
  }

  /** Every copy of the control that is not taken out of the page (Playwright leaves out display: none), as it lies now */
  async spots(control: Control): Promise<Spot[]> {
    const names = WORDS[this.lang][control]
    const all = this.page.getByRole('button', { name: names }).or(this.page.getByRole('menuitem', { name: names }))
    return all.evaluateAll((found) =>
      found.map((e) => {
        const box = e.getBoundingClientRect()
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        return {
          name: (e.getAttribute('aria-label') || e.textContent || e.getAttribute('title') || '').trim(),
          left: box.left,
          top: box.top,
          right: box.right,
          bottom: box.bottom,
          width: box.width,
          height: box.height,
          meets: hit && e.contains(hit) ? 'itself' : hit ? `${hit.tagName.toLowerCase()}.${hit.getAttribute('class') ?? ''}` : 'nothing: outside the screen',
        }
      }),
    )
  }

  /** What keeps the control from being used right now; empty if nothing does */
  async faults(control: Control): Promise<string[]> {
    const spots = await this.spots(control)
    if (spots.length === 0) return ['not shown']
    const { width, height } = this.page.viewportSize() as { width: number; height: number }
    const each = spots.map((s) => {
      const at = `${Math.round(s.left)},${Math.round(s.top)} ${Math.round(s.width)}x${Math.round(s.height)}`
      return [
        ...(s.left < -0.5 || s.top < -0.5 || s.right > width + 0.5 || s.bottom > height + 0.5 ? [`not fully on the ${width}x${height} screen (${at})`] : []),
        ...(s.width < TARGET - 0.5 || s.height < TARGET - 0.5 ? [`smaller than ${TARGET}x${TARGET} (${at})`] : []),
        ...(s.meets === 'itself' ? [] : [`a finger on it meets ${s.meets}`]),
      ]
    })
    return each.sort((a, b) => a.length - b.length)[0] as string[]
  }

  async expectAllAtHand(when = 'now'): Promise<void> {
    const faults: Partial<Record<Control, string[]>> = {}
    for (const control of ALWAYS) faults[control] = await this.faults(control)
    expect(faults, `${when}: Undo, Redo, Save draft and Publish are on the screen, uncovered and large enough`).toEqual({
      undo: [],
      redo: [],
      save: [],
      publish: [],
    })
  }

  /** A finger on the middle of the control, wherever that is: no scrolling to it, no waiting for it to be free */
  async touch(control: Control): Promise<void> {
    expect(await this.faults(control), `${control} can be touched`).toEqual([])
    const spot = (await this.spots(control)).find((s) => s.meets === 'itself') as Spot
    await this.page.touchscreen.tap(spot.left + spot.width / 2, spot.top + spot.height / 2)
  }

  /** Touches the control and says which button the click came to. The click ends there: nothing is saved, shown or published. */
  async clickLandsOn(control: Control): Promise<string> {
    const spot = (await this.spots(control)).find((s) => s.meets === 'itself')
    if (!spot) return `${control} is covered or not shown`
    await this.page.evaluate(() => {
      const w = window as unknown as { landed?: string }
      w.landed = 'nothing'
      const catchIt = (event: Event) => {
        event.preventDefault()
        event.stopImmediatePropagation()
        const button = (event.target as Element).closest('button')
        w.landed = (button?.getAttribute('aria-label') || button?.textContent || button?.title || 'no button').trim()
      }
      window.addEventListener('click', catchIt, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', catchIt, { capture: true }), 1_000)
    })
    await this.page.touchscreen.tap(spot.left + spot.width / 2, spot.top + spot.height / 2)
    await this.page.waitForTimeout(1_100)
    return this.page.evaluate(() => (window as unknown as { landed: string }).landed)
  }

  /** A finger that goes down at one place of the screen, moves and lets go: whatever can scroll there does */
  async swipe(from: { x: number; y: number }, by: { x: number; y: number }): Promise<void> {
    this.finger ??= await this.page.context().newCDPSession(this.page)
    const at = (part: number) =>
      ({ type: part === 0 ? 'touchStart' : 'touchMove', touchPoints: [{ x: from.x + by.x * part, y: from.y + by.y * part }] }) as const
    for (let step = 0; step <= 8; step++) {
      await this.finger.send('Input.dispatchTouchEvent', at(step / 8))
      await this.page.waitForTimeout(16)
    }
    // it rests before it lets go, so the page does not run on
    await this.page.waitForTimeout(80)
    await this.finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await this.page.waitForTimeout(250)
  }

  /**
   * Where one control lies: whole and free, or how far it has to come and which way. What a scrolling or clipping box around
   * it cuts off counts as out of sight.
   */
  private async place(control: Locator): Promise<{ inSight: boolean; x: number; y: number; words: string }> {
    return control.evaluate((e) => {
      const box = e.getBoundingClientRect()
      const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
      for (let a = e.parentElement; a; a = a.parentElement) {
        if (a === document.body || a === document.documentElement || getComputedStyle(a).overflow === 'visible') continue
        const around = a.getBoundingClientRect()
        clip.left = Math.max(clip.left, around.left)
        clip.top = Math.max(clip.top, around.top)
        clip.right = Math.min(clip.right, around.right)
        clip.bottom = Math.min(clip.bottom, around.bottom)
      }
      // how far it sticks out: below zero on the left or above, over zero on the right or below
      const x = box.left < clip.left - 0.5 ? box.left - clip.left : box.right > clip.right + 0.5 ? box.right - clip.right : 0
      const y = box.top < clip.top - 0.5 ? box.top - clip.top : box.bottom > clip.bottom + 0.5 ? box.bottom - clip.bottom : 0
      const free = [box.left + 4, (box.left + box.right) / 2, box.right - 4].every((at) => {
        const hit = document.elementFromPoint(at, (box.top + box.bottom) / 2)
        return hit !== null && e.contains(hit)
      })
      return {
        inSight: x === 0 && y === 0 && free && box.width > 20 && box.height > 20,
        x,
        y,
        words: `${Math.round(box.width)}x${Math.round(box.height)} at ${Math.round(box.left)},${Math.round(box.top)}, seen between ${Math.round(clip.left)},${Math.round(clip.top)} and ${Math.round(clip.right)},${Math.round(clip.bottom)}${free ? '' : ', covered or cut'}`,
      }
    })
  }

  /** Brings the control into sight as a person does, by swiping where a thumb can start; fails when no swipe does it. */
  async swipeTo(control: Locator, name: string): Promise<void> {
    const { width, height } = this.page.viewportSize() as { width: number; height: number }
    let now = await this.place(control)
    // a swipe may first move what lies under the thumb: the page, the canvas, the panel
    for (let turn = 0; turn < 12 && !now.inSight; turn++) {
      if (now.x !== 0 && now.y === 0) {
        // along its own row, from the middle of the screen
        const middle = (await control.boundingBox()) as { y: number; height: number }
        await this.swipe({ x: width / 2, y: middle.y + middle.height / 2 }, { x: -Math.sign(now.x) * Math.min(Math.abs(now.x) + 20, width / 2 - 10), y: 0 })
      } else {
        const down = now.y >= 0
        const start = height * [0.75, 0.5, 0.25][turn % 3]
        const room = down ? start - 10 : height - start - 10
        await this.swipe({ x: width / 2, y: start }, { x: 0, y: (down ? -1 : 1) * Math.min(Math.abs(now.y) + 20, room) })
      }
      now = await this.place(control)
    }
    expect(now.inSight, `${name} can be swiped into sight (${now.words})`).toBe(true)
  }

  /** Swipes to the control and puts a finger on its middle */
  async swipeToAndTouch(control: Locator, name: string): Promise<void> {
    await this.swipeTo(control, name)
    const box = (await control.boundingBox()) as { x: number; y: number; width: number; height: number }
    await this.page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
  }

  async isOpen(what: 'leftSideBarVisible' | 'isExpanded'): Promise<boolean> {
    return this.page.locator(BOX).evaluate((box, name) => box.parentElement?.className.includes(`_PuckLayout--${name}_`) ?? false, what)
  }

  /** Gets a small window into the state that a test begins with, without a finger: that the buttons can be reached is tested after */
  async begin(state: 'closed' | 'settings' | 'enlarged'): Promise<void> {
    if (state !== 'closed') {
      await this.page
        .locator(TAB)
        .last()
        .evaluate((tab: HTMLElement) => tab.click())
      await expect.poll(() => this.isOpen('leftSideBarVisible')).toBe(true)
    }
    if (state === 'enlarged') {
      await this.page.locator(ENLARGE).evaluate((button: HTMLElement) => button.click())
      await expect.poll(() => this.isOpen('isExpanded')).toBe(true)
    }
    await this.toEditor()
  }

  /** In how many rows the buttons of the header stand */
  async headerRows(): Promise<number> {
    return this.page.locator(HEADER).evaluate((header) => {
      const middles = [...header.querySelectorAll('button')]
        .map((b) => b.getBoundingClientRect())
        .filter((b) => b.width > 2)
        .map((b) => (b.top + b.bottom) / 2)
      return middles.filter((y, index) => middles.findIndex((other) => Math.abs(other - y) < 10) === index).length
    })
  }

  /** Heights in px that are really seen on the middle line of the screen */
  async seen(what: string): Promise<number> {
    return this.page.evaluate((selector) => {
      let rows = 0
      for (let y = 0; y < innerHeight; y++) if (document.elementFromPoint(innerWidth / 2, y)?.closest(selector)) rows++
      return rows
    }, what)
  }

  async expectNoSidewaysScroll(): Promise<void> {
    const wide = await this.page.evaluate((box) => {
      const out: string[] = []
      for (let e = document.querySelector(box); e; e = e.parentElement)
        if (e.scrollWidth > e.clientWidth + 1) out.push(`${e.tagName.toLowerCase()}.${e.className}: ${e.scrollWidth} in ${e.clientWidth}`)
      const before = scrollX
      scrollTo({ left: 500, behavior: 'instant' })
      if (scrollX !== 0) out.push(`the page moved ${scrollX} px to the side`)
      scrollTo({ left: before, behavior: 'instant' })
      return out
    }, BOX)
    expect(wide, 'nothing is wider than the screen').toEqual([])
  }

  async focused(): Promise<string> {
    return this.page.evaluate(() => {
      const e = document.activeElement
      return (e?.getAttribute('aria-label') || e?.textContent || e?.getAttribute('title') || '').trim()
    })
  }

  /**
   * What is wrong with the parts of one bar of the editor: each has to lie wholly on the screen and in the bar, free at its
   * middle and both ends, with its words uncut, and apart from the others. Empty if nothing is.
   */
  async barFaults(bar: string, parts: string, target = TARGET): Promise<string[]> {
    return this.page.evaluate(
      ([barSelector, partSelector, least]) => {
        const out: string[] = []
        const frame = document.querySelector(barSelector as string)?.getBoundingClientRect()
        if (!frame) return ['there is no such bar']
        const shown = [...document.querySelectorAll<HTMLElement>(`${barSelector} :is(${partSelector})`)].filter((e) => {
          const box = e.getBoundingClientRect()
          // words for a screen reader alone are 1 px wide
          return box.width > 2 && box.height > 2
        })
        if (shown.length === 0) return ['the bar is empty']
        const named = shown.map((e) => {
          const words = document.createRange()
          words.selectNodeContents(e)
          const box = e.getBoundingClientRect()
          const text = [...words.getClientRects()].filter((one) => one.width > 2)
          // what is really drawn: a word may stick out of its button
          const drawn = {
            left: Math.min(box.left, ...text.map((t) => t.left)),
            right: Math.max(box.right, ...text.map((t) => t.right)),
            top: box.top,
            bottom: box.bottom,
          }
          return { e, box, drawn, name: (e.getAttribute('aria-label') || e.textContent || e.title).trim() }
        })
        for (const { e, box, drawn, name } of named) {
          const at = `${name} (${Math.round(drawn.left)}-${Math.round(drawn.right)})`
          if (drawn.left < Math.max(0, frame.left) - 0.5 || drawn.right > Math.min(innerWidth, frame.right) + 0.5)
            out.push(`${at} sticks out of the bar (${Math.round(frame.left)}-${Math.round(frame.right)})`)
          if (box.top < frame.top - 0.5 || box.bottom > frame.bottom + 0.5) out.push(`${at} is higher than the bar`)
          if (e.tagName !== 'H2' && (box.width < (least as number) - 0.5 || box.height < (least as number) - 0.5))
            out.push(`${at} is smaller than ${least}: ${Math.round(box.width)}x${Math.round(box.height)}`)
          for (const inner of [e, ...e.querySelectorAll<HTMLElement>('*')])
            if (getComputedStyle(inner).overflowX !== 'visible' && inner.clientWidth > 2 && inner.scrollWidth > inner.clientWidth + 1)
              out.push(`the words of ${at} are cut off`)
          const middle = (box.top + box.bottom) / 2
          for (const [where, x] of [
            ['start', box.left + 4],
            ['middle', (box.left + box.right) / 2],
            ['end', box.right - 4],
          ] as const) {
            const hit = document.elementFromPoint(x, middle)
            if (!hit || !e.contains(hit))
              out.push(`the ${where} of ${at} is under ${hit ? `${hit.tagName.toLowerCase()}.${hit.getAttribute('class')}` : 'nothing'}`)
          }
        }
        for (const [index, one] of named.entries())
          for (const other of named.slice(index + 1))
            if (
              one.drawn.left < other.drawn.right - 0.5 &&
              other.drawn.left < one.drawn.right - 0.5 &&
              one.drawn.top < other.drawn.bottom - 0.5 &&
              other.drawn.top < one.drawn.bottom - 0.5
            )
              out.push(`${one.name} and ${other.name} overlap`)
        return out
      },
      [bar, parts, target] as const,
    )
  }

  /** From 638 px the panels stand beside the canvas: both open, or none */
  async sidePanels(open: boolean): Promise<void> {
    for (const side of ['left', 'right'] as const) {
      const isOpen = () =>
        this.page.locator(BOX).evaluate((box, name) => box.parentElement?.className.includes(`_PuckLayout--${name}SideBarVisible_`) ?? false, side)
      if ((await isOpen()) !== open)
        await this.page.locator(`[class*="_PuckHeader-${side}SideBarToggle_"] button`).evaluate((button: HTMLElement) => button.click())
      await expect.poll(isOpen, { message: `the ${side} panel is ${open ? 'open' : 'closed'}` }).toBe(open)
    }
    await this.toEditor()
  }

  /** With Tab from just before the editor, and Enter on a menu on the way, until the control has the focus */
  async reachWithKeyboard(control: Control): Promise<void> {
    await this.page.locator(BOX).evaluate((box) => {
      const all = [...document.querySelectorAll<HTMLElement>('button, a[href], summary')]
      all
        .filter((e) => e.getClientRects().length > 0 && e.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING)
        .at(-1)
        ?.focus()
    })
    const way: string[] = []
    const opened = new Set<string>()
    for (let step = 0; step < 25; step++) {
      await this.page.keyboard.press('Tab')
      const name = await this.focused()
      way.push(name.slice(0, 40))
      if (WORDS[this.lang][control].test(name)) return
      const isMenu = await this.page.evaluate(() => {
        const e = document.activeElement
        return e?.hasAttribute('aria-haspopup') || /menu bar|菜单栏/i.test(e?.getAttribute('title') ?? '')
      })
      if (!isMenu || opened.has(name)) continue
      opened.add(name)
      await this.page.keyboard.press('Enter')
      await this.page.waitForTimeout(300)
      // a menu of the menu role is walked with the arrows
      for (let item = 0; item < 8 && (await this.page.evaluate(() => !!document.activeElement?.closest('[role="menu"]'))); item++) {
        if (WORDS[this.lang][control].test(await this.focused())) return
        await this.page.keyboard.press('ArrowDown')
      }
    }
    expect(way, `the keyboard reaches ${control}`).toContain(control)
  }
}

interface Phone {
  width: number
  height: number
  lang: Lang
  /** size of the text the person has chosen, in px; 16 when left out */
  text?: number
  /** the window of a computer that is zoomed in: narrow, and a page that is too wide scrolls to the side instead of shrinking */
  zoomed?: boolean
}

const test = base.extend<{ onPhone: (phone: Phone) => Promise<PhoneEditor> }>({
  onPhone: async ({ browser, baseURL }, use) => {
    const contexts: BrowserContext[] = []
    await use(async ({ width, height, lang, text, zoomed }) => {
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: !zoomed && !text })
      contexts.push(context)
      await signIn(context, baseURL, lang)
      const editor = new PhoneEditor(await context.newPage(), lang)
      await editor.openOnPhone()
      if (text) {
        // on the page alone: the canvas in its frame keeps the text of the shop
        await editor.page.evaluate((px) => {
          document.documentElement.style.fontSize = `${px}px`
        }, text)
        await editor.toEditor()
      }
      return editor
    })
    for (const context of contexts) await context.close()
  },
})

async function signIn(context: BrowserContext, url: string | undefined, lang: Lang): Promise<void> {
  if (!url) return
  await context.addCookies([{ name: 'locale', value: lang, url }, ...(session ? [{ name: 'admin_session', value: session, url }] : [])])
}

test.skip(!pageId, 'E2E_EDITOR_PAGE_ID is not set')
test.skip(!session && !process.env.E2E_STORAGE_STATE, 'E2E_ADMIN_SESSION or E2E_STORAGE_STATE is not set')

const PHONES: Phone[] = [
  ...WIDTHS.map((width) => ({ width, height: TALL, lang: 'en' as const })),
  { width: 320, height: TALL, lang: 'zh-CN' },
  { width: 390, height: TALL, lang: 'zh-CN' },
  { width: 390, height: SHORT, lang: 'en' },
  { width: 390, height: SHORT, lang: 'zh-CN' },
]

for (const phone of PHONES) {
  const name = `${phone.width}x${phone.height} ${phone.lang}`

  test(`${name}: Undo, Redo, Save draft and Publish are at hand with the panel closed`, async ({ onPhone }) => {
    const editor = await onPhone(phone)
    await editor.expectAllAtHand()
    await editor.expectNoSidewaysScroll()
  })

  test(`${name}: Undo, Redo, Save draft and Publish stay at hand with the settings open, over a canvas that can be used`, async ({ onPhone }) => {
    const editor = await onPhone(phone)
    await editor.openSettings()
    await editor.expectAllAtHand()
    await editor.expectNoSidewaysScroll()
    expect(await editor.seen(CANVAS), 'the canvas is seen on at least 30% of the screen').toBeGreaterThanOrEqual(phone.height * 0.3)
  })
}

for (const width of WIDTHS) {
  test(`${width}: Undo and Redo work when touched, with the settings open and closed`, async ({ onPhone }) => {
    const editor = await onPhone({ width, height: TALL, lang: 'en' })
    const count = await editor.sections().count()
    await editor.sections().first().tap()
    await editor.page.frameLocator('#preview-frame').getByRole('button', { name: WORDS.en.copy }).first().click()
    await expect(editor.sections()).toHaveCount(count + 1)

    await editor.openPanel('settings')
    await editor.touch('undo')
    await expect(editor.sections(), 'Undo takes the copy away').toHaveCount(count)
    await editor.toEditor()
    await editor.touch('redo')
    await expect(editor.sections(), 'Redo brings it back').toHaveCount(count + 1)

    // Undo also puts back which panel was open: whichever it is now, close it
    const active = editor.page.locator('[class*="_NavItem--active_"] > div')
    if ((await active.count()) > 0) await active.first().tap()
    await expect.poll(async () => (await editor.page.locator(PANEL).boundingBox())?.height ?? 0, { message: 'the panel is closed' }).toBeLessThan(5)
    await editor.toEditor()
    await editor.touch('undo')
    await expect(editor.sections(), 'Undo works with the panel closed').toHaveCount(count)
  })

  test(`${width}: one touch on Publish with the settings open asks for one publish`, async ({ onPhone }) => {
    const editor = await onPhone({ width, height: TALL, lang: 'en' })
    await editor.openSettings()
    expect(editor.kept, 'nothing was sent before the touch').toEqual([])
    await editor.touch('publish')
    await expect.poll(() => editor.kept.length, { message: 'the page is sent to be published' }).toBe(1)
    expect(editor.kept[0], 'it is the publish, which names the version it starts from').toContain('"expectedDraftVersion"')
    await editor.page.waitForTimeout(1_000)
    expect(editor.kept, 'and it is sent once').toHaveLength(1)
  })
}

for (const which of ['settings', 'blocks'] as const) {
  test(`390: the ${which} can be scrolled to their end with a finger`, async ({ onPhone }) => {
    const editor = await onPhone({ width: 390, height: TALL, lang: 'en' })
    const { page } = editor
    if (which === 'settings') await editor.openSettings()
    else await editor.openPanel('blocks')
    const last = page.locator(PANEL).locator(which === 'settings' ? 'input, textarea, select, button' : '[data-testid^="drawer-item:"]')
    const end = async () =>
      last.evaluateAll((all, panel) => {
        const e = all.filter((one) => one.getClientRects().length > 0 && one.getBoundingClientRect().height > 1).at(-1)
        if (!e) return 'the panel is empty'
        const box = e.getBoundingClientRect()
        const frame = (e.closest(panel) as Element).getBoundingClientRect()
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        if (!hit || !(e.contains(hit) || hit.contains(e))) return 'the last control is out of sight'
        return box.bottom <= Math.min(frame.bottom, innerHeight) + 1 ? 'the last control is in sight' : 'the last control is cut off'
      }, PANEL)
    expect(await end(), 'the panel is longer than its window, or this proves nothing').not.toBe('the last control is in sight')

    const finger = await page.context().newCDPSession(page)
    await expect
      .poll(
        async () => {
          const frame = await page.locator(PANEL).boundingBox()
          if (!frame) return 'no panel'
          // in the margin beside the blocks, where a finger drags none of them
          const x = frame.x + 8
          const from = frame.y + frame.height - 20
          await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] })
          for (let y = from; y > frame.y + 20; y -= 15) await finger.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
          await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
          return end()
        },
        { timeout: 40_000, intervals: [50] },
      )
      .toBe('the last control is in sight')
    // and the way there did not push the three out of sight
    await editor.expectAllAtHand()
  })
}

for (const lang of ['en', 'zh-CN'] as const)
  for (const open of [false, true])
    for (const control of BY_KEY)
      test(`390 ${lang}: the keyboard reaches ${control} and it works, panel ${open ? 'open' : 'closed'}`, async ({ onPhone }) => {
        const editor = await onPhone({ width: 390, height: TALL, lang })
        if (open) await editor.openPanel('settings')
        await editor.reachWithKeyboard(control)
        expect(await editor.faults(control), 'the focused button is on the screen, uncovered and large enough').toEqual([])
        expect([editor.asked, editor.kept.length], 'nothing was sent on the way').toEqual([0, 0])
        await editor.page.keyboard.press('Enter')
        if (control === 'save') await expect.poll(() => editor.asked + editor.kept.length, { message: 'the draft is saved' }).toBeGreaterThan(0)
        else await expect.poll(() => editor.kept.length, { message: 'the page is sent to be drawn' }).toBe(1)
        expect(editor.kept.join(), 'and not published').not.toContain('"expectedDraftVersion"')
      })

for (const width of WIDTHS)
  for (const lang of ['en', 'zh-CN'] as const)
    test(`${width} ${lang}: every panel leaves Undo, Redo, Save draft and Publish at hand`, async ({ onPhone }) => {
      const editor = await onPhone({ width, height: TALL, lang })
      const tabs = editor.page.locator(TAB)
      const count = await tabs.count()
      expect(count).toBeGreaterThanOrEqual(4)
      for (let index = 0; index < count; index++) {
        const name = (await tabs.nth(index).textContent())?.trim()
        await tabs.nth(index).tap()
        await expect.poll(async () => (await editor.page.locator(PANEL).boundingBox())?.height ?? 0).toBeGreaterThan(80)
        await editor.toEditor()
        await editor.expectAllAtHand(`${name} open`)
        expect(await editor.barFaults(HEADER, HEADER_PARTS), `the header with ${name} open`).toEqual([])
        expect(await editor.headerRows(), 'one row at the normal text size').toBe(1)
      }
    })

test('390: the enlarged panel is higher, and the header stays', async ({ onPhone }) => {
  const editor = await onPhone({ width: 390, height: TALL, lang: 'en' })
  await editor.openPanel('settings')
  const height = async () => (await editor.page.locator(PANEL).boundingBox())?.height ?? 0
  const before = await height()
  await editor.page.locator('[class*="_Nav-mobileActions_"] button').tap()
  await editor.toEditor()
  expect(await height(), 'at least half as high again').toBeGreaterThan(before * 1.5)
  await editor.expectAllAtHand('enlarged')
})

for (const width of [320, 390])
  for (const lang of ['en', 'zh-CN'] as const)
    test(`${width} ${lang}: every tab of the bar is wholly in sight with a panel open, and opens its own panel`, async ({ onPhone }) => {
      const editor = await onPhone({ width, height: TALL, lang })
      await editor.openPanel('blocks')
      const all = editor.page.locator(TAB)
      const count = await all.count()
      expect(count, 'Blocks, Outline, Combinations and Fields').toBe(4)
      expect(await editor.barFaults('[class*="_PuckLayout-nav_"]', `${TAB}, button`)).toEqual([])
      // from the last to the first: each is touched where it lies, without scrolling the bar to it
      for (let index = count - 1; index >= 0; index--) {
        const box = await all.nth(index).boundingBox()
        if (!box) throw new Error('the tab is not drawn')
        await editor.page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
        await expect
          .poll(() => all.nth(index).evaluate((e) => /_NavItem--active_/.test(e.parentElement?.className ?? '')), {
            message: `tab ${index + 1} is the open one`,
          })
          .toBe(true)
        await editor.still()
        expect(await editor.barFaults('[class*="_PuckLayout-nav_"]', `${TAB}, button`), `with tab ${index + 1} open`).toEqual([])
      }
    })

// Text at 200%, and the page at 200% in a window of 390 px, both in the browser of a computer: other parts of this page are
// wider than the screen there, for which a phone would shrink the page and every place on it.
// The buttons may stand in more than one row here.
for (const size of [
  { width: 320, height: TALL, text: 32 },
  { width: 390, height: TALL, text: 32 },
  { width: 430, height: TALL, text: 32 },
  { width: 195, height: TALL / 2, zoomed: true },
])
  for (const lang of ['en', 'zh-CN'] as const)
    for (const open of [false, true])
      test(`${size.width} ${lang} ${size.text ? 'text' : 'page'} at 200%: every button of the header is whole and can be clicked, panel ${open ? 'open' : 'closed'}`, async ({
        onPhone,
      }) => {
        const editor = await onPhone({ ...size, lang })
        const { page } = editor
        // Undo and Redo answer only after a change; it is made while the canvas still has its full height
        const count = await editor.sections().count()
        await editor.sections().first().click()
        await page.frameLocator('#preview-frame').getByRole('button', { name: WORDS[lang].copy }).first().click()
        await expect(editor.sections()).toHaveCount(count + 1)
        if (open) await editor.openPanel('blocks')
        else expect((await page.locator(PANEL).boundingBox())?.height ?? 0, 'the panel is closed').toBeLessThan(5)
        await editor.toEditor()

        expect(await editor.barFaults(HEADER, HEADER_PARTS)).toEqual([])
        await editor.expectAllAtHand()
        expect(await editor.faults('preview'), 'Preview').toEqual([])
        for (const control of ['save', 'preview', 'publish'] as const) expect(await editor.clickLandsOn(control)).toMatch(WORDS[lang][control])
        await editor.touch('undo')
        await expect(editor.sections()).toHaveCount(count)
        await editor.toEditor()
        await editor.touch('redo')
        await expect(editor.sections()).toHaveCount(count + 1)
      })

// A phone of 390x664 whose page is zoomed to 200%: 195 px wide and 332 px high. Its header takes two rows, and still nobody may
// be shut in: what closes a panel or makes it small again has to come under a finger.
for (const lang of ['en', 'zh-CN'] as const) {
  const small = { width: 195, height: 332, zoomed: true, lang }

  test(`195x332 ${lang}: the enlarged panel can be made small again with a finger`, async ({ onPhone }) => {
    const editor = await onPhone(small)
    await editor.begin('enlarged')
    await editor.swipeToAndTouch(editor.page.locator(ENLARGE), 'the button that makes the panel small')
    await expect.poll(() => editor.isOpen('isExpanded'), { message: 'the panel is small again' }).toBe(false)
    expect(await editor.isOpen('leftSideBarVisible'), 'and still open').toBe(true)
  })

  test(`195x332 ${lang}: with the panel enlarged every tab works, and the open one closes it`, async ({ onPhone }) => {
    const editor = await onPhone(small)
    await editor.begin('enlarged')
    await everyTabWorks(editor)
  })

  test(`195x332 ${lang}: with the settings open every tab is whole and works, and the open one closes them`, async ({ onPhone }) => {
    const editor = await onPhone(small)
    await editor.begin('settings')
    await everyTabWorks(editor)
  })

  test(`195x332 ${lang}: with the panel closed every tab is whole and opens its own`, async ({ onPhone }) => {
    const editor = await onPhone(small)
    await editor.begin('closed')
    for (const [index, tab] of (await editor.page.locator(TAB).all()).entries()) {
      await editor.swipeToAndTouch(tab, `tab ${index + 1}`)
      await expect.poll(() => editor.isOpen('leftSideBarVisible'), { message: `tab ${index + 1} opens a panel` }).toBe(true)
      expect(await tab.evaluate((e) => e.parentElement?.className), 'its own').toMatch(/_NavItem--active_/)
      // closed again without a finger: that is the test above
      await tab.evaluate((e: HTMLElement) => e.click())
      await expect.poll(() => editor.isOpen('leftSideBarVisible')).toBe(false)
      await editor.toEditor()
    }
  })

  test(`390x664 ${lang} text at 200%: with the settings open the page is still seen, and the header is whole`, async ({ onPhone }) => {
    const editor = await onPhone({ width: 390, height: 664, text: 32, lang })
    await editor.begin('settings')
    expect(await editor.barFaults(HEADER, HEADER_PARTS)).toEqual([])
    await editor.expectAllAtHand()
    let most = await editor.seen('#preview-frame')
    // the page may have to be moved up for it
    for (let turn = 0; turn < 4 && most < 60; turn++) {
      await editor.swipe({ x: 195, y: [500, 330, 600, 200][turn] as number }, { x: 0, y: -150 })
      most = Math.max(most, await editor.seen('#preview-frame'))
    }
    expect(most, 'px of the page that are seen').toBeGreaterThanOrEqual(60)
  })

  for (const state of ['closed', 'settings'] as const)
    test(`390x664 ${lang}: at the normal size the header is one row and the whole editor is in sight at once, panel ${state === 'closed' ? 'closed' : 'open'}`, async ({
      onPhone,
    }) => {
      const editor = await onPhone({ width: 390, height: 664, lang })
      await editor.begin(state)
      expect(await editor.headerRows()).toBe(1)
      expect(await editor.barFaults(HEADER, HEADER_PARTS)).toEqual([])
      // without a swipe: both bars are on the screen together
      expect(await editor.barFaults(NAV, state === 'closed' ? TAB : `${TAB}, button`)).toEqual([])
      await editor.expectAllAtHand()
      const box = await editor.page.locator('[data-editor-full]').evaluate((e) => ({ height: e.offsetHeight, longer: e.scrollHeight - e.clientHeight }))
      expect(box, 'as high as at 2e5ee9997, with nothing of it further down').toEqual({ height: 520, longer: 0 })
    })
}

/** Touches every tab, each time where a finger finds it: it opens its own panel, and touched once more it closes it. */
async function everyTabWorks(editor: PhoneEditor): Promise<void> {
  const tabs = await editor.page.locator(TAB).all()
  expect(tabs).toHaveLength(4)
  const active = (tab: Locator) => tab.evaluate((e) => /_NavItem--active_/.test(e.parentElement?.className ?? ''))
  // the settings, the last one, may be the open one: it comes last
  for (const [index, tab] of tabs.entries()) {
    if ((await active(tab)) && (await editor.isOpen('leftSideBarVisible'))) continue
    await editor.swipeToAndTouch(tab, `tab ${index + 1}`)
    await expect.poll(() => active(tab), { message: `tab ${index + 1} is the open one` }).toBe(true)
    await editor.still()
  }
  await editor.swipeToAndTouch(tabs[3] as Locator, 'the open tab')
  await expect.poll(() => editor.isOpen('leftSideBarVisible'), { message: 'the panel is closed' }).toBe(false)
}

// From 638 px Puck draws its wide header: switches for the side panels, a title, and every button in one row.
// With a mouse the page has a scroll bar that takes some of the width, which a phone and Playwright's own browser do not show.
for (const width of [638, 639, 640, 660, 671, 700])
  for (const lang of ['en', 'zh-CN'] as const)
    for (const hand of ['touch', 'mouse'] as const)
      test(`${width} ${lang} ${hand}: nothing in the header is cut off or overlaps, panels closed and open`, async ({
        playwright,
        launchOptions,
        browser,
        baseURL,
      }) => {
        const own = hand === 'mouse' ? await playwright.chromium.launch({ ...launchOptions, ignoreDefaultArgs: ['--hide-scrollbars'] }) : null
        const context = await (own ?? browser).newContext({
          viewport: { width, height: TALL },
          hasTouch: hand === 'touch',
          isMobile: hand === 'touch',
          ...(own ? { baseURL, ignoreHTTPSErrors: true } : {}),
        })
        try {
          await signIn(context, baseURL, lang)
          const editor = new PhoneEditor(await context.newPage(), lang)
          await editor.openOnPhone(hand === 'touch')
          if (own) expect(await editor.page.evaluate(() => innerWidth - document.documentElement.clientWidth), 'the scroll bar takes room').toBeGreaterThan(5)
          for (const open of [false, true]) {
            const when = `panels ${open ? 'open' : 'closed'}`
            await editor.sidePanels(open)
            expect(await editor.barFaults(HEADER, HEADER_PARTS), when).toEqual([])
            await editor.expectAllAtHand(when)
            expect(await editor.headerRows(), 'one row at the normal text size').toBe(1)
            const publish = await editor.page
              .locator(HEADER)
              .getByRole('button', { name: WORDS[lang].publish })
              .evaluate((e) => {
                const words = document.createRange()
                words.selectNodeContents(e)
                return { words: words.getBoundingClientRect().width, width: e.getBoundingClientRect().width, text: e.textContent?.trim() }
              })
            expect(publish.text, 'Publish shows its label').toMatch(WORDS[lang].publish)
            expect(publish.words, 'in letters that can be read').toBeGreaterThan(20)
            expect(publish.width, `${when}: Publish is no wider than its label and its margins`).toBeLessThanOrEqual(Math.max(TARGET, publish.words + 40) + 1)
          }
        } finally {
          await context.close()
          await own?.close()
        }
      })

// What a wide screen shows today and keeps: the numbers are those of main at f904ecbcd.
for (const { width, height, left, right } of [
  { width: 1024, height: 768, left: 256, right: 256 },
  { width: 1440, height: 900, left: 290, right: 290 },
])
  test(`${width}x${height}: the wide editor is as it was`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height })
    await signIn(context, baseURL, 'en')
    const editor = new PhoneEditor(page, 'en')
    await editor.open()
    await editor.ready()
    const now = await page.locator(BOX).evaluate((box) => {
      const size = (selector: string) => {
        const r = box.querySelector(selector)?.getBoundingClientRect()
        return r ? [Math.round(r.width), Math.round(r.height)] : null
      }
      return {
        header: size('[class*="_PuckLayout-header_"]')?.[1],
        tabs: size('[class*="_PuckLayout-nav_"]')?.[0],
        left: size('[class*="_Sidebar--left_"]')?.[0],
        right: size('[class*="_Sidebar--right_"]')?.[0],
        // in the order in which they stand, with their heights
        controls: [...box.querySelectorAll<HTMLElement>('header button')]
          .filter((b) => b.getClientRects().length > 0)
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
          .map((b) => `${b.textContent?.trim() || b.title} ${Math.round(b.getBoundingClientRect().height)}`),
      }
    })
    expect(now).toEqual({
      header: 73,
      tabs: 68,
      left,
      right,
      controls: ['Toggle left sidebar 32', 'Toggle right sidebar 32', 'undo 29', 'redo 29', 'Save draft 40', 'Preview 40', 'Publish 40'],
    })
  })
