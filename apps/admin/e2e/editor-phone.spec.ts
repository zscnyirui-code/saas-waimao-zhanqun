// Real-browser acceptance of the full editor (Puck) on a phone: Undo, Redo and Publish stay on the screen, whether the
// panel under the canvas is open or not.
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
import { type BrowserContext, test as base, expect, type Locator, type Page } from '@playwright/test'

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
const ALWAYS = ['undo', 'redo', 'publish'] as const
/** may stand in a menu */
const LESS_OFTEN = ['save', 'preview'] as const
type Control = (typeof ALWAYS)[number] | (typeof LESS_OFTEN)[number]

const WIDTHS = [320, 360, 390, 430] as const
const TALL = 844
/** the same phone with its keyboard up */
const SHORT = 500
const TARGET = 44
const BOX = '[class*="_PuckLayout-inner_"]'
const PANEL = '[class*="_Sidebar--left_"]'
const CANVAS = '[class*="_PuckCanvas_"]'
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

  async openOnPhone(): Promise<void> {
    await this.open()
    // a phone begins with the list; the full editor is one button away
    await this.page.getByRole('button', { name: WORDS[this.lang].visual, exact: true }).tap({ timeout: 45_000 })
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
    await this.page.locator(BOX).evaluate((box) => box.scrollIntoView({ block: 'start', behavior: 'instant' }))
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

  async expectAllAtHand(): Promise<void> {
    const faults: Partial<Record<Control, string[]>> = {}
    for (const control of ALWAYS) faults[control] = await this.faults(control)
    expect(faults, 'Undo, Redo and Publish are on the screen, uncovered and large enough').toEqual({ undo: [], redo: [], publish: [] })
  }

  /** A finger on the middle of the control, wherever that is: no scrolling to it, no waiting for it to be free */
  async touch(control: Control): Promise<void> {
    expect(await this.faults(control), `${control} can be touched`).toEqual([])
    const spot = (await this.spots(control)).find((s) => s.meets === 'itself') as Spot
    await this.page.touchscreen.tap(spot.left + spot.width / 2, spot.top + spot.height / 2)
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
}

const test = base.extend<{ onPhone: (phone: Phone) => Promise<PhoneEditor> }>({
  onPhone: async ({ browser, baseURL }, use) => {
    const contexts: BrowserContext[] = []
    await use(async ({ width, height, lang }) => {
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true })
      contexts.push(context)
      await signIn(context, baseURL, lang)
      const editor = new PhoneEditor(await context.newPage(), lang)
      await editor.openOnPhone()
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

  test(`${name}: Undo, Redo and Publish are at hand with the panel closed`, async ({ onPhone }) => {
    const editor = await onPhone(phone)
    await editor.expectAllAtHand()
    await editor.expectNoSidewaysScroll()
  })

  test(`${name}: Undo, Redo and Publish stay at hand with the settings open, over a canvas that can be used`, async ({ onPhone }) => {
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
    for (const control of LESS_OFTEN)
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
