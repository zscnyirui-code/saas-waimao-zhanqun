// @vitest-environment happy-dom
// Every field's input id stands in the document once. Puck 0.24 mounts its Fields panel both in the right side bar and in a
// phone tab hidden by CSS, so a label's `for` and any lookup by id found the hidden copy first.
// Real EditorClient and real Puck; happy-dom has no layout, so which copy CSS shows is not covered here.
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'

vi.mock('@/app/editor/actions', () => ({ saveDraftAction: vi.fn(), previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/lifecycle-actions', () => ({}))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))

type Ui = { plugin?: { current: string | null }; rightSideBarVisible?: boolean }
type Store = { getState: () => { dispatch: (action: unknown) => void; state: { ui: Ui } } }

const PAGE = {
  root: { props: { title: 'Home' } },
  content: [{ type: 'Hero', props: { id: 'hero', headline: 'Lamps' } }],
} as unknown as PageData

let host: HTMLDivElement
let root: Root
const setWidth = (width: number) =>
  act(async () => (window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width, height: 900 }))
const settle = () => act(async () => new Promise((done) => setTimeout(done, 100)))
const store = () => (window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: Store } }).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const setUi = (ui: object) => act(async () => store().dispatch({ type: 'setUi', ui }))
const selectHero = () => setUi({ itemSelector: { index: 0, zone: 'root:default-zone' } })

function fieldIds(): string[] {
  return [...document.querySelectorAll('form [id]')].map((element) => element.id)
}
const repeated = () => fieldIds().filter((id, i, all) => all.indexOf(id) !== i)
const headlines = () => [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[id^="hero_"][id$="_headline"]')]

async function openVisualEditor(locale: 'en' | 'zh-CN' = 'en') {
  await setWidth(1440)
  await act(async () =>
    root.render(
      h(
        NextIntlClientProvider,
        { locale, messages: MESSAGES[locale], timeZone: 'UTC' } as never,
        h(EditorClient, { initialPage: PAGE, locale, requiredBlockIds: [] }),
      ),
    ),
  )
  await settle()
  // happy-dom reports a media query's change to "no match" only after it has once reported a match
  await setWidth(1439)
  await selectHero()
  await settle()
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('puts the headline input, and every other field, in the document once on a wide screen', async () => {
  await openVisualEditor()
  expect(headlines().map((field) => field.value)).toEqual(['Lamps'])
  expect(fieldIds().length).toBeGreaterThan(3)
  expect(repeated()).toEqual([])
})

it('keeps one copy on a phone, in the fields tab, and one again when it is turned on its side', async () => {
  await openVisualEditor()
  await setWidth(390)
  await setUi({ plugin: { current: 'fields' }, leftSideBarVisible: true, rightSideBarVisible: false })
  await settle()
  expect(headlines().map((field) => field.value)).toEqual(['Lamps'])
  expect(repeated()).toEqual([])
  expect(store().state.ui.plugin?.current).toBe('fields')

  await setWidth(844)
  await settle()
  expect(headlines().map((field) => field.value)).toEqual(['Lamps'])
  expect(repeated()).toEqual([])
  // the side bar that now holds the fields is open, and the left panel is not an empty tab
  expect(store().state.ui.rightSideBarVisible).toBe(true)
  expect(store().state.ui.plugin?.current).toBe('blocks')
})

it('keeps the name of the phone tab in the language of the editor', async () => {
  await openVisualEditor('zh-CN')
  await setWidth(390)
  await settle()
  expect([...document.querySelectorAll('nav li')].map((tab) => tab.textContent)).toEqual(['区块', '大纲', '字段'])
})
