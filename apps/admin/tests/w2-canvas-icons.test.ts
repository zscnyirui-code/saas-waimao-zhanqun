// @vitest-environment happy-dom
// Wave 2, lane "canvas", C2, C3, C4: a click on an icon opens all icons of the registry, by name and in the language of the
// editor. Every block of the registry with an icon is tested. A section whose icon stands beside a confirmed fact is left alone.
import { ICONS } from '@platform/sitespec'
import { afterEach, describe, expect, it } from 'vitest'
import {
  besideFact,
  type Carrier,
  canvas,
  carriersOf,
  click,
  close,
  enterText,
  FACT,
  filled,
  focused,
  iconOption,
  iconPanel,
  icons,
  LANGS,
  make,
  open,
  PAUSE,
  type Props,
  part,
  parts,
  press,
  props,
  select,
  settle,
  store,
  typing,
  undo,
  withAt,
} from './w2-canvas-box.ts'

afterEach(close)

const icon = (id: string, name: string) => make('Icon', id, { icon: name })
const strip = (id: string, ...names: string[]) => make('FeatureStrip', id, { items: names.map((name, n) => ({ icon: name, title: `Point ${n + 1}` })) })
/** Where a block shows its icons: the drawing, or the entry that carries the name of one */
const drawn = (id: string) => [...canvas(id).querySelectorAll('.ec-html svg, .ec-html [data-icon]')]
const search = () => iconPanel()?.querySelector('input') as HTMLInputElement
const names = () => icons().map((option) => option.dataset.iconOption)
const label = (option: HTMLElement | undefined) => (option?.querySelector('[data-icon-name]')?.textContent ?? '').trim()

const CASES = carriersOf('icon').map((carrier) => ({ carrier, ...filled(carrier, (n) => (carrier.path.includes('*') ? ICONS[n] : 'truck')) }))
const EDITABLE = CASES.filter((one) => !one.places.some((path) => besideFact(one.props, path)))

describe('every block with an icon', () => {
  it('is found in the registry', () => {
    expect(CASES.map(({ carrier }) => carrier.block.type).sort()).toEqual(expect.arrayContaining(['FeatureStrip', 'Icon', 'TextRow']))
    expect(EDITABLE.length).toBeGreaterThanOrEqual(3)
  })

  it.each(EDITABLE.map((one) => [`${one.carrier.block.type} ${one.carrier.path}`, one] as const))(
    '%s: a click on it opens the choice for that very icon, and changes no other',
    async (_name, { carrier, props: before, places }) => {
      await open([{ type: carrier.block.type, props: { ...before, id: 'one' } }])
      expect(drawn('one')).toHaveLength(places.length)
      for (const [n, path] of places.entries()) {
        const stored = structuredClone(props('one'))
        await click(drawn('one')[n])
        expect(typing(), path).toBeNull()
        const current = String(path.split('.').reduce<unknown>((value, key) => (value as Props)[key], stored))
        expect(
          icons()
            .filter((option) => option.dataset.current === 'true')
            .map((option) => option.dataset.iconOption),
          path,
        ).toEqual([current])
        await click(iconOption('ship'))
        expect(iconPanel(), path).toBeNull()
        expect(props('one'), path).toEqual(withAt(stored, path, 'ship'))
        await undo()
        expect(props('one'), path).toEqual(stored)
      }
    },
    60_000,
  )

  it.each(EDITABLE.map(({ carrier }) => [`${carrier.block.type} ${carrier.path}`, carrier] as [string, Carrier]))(
    '%s: "no icon" is offered only when the section can do without one',
    async (_name, carrier) => {
      const { props: before, places } = filled(carrier, () => 'truck')
      await open([{ type: carrier.block.type, props: { ...before, id: 'one' } }])
      await select('one')
      await click(part(places[0] as string))
      expect([...names()].sort()).toEqual([...ICONS, ...(carrier.none ? ['none'] : [])].sort())
    },
  )
})

describe('the choice of icons', () => {
  it.each(LANGS)('names each of them in %s, no two the same, and marks the one in use', async (ui) => {
    await open([icon('one', 'truck')], { ui })
    await click(drawn('one')[0])
    const words = icons().map(label)
    expect(words).toHaveLength(ICONS.length)
    expect(new Set(words).size).toBe(ICONS.length)
    for (const word of words) expect(word).toMatch(ui === 'en' ? /^[A-Z][A-Za-z ]+$/ : /^[\p{Script=Han}]/u)
    // each is drawn, not only named
    for (const option of icons()) expect(option.querySelector('svg'), option.dataset.iconOption).not.toBeNull()
    expect(iconOption('truck')?.textContent).toContain(ui === 'en' ? 'In use' : '正在使用')
    expect(iconOption('ship')?.textContent).not.toContain(ui === 'en' ? 'In use' : '正在使用')
  })

  it.each(LANGS)('finds one by its name, in %s', async (ui) => {
    await open([icon('one', 'truck')], { ui })
    await click(drawn('one')[0])
    const wanted = label(iconOption('factory'))
    expect(wanted).not.toBe('')
    await enterText(search(), wanted)
    await settle()
    expect(names()).toContain('factory')
    expect(names().length).toBeLessThan(ICONS.length / 2)
    await enterText(search(), 'qqqq')
    await settle()
    expect(names()).toEqual([])
    expect(iconPanel()?.textContent).toMatch(ui === 'en' ? /Nothing has that name/ : /没有这个名称/)
    // the search starts anew the next time
    await press(search(), 'Escape')
    await click(drawn('one')[0])
    expect(names()).toHaveLength(ICONS.length)
  })

  it('takes the first match with Enter', async () => {
    await open([icon('one', 'truck')])
    await click(drawn('one')[0])
    await enterText(search(), label(iconOption('factory')))
    await settle()
    expect(names()[0]).toBe('factory')
    await press(search(), 'Enter')
    expect(props('one').icon).toBe('factory')
  })

  it('the one that is there already changes nothing', async () => {
    await open([icon('one', 'truck')])
    await settle(PAUSE)
    const steps = store().history.histories.length
    await click(drawn('one')[0])
    await click(iconOption('truck'))
    expect(iconPanel()).toBeNull()
    await settle(PAUSE)
    expect(store().history.histories).toHaveLength(steps)
  })

  it('is one step for Undo', async () => {
    await open([icon('one', 'truck')])
    await settle(PAUSE)
    const steps = store().history.histories.length
    await click(drawn('one')[0])
    await click(iconOption('ship'))
    await settle(PAUSE)
    expect(store().history.histories).toHaveLength(steps + 1)
  })

  it('takes the icon away from a line of text, and gives it one again from the keyboard', async () => {
    await open([make('TextRow', 'row', { text: 'By sea', icon: 'ship' })])
    await click(drawn('row')[0])
    await click(iconOption('none'))
    expect(props('row').icon).toBe('none')
    expect(drawn('row')).toHaveLength(0)
    // there is nothing left to click on the page
    await select('row')
    await click(part('icon'))
    expect(iconOption('none')?.dataset.current).toBe('true')
    await click(iconOption('truck'))
    expect(props('row')).toMatchObject({ text: 'By sea', icon: 'truck' })
  })

  it('every icon and every button is 44 pixels high', async () => {
    await open([icon('one', 'truck')])
    await select('one')
    await click(part('icon'))
    for (const pressed of [...icons(), ...parts()])
      expect(`${pressed.className} ${pressed.style.minHeight}`).toMatch(/(?:^|\s)(?:min-h-(?:11|12|14|16|20|24)|h-11|size-11|min-h-\[44px\]|44px)(?:\s|$)/)
  })
})

describe('the right icon', () => {
  it('is told apart from others with the same name, also in a section inside a section', async () => {
    await open([
      strip('outside', 'truck', 'truck', 'truck'),
      make('Section', 'around', {
        children: [make('Columns', 'columns', { first: [strip('inside', 'truck', 'truck', 'truck')], second: [icon('single', 'truck')] })],
      }),
    ])
    const outside = structuredClone(props('outside'))
    await click(drawn('inside')[1])
    await click(iconOption('leaf'))
    expect((props('inside').items as Props[]).map((item) => item.icon)).toEqual(['truck', 'leaf', 'truck'])
    expect(props('outside')).toEqual(outside)
    await click(drawn('single')[0])
    await click(iconOption('zap'))
    expect(props('single').icon).toBe('zap')
    expect((props('inside').items as Props[]).map((item) => item.icon)).toEqual(['truck', 'leaf', 'truck'])
  })

  it('a click on the words beside it types over the words, as before', async () => {
    await open([strip('one', 'truck', 'ship'), make('TextRow', 'row', { text: 'By sea', icon: 'ship' })])
    await click(canvas('one').querySelectorAll('h3')[1])
    expect([typing()?.textContent, iconPanel()]).toEqual(['Point 2', null])
    await press(typing() as Element, 'Escape')
    await click(canvas('row').querySelector('p span'))
    expect([typing()?.textContent, iconPanel()]).toEqual(['By sea', null])
  })

  it('beside a confirmed fact it is not offered, as such a section cannot be saved', async () => {
    await open([make('FactoryStats', 'stats', { items: [{ label: 'Staff', value: { $fact: FACT }, icon: 'users' }] })])
    const before = structuredClone(props('stats'))
    await click(canvas('stats').querySelector('.stat-card'))
    await select('stats')
    expect([iconPanel(), parts().length]).toEqual([null, 0])
    expect(props('stats')).toEqual(before)
  })
})

describe('with the keyboard', () => {
  it('each icon of the selected section is a button with a name, and Escape gives the focus back', async () => {
    await open([make('Section', 'around', { children: [strip('one', 'truck', 'ship')] })])
    await select('one')
    expect(parts().map((button) => [button.dataset.ecPart, button.dataset.ecPath])).toEqual([
      ['icon', 'items.0.icon'],
      ['icon', 'items.1.icon'],
    ])
    const heard = parts().map((button) => button.getAttribute('aria-label') ?? button.textContent)
    expect(new Set(heard).size).toBe(2)
    part('items.1.icon')?.focus()
    await click(part('items.1.icon'))
    expect(focused()).toBe(search())
    expect(iconOption('ship')?.dataset.current).toBe('true')
    await press(search(), 'Escape')
    expect(iconPanel()).toBeNull()
    expect(focused()).toBe(part('items.1.icon'))
    await click(part('items.1.icon'))
    await click(iconOption('leaf'))
    expect(focused()).toBe(part('items.1.icon'))
    expect((props('one').items as Props[]).map((item) => item.icon)).toEqual(['truck', 'leaf'])
  })

  it('after a click on the page, Escape puts the focus on the button of that icon', async () => {
    await open([icon('one', 'truck')])
    await click(drawn('one')[0])
    // the click also chose the section
    await press(search(), 'Escape')
    expect(iconPanel()).toBeNull()
    expect(focused()).toBe(part('icon'))
    expect(props('one').icon).toBe('truck')
  })
})

it.each([
  ['a member who may only read', { canEdit: false }],
  ['the advanced editor', { clickEdit: false }],
])('%s gets no choice of icons', async (_name, options) => {
  await open([icon('one', 'truck'), strip('two', 'truck', 'ship')], options)
  for (const id of ['one', 'two']) {
    await click(drawn(id)[0])
    await select(id)
    expect([iconPanel(), parts().length]).toEqual([null, 0])
  }
  expect(props('one').icon).toBe('truck')
})
