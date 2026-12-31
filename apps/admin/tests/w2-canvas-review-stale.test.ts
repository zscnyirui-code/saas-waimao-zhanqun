// @vitest-environment happy-dom
// Wave 2, lane "canvas", review findings 1 and 4: an open panel belongs to the entry it was opened for. When that entry has moved,
// changed or gone in the meantime (undo, the settings, somebody's paste), nothing is written: the panel closes, or it refuses and
// says so. And no Link button is drawn for a section that is not there any more.
import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  apply,
  at,
  type Block,
  canvas,
  click,
  clickLink,
  close,
  content,
  enterText,
  everywhere,
  hrefField,
  iconOption,
  iconPanel,
  linkButtons,
  linkPanel,
  make,
  notify,
  open,
  PAUSE,
  type Props,
  part,
  parts,
  press,
  pressLinkButton,
  props,
  select,
  settle,
  store,
  typing,
  undo,
} from './w2-canvas-box.ts'

afterEach(async () => {
  await close()
  // what one test left behind is not to fail the next one
  document.body.replaceChildren()
})

const ZONE = 'root:default-zone'
const NEW = 'https://new.example/'
const url = (href: string) => ({ kind: 'url', href })
const file = (title: string, href = `https://${title.toLowerCase()}.example/`) => ({ title, fileType: 'PDF', link: url(href) })
const files = (...items: object[]) => make('DownloadList', 'files', { title: 'Files', items })
const point = (title: string, icon: string) => ({ icon, title })
const strip = (...items: object[]) => make('FeatureStrip', 'strip', { items })
const line = (text: string) => ({ type: 'p', children: [{ text, link: url('https://same.example/') }] })
const row = make('TextRow', 'row', { text: 'By sea', icon: 'ship' })

const send = (action: object) => act(async () => store().dispatch(action))
/** What the settings, a paste or another tool do: the section gets new properties */
const change = async (id: string, next: object) => {
  const index = content().findIndex((block) => block.props.id === id)
  const block = content()[index] as Block
  await send({ type: 'replace', destinationIndex: index, destinationZone: ZONE, data: { ...block, props: { ...block.props, ...next } } })
  await settle()
}
const remove = async (id: string) => {
  await send({ type: 'remove', index: content().findIndex((block) => block.props.id === id), zone: ZONE })
  await settle()
}
/** The section is chosen and its list turned around, as one step of its own */
const reorder = async (block: Block, key: string, turned: unknown) => {
  await open([block, row])
  await select(block.props.id as string)
  await settle(PAUSE)
  await change(block.props.id as string, { [key]: turned })
  await select(block.props.id as string)
}
const page = () => structuredClone(content())
/** Goes on in the panel if it is still there; whatever happens, the page stays as it is, and a refusal is said */
const goOn = async (panel: () => Element | null, act: () => Promise<unknown>) => {
  const before = page()
  await settle(PAUSE)
  const steps = store().history.histories.length
  if (panel()) {
    await act()
    const told = [...notify.mock.calls.map(([words]) => String(words)), ...everywhere('[role="alert"], [role="status"]').map((note) => note.textContent)]
    expect(content()).toEqual(before)
    expect(panel() === null || told.join('').trim() !== '', 'the panel closed, or said why it did nothing').toBe(true)
  }
  await settle(PAUSE)
  expect(content()).toEqual(before)
  expect(store().history.histories).toHaveLength(steps)
}

describe('a link', () => {
  const [alpha, beta] = [file('Alpha'), file('Beta')]
  const same = 'https://same.example/'

  it.each([
    ['two addresses', files(alpha, beta), 'items', [beta, alpha], 'items.0.link', 'https://beta.example/'],
    // the address alone does not tell which entry it is
    ['one address', files(file('Alpha', same), file('Beta', same)), 'items', [file('Beta', same), file('Alpha', same)], 'items.0.link', same],
    [
      'links between words',
      make('RichText', 'text', { content: { blocks: [line('alpha'), line('beta')] } }),
      'content',
      { blocks: [line('beta'), line('alpha')] },
      'content.blocks.0.children.0.link',
      same,
    ],
  ] as const)('of an entry that undo moved is not written to the entry in its place: %s', async (_name, block, key, turned, path, href) => {
    const before = structuredClone(block.props[key])
    await reorder(block, key, turned)
    await click(part(path))
    expect(hrefField()?.value).toBe(href)
    await enterText(hrefField(), NEW)
    await undo()
    expect(props(block.props.id as string)[key]).toEqual(before)
    await goOn(linkPanel, apply)
    expect(JSON.stringify(content())).not.toContain(NEW)
  })

  it('of an entry that another one was put before is not written to its neighbour', async () => {
    await open([files(alpha, beta)])
    await select('files')
    await click(part('items.1.link'))
    await enterText(hrefField(), NEW)
    await change('files', { items: [file('Zero'), alpha, beta] })
    await goOn(linkPanel, apply)
  })

  it.each([
    ['the last', 'items.1.link', [alpha]],
    ['the first', 'items.0.link', [beta]],
  ])('of an entry that is gone is written nowhere: %s', async (_name, path, left) => {
    await open([files(alpha, beta)])
    await select('files')
    await click(part(path))
    await enterText(hrefField(), NEW)
    await change('files', { items: left })
    await goOn(linkPanel, apply)
  })

  it('that was changed meanwhile keeps the later value', async () => {
    await open([files(alpha, beta)])
    await select('files')
    await click(part('items.1.link'))
    await enterText(hrefField(), NEW)
    await change('files', { items: [alpha, { ...beta, link: url('https://later.example/') }] })
    await goOn(linkPanel, apply)
    expect(at(props('files'), 'items.1.link')).toEqual(url('https://later.example/'))
  })

  it('of a section that was deleted: the panel closes, and does not come back with the section', async () => {
    await open([files(alpha, beta), row])
    await select('files')
    await click(part('items.1.link'))
    await enterText(hrefField(), NEW)
    await settle(PAUSE)
    await remove('files')
    expect(linkPanel()).toBeNull()
    await undo()
    expect(props('files').items).toEqual([alpha, beta])
    expect(linkPanel()).toBeNull()
    expect(linkButtons()).toHaveLength(0)
  })

  it('is still written when only another section changed', async () => {
    await open([files(alpha, beta), row])
    await select('files')
    await click(part('items.1.link'))
    await enterText(hrefField(), NEW)
    await change('row', { text: 'By air' })
    expect(linkPanel()).not.toBeNull()
    await apply()
    expect(props('files').items).toEqual([alpha, { ...beta, link: url(NEW) }])
    expect(props('row').text).toBe('By air')
  })
})

describe('an icon', () => {
  const [fast, good] = [point('Fast', 'truck'), point('Good', 'award')]
  const pick = () => click(iconOption('leaf'))

  it.each([
    ['two icons', [fast, good], 'award'],
    ['one icon', [point('Fast', 'truck'), point('Good', 'truck')], 'truck'],
  ] as const)('of an entry that undo moved is not given to the entry in its place: %s', async (_name, items, current) => {
    await reorder(strip(...items), 'items', [...items].reverse())
    await click(part('items.0.icon'))
    expect(iconOption(current)?.dataset.current).toBe('true')
    await undo()
    expect(props('strip').items).toEqual(items)
    await goOn(iconPanel, pick)
  })

  it('of an entry that is gone is given to no other', async () => {
    await open([strip(fast, good)])
    await select('strip')
    await click(part('items.0.icon'))
    await change('strip', { items: [good] })
    await goOn(iconPanel, pick)
  })

  it('that was changed meanwhile keeps the later one', async () => {
    await open([strip(fast, good)])
    await select('strip')
    await click(part('items.1.icon'))
    await change('strip', { items: [fast, point('Good', 'ship')] })
    await goOn(iconPanel, pick)
    expect((props('strip').items as Props[])[1]?.icon).toBe('ship')
  })

  it('of a section that was deleted: the choice closes, and does not come back with the section', async () => {
    await open([strip(fast, good), row])
    await click(canvas('strip').querySelectorAll('.ec-html [data-icon]')[1])
    expect(iconPanel()).not.toBeNull()
    await settle(PAUSE)
    await remove('strip')
    expect(iconPanel()).toBeNull()
    await undo()
    expect(props('strip').items).toEqual([fast, good])
    expect(iconPanel()).toBeNull()
  })
})

describe('the Link button of a section that goes away', () => {
  const cta = make('CtaBanner', 'cta', { headline: 'Our lamps', action: { label: 'Ask us', link: url('https://a.example/') } })
  const offer = async (id: string) => {
    await clickLink(canvas(id).querySelector('a') as Element)
    if (typing()) await press(typing() as Element, 'Escape')
    expect(linkButtons()).toHaveLength(1)
  }

  it('is not drawn once undo took the copy away', async () => {
    await open([cta, row])
    await settle(PAUSE)
    await send({ type: 'duplicate', sourceIndex: 0, sourceZone: ZONE })
    await settle(PAUSE)
    const copy = content()[1]?.props.id as string
    expect(content()).toHaveLength(3)
    await offer(copy)
    await undo()
    expect(content().map((block) => block.props.id)).toEqual(['cta', 'row'])
    expect(linkButtons()).toHaveLength(0)
  })

  it('is not drawn after Delete, and does not come back with undo', async () => {
    await open([cta])
    await offer('cta')
    await settle(PAUSE)
    await remove('cta')
    expect(linkButtons()).toHaveLength(0)
    await undo()
    expect(content()).toHaveLength(1)
    expect([linkButtons().length, linkPanel()]).toEqual([0, null])
    // and it is offered again to whoever clicks again
    await offer('cta')
    await pressLinkButton()
    expect(hrefField()?.value).toBe('https://a.example/')
  })

  it('leaves no list of its links and icons behind', async () => {
    await open([cta, row])
    await select('cta')
    expect(parts()).toHaveLength(1)
    await remove('cta')
    expect(parts().map((button) => button.dataset.ecPath)).not.toContain('action.link')
  })
})
