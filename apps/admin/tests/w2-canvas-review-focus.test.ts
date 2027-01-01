// @vitest-environment happy-dom
// Wave 2, lane "canvas", review findings 2, 3, 6 and 7: a press outside closes the panel and keeps the focus it gave; nothing
// of the panel is left behind; a middle click on a link of the canvas opens nothing; a page or a product has to be chosen
// before it can be applied. What needs layout and the browser's own focus is in the bench script of the lane.
import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  apply,
  at,
  canvas,
  chooseKind,
  click,
  clickLink,
  close,
  enterText,
  everywhere,
  focused,
  GONE_PAGE,
  hrefField,
  iconOption,
  iconPanel,
  KNOWN_PAGE,
  LANGS,
  linkButtons,
  linkPanel,
  make,
  open,
  PAUSE,
  PRODUCT,
  part,
  press,
  pressLinkButton,
  props,
  select,
  settle,
  store,
  typing,
} from './w2-canvas-box.ts'

afterEach(async () => {
  await close()
  // what one test left behind is not to fail the next one
  document.body.replaceChildren()
})

const url = (href: string) => ({ kind: 'url', href })
const OLD = url('https://old.example/')
const NEW = 'https://new.example/'
const cta = (link: object = OLD) => make('CtaBanner', 'cta', { headline: 'Our lamps', action: { label: 'Ask us', link } })
const row = make('TextRow', 'row', { text: 'By sea', icon: 'ship' })
const linkOf = (id: string) => canvas(id).querySelector('a') as Element
const openFromButton = async () => {
  await clickLink(linkOf('cta'))
  linkButtons()[0]?.focus()
  await pressLinkButton()
  expect(linkPanel()).not.toBeNull()
}
const openIcon = async () => {
  await click(canvas('row').querySelector('.ec-html svg'))
  expect(iconPanel()).not.toBeNull()
}

/** A field of the window beside the canvas, as the settings have */
const otherField = () => document.body.appendChild(document.createElement('input'))
/** A press with the mouse: the browser gives the focus to the field between the press and the click */
const pressOn = async (element: HTMLElement) => {
  const send = (type: string, make: typeof MouseEvent) => element.dispatchEvent(new make(type, { bubbles: true, cancelable: true, button: 0 }))
  await act(async () => {
    send('pointerdown', PointerEvent)
    if (send('mousedown', MouseEvent)) element.focus()
    send('pointerup', PointerEvent)
    send('mouseup', MouseEvent)
    send('click', MouseEvent)
  })
  await settle(150)
}

describe('the focus', () => {
  const OPENERS = [
    ['the Link button', openFromButton],
    [
      'the list, for a link',
      async () => {
        await select('cta')
        part('action.link')?.focus()
        await click(part('action.link'))
      },
    ],
    [
      'the list, for an icon',
      async () => {
        await select('row')
        part('icon')?.focus()
        await click(part('icon'))
      },
    ],
    ['a click on the icon', openIcon],
  ] as const

  it.each(OPENERS)('stays in the field that was pressed while the panel was open, opened from %s', async (_name, openIt) => {
    await open([cta(), row])
    await openIt()
    const other = otherField()
    await pressOn(other)
    expect([linkPanel(), iconPanel()]).toEqual([null, null])
    expect(document.activeElement).toBe(other)
  })

  it.each(OPENERS)('stays in the field that got it from the keyboard while the panel was open, opened from %s', async (_name, openIt) => {
    await open([cta(), row])
    await openIt()
    const other = otherField()
    await act(async () => other.focus())
    await settle(150)
    expect(document.activeElement).toBe(other)
  })

  it('goes back to the Link button after Apply', async () => {
    await open([cta(), row])
    await openFromButton()
    await enterText(hrefField(), NEW)
    await apply()
    expect(at(props('cta'), 'action.link')).toEqual(url(NEW))
    expect(linkButtons()).toHaveLength(1)
    expect(focused()).toBe(linkButtons()[0])
  })

  it('goes to the button of the icon after one was chosen that was clicked on the page', async () => {
    await open([cta(), row])
    await openIcon()
    await click(iconOption('truck'))
    expect(props('row').icon).toBe('truck')
    expect(focused()).toBe(part('icon'))
  })

  it('goes back with Escape, also after an earlier panel was closed from outside', async () => {
    await open([cta(), row])
    await select('row')
    await click(part('icon'))
    await pressOn(otherField())
    await click(part('icon'))
    await press(iconPanel()?.querySelector('input') as Element, 'Escape')
    expect(iconPanel()).toBeNull()
    expect(focused()).toBe(part('icon'))
  })
})

describe('nothing is left behind', () => {
  const nothing = () => expect([linkButtons().length, everywhere('[data-ec-link-panel]').length]).toEqual([0, 0])

  it('by a click on a blank spot of another section while the panel is open, and never are there two Link buttons', async () => {
    await open([cta(), row])
    await openFromButton()
    // the section itself, beside its markup
    await click(canvas('row'))
    expect(part('icon')).toBeDefined()
    nothing()
    await clickLink(linkOf('cta'))
    expect(linkButtons()).toHaveLength(1)
    await press(typing() as Element, 'Escape')
    await click(canvas('cta').querySelector('h2'))
    nothing()
  })

  it('by a click on the words of another section, which are then typed over', async () => {
    await open([cta(), row])
    await openFromButton()
    await click(canvas('row').querySelector('p span'))
    expect(typing()?.textContent).toBe('By sea')
    nothing()
  })

  it.each([
    ['Apply', async () => apply()],
    ['Escape', async () => press(hrefField() as Element, 'Escape')],
  ])('after %s and a click on a blank spot of another section', async (_name, end) => {
    await open([cta(), row])
    await openFromButton()
    await enterText(hrefField(), NEW)
    await end()
    expect(linkButtons()).toHaveLength(1)
    await click(canvas('row'))
    nothing()
  })

  it('by a press on something else in the window', async () => {
    await open([cta(), row])
    await openFromButton()
    await pressOn(otherField())
    nothing()
    await clickLink(linkOf('cta'))
    expect(linkButtons()).toHaveLength(1)
  })
})

describe('a middle click on a link of the canvas', () => {
  const middle = async (element: Element) => {
    const view = element.ownerDocument.defaultView as unknown as typeof globalThis
    let followed = true
    await act(async () => {
      followed = element.dispatchEvent(new view.MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
    })
    await settle()
    return followed
  }

  it.each([
    ['in the easy editor', {}],
    ['for a member who may only read', { canEdit: false }],
    ['in the advanced editor', { clickEdit: false }],
  ])('opens nothing %s', async (_name, options) => {
    await open([cta()], options)
    const before = structuredClone(props('cta'))
    expect(await middle(linkOf('cta'))).toBe(false)
    expect([typing(), linkButtons().length, linkPanel()]).toEqual([null, 0, null])
    expect(props('cta')).toEqual(before)
  })

  it('opens nothing while its words are being typed over, and leaves the typing alone', async () => {
    await open([cta()])
    await clickLink(linkOf('cta'))
    const words = typing() as HTMLElement
    expect(await middle(words)).toBe(false)
    expect(typing()).toBe(words)
  })
})

describe('a page or a product', () => {
  const SAMPLE = '00000000-0000-4000-8000-00000000a101'
  const CASES = [
    ['page', 'pageId', KNOWN_PAGE, { en: /choose.*page|page.*choose/i, 'zh-CN': /选.*页面|页面.*选/ }],
    ['product', 'productId', PRODUCT, { en: /choose.*product|product.*choose/i, 'zh-CN': /选.*产品|产品.*选/ }],
  ] as const
  const idField = () => linkPanel()?.querySelector('input:not([type="url"]):not([type="checkbox"])')
  const told = () => [...(linkPanel()?.querySelectorAll('[role="alert"], [role="status"]') ?? [])].map((note) => note.textContent).join(' ')

  describe.each(LANGS)('in %s', (ui) => {
    it.each(CASES)('has to be chosen before it is applied: a %s', async (kind, key, known, words) => {
      await open([cta()], { ui })
      await settle(PAUSE)
      const before = structuredClone(props('cta'))
      const steps = store().history.histories.length
      await openFromButton()
      await chooseKind(kind)
      // what the control filled in, and then one that never was on this website
      for (const id of [undefined, GONE_PAGE]) {
        if (id) await enterText(idField(), id)
        await apply()
        expect(linkPanel(), id ?? SAMPLE).not.toBeNull()
        expect(told(), id ?? SAMPLE).toMatch(words[ui])
        await settle(PAUSE)
        expect(props('cta')).toEqual(before)
        expect(store().history.histories).toHaveLength(steps)
      }
      await enterText(idField(), known)
      expect(told()).not.toMatch(words[ui])
      await apply()
      expect(linkPanel()).toBeNull()
      expect(at(props('cta'), 'action.link')).toEqual({ kind, [key]: known })
    })
  })

  it.each(CASES)('cannot be the sample while the website is not read yet either: a %s', async (kind) => {
    await open([cta()], { site: null })
    await openFromButton()
    await chooseKind(kind)
    await apply()
    expect(at(props('cta'), 'action.link')).toEqual(OLD)
    expect(told().trim()).not.toBe('')
  })
})
