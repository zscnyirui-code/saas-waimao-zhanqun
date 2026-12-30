// @vitest-environment happy-dom
// The theme panel and the Combinations panel are on one editor page and both write the site record. Saving a combination
// must not make the next theme save look like someone else's change, and someone else's change must still be reported.
// Real EditorClient, theme panel and Puck; the Server Actions are a small site record in memory with a stamp.
import { MESSAGES } from '@platform/i18n'
import { BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import type { PageData, ThemeOverrides } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import { applyThemeEdit, themePreview } from '@/editor/theme-edit'

const SITE = '11111111-1111-4111-8111-111111111111'
const site = vi.hoisted(() => ({ stamp: 1, overrides: {} as object, combinations: [] as unknown[], saves: [] as unknown[] }))
const stampOf = (n: number) => `2026-12-30T00:00:00.00000${n}Z`
const change = (to: Partial<typeof site>) => {
  const from = stampOf(site.stamp)
  site.stamp += 1
  Object.assign(site, to)
  return { from, to: stampOf(site.stamp) }
}
const view = (overrides: ThemeOverrides) => {
  const base = BUILTIN_THEMES[0]
  if (!base) throw new Error('no theme')
  const { tokens, contrast } = themePreview(base.tokens, overrides)
  return { ok: true as const, overrides, colors: tokens.color, fonts: tokens.font, contrast, themeId: base.id }
}
vi.mock('@/app/editor/actions', () => ({
  saveDraftAction: vi.fn(),
  previewAction: vi.fn(),
  publishAction: vi.fn(),
  loadThemeAction: async () => ({ ...view(site.overrides), persisted: true, siteId: SITE, updatedAt: stampOf(site.stamp), canEdit: true }),
  themeEditAction: async (current: ThemeOverrides, edit: unknown) => {
    const next = applyThemeEdit(current, edit)
    return next.ok ? view(next.overrides) : next
  },
  saveThemeAction: async (_site: string, overrides: ThemeOverrides, base: string) => {
    site.saves.push(base)
    if (base !== stampOf(site.stamp)) return { ok: false, conflict: true, currentUpdatedAt: stampOf(site.stamp) }
    return { ...view(overrides), updatedAt: change({ overrides }).to }
  },
}))
vi.mock('@/app/editor/saved-combinations-action', () => ({
  listCombinationsAction: async () => ({ ok: true, combinations: site.combinations }),
  saveCombinationAction: async (_site: string, input: { name: string; blocks: unknown[] }) => {
    const revision = change({ combinations: [...site.combinations, { id: `c${site.combinations.length}`, ...input }] })
    return { ok: true, combinations: site.combinations, revision }
  },
  deleteCombinationAction: async (_site: string, id: string) => {
    const revision = change({ combinations: (site.combinations as { id: string }[]).filter((item) => item.id !== id) })
    return { ok: true, combinations: site.combinations, revision }
  },
}))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))
vi.mock('@/app/editor/lifecycle-panel', () => ({ LifecyclePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))

const PAGE = {
  root: { props: { title: 'Page' } },
  content: [{ type: 'Hero', props: { id: 'hero', headline: 'Lamps', align: 'start', media: { kind: 'none' } } }],
} as unknown as PageData
const words = MESSAGES.en.editor
const GREEN = '#145339'

let host: HTMLDivElement
let root: Root
const settle = (ms = 80) => act(async () => new Promise((done) => setTimeout(done, ms)))
const button = (name: string, from: ParentNode = host) =>
  [...from.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name) as HTMLButtonElement
const click = async (name: string, from: ParentNode = host) => {
  await act(async () => button(name, from).click())
  await settle()
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const colour = () => host.querySelector('#theme-color-primary')?.parentElement?.querySelector('input[type=text]') as HTMLInputElement
async function pickGreen() {
  await type(colour(), GREEN)
  await settle(300)
}
async function saveCombination(name: string) {
  const panel = host.querySelector('[data-combinations]') as HTMLElement
  await act(async () => (panel.querySelector('[role="checkbox"][aria-checked="false"]') as HTMLElement | null)?.click())
  await type(panel.querySelector('input[data-slot="input"]') as HTMLInputElement, name)
  await click('Save combination', panel)
}

beforeEach(async () => {
  Object.assign(site, { stamp: 1, overrides: {}, combinations: [], saves: [] })
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width: 1440, height: 900 })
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
          persisted: { siteId: SITE, pageId: '22222222-2222-4222-8222-222222222222', draftVersion: 1 },
        }),
      ),
    ),
  )
  await settle()
  const puck = window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (action: unknown) => void } } } }
  await act(async () =>
    puck.__PUCK_INTERNAL_DO_NOT_USE.appStore.getState().dispatch({ type: 'setUi', ui: { plugin: { current: 'combinations' }, leftSideBarVisible: true } }),
  )
  await settle()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('saves a colour picked before two combinations were saved and one deleted', async () => {
  await pickGreen()
  await saveCombination('One')
  await saveCombination('Two')
  await click('Delete: One')
  const dialog = [...document.querySelectorAll('dialog, [role="dialog"], [role="alertdialog"]')].find((d) => d.textContent?.includes('Delete “One”?'))
  await click('Delete', dialog as HTMLElement)
  expect(site.combinations).toHaveLength(1)
  expect(colour().value).toBe(GREEN)
  await click(words.themeSave)
  expect(host.textContent).not.toContain(words.themeConflict)
  expect(host.textContent).toContain(words.themeSaved)
  expect(site.overrides).toMatchObject({ color: { primary: GREEN } })
  // and the panel goes on from there
  await saveCombination('Three')
  await type(colour(), '#452184')
  await settle(300)
  await click(words.themeSave)
  expect(site.overrides).toMatchObject({ color: { primary: '#452184' } })
  expect(site.saves).toHaveLength(2)
})

it.each(['before', 'after'])('still reports a theme that someone else saved %s the combination', async (when) => {
  await pickGreen()
  const theirs = { color: { primary: '#133457' } }
  if (when === 'before') change({ overrides: theirs })
  await saveCombination('One')
  if (when === 'after') change({ overrides: theirs })
  await click(words.themeSave)
  expect(host.textContent).toContain(words.themeConflict)
  expect(site.overrides).toEqual(theirs)
  expect(site.saves).toHaveLength(1)
})
