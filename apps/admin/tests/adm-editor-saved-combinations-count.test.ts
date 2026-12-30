// @vitest-environment happy-dom
// Saving several blocks together keeps every one that was chosen: the first click on the block already ticked is a yes to it,
// rows stay where they are, choices outlive the panel being built again, and what was stored is counted. Real EditorClient
// and real Puck; the Server Actions are a list in memory that can be made to lose blocks.
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import type { Data } from '@puckeditor/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'

type Block = { type: string; props: Record<string, unknown> & { id: string } }
type Saved = { id: string; name: string; blocks: Block[] }
const server = vi.hoisted(() => ({ list: [] as { id: string; name: string; blocks: unknown[] }[], keepOnly: Number.POSITIVE_INFINITY }))
vi.mock('@/app/editor/saved-combinations-action', () => ({
  listCombinationsAction: async () => ({ ok: true, combinations: server.list }),
  saveCombinationAction: async (_site: string, input: { name: string; blocks: unknown[] }) => {
    const blocks = structuredClone(input.blocks).slice(0, server.keepOnly)
    server.list = [...server.list, { id: `c${server.list.length + 1}`, name: input.name.trim(), blocks }]
    return { ok: true, combinations: server.list }
  },
  deleteCombinationAction: vi.fn(),
}))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: vi.fn(), previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))
vi.mock('@/app/editor/lifecycle-panel', () => ({ LifecyclePanel: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))

const hero = (id: string): Block => ({ type: 'Hero', props: { id, headline: id, align: 'start', media: { kind: 'none' } } })
const BOX: Block = {
  type: 'Section',
  props: { id: 'box', width: 'container', background: 'default', padding: 'normal', children: [hero('in-1'), hero('in-2')] },
}
const PAGE = { root: { props: { title: 'Page' } }, content: [hero('a'), hero('b'), BOX, hero('c')] } as unknown as PageData

let host: HTMLDivElement
let root: Root
const settle = (ms = 80) => act(async () => new Promise((done) => setTimeout(done, ms)))
const size = (width: number) => (window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width, height: 900 })
const store = () =>
  (
    window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (a: unknown) => void; state: { data: Data } } } } }
  ).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const setUi = (ui: object) => act(async () => store().dispatch({ type: 'setUi', ui }))
const select = (index: number, zone = 'root:default-zone') => setUi({ itemSelector: { index, zone } })
const panel = () => host.querySelector('[data-combinations]') as HTMLElement
const rows = () => [...panel().querySelectorAll('label')].map((l) => l.textContent).filter((t) => t?.includes(':') || t === 'Section')
const click = (label: string) => act(async () => [...panel().querySelectorAll('label')].find((l) => l.textContent === label)?.click())
const ticked = () => [...panel().querySelectorAll('[role="checkbox"][aria-checked="true"]')].map((box) => box.closest('label')?.textContent)
const chosen = () => panel().querySelector('[data-chosen-count]')?.textContent
const name = () => panel().querySelector('input[data-slot="input"]') as HTMLInputElement
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(name(), value)
    name().dispatchEvent(new Event('input', { bubbles: true }))
  })
const save = async () => {
  await act(async () => (panel().querySelector('button[type="submit"]') as HTMLButtonElement).click())
  await settle()
}
const stored = () => (server.list as Saved[]).at(-1)?.blocks.map((b) => b.props.id)

beforeEach(async () => {
  server.list = []
  server.keepOnly = Number.POSITIVE_INFINITY
  size(1440)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () =>
    root.render(
      h(
        NextIntlClientProvider,
        { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never,
        h(EditorClient, {
          initialPage: PAGE,
          locale: 'en',
          requiredBlockIds: [],
          canEdit: true,
          persisted: { siteId: '11111111-1111-4111-8111-111111111111', pageId: '22222222-2222-4222-8222-222222222222', draftVersion: 1 },
        }),
      ),
    ),
  )
  await settle()
  await setUi({ plugin: { current: 'combinations' }, leftSideBarVisible: true })
  await settle()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('keeps the selected block when it is clicked to be included, and says how many are chosen and stored', async () => {
  expect(chosen()).toBe('Nothing chosen yet')
  await select(0)
  expect(ticked()).toEqual(['Hero: a'])
  for (const label of ['Hero: a', 'Hero: b', 'Hero: c']) await click(label)
  expect(ticked()).toEqual(['Hero: a', 'Hero: b', 'Hero: c'])
  expect(chosen()).toBe('3 chosen')
  await type('Three')
  await save()
  expect(stored()).toEqual(['a', 'b', 'c'])
  expect(panel().querySelector('[role="status"]')?.textContent).toBe('Saved “Three”.')
  expect(panel().querySelector('[data-stored-count]')?.textContent).toBe('It holds all 3 blocks you chose.')
  expect(panel().querySelector('[data-combination]')?.textContent).toContain('3 blocks')
})

it('lets a second click take the selected block out again', async () => {
  await select(0)
  await click('Hero: a')
  await click('Hero: a')
  expect(ticked()).toEqual([])
  await click('Hero: b')
  expect(ticked()).toEqual(['Hero: b'])
})

it('moves no row when a block inside another is selected, and keeps what was chosen in there', async () => {
  const before = rows()
  expect(before).toEqual(['Hero: a', 'Hero: b', 'Section', 'Hero: c'])
  await click('Hero: c')
  await select(1, 'box:children')
  expect(rows()).toEqual([...before, 'Hero: in-2'])
  await click('Hero: in-2')
  await select(0, 'box:children')
  expect(rows().slice(0, 4)).toEqual(before)
  await click('Hero: in-1')
  await select(0)
  expect(chosen()).toBe('3 chosen')
  await type('Mixed')
  await save()
  // as they stand on the page
  expect(stored()).toEqual(['in-1', 'in-2', 'c'])
})

it('saves a container once, with what is inside it counted', async () => {
  await select(0, 'box:children')
  await click('Hero: in-1')
  await click('Section')
  expect(chosen()).toBe('1 chosen')
  await type('Box')
  await save()
  expect(stored()).toEqual(['box'])
  expect(panel().querySelector('[data-combination]')?.textContent).toContain('1 block, with 2 more inside')
})

it('keeps the choices and the name when Puck builds the panel again', async () => {
  await click('Hero: a')
  await click('Hero: b')
  await type('Half done')
  const before = panel()
  // the editor refuses a page nested too deep, and mounts Puck again with the last good one
  const deep = [1, 2, 3, 4].reduce<Block>((child, n) => ({ ...BOX, props: { ...BOX.props, id: `deep-${n}`, children: [child] } }), hero('bottom'))
  await act(async () => store().dispatch({ type: 'setData', data: { ...store().state.data, content: [deep] } }))
  await settle(400)
  await setUi({ plugin: { current: 'combinations' }, leftSideBarVisible: true })
  await settle()
  expect(panel()).not.toBe(before)
  expect(ticked()).toEqual(['Hero: a', 'Hero: b'])
  expect(name().value).toBe('Half done')
  await save()
  expect(stored()).toEqual(['a', 'b'])
})

it('never says saved when fewer were stored than chosen', async () => {
  server.keepOnly = 1
  for (const label of ['Hero: a', 'Hero: b', 'Hero: c']) await click(label)
  await type('Lost')
  await save()
  expect(panel().querySelector('[role="alert"]')?.textContent).toContain('Only 1 of the 3 blocks you chose were saved')
  expect(panel().textContent).not.toContain('Saved “Lost”')
})
