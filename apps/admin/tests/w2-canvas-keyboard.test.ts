// @vitest-environment happy-dom
// Wave 2, lane "canvas": the keys on a section of the canvas, in the real Puck with the drag library it uses.
// Nothing dragged: Space picks the section up, Enter opens its settings. While it is dragged: Space and Enter drop it, Escape
// puts it back, and no key opens the settings. happy-dom has no layout, so that the arrows really move a section past another
// one, and that the new order is saved and undone in one step, is proved in Chromium by the lane's keyboard script.
import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { canvas, clickAt, close, content, everywhere, make, type OpenOptions, open, parts, settle, store, textNodes, typing } from './w2-canvas-box.ts'

afterEach(close)

const button = make('Button', 'button', { action: { label: 'Ask us', link: { kind: 'url', href: 'https://old.example/' } } })
const row = make('TextRow', 'row', { text: 'By sea', icon: 'ship' })
const box = make('Section', 'box', { children: [make('TextRow', 'inside', { text: 'By air', icon: 'ship' })] })
const show = async (options: OpenOptions = {}) => {
  await open([button, row, box], options)
  // what happy-dom lacks and the drag library asks for
  for (const doc of [document, canvas('button').ownerDocument]) {
    Object.assign(doc, { getAnimations: () => [], elementsFromPoint: () => [], elementFromPoint: () => null })
    const proto = (doc.defaultView as unknown as { Element: typeof Element }).Element.prototype as unknown as { animate?: unknown }
    proto.animate ??= () => ({ finished: Promise.resolve(), cancel() {}, finish() {}, addEventListener() {}, removeEventListener() {} })
  }
}

const KEYS = { Space: ' ', Enter: 'Enter', Escape: 'Escape', ArrowDown: 'ArrowDown' } as const
/** A key as a browser sends it to what has the focus; true when the page kept the browser from acting on it (Space scrolls) */
const key = async (code: keyof typeof KEYS, target: Element): Promise<boolean> => {
  const view = target.ownerDocument.defaultView as unknown as typeof globalThis
  let kept = false
  await act(async () => {
    kept = !target.dispatchEvent(new view.KeyboardEvent('keydown', { code, key: KEYS[code], bubbles: true, cancelable: true, composed: true }))
  })
  await settle(300)
  return kept
}
const dragged = () => everywhere('[data-dnd-dragging]').map((element) => element.dataset.puckComponent)
const order = () => content().map((block) => block.props.id)
/** The keyboard is in the list of the section's links and icons, which is how Enter opens its settings */
const inSettings = () => parts().some((part) => part === document.activeElement)
const pickUp = async (id: string) => {
  const section = canvas(id)
  section.focus()
  const kept = await key('Space', section)
  expect(dragged(), 'dragged after Space').toEqual([id])
  return { section, kept }
}

describe('a section with the focus, nothing dragged', () => {
  it('Enter opens its settings and picks nothing up', async () => {
    await show()
    canvas('button').focus()
    await key('Enter', canvas('button'))
    expect(store().state.ui.itemSelector).toMatchObject({ index: 0 })
    expect(inSettings()).toBe(true)
    expect(dragged()).toEqual([])
  })

  it.each(['button', 'row', 'inside'])('Space picks it up, opens no settings and does not scroll the page: %s', async (id) => {
    await show()
    const { kept } = await pickUp(id)
    expect(kept).toBe(true)
    expect(inSettings()).toBe(false)
  })

  it('a space typed into its words is a space', async () => {
    await show()
    const words = textNodes(canvas('row')).find((node) => node.data.includes('By sea')) as Text
    await clickAt(words, 1, words.parentElement as Element)
    const field = typing()
    expect(field).not.toBeNull()
    expect(await key('Space', field as Element)).toBe(false)
    expect(dragged()).toEqual([])
    expect(typing()).toBe(field)
  })
})

describe('a section picked up with Space', () => {
  it.each(['Space', 'Enter'] as const)('%s drops it and does not open the settings', async (drop) => {
    await show()
    const { section } = await pickUp('button')
    await key(drop, section)
    expect(dragged()).toEqual([])
    expect(inSettings()).toBe(false)
    expect(order()).toEqual(['button', 'row', 'box'])
  })

  it('Escape puts it back', async () => {
    await show()
    const { section } = await pickUp('button')
    await key('ArrowDown', section)
    await key('Escape', section)
    expect(dragged()).toEqual([])
    expect(inSettings()).toBe(false)
    expect(order()).toEqual(['button', 'row', 'box'])
  })

  it('an arrow moves it and neither drops it nor opens the settings', async () => {
    await show()
    const { section } = await pickUp('button')
    expect(await key('ArrowDown', section)).toBe(true)
    expect(dragged()).toEqual(['button'])
    expect(inSettings()).toBe(false)
  })

  it.each(['Space', 'Enter', 'Escape'] as const)('after %s has ended the drag, Enter opens the settings again', async (end) => {
    await show()
    const { section } = await pickUp('button')
    await key(end, section)
    canvas('button').focus()
    await key('Enter', canvas('button'))
    expect(inSettings()).toBe(true)
    expect(dragged()).toEqual([])
  })
})
