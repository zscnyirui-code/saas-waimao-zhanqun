// @vitest-environment happy-dom
// Wave 2, lane "canvas": a key that is held a little too long, and where the focus is after a section was dropped.
// A held Enter that drops a section does not go on to open its settings; on a section that is not in the air it does what one
// press does. After a drop the focus comes back to the section only from nowhere, never from a place the user went to.
// happy-dom does not do two things of a browser across the frame of the canvas, so they are done here by hand: a button acts
// on every Enter it gets, also a repeated one, and the focus is in one document at a time.
import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { canvas, click, close, content, everywhere, focused, iconPanel, linkPanel, make, open, parts, settle, store } from './w2-canvas-box.ts'

afterEach(async () => {
  await close()
  document.body.replaceChildren()
})

const button = make('Button', 'button', { action: { label: 'Ask us', link: { kind: 'url', href: 'https://old.example/' } } })
const row = make('TextRow', 'row', { text: 'By sea', icon: 'ship' })
const last = make('TextRow', 'last', { text: 'By air', icon: 'ship' })
const show = async () => {
  await open([button, row, last])
  for (const doc of [document, canvas('button').ownerDocument])
    Object.assign(doc, { getAnimations: () => [], elementsFromPoint: () => [], elementFromPoint: () => null })
}

type Key = ' ' | 'Enter' | 'ArrowDown'
const frameDoc = () => canvas('button').ownerDocument
/** One event of the keyboard, sent to what has the focus at that moment */
const send = async (type: 'keydown' | 'keyup', key: Key, repeat = false) => {
  const target = focused() ?? frameDoc().body
  const view = target.ownerDocument.defaultView as unknown as typeof globalThis
  let went = true
  await act(async () => {
    went = target.dispatchEvent(new view.KeyboardEvent(type, { key, repeat, bubbles: true, cancelable: true, composed: true }))
  })
  if (type === 'keydown' && key === 'Enter' && went && target.matches('button')) await click(target)
}
const press = async (key: Key) => {
  await send('keydown', key)
  await send('keyup', key)
}
let panelSeen = false
/** The key stays down for about a third of a second, longer than the 120 ms after which the focus comes back */
const hold = async (key: Key) => {
  panelSeen = false
  await send('keydown', key)
  for (let n = 0; n < 10; n++) {
    await settle(30)
    await send('keydown', key, true)
    // also one that a later repeat closes again
    panelSeen ||= panels().some(Boolean)
  }
  await send('keyup', key)
  await settle(300)
}
const pickUp = async (id: string) => {
  await act(async () => canvas(id).focus())
  await press(' ')
  expect(dragged(), 'in the air after Space').toEqual([id])
}
const dragged = () => everywhere('[data-dnd-dragging]').map((element) => element.dataset.puckComponent)
const order = () => content().map((block) => block.props.id)
const inSettings = () => parts().some((part) => part === document.activeElement)
const selected = () => store().state.ui.itemSelector
const panels = () => [linkPanel(), iconPanel()]

describe('Enter held too long', () => {
  it.each([
    ['one place further', 1, ['row', 'button', 'last']],
    ['where it was', 0, ['button', 'row', 'last']],
  ])('drops the section %s and does not open its settings', async (_name, steps, wanted) => {
    await show()
    await pickUp('button')
    for (let n = 0; n < steps; n++) await press('ArrowDown')
    await hold('Enter')
    expect(dragged()).toEqual([])
    expect(order()).toEqual(wanted)
    expect(inSettings()).toBe(false)
    expect(selected()).toBeNull()
    expect(panels()).toEqual([null, null])
    expect(focused()).toBe(canvas('button'))
  })

  it('is over when the key is let go: the next press opens the settings', async () => {
    await show()
    await pickUp('button')
    await press('ArrowDown')
    await hold('Enter')
    await act(async () => canvas('button').focus())
    await press('Enter')
    await settle(300)
    expect(selected()).toMatchObject({ index: 1 })
    expect(inSettings()).toBe(true)
  })

  it.each([
    ['button', 0],
    ['row', 1],
  ])('on a section that is not in the air opens its settings as one press does, and nothing in them: %s', async (id, index) => {
    const resultOf = async (how: (key: Key) => Promise<void>) => {
      await show()
      await act(async () => canvas(id).focus())
      await how('Enter')
      await settle(300)
      const seen = { selected: selected()?.index, at: focused()?.getAttribute('data-ec-path'), panels: panels().map(Boolean), order: order() }
      await close()
      return seen
    }
    const once = await resultOf(press)
    expect(once).toMatchObject({ selected: index, at: expect.any(String), panels: [false, false] })
    const held = await resultOf(hold)
    expect(panelSeen, 'a link or icon panel opened while Enter was held').toBe(false)
    expect(held).toEqual(once)
  })
})

describe('after a drop the focus', () => {
  const frame = () => document.querySelector('iframe') as HTMLIFrameElement
  const leave = () => {
    for (const doc of [document, frameDoc()]) (doc.activeElement as HTMLElement | null)?.blur()
  }
  const add = (doc: Document, tag: 'input' | 'button') => doc.body.appendChild(doc.createElement(tag))
  /** Goes there before the 120 ms are over, and waits until they long are */
  const dropThen = async (key: ' ' | 'Enter', go: () => void) => {
    await show()
    await pickUp('button')
    await press('ArrowDown')
    await press(key)
    await act(async () => go())
    await settle(300)
    expect(order()).toEqual(['row', 'button', 'last'])
  }

  const PLACES: [string, () => HTMLElement][] = [
    ['another section', () => canvas('last')],
    ['a field beside the canvas', () => add(document, 'input')],
    ['a button beside the canvas', () => add(document, 'button')],
    ['a button on the canvas', () => add(frameDoc(), 'button')],
  ]
  describe.each([
    ['Space', ' '],
    ['Enter', 'Enter'],
  ] as const)('with %s', (_key, key) => {
    it.each(PLACES)('stays where the user went: %s', async (_name, place) => {
      let wanted: HTMLElement | undefined
      await dropThen(key, () => {
        leave()
        wanted = place()
        wanted.focus()
      })
      expect(frameDoc().activeElement === canvas('button'), 'the focus was pulled back to the moved section').toBe(false)
      expect(wanted?.ownerDocument.activeElement === wanted, 'the focus is still where the user went').toBe(true)
    })

    it('comes back to the section when it is on nothing', async () => {
      await dropThen(key, leave)
      expect(focused()).toBe(canvas('button'))
    })

    it('comes back when only the frame of the canvas has it, as in a browser', async () => {
      await dropThen(key, () => {
        leave()
        frame().tabIndex = 0
        frame().focus()
        expect(document.activeElement).toBe(frame())
      })
      expect(frameDoc().activeElement).toBe(canvas('button'))
    })

    it('stays on the section when it never left', async () => {
      await dropThen(key, () => {})
      expect(frameDoc().activeElement).toBe(canvas('button'))
    })
  })
})
