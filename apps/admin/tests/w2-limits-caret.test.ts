// @vitest-environment happy-dom
// Writing in the middle of a text. The page answers after the key, so a field that shows the page's old text until then throws the
// cursor to the end: "Hello world" with XYZ typed after "Hello" became "HelloX worldYZ". Every key here goes to the SAME element at
// the cursor it has, as in a browser. Easy editor, advanced editor (page settings), and the phone editor on a page that answers late.
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SimpleMode } from '@/app/editor/simple-mode'
import { closeEditor, content, loadParts, openEditor, select, settle, store } from './c3-pr2299-window.ts'
import { ADDRESS, backspace, burst, compose, cursor, defOf, type Field, fieldWith, insert, paste, type, unfold } from './w2-limits-kit.ts'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: vi.fn(), previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/canvas-site-action', () => ({ canvasSiteAction: async () => null }))
vi.mock('@/app/editor/photo-actions', () => ({ editorPhotosAction: async () => [] }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))

type Block = { type: string; props: Record<string, unknown> }
const block = (kind: string, props: object, id = kind): Block => ({ type: kind, props: { ...structuredClone(defOf(kind).defaults as object), ...props, id } })
const START = 'Hello big world'
const PHOTO = { assetId: '55555555-5555-4555-8555-555555555555', alt: START }

const inSettings = async (one: Block, held = START) => {
  await openEditor({ page: { root: { props: { title: 'Home' } }, content: [one] }, props: { persisted: undefined } })
  await select(0)
  await unfold()
  return { input: fieldWith(held), stored: () => JSON.stringify(content()[0]) }
}
const ofPage = async (key: 'title' | 'description') => {
  await openEditor({
    page: { root: { props: { title: 'Home', description: 'About', [key]: START } }, content: [] },
    view: 'advanced',
    props: { persisted: undefined },
  })
  return { input: fieldWith(START), stored: () => JSON.stringify((store().state.data as unknown as { root: unknown }).root) }
}

const LATE = 40
let closePhone = async () => {}
let show: (next: PageData) => void = () => {}
function Phone({ first, onChange }: { first: PageData; onChange: (next: PageData) => void }) {
  const [now, setNow] = useState(first)
  show = setNow
  return h(SimpleMode, { page: now, locale: 'en', requiredBlockIds: [], onChange })
}
/** The phone editor in a page that takes each change in, but shows it only after a while */
const onPhone = async (one: Block) => {
  let page = { root: { props: { title: 'Home' } }, content: [one] } as unknown as PageData
  const change = (next: PageData) => {
    page = next
    setTimeout(() => act(async () => show(next)), LATE)
  }
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  closePhone = async () => act(async () => root.unmount())
  await act(async () =>
    root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never, h(Phone, { first: page, onChange: change }))),
  )
  const toggle = () => act(async () => host.querySelector<HTMLElement>(`[aria-controls="edit-${one.type}"]`)?.click())
  await toggle()
  return { input: fieldWith(START, host), stored: () => JSON.stringify(page.content[0]), toggle, change }
}

const PLACES: Record<string, () => Promise<{ input: Field; stored: () => string }>> = {
  'one line': () => inSettings(block('VariantSelector', { title: START })),
  'several lines': () => inSettings(block('InquiryForm', { consentText: START })),
  'an entry of a list': () => inSettings(block('FeatureStrip', { items: [{ icon: 'award', title: 'One', text: START }] })),
  'a formatted answer': () => inSettings(block('Faq', { items: [{ question: 'Q?', answer: { blocks: [{ type: 'p', children: [{ text: START }] }] } }] })),
  'a button': () => inSettings(block('Button', { action: { label: START, link: { kind: 'inquiry' } } })),
  'the words of a picture': () => inSettings(block('Image', { image: PHOTO })),
  'a list of words': () => inSettings(block('DataTable', { headers: [START], rows: [] })),
  'the page title': () => ofPage('title'),
  'the page description': () => ofPage('description'),
  'one line on a phone': () => onPhone(block('VariantSelector', { title: START })),
  'several lines on a phone': () => onPhone(block('InquiryForm', { consentText: START })),
}

beforeAll(loadParts, 60_000)
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }))
})
afterEach(async () => {
  await closePhone()
  closePhone = async () => {}
  await closeEditor()
  vi.unstubAllGlobals()
})

const range = (input: Field, from: number, to = from) =>
  act(async () => {
    input.focus()
    input.setSelectionRange(from, to)
  })

describe.each(Object.keys(PLACES))('%s', (place) => {
  it('takes keys where the cursor is', { timeout: 30_000 }, async () => {
    const { input, stored } = await (PLACES[place] as (typeof PLACES)[string])()
    const faults: string[] = []
    const check = async (what: string, words: string, caret: number, change: () => Promise<unknown>) => {
      await settle(LATE + 40)
      await cursor(input, 'all')
      await paste(input, START)
      await settle(LATE + 40)
      await change()
      const now = `${input.value}|${input.selectionStart}`
      await settle(LATE + 40)
      for (const [when, got] of [
        ['at once', now],
        ['later', `${input.value}|${input.selectionStart}`],
      ])
        if (got !== `${words}|${caret}`) faults.push(`${what}, ${when}: ${got}`)
      if (!stored().includes(JSON.stringify(words))) faults.push(`${what}: the page does not hold "${words}"`)
      if (!input.isConnected) faults.push(`${what}: the field was replaced by another`)
    }
    await check('typed', 'HelloXYZ big world', 8, async () => {
      await range(input, 5)
      await type(input, 'XYZ')
    })
    await check('typed fast', 'HelloXYZ big world', 8, async () => {
      await range(input, 5)
      await burst(input, 'XYZ')
    })
    await check('deleted', 'Hello  world', 6, async () => {
      await range(input, 9)
      for (let n = 0; n < 3; n++) await backspace(input)
    })
    await check('replaced', 'Hello red world', 9, async () => {
      await range(input, 6, 9)
      await type(input, 'red')
    })
    await check('pasted', 'Hello very big world', 11, async () => {
      await range(input, 6)
      await paste(input, 'very ')
    })
    await check('in Chinese', 'Hel你xlo big world', 5, async () => {
      await range(input, 3)
      await compose(input, 'n', 'ni', '你')
      await type(input, 'x')
    })
    expect(faults).toEqual([])
  })
})

describe('changes from elsewhere', () => {
  const two = [block('VariantSelector', { title: START }, 'a'), block('VariantSelector', { title: 'Second' }, 'b')]
  const openTwo = async () => {
    await openEditor({ page: { root: { props: { title: 'Home' } }, content: structuredClone(two) }, props: { persisted: undefined } })
    await select(0)
    return fieldWith(START)
  }
  const titles = () => content().map((one) => one.props.title)
  const replace = (title: string) =>
    store().dispatch({ type: 'replace', destinationIndex: 0, destinationZone: 'root:default-zone', data: block('VariantSelector', { title }, 'a') })

  it('are shown in the field that is being written in: undo, redo and a new text', async () => {
    const input = await openTwo()
    await settle(400)
    await range(input, 5)
    await type(input, 'XYZ')
    await settle(400)
    await act(async () => store().history.back())
    await settle()
    expect([fieldWith(START).value, titles()[0]]).toEqual([START, START])
    await act(async () => store().history.forward())
    await settle()
    expect(fieldWith('HelloXYZ big world')).toBeDefined()
    await act(async () => replace('From the AI'))
    await settle()
    expect(titles()).toEqual(['From the AI', 'Second'])
    expect(fieldWith('From the AI')).toBeDefined()
    // also when it puts back what stood there before the last key
    await cursor(fieldWith('From the AI'), 'end')
    await type(fieldWith('From the AI'), '!')
    await act(async () => replace('From the AI'))
    await settle()
    expect(fieldWith('From the AI')).toBeDefined()
  })

  it('no letter is lost, and none crosses over, when another section is opened at once', async () => {
    const input = await openTwo()
    await cursor(input, 'end')
    await act(async () => {
      for (const letter of 'XYZ') {
        const own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
        own?.set?.call(input, input.value + letter)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      input.blur()
      store().dispatch({ type: 'setUi', ui: { itemSelector: { index: 1, zone: 'root:default-zone' } } })
    })
    await settle(300)
    expect(titles()).toEqual([`${START}XYZ`, 'Second'])
    expect(fieldWith('Second')).toBeDefined()
    await select(0)
    expect(fieldWith(`${START}XYZ`)).toBeDefined()
  })

  it('on a phone: no letter is lost when the section is closed at once, and a new text from elsewhere is shown', async () => {
    const { input, stored, toggle, change } = await onPhone(block('VariantSelector', { title: START }))
    await cursor(input, 'end')
    await burst(input, 'XYZ')
    await toggle()
    await settle(LATE * 3)
    expect(stored()).toContain(`"${START}XYZ"`)
    await toggle()
    expect(fieldWith(`${START}XYZ`, document)).toBeDefined()
    change({ root: { props: { title: 'Home' } }, content: [block('VariantSelector', { title: 'From the AI' })] } as unknown as PageData)
    await settle(LATE * 3)
    expect(fieldWith('From the AI', document)).toBeDefined()
  })
})

it('an address keeps the cursor too', async () => {
  const { input, stored } = await inSettings(
    block('Button', { action: { label: 'Go', link: { kind: 'url', href: `${ADDRESS}lamp/big` } } }),
    `${ADDRESS}lamp/big`,
  )
  await range(input, `${ADDRESS}lamp`.length)
  await insert(input, 's')
  await type(input, '/xy')
  expect(input.value).toBe(`${ADDRESS}lamps/xy/big`)
  expect(stored()).toContain(`${ADDRESS}lamps/xy/big`)
})
