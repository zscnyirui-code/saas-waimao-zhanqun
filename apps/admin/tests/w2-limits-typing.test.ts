// @vitest-environment happy-dom
// Typing and pasting at the limit of a text, in the settings beside the page and on the page itself. Length is what the schema
// counts: `string.length`, so an emoji is two or more; an emoji that does not fit whole is left out whole.
// Counter rule: shown once the text has at least max(80 % of the limit, limit - 10) characters. Limit 80: from 70. Limit 30: from 24.
// For the implementer:
//   [data-text-count]: the counter, holding "70/80"; the field names it in aria-describedby; it is no live region. Over the limit
//   it says by how much: "5 characters too long" / "超出 5 个字符". On the page it may stand anywhere in the window or the canvas.
//   What was cut is said in a visible role="status" that names the limit: "… cut … 80 …" / "… 截 … 80 …", until the text changes again.
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeEditor, content, loadParts, openEditor, select, settle, store } from './c3-pr2299-window.ts'
import {
  ADDRESS,
  backspace,
  browserLineBreaks,
  clipboard,
  compose,
  cursor,
  defOf,
  type Field,
  fieldsIn,
  fieldWith,
  insert,
  type Lang,
  notTaken,
  panel,
  paste,
  seen,
  type,
  unfold,
} from './w2-limits-kit.ts'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: vi.fn(), previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/canvas-site-action', () => ({ canvasSiteAction: async () => null }))
vi.mock('@/app/editor/photo-actions', () => ({ editorPhotosAction: async () => [] }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))

const SMILE = '\u{1F600}'
const a = (length: number) => 'a'.repeat(length)
/** A lone half of a surrogate pair */
const HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
const block = (type: string, props: object) => ({ type, props: { ...structuredClone(defOf(type).defaults as object), ...props, id: type } })
/** The same rule for each kind of field: one line, several lines, an entry of a list, a button, the words of a picture, a list of words */
const PLACES = {
  line: { limit: 80, make: (words: string) => block('VariantSelector', { title: words }), now: (p: never) => (p as { title: string }).title },
  lines: { limit: 400, make: (words: string) => block('InquiryForm', { consentText: words }), now: (p: never) => (p as { consentText: string }).consentText },
  entry: {
    limit: 140,
    make: (words: string) => block('FeatureStrip', { items: [{ icon: 'award', title: 'One', text: words }] }),
    now: (p: never) => (p as { items: { text: string }[] }).items[0]?.text,
  },
  button: {
    limit: 40,
    make: (words: string) => block('Button', { action: { label: words, link: { kind: 'inquiry' } } }),
    now: (p: never) => (p as { action: { label: string } }).action.label,
  },
  picture: {
    limit: 200,
    make: (words: string) => block('Image', { image: { assetId: '55555555-5555-4555-8555-555555555555', alt: words } }),
    now: (p: never) => (p as { image: { alt: string } }).image.alt,
  },
  words: { limit: 60, make: (words: string) => block('DataTable', { headers: [words], rows: [] }), now: (p: never) => (p as { headers: string[] }).headers[0] },
}
type Place = keyof typeof PLACES
const KINDS = Object.keys(PLACES) as Place[]

/** Opens the settings at a text that holds these words */
async function open(place: Place, words: string, uiLocale: Lang = 'en') {
  const { limit, make, now } = PLACES[place]
  await openEditor({ page: { root: { props: { title: 'Home' } }, content: [make(words)] }, locale: uiLocale, props: { persisted: undefined, uiLocale } })
  await select(0)
  await unfold()
  // found again after each change by what it holds
  const field = (held = now(content()[0]?.props as never) as string): Field => fieldWith(held)
  return { limit, field, stored: () => now(content()[0]?.props as never) as string }
}
const step = async (way: 'back' | 'forward') => {
  await act(async () => store().history[way]())
  await settle()
}
const counter = () => seen('[data-text-count]', panel()).join('')
const CUT: Record<Lang, (limit: number) => RegExp> = {
  en: (limit) => new RegExp(`(?=.*\\b${limit}\\b)(?=.*\\b(cut|shortened|left out)\\b)`, 'is'),
  'zh-CN': (limit) => new RegExp(`(?=.*(?<!\\d)${limit}(?!\\d))(?=.*[截剪裁删])`, 's'),
}
const said = (limit: number, lang: Lang = 'en') => seen('[role="status"]').filter((words) => CUT[lang](limit).test(words)).length

beforeAll(loadParts, 60_000)
beforeEach(() => vi.stubGlobal('fetch', async () => new Response(null, { status: 404 })))
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

describe.each(KINDS)('settings, %s', (place) => {
  it('stops at the limit, and keeps what stands behind the cursor', async () => {
    const { limit, field, stored } = await open(place, a(PLACES[place].limit - 2))
    await cursor(field(), 'end')
    await type(field(), 'bcd')
    expect(stored()).toBe(`${a(limit - 2)}bc`)
    expect(field().value).toBe(stored())
    await cursor(field(), 3)
    await type(field(), 'z')
    expect(stored()).toBe(`${a(limit - 2)}bc`)
  })

  it('a paste that fits is whole and nothing is said; one more is cut, which is said until the text changes', async () => {
    const { limit, field, stored } = await open(place, 'old')
    await cursor(field(), 'all')
    await paste(field(), a(limit))
    expect(stored()).toBe(a(limit))
    expect(said(limit)).toBe(0)
    await cursor(field(), 'all')
    await paste(field(), `${a(limit - 1)}bc`)
    expect(stored()).toBe(`${a(limit - 1)}b`)
    expect(said(limit)).toBe(1)
    await cursor(field(), 'end')
    await backspace(field())
    expect(stored()).toBe(a(limit - 1))
    expect(said(limit)).toBe(0)
  })

  it('shows a text that is too long whole, says by how much, and lets it be shortened', async () => {
    const { limit, field, stored } = await open(place, `${a(PLACES[place].limit)}12345`)
    expect(field().value).toBe(`${a(limit)}12345`)
    expect(stored()).toBe(`${a(limit)}12345`)
    expect(counter()).toMatch(/\b5\b.*too long|too long.*\b5\b/is)
    await cursor(field(), 2)
    await type(field(), 'z')
    expect(stored()).toBe(`${a(limit)}12345`)
    await cursor(field(), 'end')
    await backspace(field())
    expect(stored()).toBe(`${a(limit)}1234`)
    expect(counter()).toMatch(/\b4\b/)
    await cursor(field(), 'all')
    await insert(field(), 'short')
    expect(stored()).toBe('short')
    expect(counter()).toBe('')
  })

  it('says once why a letter is not taken while the text is too long, until it is made shorter', async () => {
    const { limit, field, stored } = await open(place, a(PLACES[place].limit + 5))
    const input = field()
    await cursor(input, 2)
    await notTaken({ key: () => insert(input, 'b'), words: () => input.value, within: () => [panel()], limit })
    expect(stored()).toBe(a(limit + 5))
    await cursor(input, 'end')
    await backspace(input)
    await settle()
    expect(stored()).toBe(a(limit + 4))
    expect(seen('[role="status"]', panel()).filter(Boolean)).toEqual([])
  })

  it('counts near the limit only, and is read with the field, not after every key', async () => {
    const { limit: most } = PLACES[place]
    const from = Math.max(Math.ceil(most * 0.8), most - 10)
    const { limit, field } = await open(place, a(from - 2))
    await cursor(field(), 'end')
    await type(field(), 'b')
    expect(counter()).toBe('')
    await type(field(), 'b')
    expect(counter()).toMatch(new RegExp(`(?<!\\d)${from}\\s*/\\s*${limit}(?!\\d)`))
    const shown = panel().querySelector('[data-text-count]') as HTMLElement
    const named = (field().getAttribute('aria-describedby') ?? '').split(/\s+/).map((id) => id && document.getElementById(id))
    expect(named.some((one) => one && (one === shown || one.contains(shown)))).toBe(true)
    expect(shown.closest('[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])')).toBeNull()
    const live = () => [...panel().querySelectorAll('[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])')].map((one) => one.textContent)
    const before = live()
    await type(field(), 'b')
    expect(counter()).toContain(String(from + 1))
    expect(live()).toEqual(before)
  })
})

describe('settings', () => {
  it('a short field counts from 80 % on', async () => {
    await openEditor({ page: { root: { props: { title: 'Home' } }, content: [block('InquiryForm', { submitLabel: a(23) })] }, props: { persisted: undefined } })
    await select(0)
    expect(counter()).toBe('')
    await cursor(fieldWith(a(23)), 'end')
    await type(fieldWith(a(23)), 'a')
    expect(counter()).toMatch(/24\s*\/\s*30/)
  })

  it('never halves an emoji, typed or pasted', async () => {
    const { field, stored } = await open('line', a(79))
    await cursor(field(), 'end')
    await insert(field(), SMILE)
    expect(stored()).toBe(a(79))
    await cursor(field(), 'all')
    await paste(field(), `${a(79)}${SMILE}`)
    expect(stored()).toBe(a(79))
    expect(said(80)).toBe(1)
    await cursor(field(), 'all')
    await paste(field(), `${a(78)}${SMILE}`)
    expect(stored()).toBe(`${a(78)}${SMILE}`)
    expect(stored()).not.toMatch(HALF)
  })

  it('cuts what is pasted in the middle, not what stands behind it', async () => {
    const { field, stored } = await open('line', `${a(39)}${'b'.repeat(39)}`)
    await cursor(field(), 39)
    await paste(field(), 'XYZ')
    expect(stored()).toBe(`${a(39)}XY${'b'.repeat(39)}`)
    expect(said(80)).toBe(1)
  })

  it.each(['line', 'lines'] as const)('leaves a Chinese keyboard alone until the words are picked (%s)', async (place) => {
    const { limit, field, stored } = await open(place, a(PLACES[place].limit - 2))
    const input = field()
    await cursor(input, 'end')
    // what it shows meanwhile is not touched
    expect(await compose(input, 'n', 'nihao', 'nihaoshijie')).toEqual(['n', 'nihao', 'nihaoshijie'].map((step) => a(limit - 2) + step))
    await cursor(input, 'all')
    await insert(input, a(limit - 2))
    await cursor(input, 'end')
    await compose(input, 'nihaoshijie', '你好世界')
    expect(stored()).toBe(`${a(limit - 2)}你好`)
    expect(input.value).toBe(stored())
    // nothing is cut unsaid
    expect(said(limit)).toBe(1)
  })

  it('says it in Chinese', async () => {
    const { field } = await open('line', `${a(80)}12345`, 'zh-CN')
    expect(counter()).toMatch(/(?=.*(?<!\d)5(?!\d))(?=.*(超|过长|太长))/s)
    await cursor(field(), 'all')
    await paste(field(), a(81))
    expect(said(80, 'zh-CN')).toBe(1)
  })

  it.each([
    ['lines', `${a(190)}\r\n${'b'.repeat(190)}\r\nend`, /^a{190}\n?b{5}(x+)b{185}\n?end$/, 196],
    ['line', `${a(35)}\n${'b'.repeat(35)}`, /^a{35}\n?b{5}(x+)b{30}$/, 40],
    ['line', `${a(35)}\r\n${'b'.repeat(35)}`, /^a{30}(x+)a{5}\n?b{35}$/, 30],
  ] as const)('%s with a stored line break: a cut paste leaves all that stands behind it', async (place, words, whole, at) => {
    const back = browserLineBreaks()
    try {
      const { limit, stored } = await open(place, words)
      const input = fieldsIn(panel()).find((one) => one.value.startsWith('aaaa')) as Field
      await cursor(input, at)
      await paste(input, 'x'.repeat(60))
      const kept = stored().replace(/\r/g, '')
      expect(kept).toMatch(whole)
      // filled up, give or take the breaks that a browser does not show
      expect(whole.exec(kept)?.[1]?.length).toBeGreaterThanOrEqual(limit - words.length)
      expect(stored().length).toBeLessThanOrEqual(limit)
      expect(said(limit)).toBe(1)
    } finally {
      back()
    }
  })

  it.each(['insert', 'paste'] as const)('a text that is too long takes a change that makes it shorter as it is (%s)', async (how) => {
    const { field, stored } = await open('line', `lights ${a(78)}`)
    const input = field()
    await act(async () => {
      input.focus()
      input.setSelectionRange(0, 6)
    })
    await (how === 'paste' ? paste(input, 'LED') : insert(input, 'LED'))
    expect(stored()).toBe(`LED ${a(78)}`)
    expect(said(80)).toBe(0)
  })

  // what alone fits the field and makes the text shorter goes in whole; words that alone do not fit are cut so that the page fits
  it.each([
    [80, 130, 0],
    [81, 80, 1],
    [100, 80, 1],
  ] as const)('%i characters over 250 of a text that is too long', async (count, length, messages) => {
    for (const how of [paste, insert]) {
      const { field, stored } = await open('line', `${'k'.repeat(50)}${a(250)}`)
      const input = field()
      await act(async () => {
        input.focus()
        input.setSelectionRange(50, 300)
      })
      await how(input, 'n'.repeat(count))
      await settle()
      expect(stored()).toBe('k'.repeat(50) + 'n'.repeat(length - 50))
      expect(input.value).toBe(stored())
      expect(said(80)).toBe(messages)
      await closeEditor()
    }
  })

  it('says that an address was cut, also when the spaces around it are not stored', async () => {
    await openEditor({
      page: { root: { props: { title: 'Home' } }, content: [block('Button', { action: { label: 'Go', link: { kind: 'url', href: ADDRESS } } })] },
      props: { persisted: undefined },
    })
    await select(0)
    const input = fieldWith(ADDRESS)
    await cursor(input, 'all')
    await paste(input, `${ADDRESS}${a(1980)}${' '.repeat(20)}more`)
    const { href } = (content()[0]?.props.action as { link: { href: string } }).link
    expect(href).toBe(`${ADDRESS}${a(1980)}`)
    expect(said(2000)).toBe(1)
  })

  // happy-dom has no layout: that the words come into a place kept for them is all that can be seen here
  it.each(KINDS)('what is said of a cut moves nothing below it (%s)', async (place) => {
    const { limit, field } = await open(place, 'old')
    const before = new Set(document.querySelectorAll('*'))
    await cursor(field(), 'all')
    await paste(field(), a(limit + 1))
    const words = [...panel().querySelectorAll<HTMLElement>('[role="status"]')].find((one) => CUT.en(limit).test(one.textContent ?? ''))
    expect(words).toBeDefined()
    // out of the flow itself, or inside something that was there before and has a height
    const above: HTMLElement[] = []
    for (let one = words as HTMLElement; above.length === 0 || !before.has(above.at(-1) as Element); one = one.parentElement as HTMLElement) above.push(one)
    const home = above.at(-1) as HTMLElement
    const floats = above.some((one) => /(^|\s)(absolute|fixed)(\s|$)/.test(one.className) || /absolute|fixed/.test(one.style.position))
    expect(floats || /(^|\s)(min-)?h-/.test(home.className) || Boolean(home.style.minHeight || home.style.height)).toBe(true)
  })

  it('undo and redo go over a cut', async () => {
    const { field, stored } = await open('line', 'old')
    await settle(400)
    await cursor(field(), 'all')
    await paste(field(), a(90))
    await settle(400)
    expect(stored()).toBe(a(80))
    await step('back')
    expect([stored(), field().value, said(80)]).toEqual(['old', 'old', 0])
    await step('forward')
    expect([stored(), field().value]).toEqual([a(80), a(80)])
  })

  it('a text within its limit is stored as it is typed, and nothing else shows', async () => {
    const { field, stored } = await open('line', 'Sizes')
    await cursor(field(), 'end')
    await type(field(), `  & "colors" ${SMILE} `)
    expect(stored()).toBe(`Sizes  & "colors" ${SMILE} `)
    expect(counter()).toBe('')
    expect(panel().querySelector('[role="status"], [role="alert"]')).toBeNull()
  })
})

// ---------------------------------------------------------------- on the page

describe('on the page (Hero headline, 90)', () => {
  const frame = () => document.querySelector('iframe')?.contentDocument as Document
  const typing = () => {
    const found = frame().querySelector<HTMLElement>('[data-ec-typing]')
    if (!found) throw new Error('no words are being typed over')
    return found
  }
  const fire = async (target: Element, kind: string, state: object = {}) => {
    const { Event: FrameEvent } = frame().defaultView as unknown as { Event: typeof Event }
    const event = Object.defineProperties(
      new FrameEvent(kind, { bubbles: true, cancelable: true }),
      Object.fromEntries(Object.entries(state).map(([key, value]) => [key, { value }])),
    )
    let free = true
    await act(async () => {
      free = target.dispatchEvent(event)
    })
    return free
  }
  const headline = () => content()[0]?.props.headline as string
  const start = async (words: string) => {
    await openEditor({
      page: { root: { props: { title: 'Home' } }, content: [block('Hero', { headline: words })] },
      props: { persisted: undefined },
    })
    const title = () => frame()?.querySelector('h1')
    await vi.waitFor(() => expect(title()?.textContent).toBe(words))
    await settle(200)
    await fire(title() as Element, 'click', { clientX: 0, clientY: 0 })
    Object.assign(frame(), {
      execCommand: (_name: string, _ui: boolean, more: string) => {
        typing().append(more)
        return true
      },
    })
  }
  const write = async (letters: string) => {
    if (!(await fire(typing(), 'beforeinput', { data: letters, inputType: 'insertText', isComposing: false }))) return
    typing().append(letters)
    await fire(typing(), 'input', { data: letters, inputType: 'insertText', isComposing: false })
  }
  const finish = async () => {
    await fire(typing(), 'keydown', { key: 'Enter' })
    await settle()
  }
  const everywhere = (selector: string) => [...seen(selector), ...seen(selector, frame())]
  const cut = () => everywhere('[role="status"]').filter((words) => CUT.en(90).test(words)).length

  it('stops at the limit and shows the counter near it', async () => {
    await start(a(78))
    await write('b')
    expect(everywhere('[data-text-count]').join('')).toBe('')
    await write('b')
    expect(everywhere('[data-text-count]').join(' ')).toMatch(/80\s*\/\s*90/)
    for (const letter of 'bbbbbbbbbbbb') await write(letter)
    await finish()
    expect(headline()).toBe(`${a(78)}${'b'.repeat(12)}`)
  })

  it.each([
    ['one more', 'bcd', 'bc', 1],
    ['what fits', 'bc', 'bc', 0],
    ['an emoji that fits only in half', `b${SMILE}`, 'b', 1],
  ] as const)('a paste of %s', async (_what, pasted, kept, messages) => {
    await start(a(88))
    await fire(typing(), 'paste', { clipboardData: clipboard(pasted) })
    await settle()
    expect(cut()).toBe(messages)
    await finish()
    expect(headline()).toBe(a(88) + kept)
  })

  it('cuts the words of a Chinese keyboard after they are picked, and says so', async () => {
    await start(a(88))
    await fire(typing(), 'compositionstart')
    typing().append('nihaoshijie')
    await fire(typing(), 'input', { isComposing: true })
    expect(typing().textContent).toBe(`${a(88)}nihaoshijie`)
    typing().textContent = `${a(88)}你好世界`
    await fire(typing(), 'compositionend', { data: '你好世界' })
    await settle()
    expect(cut()).toBe(1)
    await finish()
    expect(headline()).toBe(`${a(88)}你好`)
  })

  it('says once why a letter is not taken while the text is too long, until it is made shorter', async () => {
    await start(a(95))
    await notTaken({ key: () => write('b'), words: () => typing().textContent ?? '', within: () => [frame().body], limit: 90 })
    typing().textContent = a(94)
    await fire(typing(), 'input', { inputType: 'deleteContentBackward', isComposing: false })
    expect(seen('[role="status"]', frame()).filter(Boolean)).toEqual([])
    await finish()
    expect(headline()).toBe(a(94))
  })

  /** Selects a part of the words, and lets the browser's own command put words in place of what is selected */
  const choose = async (from: number, to: number) => {
    const words = typing().textContent ?? ''
    await act(async () => {
      const text = frame().createTextNode(words)
      typing().replaceChildren(text)
      frame().getSelection()?.setBaseAndExtent(text, from, text, to)
    })
    expect(frame().getSelection()?.toString()).toBe(words.slice(from, to))
    Object.assign(frame(), {
      execCommand: (_name: string, _ui: boolean, more: string) => {
        typing().textContent = words.slice(0, from) + more + words.slice(to)
        return true
      },
    })
  }

  it('in a text that is too long and stays so, a shorter word goes over a longer one as it is', async () => {
    await start(`${a(40)}industrial${a(60)}`)
    await choose(40, 50)
    await fire(typing(), 'paste', { clipboardData: clipboard('street') })
    await settle()
    expect(cut()).toBe(0)
    await finish()
    expect(headline()).toBe(`${a(40)}street${a(60)}`)
  })

  it.each([
    [90, 140, 0],
    [91, 90, 1],
    [120, 90, 1],
  ] as const)('%i characters over 250 of a text that is too long', async (count, length, messages) => {
    await start(`${'k'.repeat(50)}${a(250)}`)
    await choose(50, 300)
    await fire(typing(), 'paste', { clipboardData: clipboard('n'.repeat(count)) })
    await settle()
    expect(cut()).toBe(messages)
    await finish()
    expect(headline()).toBe('k'.repeat(50) + 'n'.repeat(length - 50))
  })

  it('a text that is too long already is shown whole and can be made shorter step by step', async () => {
    await start(a(95))
    expect(typing().textContent).toBe(a(95))
    typing().textContent = a(92)
    await fire(typing(), 'input', { inputType: 'deleteContentBackward', isComposing: false })
    await finish()
    expect(headline()).toBe(a(92))
  })
})
