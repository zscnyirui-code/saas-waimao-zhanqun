// @vitest-environment happy-dom
// What the panel of the Motion button says about the change of pages: that the next page needs such a section too, and
// which section of this page carries it, which is never one that buyers do not see. Real Puck and real sections.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Data, Puck } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/editor/motion-actions', () => ({
  loadMotionAction: async () => ({ ok: true, state: { motion: null, canEdit: true } }),
  saveMotionAction: async () => ({ ok: true }),
}))

import { createEditorOverrides } from '@/editor/editor-overrides'
import { EditorWindowProvider, type EditorWindowState } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { sampleProps, sectionName } from '@/editor/section-catalog'
import { SectionToolbar } from '@/editor/section-toolbar'

type Locale = 'en' | 'zh-CN'
type Block = { type: string; props: Record<string, unknown> }
const LOCALES = ['en', 'zh-CN'] as const
const block = (type: string, id: string, extra: Record<string, unknown> = {}): Block => ({
  type,
  props: { ...sampleProps(FULL_BLOCK_REGISTRY.get(type) as never, 'en'), id, _v: 1, ...extra },
})
const CARRIES = { _motion: 'page-transition' }
const HIDDEN = { ...CARRIES, hidden: true }

let host: HTMLDivElement
let root: Root
const settle = (ms = 60) => act(() => new Promise((done) => setTimeout(done, ms)))

/** The panel of the Motion button of one section of a page */
async function panelOf(content: Block[], index: number, locale: Locale): Promise<HTMLElement> {
  const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale, contentLocale: 'en', requiredBlockIds: [], sampleContent: true })
  const state = {
    ...{ uiLocale: locale, contentLocale: 'en', canEdit: true, siteId: null, pageId: null, requiredBlockIds: [], tool: null, openTool: () => {} },
    ...{ insertPlace: 'sensible', openLibraryAt: () => {}, device: 'desktop', saveNow: async () => true, notify: () => {} },
  } as unknown as EditorWindowState
  const puck = h(Puck, {
    ...{ config, data: { root: { props: { title: 'Home' } }, content } as unknown as Data, iframe: { enabled: false }, dnd: { enableDragHandle: true } },
    overrides: { ...createEditorOverrides({ locale, requiredBlockIds: [], registry: FULL_BLOCK_REGISTRY }), actionBar: SectionToolbar },
  } as never)
  await act(async () => root.render(h(EditorWindowProvider, { value: state } as never, puck)))
  await settle(150)
  const store = (window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (action: unknown) => void } } } })
    .__PUCK_INTERNAL_DO_NOT_USE.appStore
  await act(async () => store.getState().dispatch({ type: 'setUi', ui: { itemSelector: { index, zone: 'root:default-zone' } } }))
  await settle()
  await act(async () => host.querySelector<HTMLElement>('[data-section-toolbar] [data-section-tool="motion"]')?.click())
  await settle()
  const panel = host.querySelector<HTMLElement>('[data-section-toolbar] [data-section-panel="motion"]')
  if (!panel) throw new Error('no panel')
  return panel
}
const taken = (panel: HTMLElement) => panel.querySelector('[data-motion-taken]')?.textContent ?? null

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', (media: string) => ({
    ...{ matches: false, media, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} },
  }))
  Element.prototype.animate = () => ({ cancel() {}, onfinish: null }) as unknown as Animation
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  // Puck starts a 500 ms timer on mount and never clears it
  await settle(600)
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(Element.prototype, 'animate')
})

describe('the change of pages', () => {
  it.each(LOCALES)('%s: whoever chooses it reads that the next page needs such a section too', async (locale) => {
    const panel = await panelOf([block('RichText', 'words', CARRIES)], 0, locale)
    expect(panel.querySelector('[data-motion-option="page-transition"]')?.getAttribute('aria-pressed')).toBe('true')
    const said = [...panel.querySelectorAll('*')].map((el) => (el.children.length === 0 ? (el.textContent ?? '') : '')).join('\n')
    expect(said).toMatch(
      locale === 'en'
        ? /next page[^.\n]*\b(too|also|as well)\b|\b(also|too)\b[^.\n]*next page|both pages/i
        : /下一页[^。\n]*(也|同样)|(两页|两个页面)[^。\n]*都/,
    )
  })

  it.each(LOCALES)('%s: a hidden section does not carry it, so it is not named', async (locale) => {
    const page = [block('RichText', 'words', HIDDEN), block('Faq', 'faq')]
    expect(taken(await panelOf(page, 1, locale))).toBeNull()
  })

  it('nor is one inside a hidden section', async () => {
    const page = [block('Section', 'box', { hidden: true, children: [block('RichText', 'words', CARRIES)] }), block('Faq', 'faq')]
    expect(taken(await panelOf(page, 1, 'en'))).toBeNull()
  })

  it.each(LOCALES)('%s: the first one that buyers see is named instead', async (locale) => {
    const page = [block('RichText', 'words', HIDDEN), block('Testimonials', 'voices', CARRIES), block('Faq', 'faq')]
    const note = taken(await panelOf(page, 2, locale))
    expect(note).toContain(sectionName('Testimonials', locale))
    expect(note).not.toContain(sectionName('RichText', locale))
  })
})
