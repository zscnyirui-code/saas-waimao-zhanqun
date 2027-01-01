// @vitest-environment happy-dom
// The size of a grid item in the whole easy editor: the canvas is a frame of its own there, a drag is autosaved as one
// change the server takes, the phone view and a page held by someone else have no handle. Real EditorClient, real Puck.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { fromPuckData } from '@/editor/puck-data'
import { type Block, click, closeEditor, content, dispatch, editorWindow, loadParts, openEditor, settle, store, until } from './c3-pr2299-window.ts'

const { save, lock } = vi.hoisted(() => ({ save: vi.fn(), lock: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/canvas-site-action', () => ({ canvasSiteAction: async () => null }))
vi.mock('@/app/editor/photo-actions', () => ({ editorPhotosAction: async () => [] }))
vi.mock('@/app/editor/template-start-action', () => ({ templateChoicesAction: async () => ({ ok: false }) }))
vi.mock('@/app/editor/motion-actions', () => ({ loadMotionAction: async () => ({ ok: true, state: null }), saveMotionAction: vi.fn() }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: lock,
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

const text = (id: string, extra: Record<string, unknown> = {}): Block => ({
  type: 'Heading',
  props: { id, _v: 1, text: `Words of ${id}`, level: 'h3', align: 'start', ...extra },
})
const page = (...items: Block[]) => ({
  root: { props: { title: 'Home' } },
  content: [{ type: 'Grid', props: { id: 'g', _v: 1, columns: 3, gap: 'md', items } }],
})
const canvas = () => {
  const found = [...document.querySelectorAll('iframe')].map((f) => f.contentDocument).find((d) => d?.querySelector('[data-puck-component="g"]'))
  if (!found) throw new Error('no canvas')
  return found
}
const handles = () => [...canvas().querySelectorAll<HTMLElement>('[data-grid-handle]')]
const selectItem = async (index: number) => {
  await dispatch({ type: 'setUi', ui: { itemSelector: { index, zone: 'g:items' } } })
  await settle(150)
}
const place = (id: string) => (content()[0]?.props.items as Block[]).find((b) => b.props.id === id)?.props._place

beforeAll(loadParts, 60_000)
beforeEach(() => {
  save.mockReset().mockResolvedValue({ ok: true, draftVersion: 8 })
  lock.mockReset().mockResolvedValue({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' })
  vi.stubGlobal('fetch', async () => Response.json({ themeId: 'lighting-industrial', overrides: {}, updatedAt: 't1', canEdit: true }))
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

it('a drag in the frame is one change, autosaved once, that the server takes; undo takes all of it back', async () => {
  await openEditor({ page: page(text('a'), text('b')) })
  await until(() => canvas() !== null, 'the canvas')
  await selectItem(0)
  await settle(300)
  const steps = store().history.histories.length
  const [handle] = handles()
  if (!handle) throw new Error('no handle on the selected item')
  const view = canvas().defaultView as Window & typeof globalThis
  view.Element.prototype.setPointerCapture ??= () => {}
  for (const doc of [document, canvas()]) doc.elementsFromPoint = () => []
  const own = canvas().querySelector('[data-puck-component="a"]') as HTMLElement
  own.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100)
  const zone = own.closest('.grid-items') as HTMLElement
  zone.getBoundingClientRect = () => new DOMRect(0, 0, 632, 100)
  Object.defineProperty(zone, 'clientWidth', { value: 632, configurable: true })
  zone.style.columnGap = '16px'
  zone.style.rowGap = '16px'
  const pointer = (type: string, clientX: number, clientY: number) =>
    act(
      async () =>
        void handle.dispatchEvent(
          new view.PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 1, isPrimary: true, clientX, clientY, button: 0 }),
        ),
    )
  await pointer('pointerdown', 200, 100)
  for (const x of [250, 300, 350, 420]) await pointer('pointermove', x, 100)
  await settle(2_400)
  expect(save, 'nothing is saved while the pointer is down').not.toHaveBeenCalled()
  await pointer('pointerup', 420, 100)
  await until(() => save.mock.calls.length > 0, 'saving')
  await settle(2_400)
  expect(save).toHaveBeenCalledTimes(1)
  const read = fromPuckData(save.mock.calls[0]?.[3] as PageData, FULL_BLOCK_REGISTRY)
  if (!read.ok) throw new Error(read.issues.join('\n'))
  const items = (read.page.content[0] as unknown as Block).props.items as Block[]
  expect(items.map((b) => b.props.id)).toEqual(['a', 'b'])
  expect(items[0]?.props._place).toMatchObject({ cols: 2 })
  expect(items[1]?.props).not.toHaveProperty('_place')
  expect(store().history.histories.length).toBe(steps + 1)
  await act(async () => store().history.back())
  await settle()
  expect(place('a')).toBeUndefined()
}, 30_000)

it('the phone view has no handle, and the computer view has it again', async () => {
  await openEditor({ page: page(text('a', { _place: { cols: 2 } }), text('b')) })
  await selectItem(0)
  expect(handles()).toHaveLength(1)
  await click(editorWindow().querySelector('[data-editor-device="phone"]'))
  await settle(150)
  expect(handles()).toHaveLength(0)
  expect(place('a')).toEqual({ cols: 2 })
  await click(editorWindow().querySelector('[data-editor-device="desktop"]'))
  await selectItem(0)
  expect(handles()).toHaveLength(1)
})

it('a page someone else is editing shows the sizes and has no handle', async () => {
  lock.mockResolvedValue({ ok: true, acquired: false, holderUserId: 'other', holderName: 'Lin', expiresAt: '2099-01-01T00:00:00Z' })
  await openEditor({ page: page(text('a', { _place: { cols: 2 } }), text('b')) })
  await settle(300)
  await selectItem(0)
  expect(canvas().querySelector('[data-place="2x1"]')).not.toBeNull()
  expect(handles()).toHaveLength(0)
  expect(canvas().querySelector('[data-section-tool="size"]')).toBeNull()
})
