// @vitest-environment happy-dom
// Editor drag regression, DOM leg: mounts the real EditorClient with the real
// @puckeditor/core canvas (Puck is NOT mocked here, unlike the other editor
// tests) and drives it with pointer events and outline/field controls.
// Server actions are mocked, so nothing is saved or published for real.
//
// Scope limit, measured 2026-12-28 on the test server: happy-dom has no
// layout, so even with the geometry shim below a pointer drag starts
// (data-dnd-dragging appears) but Puck never computes a drop target
// (no data-puck-line-placeholder) and the reorder does not commit.
// The committed drag-reorder and drawer drag-to-add assertions therefore
// live in apps/admin/e2e/editor-drag.spec.ts (Playwright, real browser);
// this file pins everything the DOM harness can honestly prove:
// canvas order, drag start, duplicate, delete, text edit, autosave
// payload, preview and publish payloads.
import { MESSAGES } from '@platform/i18n'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'

const { actions, lifecycle, publish } = vi.hoisted(() => ({
  actions: { saveDraftAction: vi.fn(), previewAction: vi.fn() },
  lifecycle: {
    acquireLockAction: vi.fn(),
    renewLockAction: vi.fn(),
    releaseLockAction: vi.fn(),
    lockStatusAction: vi.fn(),
    listPagesAction: vi.fn(),
    versionHistoryAction: vi.fn(),
    versionDiffAction: vi.fn(),
    restoreVersionAction: vi.fn(),
    createPageAction: vi.fn(),
    duplicatePageAction: vi.fn(),
    renamePageRouteAction: vi.fn(),
    deletePageAction: vi.fn(),
  },
  publish: { publishReleaseAction: vi.fn() },
}))
vi.mock('@/app/editor/actions', () => actions)
vi.mock('@/app/editor/lifecycle-actions', () => lifecycle)
vi.mock('@/app/editor/publish-action', () => publish)
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@/app/editor/lifecycle-panel', () => ({ LifecyclePanel: () => null }))

const pageId = 'd9a60000-0000-4000-8000-000000000001'
const ROW = 100

function block(type: string, id: string) {
  const def = coreRegistry.get(type)
  if (!def) throw Error(`Unknown block type ${type}`)
  return { type, props: { ...structuredClone(def.defaults), id } }
}
function fixture(): PageData {
  return {
    root: { props: { title: 'Sample' } },
    content: [block('Hero', 'hero'), block('Spacer', 'first'), block('CtaBanner', 'second'), block('InquiryForm', 'form')],
  } as PageData
}

let host: HTMLDivElement
let root: Root
let frame: Document

const settle = async (ms = 200) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })
}
const comps = () => [...frame.querySelectorAll<HTMLElement>('[data-puck-component]')]
const order = () => comps().map((c) => c.dataset.puckComponent)
const button = (label: string, index = 0) =>
  [...document.querySelectorAll('button')].filter((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === label)[index]
const click = async (el: Element) => {
  await act(async () => {
    ;(el as HTMLElement).click()
  })
  await settle()
}

// happy-dom has no layout: give canvas blocks stacked 100px rows so Puck's
// pointer handling and hit-testing have geometry to work with. This shim
// only supplies rectangles; all drag/edit logic under test is Puck's own.
function installGeometryShim(doc: Document) {
  const rect = (top: number, height = ROW) =>
    ({ x: 0, y: top, top, left: 0, right: 800, bottom: top + height, width: 800, height, toJSON: () => ({}) }) as DOMRect
  const proto = (doc.defaultView as unknown as { Element: typeof Element }).Element.prototype
  const orig = proto.getBoundingClientRect
  proto.getBoundingClientRect = function (this: Element) {
    if (this.tagName === 'IFRAME') return rect(0, 4 * ROW)
    const list = [...doc.querySelectorAll('[data-puck-component]')]
    const own = list.indexOf(this as never)
    if (own >= 0) return rect(own * ROW)
    const inside = list.findIndex((c) => c.contains(this))
    if (inside >= 0) return rect(inside * ROW)
    if (this.querySelector?.('[data-puck-component]')) return rect(0, 4 * ROW)
    return orig.call(this)
  }
  const d = doc as unknown as {
    elementsFromPoint: (x: number, y: number) => Element[]
    elementFromPoint: (x: number, y: number) => Element | null
    getAnimations: () => Animation[]
  }
  d.elementsFromPoint = (_x, y) => {
    const list = [...doc.querySelectorAll('[data-puck-component]')]
    const el = list[Math.max(0, Math.min(list.length - 1, Math.floor(y / ROW)))]
    return el ? [el, ...doc.querySelectorAll('[data-puck-dropzone]')] : []
  }
  d.elementFromPoint = (x, y) => d.elementsFromPoint(x, y)[0] ?? null
  d.getAnimations = () => []
  const ep = proto as unknown as { animate?: unknown }
  if (!ep.animate) {
    ep.animate = () => ({ finished: Promise.resolve(), cancel() {}, finish() {}, addEventListener() {}, removeEventListener() {} })
  }
}

beforeEach(async () => {
  ;(window as unknown as { happyDOM: { setViewport(s: object): void } }).happyDOM.setViewport({ width: 1440, height: 900 })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  lifecycle.acquireLockAction.mockResolvedValue({
    ok: true,
    acquired: true,
    holderUserId: 'fixture-me',
    holderName: 'Me',
    expiresAt: '2030-01-01T00:00:00.000Z',
  })
  lifecycle.listPagesAction.mockResolvedValue({
    ok: true,
    pages: [{ pageId, route: '/', pageType: 'HOME', status: 'DRAFT', draftVersion: 5, locales: ['en'], updatedAt: '2026-01-01T00:00:00.000Z' }],
  })
  lifecycle.versionHistoryAction.mockResolvedValue({ ok: true, versions: [], currentDraftVersion: 5, nextBefore: null })
  lifecycle.releaseLockAction.mockResolvedValue({ ok: true, released: true })
  actions.saveDraftAction.mockResolvedValue({ ok: true, draftVersion: 6 })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root.render(
      h(
        NextIntlClientProvider,
        { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never,
        h(EditorClient, { locale: 'en', initialPage: fixture(), persisted: { pageId, draftVersion: 5 }, requiredBlockIds: ['form'] }),
      ),
    )
  })
  await settle(300)
  const iframe = document.querySelector('iframe')
  if (!iframe?.contentDocument) throw Error('Puck canvas iframe did not mount')
  frame = iframe.contentDocument
  installGeometryShim(document)
  installGeometryShim(frame)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('real Puck canvas renders blocks in order and a pointer drag starts on a block', async () => {
  expect(order()).toEqual(['hero', 'first', 'second', 'form'])
  const target = comps()[2] as HTMLElement
  const W = frame.defaultView as Window & typeof globalThis
  const pe = (type: string, y: number) =>
    new W.PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: 100,
      clientY: y,
      pointerId: 1,
      isPrimary: true,
      buttons: type === 'pointerup' ? 0 : 1,
      button: 0,
    } as PointerEventInit)
  await act(async () => {
    target.dispatchEvent(pe('pointerover', 250))
    target.dispatchEvent(pe('pointerdown', 250))
  })
  await settle(120)
  await act(async () => {
    for (const y of [230, 200, 170]) frame.body.dispatchEvent(pe('pointermove', y))
  })
  await settle(120)
  // Drag is live: Puck/dnd-kit marks the dragged block. Committing the drop
  // needs real layout and is asserted by the Playwright spec, not here.
  expect(frame.querySelectorAll('[data-dnd-dragging],[data-puck-dragging]').length).toBeGreaterThan(0)
  await act(async () => {
    frame.body.dispatchEvent(pe('pointerup', 170))
  })
  await settle(120)
})

it('duplicate, delete and text edit flow into autosave, preview and publish payloads', async () => {
  expect(order()).toEqual(['hero', 'first', 'second', 'form'])

  // Duplicate "first" from the outline: copy lands right after the original.
  const dup = button('Duplicate', 1)
  if (!dup) throw Error('Missing outline Duplicate button')
  await click(dup)
  const afterDup = order()
  expect(afterDup).toHaveLength(5)
  expect(afterDup[0]).toBe('hero')
  expect(afterDup[1]).toBe('first')
  expect(afterDup[2]).toMatch(/^Spacer-/)
  expect(afterDup.slice(3)).toEqual(['second', 'form'])

  // Delete the original "first"; the copy stays.
  const del = button('Delete', 1)
  if (!del) throw Error('Missing outline Delete button')
  await click(del)
  const afterDelete = order()
  expect(afterDelete).toHaveLength(4)
  expect(afterDelete).not.toContain('first')
  expect(afterDelete[1]).toMatch(/^Spacer-/)

  // Select the CTA block on the canvas and edit its headline field.
  const second = comps().find((c) => c.dataset.puckComponent === 'second')
  if (!second) throw Error('Missing second block')
  await click(second)
  const headline = document.querySelector<HTMLInputElement>('input[name="headline"]')
  if (!headline) throw Error('Missing headline field')
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(headline), 'value')?.set
  await act(async () => {
    setter?.call(headline, 'Drag regression headline')
    headline.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settle()
  expect(document.querySelector('[data-autosave-status]')?.getAttribute('data-autosave-status')).toBe('dirty')

  // Autosave debounce (2s) sends the edited, reordered-by-edit content.
  await settle(2300)
  expect(actions.saveDraftAction).toHaveBeenCalled()
  const saved = actions.saveDraftAction.mock.calls.at(-1)?.[3] as { content: { props: { id: string; headline?: string } }[] }
  expect(saved.content.map((c) => c.props.id)).toEqual(afterDelete)
  expect(saved.content.find((c) => c.props.id === 'second')?.props.headline).toBe('Drag regression headline')
  expect(document.querySelector('[data-autosave-status]')?.getAttribute('data-autosave-status')).toBe('saved')

  // Preview asks the server to render the same content.
  actions.previewAction.mockResolvedValue({ ok: true, html: '<html><body>PREVIEW_OK</body></html>' })
  const preview = button('Preview')
  if (!preview) throw Error('Missing Preview button')
  await click(preview)
  expect(actions.previewAction).toHaveBeenCalled()
  const previewed = actions.previewAction.mock.calls.at(-1)?.[0] as { content: { props: { id: string } }[] }
  expect(previewed.content.map((c) => c.props.id)).toEqual(afterDelete)

  // Publish sends the same content to the publish action.
  publish.publishReleaseAction.mockResolvedValue({ ok: true, version: 7, releaseId: 'fixture-release', status: 'PUBLISHED', storagePrefix: null })
  const publishBtn = button('Publish')
  if (!publishBtn) throw Error('Missing Publish button')
  await click(publishBtn)
  expect(publish.publishReleaseAction).toHaveBeenCalled()
  const published = publish.publishReleaseAction.mock.calls.at(-1)?.[0] as { content: { props: { id: string } }[] }
  expect(published.content.map((c) => c.props.id)).toEqual(afterDelete)
})
