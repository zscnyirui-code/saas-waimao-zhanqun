// @vitest-environment happy-dom
// A ready-made combination dropped on the page, in the real editor. happy-dom has no layout, so Puck finds no place to drop
// (see adm-editor-drag-regression.test.ts): the drop is made here with the steps Puck itself takes when one lands. That a
// pointer can carry the card there is for the browser test.
import { BUILTIN_COMBINATIONS } from '@platform/renderer/builtin-combinations'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const { save } = vi.hoisted(() => ({ save: vi.fn() }))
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
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

import { click, closeEditor, content, dispatch, editorWindow, loadParts, openEditor, ROOT_ZONE, settle, store, tool, until } from './c3-pr2299-window'

const PAGE = {
  root: { props: { title: 'Home' } },
  content: [
    { type: 'Hero', props: { id: 'hero', headline: 'Lamps', align: 'start', media: { kind: 'none' } } },
    { type: 'Spacer', props: { id: 'space', size: 'md' } },
  ],
}
const FORMS = ['InquiryForm', 'ContactForm']
const plain = BUILTIN_COMBINATIONS.filter(({ blocks }) => blocks.every(({ type }) => !FORMS.includes(type)))
const types = () => content().map(({ type }) => type)

beforeAll(loadParts, 60_000)
beforeEach(() => {
  save.mockReset().mockResolvedValue({ ok: true, draftVersion: 8 })
  vi.stubGlobal('fetch', async () => Response.json({ siteId: 's', themeId: 'lighting-industrial', overrides: {}, updatedAt: 't', canEdit: true }))
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

async function openReady(props: object = {}) {
  await openEditor({ page: PAGE, props })
  await tool('add')
  await until(() => editorWindow().querySelector('[data-section-category="ready"]') !== null, 'the part with ready-made combinations')
  await click(editorWindow().querySelector('[data-section-category="ready"]'))
  await settle()
}
/** The name Puck's list knows this card by, which is what it inserts when the card is dropped */
function dragName(id: string): string {
  const card = editorWindow().querySelector(`[data-ready-combination="${id}"]`)
  const dragged = card?.closest('[data-testid^="drawer-item:"]') ?? card?.querySelector('[data-testid^="drawer-item:"]')
  if (!dragged) throw new Error(`${id} cannot be dragged: it is not an item of Puck's list`)
  return (dragged.getAttribute('data-testid') ?? '').slice('drawer-item:'.length)
}
async function drop(id: string, index: number) {
  const insert = { type: 'insert', componentType: dragName(id), destinationIndex: index, destinationZone: ROOT_ZONE, id: `dropped-${id}` }
  await act(async () => {
    store().dispatch({ ...insert, recordHistory: true })
    store().dispatch({ type: 'setUi', ui: { itemSelector: { index, zone: ROOT_ZONE } } })
  })
  await settle()
}

it('every card can be dragged, under a name of its own', async () => {
  await openReady()
  const names = BUILTIN_COMBINATIONS.map(({ id }) => dragName(id))
  expect(new Set(names).size).toBe(24)
  // a drop has to tell a combination from a single section
  for (const name of names) expect(FULL_BLOCK_REGISTRY.get(name), name).toBeUndefined()
})

it('puts the whole combination where it was dropped, as parts the page can hold', async () => {
  await openReady()
  for (const { id, blocks } of plain.slice(0, 3)) {
    await drop(id, 1)
    expect(types(), id).toEqual(['Hero', ...blocks.map(({ type }) => type), 'Spacer'])
    const ids = content().map(({ props }) => props.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const type of types()) expect(FULL_BLOCK_REGISTRY.get(type), type).toBeDefined()
    await dispatch({ type: 'setData', data: PAGE })
  }
})

it('is taken out again with one step back', async () => {
  await openReady()
  await settle(400)
  const steps = store().history.histories.length
  await drop(plain[0]?.id ?? '', 2)
  await settle(400)
  expect(types()).toEqual(['Hero', 'Spacer', ...(plain[0]?.blocks ?? []).map(({ type }) => type)])
  expect(store().history.histories).toHaveLength(steps + 1)
  await act(async () => store().history.back())
  await settle()
  expect(types()).toEqual(['Hero', 'Spacer'])
})

it('leaves the form out when the page has one', async () => {
  const form = { type: 'InquiryForm', props: { ...FULL_BLOCK_REGISTRY.get('InquiryForm')?.defaults, id: 'form' } }
  await openReady()
  await dispatch({ type: 'setData', data: { ...PAGE, content: [...PAGE.content, form] } })
  const combination = BUILTIN_COMBINATIONS.find(({ blocks }) => blocks.some(({ type }) => FORMS.includes(type)))
  await drop(combination?.id ?? '', 1)
  const rest = (combination?.blocks ?? []).map(({ type }) => type).filter((type) => !FORMS.includes(type))
  expect(types()).toEqual(['Hero', ...rest, 'Spacer', 'InquiryForm'])
  expect(document.body.textContent).toMatch(/already has an inquiry form/i)
})
