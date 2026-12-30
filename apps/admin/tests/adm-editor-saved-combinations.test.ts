// @vitest-environment happy-dom
// The page editor's Combinations panel: save blocks on one page, add them to another. Real EditorClient and real Puck; the
// Server Actions are replaced by a list in memory (their own test runs them against a database).
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import type { Data } from '@puckeditor/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import { MAX_TOTAL_BLOCKS } from '@/editor/dnd-guards'

type Saved = { id: string; name: string; blocks: unknown[] }
type Block = { type: string; props: Record<string, unknown> & { id: string } }
const server = vi.hoisted(() => ({ list: [] as unknown[], down: false, listed: 0 }))
vi.mock('@/app/editor/saved-combinations-action', () => ({
  listCombinationsAction: async () => {
    server.listed += 1
    return server.down ? { ok: false, reason: 'failed' } : { ok: true, combinations: server.list }
  },
  saveCombinationAction: async (_site: string, input: { name: string; blocks: unknown[] }) => {
    server.list = [...server.list, { id: `c${server.list.length + 1}`, name: input.name.trim(), blocks: structuredClone(input.blocks) }]
    return { ok: true, combinations: server.list }
  },
  deleteCombinationAction: async (_site: string, id: string) => {
    server.list = (server.list as Saved[]).filter((item) => item.id !== id)
    return { ok: true, combinations: server.list }
  },
}))
const saveDraft = vi.hoisted(() => vi.fn())
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: saveDraft, previewAction: vi.fn(), publishAction: vi.fn() }))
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

const text = (id: string, headline: string): Block => ({ type: 'Hero', props: { id, headline, align: 'start', media: { kind: 'none' } } })
const FORM: Block = {
  type: 'InquiryForm',
  props: { id: 'form', title: 'Ask us', extraFields: ['company'], submitLabel: 'Send', consentText: 'Ok.', successMessage: 'Sent.' },
}
const SECTION: Block = { type: 'Section', props: { id: 'section', width: 'normal', background: 'none', children: [text('inner', 'Inside'), FORM] } }
const page = (...content: Block[]) => ({ root: { props: { title: 'Page' } }, content }) as unknown as PageData

let host: HTMLDivElement
let root: Root
const settle = (ms = 80) => act(async () => new Promise((done) => setTimeout(done, ms)))
const store = () =>
  (
    window as unknown as {
      __PUCK_INTERNAL_DO_NOT_USE: {
        appStore: { getState: () => { dispatch: (action: unknown) => void; state: { data: Data }; history: { back: () => void } } }
      }
    }
  ).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const setUi = (ui: object) => act(async () => store().dispatch({ type: 'setUi', ui }))
const content = () => store().state.data.content as unknown as Block[]
const panel = () => host.querySelector('[data-combinations]') as HTMLElement
const button = (name: string, from: ParentNode = panel()) =>
  [...from.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name) as HTMLButtonElement
const tick = (label: string) => act(async () => [...panel().querySelectorAll('label')].find((l) => l.textContent === label)?.click())
const checked = () =>
  [...panel().querySelectorAll('[role="checkbox"][aria-checked="true"]')].map(
    (box) => box.closest('label')?.textContent ?? document.querySelector(`label[for="${box.id}"]`)?.textContent,
  )

async function open(initialPage: PageData, extra: { canEdit?: boolean; locale?: 'en' | 'zh-CN' } = {}) {
  const locale = extra.locale ?? 'en'
  root = createRoot(host)
  await act(async () =>
    root.render(
      h(
        NextIntlClientProvider,
        { locale, messages: MESSAGES[locale], timeZone: 'UTC' } as never,
        h(EditorClient, {
          initialPage,
          locale,
          requiredBlockIds: [],
          canEdit: extra.canEdit ?? true,
          persisted: { siteId: '11111111-1111-4111-8111-111111111111', pageId: '22222222-2222-4222-8222-222222222222', draftVersion: 1 },
        }),
      ),
    ),
  )
  await settle()
  await setUi({ plugin: { current: 'combinations' }, leftSideBarVisible: true })
  await settle()
}
async function saveAs(name: string) {
  const input = panel().querySelector('input[data-slot="input"]') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, name)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('Save combination').click())
  await settle()
}
const idsOf = (blocks: readonly Block[]): string[] =>
  blocks.flatMap((block) => [
    block.props.id,
    ...idsOf(
      Object.values(block.props)
        .flatMap((value) => (Array.isArray(value) ? value : []))
        .filter((v) => v?.props?.id) as Block[],
    ),
  ])
const withoutIds = (blocks: unknown) => JSON.parse(JSON.stringify(blocks, (key, value) => (key === 'id' ? undefined : value)))

beforeEach(() => {
  server.list = []
  server.down = false
  server.listed = 0
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width: 1440, height: 900 })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('saves the ticked blocks on one page and adds a copy after the selected block on another, twice', async () => {
  await open(page(text('hero', 'Lamps'), SECTION, text('last', 'Bye')))
  expect(panel().textContent).toContain('Nothing saved yet.')
  expect(button('Save combination').disabled).toBe(true)
  await tick('Section')
  await tick('Hero: Lamps')
  await saveAs('Intro and form')
  expect((server.list as Saved[]).map((item) => item.name)).toEqual(['Intro and form'])
  // in the order of the page, not of the ticks
  expect((server.list as Saved[])[0]?.blocks).toEqual([text('hero', 'Lamps'), SECTION])
  expect(panel().querySelector('[role="status"]')?.textContent).toBe('Saved “Intro and form”.')
  await act(async () => root.unmount())

  await open(page(text('a', 'First'), text('b', 'Second')))
  await setUi({ itemSelector: { index: 0, zone: 'root:default-zone' } })
  await act(async () => button('Add to page: Intro and form').click())
  // Puck writes a step into its history 250 ms after the change
  await settle(400)
  expect(content().map((block) => block.props.headline ?? block.type)).toEqual(['First', 'Lamps', 'Section', 'Second'])
  expect(withoutIds(content().slice(1, 3))).toEqual(withoutIds([text('hero', 'Lamps'), SECTION]))
  await act(async () => button('Add to page: Intro and form').click())
  // Puck writes a step into its history 250 ms after the change
  await settle(400)
  expect(content().map((block) => block.props.headline ?? block.type)).toEqual(['First', 'Lamps', 'Section', 'Lamps', 'Section', 'Second'])
  const ids = idsOf(content())
  expect(ids).toHaveLength(10)
  expect(new Set(ids).size).toBe(10)
  // the saved one is untouched, and one step back takes the last copy out again
  expect(idsOf((server.list as Saved[])[0]?.blocks as Block[])).toEqual(['hero', 'section', 'inner', 'form'])
  await act(async () => store().history.back())
  await settle()
  expect(content()).toHaveLength(4)
})

it('offers the selected block, inside a container too, and saves a container once', async () => {
  await open(page(text('hero', 'Lamps'), SECTION))
  await setUi({ itemSelector: { index: 1, zone: 'section:children' } })
  expect(checked()).toEqual(['Inquiry form: Ask us'])
  await saveAs('Form')
  expect((server.list as Saved[])[0]?.blocks).toEqual([FORM])
  await tick('Section')
  await saveAs('Section with its form')
  expect((server.list as Saved[])[1]?.blocks).toEqual([SECTION])
})

it('adds nothing when the page would hold too many blocks', async () => {
  server.list = [{ id: 'c1', name: 'Two', blocks: [text('x', 'X'), text('y', 'Y')] }]
  const nested = Array.from({ length: MAX_TOTAL_BLOCKS - 2 }, (_, n) => text(`n${n}`, 'N'))
  await open(page({ ...SECTION, props: { ...SECTION.props, children: nested } }))
  await act(async () => button('Add to page: Two').click())
  await settle()
  expect(content()).toHaveLength(1)
  expect(panel().querySelector('[role="alert"]')?.textContent).toContain('500 blocks')
}, 60_000)

it('asks before deleting', async () => {
  server.list = [{ id: 'c1', name: 'Old', blocks: [text('x', 'X')] }]
  await open(page(text('a', 'First')))
  await act(async () => button('Delete: Old').click())
  expect(server.list).toHaveLength(1)
  const dialog = [...document.querySelectorAll('dialog, [role="dialog"], [role="alertdialog"]')].find((d) =>
    d.textContent?.includes('Delete “Old”?'),
  ) as HTMLElement
  await act(async () => button('Delete', dialog).click())
  await settle()
  expect(server.list).toEqual([])
  expect(panel().textContent).toContain('Nothing saved yet.')
})

it('reads the list only when the panel is opened, says when it could not, and gives a reader nothing to change', async () => {
  server.down = true
  await open(page(text('a', 'First')), { canEdit: false })
  expect(server.listed).toBe(1)
  expect(panel().querySelector('[role="alert"]')?.textContent).toContain('did not work')
  server.down = false
  server.list = [{ id: 'c1', name: 'Shared', blocks: [text('x', 'X')] }]
  await act(async () => button('Try again').click())
  await settle()
  expect(panel().textContent).toContain('Shared')
  expect([...panel().querySelectorAll('button, input')]).toEqual([])
})

it('keeps the headline box the merchant is typing in', async () => {
  await open(page(text('a', 'First')))
  await setUi({ itemSelector: { index: 0, zone: 'root:default-zone' } })
  await settle()
  const box = () => document.querySelector<HTMLInputElement | HTMLTextAreaElement>('[id^="a_"][id$="_headline"]')
  const before = box()
  const proto = before instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(before, 'First!')
    before?.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settle()
  expect(content()[0]?.props.headline).toBe('First!')
  expect(box()).toBe(before)
})
