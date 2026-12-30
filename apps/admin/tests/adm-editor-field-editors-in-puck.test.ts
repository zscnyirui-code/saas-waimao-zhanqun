// @vitest-environment happy-dom
// The new field editors inside the real page editor: real EditorClient, real Puck, its undo, and its choice of block.
// happy-dom has no layout, so dragging a row to another place, which is Puck's own, is not covered here.
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'

const P = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'] as const
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: vi.fn(), previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/lifecycle-actions', () => ({}))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/catalog-choices-action', () => ({
  loadCatalogChoicesAction: async () => ({
    products: [
      { id: P[0], nameZh: '路灯', nameEn: 'Street light', code: 'SL-1', live: true },
      { id: P[1], nameZh: '投光灯', nameEn: 'Flood light', code: 'FL-2', live: true },
    ],
    categories: [],
  }),
}))

type Block = { type: string; props: Record<string, unknown> }
type Store = {
  getState: () => { dispatch: (action: unknown) => void; history: { back: () => void }; state: { data: { content: Block[] } } }
}
const PAGE = {
  root: { props: { title: 'Home' } },
  content: [
    { type: 'ProductGrid', props: { id: 'grid-a', source: { kind: 'all' }, columns: 3 } },
    { type: 'ProductGrid', props: { id: 'grid-b', source: { kind: 'all' }, columns: 3 } },
    { type: 'DataTable', props: { id: 'table', headers: ['Size', 'Length'], rows: [['M8', '10']] } },
  ],
} as unknown as PageData

let host: HTMLDivElement
let root: Root
const store = () => (window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: Store } }).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
// Puck writes its history 250 ms after a change
const settle = (ms = 100) => act(async () => new Promise((done) => setTimeout(done, ms)))
const props = (index: number) => store().state.data.content[index]?.props ?? {}
const select = async (index: number) => {
  await act(async () => store().dispatch({ type: 'setUi', ui: { itemSelector: { index, zone: 'root:default-zone' } } }))
  await settle()
}
const field = (name: string) => [...document.querySelectorAll(`[data-field="${name}"]`)].at(-1) as HTMLElement
const rows = (name: string) => [...field(name).querySelectorAll('[data-dnd-container] > div')].map((row) => row.firstElementChild as HTMLElement)
const press = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click())
const type = (input: Element | null, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input?.dispatchEvent(new Event('input', { bubbles: true }))
  })
async function chooseKind(kind: string) {
  await act(async () => {
    const picker = field('source').querySelector('select') as HTMLSelectElement
    picker.value = JSON.stringify({ value: kind })
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await act(async () => (window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width: 1440, height: 900 }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () =>
    root.render(
      h(
        NextIntlClientProvider,
        { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never,
        h(EditorClient, { initialPage: PAGE, locale: 'en', requiredBlockIds: [] }),
      ),
    ),
  )
  await settle()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('puts the products picked into the page, takes the last one back with undo, and keeps an unfinished choice to its own block', async () => {
  await select(0)
  await chooseKind('manual')
  expect(props(0).source).toEqual({ kind: 'all' })
  for (const id of [P[1], P[0]]) {
    if (!document.querySelector('[data-option-value]')) await press(field('source').querySelector('[data-slot="multi-select-trigger"]'))
    await press(document.querySelector(`[data-option-value="${id}"]`))
    await settle(400)
  }
  expect(props(0).source).toEqual({ kind: 'manual', productIds: [P[1], P[0]] })
  expect(rows('source').map((row) => row.textContent)).toEqual(['Flood light · FL-2', 'Street light · SL-1'])

  await act(async () => store().history.back())
  await settle()
  expect(props(0).source).toEqual({ kind: 'manual', productIds: [P[1]] })
  expect(rows('source').map((row) => row.textContent)).toEqual(['Flood light · FL-2'])

  await select(1)
  await chooseKind('manual')
  expect(field('source').querySelector('[data-unfinished]')).not.toBeNull()
  await select(0)
  await select(1)
  expect(field('source').querySelector('[data-unfinished]')).toBeNull()
  expect(props(1).source).toEqual({ kind: 'all' })
})

it('names the cells of a row after the headings as they are now', async () => {
  await select(2)
  await press(rows('headers')[1])
  await type(field('headers').querySelector('input'), 'Width')
  await settle()
  expect(props(2).headers).toEqual(['Size', 'Width'])
  await press(rows('rows')[0])
  expect([...field('rows').querySelectorAll('label > span')].map((name) => name.textContent)).toEqual(['Size', 'Width'])
  await type(field('rows').querySelectorAll('input')[1] ?? null, '12')
  expect(props(2).rows).toEqual([['M8', '12']])
  // the input being typed in is still the same one
  expect(field('rows').querySelectorAll('input')[1]?.value).toBe('12')
})
