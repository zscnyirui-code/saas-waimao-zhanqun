// @vitest-environment happy-dom
// Wave 2, lane "canvas", C4 and C5, in the whole editor. C4: links and icons are changed on a desktop and in the narrow window of
// a tablet, where the tools are in a sheet; what was changed is what is saved; the advanced editor has none of it.
// C5: a click on an empty spot beside words of two kinds opens nothing, and never the words of a neighbour.
// happy-dom has no layout, so where a click lands is said by the test: the element, and the place in the text.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { hero, pageOf, section } from './c3-pr2299-review1-box.ts'
import { closeEditor, content, loadParts, openEditor, select, until } from './c3-pr2299-window.ts'
import {
  apply,
  canvas,
  click,
  clickAt,
  clickLink,
  enterText,
  everywhere,
  focused,
  hrefField,
  iconOption,
  iconPanel,
  linkButtons,
  linkPanel,
  part,
  parts,
  press,
  pressLinkButton,
  textNodes,
  typing,
} from './w2-canvas-box.ts'

const server = vi.hoisted(() => ({ saveDraftAction: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ ...server, previewAction: vi.fn(), publishAction: vi.fn() }))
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
beforeEach(() => {
  server.saveDraftAction.mockReset().mockResolvedValue({ ok: true, draftVersion: 8 })
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

const OLD = { kind: 'url', href: 'https://old.example/' }
const NEW = 'https://new.example/'
const PAGE = pageOf(
  hero,
  { type: 'Button', props: { id: 'button', _v: 1, action: { label: 'Ask us', link: OLD }, style: 'primary', align: 'start' } },
  { type: 'Icon', props: { id: 'icon', _v: 1, icon: 'truck', size: 'md', align: 'start' } },
)
const drawn = (id: string) => everywhere(`[data-puck-component="${id}"]`).length > 0

describe.each([
  ['a desktop', 1440],
  ['a tablet', 834],
])('C4, on %s', (_name, width) => {
  it('a link and an icon are changed on the page, and saved', async () => {
    await openEditor({ page: PAGE, width })
    await until(() => drawn('icon'), 'drawing the page')
    await clickLink(canvas('button').querySelector('a') as Element)
    await pressLinkButton()
    // not in a part of the window that is hidden or closed
    expect(linkPanel()?.closest('[hidden], [inert], [aria-hidden="true"]') ?? null).toBeNull()
    expect(hrefField()?.value).toBe(OLD.href)
    await enterText(hrefField(), NEW)
    await apply()
    expect(content()[1]?.props.action).toEqual({ label: 'Ask us', link: { kind: 'url', href: NEW } })
    await click(canvas('icon').querySelector('svg'))
    await click(iconOption('ship'))
    expect(content()[2]?.props.icon).toBe('ship')
    await until(() => JSON.stringify(server.saveDraftAction.mock.calls.at(-1) ?? '').includes('"icon":"ship"'), 'saving', 10_000)
    expect(JSON.stringify(server.saveDraftAction.mock.calls.at(-1))).toContain(NEW)
  }, 40_000)

  it('the keyboard reaches them from the selected section, and Escape gives the focus back', async () => {
    await openEditor({ page: PAGE, width })
    await until(() => drawn('icon'), 'drawing the page')
    await select(1)
    part('action.link')?.focus()
    await click(part('action.link'))
    expect(linkPanel()?.contains(focused())).toBe(true)
    await press(hrefField() as Element, 'Escape')
    expect(linkPanel()).toBeNull()
    expect(focused()).toBe(part('action.link'))
    await select(2)
    await click(part('icon'))
    expect(iconPanel()).not.toBeNull()
  }, 40_000)
})

it('C4: the advanced editor has none of it', async () => {
  await openEditor({ page: PAGE, view: 'advanced' })
  await until(() => drawn('icon'), 'drawing the page')
  await select(1)
  expect(await clickLink(canvas('button').querySelector('a') as Element)).toBe(false)
  await click(canvas('icon').querySelector('svg'))
  expect([linkButtons().length, parts().length, linkPanel(), iconPanel(), typing()]).toEqual([0, 0, null, null, null])
}, 40_000)

describe('C5, an empty spot beside words of two kinds', () => {
  const MARKS = [{ bold: true }, { italic: true }, { link: OLD }]
  const show = async (children: object[]) => {
    await openEditor({ page: pageOf(hero, section('RichText', 'text', { blocks: [{ type: 'p', children }] })) })
    await until(() => Boolean(drawn('text') && canvas('text').textContent?.includes('alpha')), 'drawing the text')
    const paragraph = canvas('text').querySelector('p') as Element
    return { paragraph, inner: paragraph.firstElementChild as Element, stored: structuredClone(content()[1]) }
  }

  it.each(MARKS)(
    'the blank line inside the piece %j opens nothing',
    async (mark) => {
      const { paragraph, inner, stored } = await show([{ text: 'alpha ' }, { text: 'beta\n\ngamma', ...mark }])
      expect([...inner.childNodes].map((node) => node.nodeName)).toEqual(['#text', 'BR', 'BR', '#text'])
      // the pointer is over the paragraph, the cursor would stand between the two breaks
      await clickAt(inner, 2, paragraph)
      expect(typing()?.textContent ?? null).toBeNull()
      expect(content()[1]).toEqual(stored)
    },
    40_000,
  )

  it.each(MARKS)(
    'the space right of the last piece %j opens nothing',
    async (mark) => {
      const { paragraph, inner, stored } = await show([{ text: 'alpha ' }, { text: 'BOLD', ...mark }])
      await clickAt(inner.firstChild as Text, 4, paragraph)
      expect(typing()?.textContent ?? null).toBeNull()
      expect(content()[1]).toEqual(stored)
    },
    40_000,
  )

  it('a click on the words themselves still opens them, each its own', async () => {
    const { paragraph } = await show([{ text: 'alpha ' }, { text: 'beta\n\ngamma', bold: true }])
    for (const [line, words] of [
      ['alpha ', 'alpha '],
      ['beta', 'betagamma'],
      ['gamma', 'betagamma'],
    ] as const) {
      // drawn again after each look, so the words are found anew
      const node = textNodes(paragraph).find((text) => text.data === line) as Text
      await clickAt(node, 2, node.parentElement as Element)
      expect(typing()?.textContent, line).toBe(words)
      await press(typing() as Element, 'Escape')
    }
  }, 40_000)
})
