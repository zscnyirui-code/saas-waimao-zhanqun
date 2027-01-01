// @vitest-environment happy-dom
// PR #2299, review round 2, S3: words with line breaks are changed on the page like any other words. A click on any of their
// lines opens that very piece of the text and none beside it, and the breaks are still there afterwards.
// happy-dom has no layout, so where a click lands is said by the test: the element, and the place in the text.
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { hero, pageOf, section } from './c3-pr2299-review1-box.ts'
import { closeEditor, content, loadParts, openEditor, settle, until } from './c3-pr2299-window.ts'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: async () => ({ ok: true, draftVersion: 8 }), previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

beforeAll(loadParts, 60_000)
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

const FACT_FREE_LINK = { kind: 'url', href: 'https://example.com/a' }
type Piece = { text: string; bold?: boolean; italic?: boolean; link?: object }
const canvas = () =>
  [document, ...[...document.querySelectorAll('iframe')].map((frame) => frame.contentDocument)]
    .map((doc) => doc?.querySelector<HTMLElement>('[data-puck-component="text"]'))
    .find(Boolean) as HTMLElement
const textNodes = (root: Element) => {
  const walker = root.ownerDocument.createTreeWalker(root, 4)
  const out: Text[] = []
  while (walker.nextNode()) out.push(walker.currentNode as Text)
  return out
}
const typing = () => canvas().querySelector<HTMLElement>('[data-ec-typing]')
const open = async (blocks: unknown[]) => {
  await openEditor({ page: pageOf(hero, section('RichText', 'text', { blocks })) })
  await until(() => Boolean(canvas()?.textContent?.includes('alpha')), 'drawing the text')
}
/** A click on the words `line`, at the nth place they stand */
const clickOn = async (line: string, nth = 0) => {
  const node = textNodes(canvas()).filter((each) => each.data.includes(line))[nth]
  const target = node?.parentElement
  if (!node || !target) throw new Error(`"${line}" is not on the page`)
  const doc = node.ownerDocument
  const offset = node.data.indexOf(line) + 1
  Object.assign(doc, { caretPositionFromPoint: () => ({ offsetNode: node, offset }), elementsFromPoint: () => [] })
  await act(async () => {
    const { MouseEvent: Click } = doc.defaultView as unknown as { MouseEvent: typeof MouseEvent }
    target.dispatchEvent(new Click('click', { bubbles: true, cancelable: true }))
  })
  await settle()
}
/** Types a letter behind these words, and Enter */
const typeBehind = async (line: string) => {
  const field = typing()
  if (!field) throw new Error(`a click on "${line}" opened nothing to type in`)
  const node = textNodes(field).find((each) => each.data.includes(line))
  if (!node) throw new Error(`the click on "${line}" opened "${field.textContent}"`)
  await act(async () => {
    node.data = node.data.replace(line, `${line}X`)
    const { KeyboardEvent: Key } = field.ownerDocument.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent }
    field.dispatchEvent(new Key('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await settle()
}
const stored = () => (content()[1]?.props.content as { blocks: unknown[] }).blocks

const LINES = ['alpha', 'beta', 'gamma']
const KINDS: [string, Omit<Piece, 'text'>][] = [
  ['plain', {}],
  ['bold', { bold: true }],
  ['italic', { italic: true }],
  ['linked', { link: FACT_FREE_LINK }],
  ['bold, italic and linked', { bold: true, italic: true, link: FACT_FREE_LINK }],
]
/** A paragraph with a piece on either side that looks different, so that they are not one */
const around = (piece: Piece): Piece[] => {
  const beside = piece.bold ? {} : { bold: true }
  return [{ text: 'before ', ...beside }, piece, { text: ' behind', ...beside }]
}

describe.each(KINDS)('%s words with breaks', (_name, marks) => {
  it.each(LINES)(
    'are changed by a click on the line %s, and nothing beside them',
    async (line) => {
      const words = LINES.join('\n')
      await open([{ type: 'p', children: around({ text: words, ...marks }) }])
      await clickOn(line)
      await typeBehind(line)
      expect(stored()).toEqual([{ type: 'p', children: around({ text: words.replace(line, `${line}X`), ...marks }) }])
      // drawn again with its breaks, and ready for the next click
      expect(canvas().querySelectorAll('br')).toHaveLength(2)
      await clickOn('gamma')
      await typeBehind('gamma')
      expect(JSON.stringify(stored())).toContain('gammaX')
    },
    20_000,
  )
})

describe('beside words with breaks', () => {
  it.each(['before', 'behind'])(
    'the words %s are changed by a click on them',
    async (line) => {
      const children = around({ text: 'alpha\nbeta' })
      await open([{ type: 'p', children }])
      await clickOn(line)
      await typeBehind(line)
      expect(stored()).toEqual([{ type: 'p', children: children.map((piece) => ({ ...piece, text: piece.text.replace(line, `${line}X`) })) }])
    },
    20_000,
  )

  it('the second of two pieces with the same words is the one that was clicked', async () => {
    const children = [{ text: 'alpha\nbeta' }, { text: 'alpha\nbeta', italic: true }]
    await open([{ type: 'p', children }])
    await clickOn('beta', 1)
    await typeBehind('beta')
    expect(stored()).toEqual([{ type: 'p', children: [children[0], { text: 'alpha\nbetaX', italic: true }] }])
  }, 20_000)

  it('the first piece is, also when both stand in one element', async () => {
    const children = [{ text: 'alpha\nbeta' }, { text: ' gamma\ndelta' }]
    await open([{ type: 'p', children }])
    await clickOn('beta')
    await typeBehind('beta')
    expect(stored()).toEqual([{ type: 'p', children: [{ text: 'alpha\nbetaX' }, children[1]] }])
    await clickOn('delta')
    await typeBehind('delta')
    expect(stored()).toEqual([{ type: 'p', children: [{ text: 'alpha\nbetaX' }, { text: ' gamma\ndeltaX' }] }])
  }, 20_000)
})

it.each([
  ['a heading', (text: string) => ({ type: 'h', level: 2, children: [{ text }] })],
  ['a quote', (text: string) => ({ type: 'quote', children: [{ text }] })],
  ['the second item of a list', (text: string) => ({ type: 'ul', items: [[{ text: 'one' }], [{ text }]] })],
])(
  '%s with a break is changed line by line',
  async (_name, block) => {
    await open([block('alpha\nbeta'), { type: 'p', children: [{ text: 'next' }] }])
    for (const line of ['beta', 'alpha']) {
      await clickOn(line)
      await typeBehind(line)
    }
    expect(stored()).toEqual([block('alphaX\nbetaX'), { type: 'p', children: [{ text: 'next' }] }])
  },
  20_000,
)

it('a break that is only looked at stays, and nothing is changed', async () => {
  const blocks = [{ type: 'p', children: [{ text: 'alpha\nbeta' }] }]
  await open(blocks)
  await clickOn('beta')
  expect(typing()).not.toBeNull()
  await act(async () => {
    const { KeyboardEvent: Key } = canvas().ownerDocument.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent }
    typing()?.dispatchEvent(new Key('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  await settle()
  expect(stored()).toEqual(blocks)
  expect(canvas().querySelectorAll('br')).toHaveLength(1)
}, 20_000)

it('words without a break are changed as before', async () => {
  await open([{ type: 'p', children: around({ text: 'alpha' }) }])
  await clickOn('alpha')
  await typeBehind('alpha')
  expect(stored()).toEqual([{ type: 'p', children: around({ text: 'alphaX' }) }])
}, 20_000)
