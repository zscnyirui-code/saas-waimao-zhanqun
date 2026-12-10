// @vitest-environment happy-dom
// Theme-only merchant acceptance. The real editor and panel run; the network boundary
// uses one ordinary, in-memory site. No AI/model, live database or credentials.
import { MESSAGES } from '@platform/i18n'
import type { ThemeOverrides } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '../src/app/editor/editor-client.tsx'
import { demoHomePage, requiredBlockIdsOf } from '../src/app/editor/demo-page.ts'
import { applyThemeEdit } from '../src/editor/theme-edit.ts'

const api = vi.hoisted(() => ({
  loadThemeAction: vi.fn(),
  saveThemeAction: vi.fn(),
  themeEditAction: vi.fn(),
  previewAction: vi.fn(),
  publishAction: vi.fn(),
  saveDraftAction: vi.fn(),
}))
vi.mock('../src/app/editor/actions', () => api)
vi.mock('../src/app/editor/ai-panel', () => ({ AiPanel: () => null }))

const SITE = '00000000-0000-4000-8000-000000000012'
const BASE = '#294156'
const STORED = '#31583e'
const EDITED = '#425a79'
const OTHER = '#70563e'
const THEME = 'lighting-studio'
let record: { overrides: ThemeOverrides; revision: number }
const version = () => new Date(Date.UTC(2025, 0, 1) + record.revision * 1000).toISOString()
let root: Root | undefined
let host: HTMLDivElement

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false })) // open the ordinary mobile toolbar
  host = document.createElement('div')
  document.body.append(host)
  record = { overrides: { color: { primary: STORED } }, revision: 1 }
  api.loadThemeAction.mockImplementation(async () => ({
    ok: true, siteId: SITE, themeId: THEME, overrides: structuredClone(record.overrides), updatedAt: version(),
  }))
  api.saveThemeAction.mockImplementation(async (siteId: string, overrides: ThemeOverrides, base: string) => {
    expect(siteId).toBe(SITE)
    if (base !== version()) return { ok: false, conflict: true, currentUpdatedAt: version() }
    record = { overrides: structuredClone(overrides), revision: record.revision + 1 }
    return { ok: true, updatedAt: version() }
  })
  api.themeEditAction.mockImplementation(async (current: ThemeOverrides, edit: unknown) => {
    const merged = applyThemeEdit(current, edit)
    if (!merged.ok) return merged
    return { ok: true, overrides: merged.overrides, colors: { primary: merged.overrides.color?.primary ?? BASE,
      accent: '#457561', text: '#141414', background: '#ffffff', surface: '#ffffff', textMuted: '#444444', onPrimary: '#ffffff' },
      fonts: { heading: 'system', body: 'system' }, contrast: [] }
  })
  api.previewAction.mockImplementation(async (_data: unknown, _locale: string, draft?: ThemeOverrides) => {
    const hex = (draft ?? record.overrides).color?.primary ?? BASE
    return { ok: true, html: '<!doctype html><p>Preview brand color: ' + hex + '</p>' }
  })
})

async function unmount() {
  if (root) { const r = root; root = undefined; await act(async () => r.unmount()) }
}
afterEach(async () => { await unmount(); host.remove(); vi.unstubAllGlobals() })

async function openEditor(options: { demo?: boolean; preloaded?: boolean } = {}) {
  const page = demoHomePage('en')
  const props = {
    initialPage: page, locale: 'en' as const, requiredBlockIds: requiredBlockIdsOf(page),
    ...(options.demo ? {} : { persisted: { siteId: SITE, pageId: '00000000-0000-4000-8000-000000000014', draftVersion: 1 } }),
    ...(options.preloaded ? { initialTheme: { ok: true as const, siteId: SITE, themeId: THEME,
      overrides: structuredClone(record.overrides), updatedAt: version() } } : {}),
  }
  const r = createRoot(host)
  root = r
  await act(async () => r.render(h(NextIntlClientProvider, { locale: 'en', timeZone: 'UTC', messages: MESSAGES.en,
    children: h(EditorClient, props) })))
  const summary = [...host.querySelectorAll('summary')].find(s => s.textContent?.trim() === MESSAGES.en.editor.themeTitle)
  expect(summary, 'site-style panel is visible').toBeDefined()
  const area = summary!.closest('details')!
  area.open = true
  return area
}
function button(area: ParentNode, name: RegExp): HTMLButtonElement {
  const b = [...area.querySelectorAll('button')].find(el => name.test(el.getAttribute('aria-label') ?? el.textContent?.trim() ?? ''))
  expect(b, 'expected an accessible button matching ' + String(name)).toBeDefined()
  return b!
}
const brand = () => (host.querySelector<HTMLInputElement>('#theme-color-primary')?.value ?? '').toLowerCase()
async function setBrand(area: HTMLElement, hex: string) {
  const input = [...area.querySelectorAll('input')].find(el => el.getAttribute('aria-label') === 'Brand color (hex)')
  expect(input, 'existing accessible brand hex input').toBeDefined()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input!, hex)
    input!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  // Wait for the existing ~200 ms color debounce as a user would; no network.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
  expect(brand()).toBe(hex)
}
async function save(area: HTMLElement) {
  const b = button(area, /\bsave\b/i)
  expect(b.disabled, 'an edited theme can be saved').toBe(false)
  await act(async () => b.click())
}
async function previewBrand() {
  await act(async () => button(host, /^Preview$/i).click())
  const content = host.querySelector('iframe')?.getAttribute('srcdoc') ?? ''
  expect(content).toContain('Preview brand color:')
  return content
}

it('restores a previously saved brand on first open and uses it for Preview before any edit', async () => {
  await openEditor({ preloaded: true })
  expect(brand()).toBe(STORED)
  expect(await previewBrand()).toContain(STORED)
  expect(api.saveThemeAction).not.toHaveBeenCalled()
})

it('merchant can save an edit and see the same brand after a fresh mount', async () => {
  const area = await openEditor()
  await setBrand(area, EDITED)
  expect(record.overrides.color?.primary, 'editing itself is not persistence').toBe(STORED)
  await save(area)
  expect(record.overrides.color?.primary).toBe(EDITED)
  await unmount(); await openEditor()
  expect(brand()).toBe(EDITED)
})

it('reset previews the theme default even before save, then clears the stored override on save', async () => {
  const area = await openEditor()
  const reset = button(area, /^Reset all$/i)
  expect(reset.disabled, 'restored overrides can be reset').toBe(false)
  await act(async () => reset.click())
  expect(brand()).toBe(BASE)
  expect(record.overrides.color?.primary).toBe(STORED)
  expect(await previewBrand()).toContain(BASE)
  const dialog = host.querySelector('dialog')
  if (dialog?.open) await act(async () => button(dialog, /^Close$/i).click())
  await save(area)
  expect(record.overrides).toEqual({})
  await unmount(); await openEditor()
  expect(brand()).toBe(BASE)
})

it('reports a concurrent update rather than silently overwriting the newer saved brand', async () => {
  const area = await openEditor()
  await setBrand(area, EDITED)
  record = { overrides: { color: { primary: OTHER } }, revision: record.revision + 1 }
  await save(area)
  expect(record.overrides.color?.primary).toBe(OTHER)
  expect(brand()).toBe(EDITED) // do not destroy the merchant's unsaved changes on conflict
  const notice = [...host.querySelectorAll('[role="alert"], [role="status"]')].map(el => el.textContent).join(' ')
  expect(notice).toMatch(/conflict|newer|elsewhere|reload|refresh|changed|another|out.of.date|someone/i)
  await act(async () => button(area, /reload|refresh/i).click())
  expect(brand()).toBe(OTHER)
  expect(record.revision).toBe(2) // reload does not write
})


it('demo mode cannot persist a style into a merchant site', async () => {
  const area = await openEditor({ demo: true })
  await setBrand(area, EDITED)
  const enabled = [...area.querySelectorAll('button')].filter(b => !b.disabled && /\bsave\b/i.test(b.getAttribute('aria-label') ?? b.textContent ?? ''))
  expect(enabled).toHaveLength(0)
  expect(api.saveThemeAction).not.toHaveBeenCalled()
  expect(record.overrides.color?.primary).toBe(STORED)
})
