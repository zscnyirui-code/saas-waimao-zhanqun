// @vitest-environment happy-dom
// Lane "large pages", L6, as far as it holds whatever turns out to be slow: a page of 500 parts opens in the real editor, every
// part can be reached with the keyboard in the order of the page, and a part further down shows its own words once selected.
// Nothing here measures time; the limits of the tests are only there to end a hang.
import { type PageData, walkBlocks } from '@platform/sitespec'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { countParts, largePage, marksIn, slotsOf } from '../../renderer/tests/w2-large-page.ts'
import { leftUndrawn } from '../../renderer/tests/w2-large-styles.ts'
import { closeEditor, content, dispatch, loadParts, openEditor, ROOT_ZONE, select, settle, until } from './c3-pr2299-window.ts'
import { everywhere } from './w2-canvas-box.ts'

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

const PAGE = largePage()
const ids = (page: PageData) => {
  const out: string[] = []
  walkBlocks(page, slotsOf, ({ block }) => out.push(String(block.props.id)))
  return out
}
const drawn = () => everywhere('[data-puck-component]')
const shown = () => ({ root: { props: {} }, content: content() }) as unknown as PageData

it('a page of 500 parts opens, and the keyboard reaches every part in the order of the page', async () => {
  await openEditor({ page: PAGE })
  await until(() => drawn().length >= 500, 'putting every part on the canvas', 60_000)
  const order = ids(PAGE)
  expect(order).toHaveLength(500)
  expect(drawn().map((part) => part.getAttribute('data-puck-component'))).toEqual(order)
  const lost = drawn().filter((part) => (part as HTMLElement).tabIndex !== 0 || part.closest('[hidden], [inert], [aria-hidden="true"]'))
  expect(lost.map((part) => part.getAttribute('data-puck-component'))).toEqual([])
  // the canvas draws every part: none of its styles leaves one undrawn until it comes near
  const sheets = everywhere('style').map((style) => style.textContent ?? '')
  expect(sheets.filter((css) => css.includes('.ec-block')).length).toBeGreaterThan(0)
  expect(sheets.flatMap(leftUndrawn)).toEqual([])
  expect(drawn().flatMap((part) => leftUndrawn(part.getAttribute('style') ?? ''))).toEqual([])
  // opening alone changes nothing and stores nothing
  expect(countParts(shown()).total).toBe(500)
  expect(server.saveDraftAction).not.toHaveBeenCalled()
}, 180_000)

it('a part far down shows its own words once it is selected', async () => {
  await openEditor({ page: PAGE })
  const at = PAGE.content.findLastIndex((block) => block.type === 'RichText')
  const block = PAGE.content[at]
  expect(at).toBeGreaterThan(250)
  await select(at)
  const words = () => marksIn(everywhere(`[data-puck-component="${block?.props.id}"]`)[0]?.textContent ?? '')
  await until(() => words().size > 0, 'drawing the selected part', 30_000)
  // every sentence of the part
  const texts = [...marksIn(JSON.stringify(block))].filter((mark) => mark.startsWith('x'))
  expect(texts.length).toBeGreaterThan(3)
  expect(texts.filter((mark) => !words().has(mark))).toEqual([])
}, 180_000)

it.each([
  ['en', 'maximum block count is 500'],
  ['zh-CN', '单页区块总数不可超过 500 个'],
] as const)(
  'part 501 is refused with a message, and the 500 stay and are saved (%s)',
  async (locale, said) => {
    await openEditor({ page: PAGE, locale, view: 'advanced', props: { uiLocale: locale } })
    await dispatch({ type: 'insert', componentType: 'Spacer', destinationIndex: 1, destinationZone: ROOT_ZONE })
    await until(() => document.body.textContent?.includes(said) === true, 'the message', 30_000)
    await until(() => countParts(shown()).total === 500, 'taking the part back', 30_000)
    expect(ids(shown())).toEqual(ids(PAGE))
    // part 500 is fine: one out, one in
    await dispatch({ type: 'remove', index: 1, zone: ROOT_ZONE })
    await settle(50)
    expect(countParts(shown()).total).toBe(499)
    await dispatch({ type: 'insert', componentType: 'Spacer', destinationIndex: 1, destinationZone: ROOT_ZONE })
    await until(() => countParts(shown()).total === 500, 'adding part 500', 30_000)
    const sent = () => (server.saveDraftAction.mock.calls.at(-1)?.[3] ?? { root: {}, content: [] }) as PageData
    await until(() => countParts(sent()).total === 500, 'saving 500 parts', 60_000)
    expect(server.saveDraftAction.mock.calls.filter((call) => countParts(call[3] as PageData).total > 500)).toEqual([])
  },
  240_000,
)
