// @vitest-environment happy-dom
// Click to edit, block by block: every word and picture a block shows of its own can be clicked, the spot leads to the
// right place in the block's properties, and the markup on the canvas stays the published one throughout.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { BlockDefinition } from '@platform/sitespec'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildCanvasStylesheet, defaultBaseTheme, renderBlockPreview } from '@/editor/block-preview'
import { type CanvasBlock, type CanvasEdit, CanvasEditContext } from '@/editor/canvas-html'
import { applyPropEdit, editableValues, type PropPath, textLimit, valueAt } from '@/editor/inline-edit'

type Props = Record<string, unknown>
const FACT = '11111111-1111-4111-8111-111111111111'
const PHOTO = (n: number) => `00000000-0000-4000-8000-00000000b10${n}`
const def = (type: string) => FULL_BLOCK_REGISTRY.get(type) as BlockDefinition

/** Every free text gets words of its own, so a click that leads to the wrong one shows */
function filled(block: BlockDefinition): Props {
  const props = structuredClone(block.defaults) as Props
  let n = 0
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    for (const [key, value] of Object.entries(node)) {
      if (typeof value !== 'string') {
        visit(value)
        continue
      }
      n += 1
      ;(node as Props)[key] = `Own words ${n}`
      if (!block.props.safeParse(props).success) (node as Props)[key] = value
    }
  }
  visit(props)
  return props
}

const cases = FULL_BLOCK_REGISTRY.list()
  .filter((block) => !block.slots?.length)
  .flatMap((block) => (block.variants ?? [undefined]).map((variant) => ({ block, variant, name: `${block.type} ${variant ?? ''}`.trim() })))

let host: HTMLDivElement
let root: Root
const log: { kind: string; path?: PropPath; words?: string }[] = []
const edit: CanvasEdit = {
  locale: 'en',
  changeText: (_block: CanvasBlock, path, words) => log.push({ kind: 'text', path, words }),
  choosePicture: (_block, path) => log.push({ kind: 'picture', path }),
  chooseProduct: () => log.push({ kind: 'product' }),
  explainFact: () => log.push({ kind: 'fact' }),
}
async function draw(block: BlockDefinition, props: Props, value: CanvasEdit | null = edit, factValues = {}) {
  await act(async () =>
    root.render(
      h(
        CanvasEditContext.Provider,
        { value },
        renderBlockPreview({
          def: block,
          props: { ...props, id: 'b1', _v: block.version },
          locale: 'en',
          factValues,
          required: false,
          depth: 1,
          containerTypes: ['Section', 'Columns', 'Grid'],
          defaultTheme: defaultBaseTheme(),
        }),
      ),
    ),
  )
  return host.querySelector('.ec-html') as HTMLElement
}
const click = (element: Element) => act(async () => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
const press = (element: Element, key: string) => act(async () => element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
const typing = () => host.querySelector('[data-ec-typing]') as HTMLElement | null
function textsOf(box: Element): Text[] {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
  const out: Text[] = []
  while (walker.nextNode()) out.push(walker.currentNode as Text)
  return out
}

/** happy-dom has no layout, so where a click lands in a text is said here */
const pointAt = (offsetNode: Node, offset: number) => Object.assign(document, { caretPositionFromPoint: () => ({ offsetNode, offset }) })
const lyingUnderPointer = (...elements: Element[]) => Object.assign(document, { elementsFromPoint: () => elements })

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  log.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  Object.assign(document, { caretPositionFromPoint: undefined, elementsFromPoint: undefined })
})

describe('every block', () => {
  it.each(cases)('$name: its own words are typed over where they stand, and nothing else changes', async ({ block, variant }) => {
    const props = { ...filled(block), ...(variant ? { _variant: variant } : {}) }
    const plain = (await draw(block, props, null))?.innerHTML
    const box = await draw(block, props)
    expect(box?.innerHTML).toBe(plain)
    if (!box) return

    const own = editableValues(block, props).filter((value) => value.kind === 'text')
    for (const value of own) {
      const node = textsOf(box).find(
        (text) => text.data.includes(value.value) && !/\d/.test(text.data[text.data.indexOf(value.value) + value.value.length] ?? ''),
      )
      // used for something else than words on the page, such as the message a chat opens with
      if (!node) continue
      log.length = 0
      // several texts can share one element: the spot in the text tells them apart
      pointAt(node, node.data.indexOf(value.value) + 1)
      await click(node.parentElement as Element)
      const field = typing() as HTMLElement
      expect(field?.textContent, value.path.join('.')).toBe(value.value)
      field.textContent = 'New'
      await press(field, 'Enter')
      expect(log).toEqual([{ kind: 'text', path: value.path, words: 'New' }])
    }
    // a fold-out that was clicked stays open
    expect(box.innerHTML.replaceAll(' open=""', '')).toBe(plain?.replaceAll(' open=""', ''))
    expect(typing()).toBeNull()
  })

  it('finds words in most blocks, not in none', () => {
    const withWords = new Set(
      cases.filter(({ block }) => editableValues(block, filled(block)).some((value) => value.kind === 'text')).map(({ block }) => block.type),
    )
    expect(withWords.size).toBeGreaterThan(40)
  })
})

describe('what a click reaches', () => {
  it('a paragraph of an article, one stretch of it at a time', async () => {
    const content = { blocks: [{ type: 'p', children: [{ text: 'Plain and ' }, { text: 'bold', bold: true }, { text: ' again' }] }] }
    const box = await draw(def('RichText'), { ...def('RichText').defaults, content })
    await click(box.querySelector('strong') as Element)
    ;(typing() as HTMLElement).textContent = 'strong'
    await press(typing() as Element, 'Enter')
    expect(log).toEqual([{ kind: 'text', path: ['content', 'blocks', 0, 'children', 1, 'text'], words: 'strong' }])
    expect(box.querySelector('p')?.innerHTML).toBe('Plain and <strong>bold</strong> again')
  })

  it('each slide of a carousel, after sliding to it', async () => {
    const media = { kind: 'carousel', images: [1, 2, 3].map((n) => ({ assetId: PHOTO(n), alt: '' })) }
    const box = await draw(def('Hero'), { ...def('Hero').defaults, media })
    const active = () => box.querySelector('.carousel-slide.is-active img') as Element
    await click(active())
    await click(box.querySelector('.carousel-next') as Element)
    await click(active())
    await click(box.querySelector('.carousel-prev') as Element)
    await click(box.querySelector('.carousel-prev') as Element)
    await click(active())
    expect(log.map(({ kind, path }) => [kind, path?.join('.')])).toEqual([
      ['picture', 'media.images.0'],
      ['picture', 'media.images.1'],
      ['picture', 'media.images.2'],
    ])
  })

  it('a picture that lies behind the words', async () => {
    const media = { kind: 'image', image: { assetId: PHOTO(1), alt: '' } }
    const box = await draw(def('Hero'), { ...def('Hero').defaults, _variant: 'full-bleed', media })
    const over = box.querySelector('.hero-inner') as Element
    lyingUnderPointer(over, box.querySelector('img') as Element, box, document.body)
    await click(over)
    expect(log).toEqual([{ kind: 'picture', path: ['media', 'image'] }])
  })

  it('an answer that is folded away, once its question is clicked', async () => {
    const answer = { blocks: [{ type: 'p', children: [{ text: 'In ten days.' }] }] }
    const props = { ...def('Faq').defaults, items: [{ question: 'How long?', answer }] }
    const box = await draw(def('Faq'), props)
    await click(box.querySelector('summary') as Element)
    expect(typing()?.textContent).toBe('How long?')
    await press(typing() as Element, 'Escape')
    expect(box.querySelector('details')?.open).toBe(true)
    // it stays open when the page is drawn with new words
    const again = await draw(def('Faq'), { ...props, items: [{ question: 'How fast?', answer }] })
    expect(again.querySelector('details')?.open).toBe(true)
    await click(again.querySelector('.faq-answer p') as Element)
    expect(typing()?.textContent).toBe('In ten days.')
  })

  it('a confirmed fact only to say that it is one, and the words beside it with it', async () => {
    const props = { ...def('FactoryStats').defaults, items: [{ label: 'Staff', value: { $fact: FACT } }] }
    const box = await draw(def('FactoryStats'), props, edit, { [FACT]: '120 people' })
    expect(box.textContent).toContain('120 people')
    await click(box.querySelector('dd') as Element)
    await click(box.querySelector('dt') as Element)
    expect(log).toEqual([{ kind: 'fact' }, { kind: 'fact' }])
    expect(typing()).toBeNull()
  })

  it('nothing while click editing is off, and links still lead nowhere', async () => {
    const box = await draw(def('CtaBanner'), def('CtaBanner').defaults as Props, null)
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    box.querySelector('h2')?.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(typing()).toBeNull()
    await act(async () => box.querySelector('h2')?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })))
    expect(box.querySelector('[data-ec-edit]')).toBeNull()
  })
})

it('takes the pointer back from Puck, whose styles let it through everything inside a section, only while editing', async () => {
  const cta = def('CtaBanner')
  expect((await draw(cta, cta.defaults as Props)).hasAttribute('data-ec-on')).toBe(true)
  expect((await draw(cta, cta.defaults as Props, null)).hasAttribute('data-ec-on')).toBe(false)
  expect(buildCanvasStylesheet()).toMatch(/\.ec-html\[data-ec-on\] :not\([^)]*\) \{ pointer-events: auto;/)
})

it('does not take the end of a drag for a click', async () => {
  const box = await draw(def('CtaBanner'), def('CtaBanner').defaults as Props)
  const title = box.querySelector('h2') as Element
  const at = (type: string, y: number) =>
    act(async () => title.dispatchEvent(new (type === 'click' ? MouseEvent : PointerEvent)(type, { bubbles: true, cancelable: true, clientX: 10, clientY: y })))
  await at('pointerdown', 10)
  await at('click', 90)
  expect(typing()).toBeNull()
  await at('pointerdown', 10)
  await at('click', 11)
  expect(typing()).not.toBeNull()
})

describe('typing', () => {
  const HEADLINE = { ...def('CtaBanner').defaults, headline: 'Old words' }
  const open = async () => {
    const box = await draw(def('CtaBanner'), HEADLINE)
    await click(box.querySelector('h2') as Element)
    return typing() as HTMLElement
  }

  it('is saved by leaving the words, thrown away by Escape, and nothing when nothing changed', async () => {
    let field = await open()
    field.textContent = 'By leaving'
    await act(async () => field.dispatchEvent(new FocusEvent('blur')))
    field = await open()
    field.textContent = 'Not this'
    await press(field, 'Escape')
    expect(host.querySelector('h2')?.textContent).toBe('Old words')
    field = await open()
    await press(field, 'Enter')
    expect(log.map(({ words }) => words)).toEqual(['By leaving'])
    expect(host.querySelector('h2')?.getAttributeNames()).toEqual([])
  })

  it('does not end with the Enter that picks a word on a Chinese keyboard', async () => {
    const field = await open()
    await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })))
    expect(typing()).toBe(field)
  })

  it('keeps the keys to itself, so no shortcut deletes the block', async () => {
    const field = await open()
    const outside = vi.fn()
    document.addEventListener('keydown', outside)
    await press(field, 'Backspace')
    document.removeEventListener('keydown', outside)
    expect(outside).not.toHaveBeenCalled()
  })

  it('is not lost when the page is drawn again meanwhile', async () => {
    const field = await open()
    field.textContent = 'Half a sen'
    await draw(def('CtaBanner'), { ...HEADLINE, text: 'Changed elsewhere' })
    expect(typing()).toBe(field)
    expect(field.isConnected).toBe(true)
    await press(field, 'Enter')
    expect(log).toEqual([{ kind: 'text', path: ['headline'], words: 'Half a sen' }])
    expect(host.textContent).toContain('Changed elsewhere')
  })
})

describe('a change', () => {
  it('is taken only where the block accepts it', () => {
    const cta = def('CtaBanner')
    const props = { ...cta.defaults, headline: 'Old', text: 'More' } as Props
    expect(applyPropEdit(cta, props, ['headline'], 'New')).toEqual({ ok: true, props: { ...props, headline: 'New' } })
    expect(props.headline).toBe('Old')
    expect(applyPropEdit(cta, props, ['headline'], '')).toEqual({ ok: false, reason: 'empty' })
    for (const key of ['id', 'hidden', '_v', '_variant', '_style']) expect(applyPropEdit(cta, props, [key], 'x')).toEqual({ ok: false, reason: 'refused' })
    const limit = textLimit(cta, props, ['headline']) as number
    expect(applyPropEdit(cta, props, ['headline'], 'x'.repeat(limit)).ok).toBe(true)
    expect(applyPropEdit(cta, props, ['headline'], 'x'.repeat(limit + 1))).toEqual({ ok: false, reason: 'refused' })
  })

  it('never touches a property that holds a confirmed fact', () => {
    const stats = def('FactoryStats')
    const props = { ...stats.defaults, items: [{ label: 'Staff', value: { $fact: FACT } }] } as Props
    expect(applyPropEdit(stats, props, ['items', 0, 'label'], 'People')).toEqual({ ok: false, reason: 'fact' })
    expect(valueAt(props, ['items', 0, 'label'])).toBe('Staff')
  })

  it('offers no address, id or fixed choice as words to type over', () => {
    const cta = def('CtaBanner')
    const props = { ...cta.defaults, action: { label: 'Go', link: { kind: 'url', href: 'https://example.com' } } } as Props
    expect(editableValues(cta, props).map(({ path }) => path.join('.'))).not.toContain('action.link.href')
    const strip = def('FeatureStrip')
    expect(editableValues(strip, strip.defaults as Props).map(({ path }) => path.join('.'))).not.toContain('items.0.icon')
  })
})
