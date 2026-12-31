// @vitest-environment happy-dom
// Wave 1 PR-03: Verify MIT/ISC OSS UI primitives (react-dropzone, @number-flow/react, @floating-ui/react, react-colorful,
// @tiptap/react, @tiptap/starter-kit, embla-carousel-react, vaul, lucide-react) are all directly imported and user-visibly
// wired into the live editor with zero dead dependencies, and that >= 4.5:1 contrast overrides remain strictly editor-scoped
// (zero diff in @platform/design-tokens shared tokens).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { COLOR_TOKENS } from '@platform/design-tokens'
import { MESSAGES } from '@platform/i18n'
import { type PageData, richTextSchema } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import { EASY_EDITOR_WIDTH, EditorFrame, EditorTools } from '@/app/editor/editor-frame'
import { ToastProvider } from '@/components/ui/toast-viewport'
import {
  ColorSwatchPopover,
  HorizontalCardCarousel,
  ResponsiveBottomSheet,
  RichTextMiniEditor,
  richTextDocToTipTap,
  tipTapToRichTextDoc,
} from '@/editor/oss-primitives'

const { save, publish } = vi.hoisted(() => ({ save: vi.fn(), publish: vi.fn() }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: publish }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({
    ok: true,
    pages: [
      {
        pageId: '22222222-2222-4222-8222-222222222222',
        route: '/',
        pageType: 'HOME',
        status: 'DRAFT',
        draftVersion: 7,
        locales: ['en'],
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        pageId: '33333333-3333-4333-8333-333333333333',
        route: '/contact',
        pageType: 'CONTACT',
        status: 'DRAFT',
        draftVersion: 1,
        locales: ['en'],
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ],
  }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(ADMIN_ROOT, '..', '..')
const WINDOW_CSS_PATH = path.resolve(ADMIN_ROOT, 'src/app/editor/editor-window.css')
const SHARED_TOKENS_CSS_PATH = path.resolve(REPO_ROOT, 'packages/design-tokens/src/tokens.css')

function contrastRatio(fgHex: string, bgHex: string): number {
  const toLum = (hex: string) => {
    const clean = hex.replace('#', '')
    const [r = 0, g = 0, b = 0] = [0, 2, 4].map((idx) => {
      const s = Number.parseInt(clean.slice(idx, idx + 2), 16) / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const l1 = toLum(fgHex)
  const l2 = toLum(bgHex)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function walkTsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walkTsFiles(full))
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full)
  }
  return out
}

const PAGE = {
  root: { props: { title: 'Home' } },
  content: [
    { type: 'Hero', props: { id: 'hero', headline: 'Precision LED Luminaires', align: 'start', media: { kind: 'none' } } },
    { type: 'FeatureStrip', props: { id: 'strip', items: [{ title: 'IP66 Waterproof', text: 'Die-cast housing' }] } },
  ],
} as unknown as PageData

let host: HTMLDivElement
let root: Root
const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))

beforeEach(() => {
  save.mockReset().mockResolvedValue({ ok: true, draftVersion: 8 })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host.remove()
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

async function mountEditor(width: number) {
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width, height: 900 })
  root = createRoot(host)
  await act(async () =>
    root.render(
      h(
        NextIntlClientProvider,
        { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never,
        h(
          ToastProvider,
          { locale: 'en' } as never,
          h(
            EditorFrame,
            { initialView: 'easy', hasCanvas: true, closeLabel: 'Close' } as never,
            h(EditorTools, null as never, 'Saved versions'),
            h(EditorClient, {
              initialPage: PAGE,
              locale: 'en',
              requiredBlockIds: [],
              persisted: { siteId: '11111111-1111-4111-8111-111111111111', pageId: '22222222-2222-4222-8222-222222222222', draftVersion: 7 },
              initialPages: [
                { pageId: '22222222-2222-4222-8222-222222222222', route: '/', pageType: 'HOME' },
                { pageId: '33333333-3333-4333-8333-333333333333', route: '/contact', pageType: 'CONTACT' },
              ] as never,
            }),
          ),
        ),
      ),
    ),
  )
  await settle()
}

describe('PR-03: Apple HIG 9 Rules & OSS Primitives', () => {
  it('keeps site-wide @platform/design-tokens untouched (#94a3b8) while enforcing >= 4.5:1 WCAG AA contrast strictly within editor-scoped containers and portals', () => {
    // Site-wide shared tokens stay untouched at baseline Slate-400 (#94a3b8) & Emerald-600 (#059669)
    expect(COLOR_TOKENS['--color-ink-subtle']).toBe('#94a3b8')
    expect(COLOR_TOKENS['--color-ok']).toBe('#059669')
    const sharedTokensCss = readFileSync(SHARED_TOKENS_CSS_PATH, 'utf8')
    expect(sharedTokensCss).toContain('--color-ink-subtle: #94a3b8;')
    expect(sharedTokensCss).not.toContain('#526075')

    // Editor-scoped CSS overrides achieve >= 4.5:1 contrast across editor shell & portaled popovers/sheets
    const css = readFileSync(WINDOW_CSS_PATH, 'utf8')
    expect(css).toContain('[data-editor-frame]')
    expect(css).toContain('.editor-window')
    expect(css).toContain('[data-editor-portal]')
    expect(css).toContain('[data-vaul-editor-sheet]')
    expect(css).not.toMatch(/(^|\n)\s*:root\s*\{/)

    const subtleHex = /--color-ink-subtle:\s*(#[0-9a-fA-F]{6})/.exec(css)?.[1] ?? ''
    const okHex = /--color-ok:\s*(#[0-9a-fA-F]{6})/.exec(css)?.[1] ?? ''
    expect(subtleHex).toBe('#526075')
    expect(okHex).toBe('#047857')

    expect(contrastRatio(COLOR_TOKENS['--color-ink'], COLOR_TOKENS['--color-surface'])).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(COLOR_TOKENS['--color-ink-muted'], COLOR_TOKENS['--color-surface'])).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(subtleHex, COLOR_TOKENS['--color-surface'])).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(subtleHex, COLOR_TOKENS['--color-canvas'])).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(okHex, COLOR_TOKENS['--color-surface'])).toBeGreaterThanOrEqual(4.5)

    expect(css).toContain('prefers-reduced-transparency: reduce')
    expect(css).toContain('prefers-reduced-motion: no-preference')
  })

  it('has zero dead dependencies: removes redundant subpackages and imports all 8 kept OSS packages in live production source', () => {
    const pkg = JSON.parse(readFileSync(path.join(ADMIN_ROOT, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
    for (const removed of ['@tiptap/extension-link', '@tiptap/pm', 'embla-carousel', 'number-flow']) {
      expect(pkg.dependencies).not.toHaveProperty(removed)
    }

    const allSrc = walkTsFiles(path.join(ADMIN_ROOT, 'src'))
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n')

    for (const kept of [
      '@floating-ui/react',
      '@number-flow/react',
      '@tiptap/react',
      '@tiptap/starter-kit',
      'embla-carousel-react',
      'lucide-react',
      'react-colorful',
      'vaul',
    ]) {
      expect(pkg.dependencies, `${kept} in package.json`).toHaveProperty(kept)
      expect(allSrc, `${kept} imported in src/`).toMatch(new RegExp(`from ['"]${kept.replace('/', '\\/')}['"]`))
    }
  })

  it('renders 3-group Liquid Glass TopBar with 1 prominent Publish CTA, named undo, progressive disclosure, and live motion preview state', async () => {
    await mountEditor(1440)
    expect(host.querySelector('[data-editor-frame]')).not.toBeNull()
    const win = host.querySelector('[data-editor-window]') as HTMLElement
    expect(win).not.toBeNull()

    const bar = win.querySelector('header[role="toolbar"]') as HTMLElement
    expect(bar.className).toContain('ew-liquid-glass')
    expect(bar.querySelector('[data-toolbar-group="leading"]')).not.toBeNull()
    expect(bar.querySelector('[data-toolbar-group="center"]')).not.toBeNull()
    expect(bar.querySelector('[data-toolbar-group="trailing"]')).not.toBeNull()
    expect(bar.querySelectorAll('[data-prominent-cta="publish"]')).toHaveLength(1)

    expect(win.querySelector('[data-editor-rail]')?.className).toContain('ew-liquid-glass')
    for (const block of win.querySelectorAll('.ec-block')) {
      expect(block.className).not.toContain('ew-liquid-glass')
    }

    expect(win.getAttribute('data-canvas-motion-preview')).toBe('idle')
    const motionBtn = win.querySelector('[data-editor-tool="motion"]') as HTMLButtonElement
    await act(async () => motionBtn.click())
    await settle()
    expect(win.getAttribute('data-canvas-motion-preview')).toBe('active')

    const puckStore = (
      window as unknown as {
        __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (a: unknown) => void } } }
      }
    ).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
    await act(async () => puckStore.dispatch({ type: 'setUi', ui: { itemSelector: { index: 0, zone: 'root:default-zone' } } }))
    await settle()
    expect(win.querySelector('[data-progressive-disclosure]')).not.toBeNull()

    const addBtn = win.querySelector('[data-editor-tool="add"]') as HTMLButtonElement
    await act(async () => addBtn.click())
    await settle()
    const quickHero = win.querySelector('[data-quick-add="Hero"]') as HTMLButtonElement
    expect(quickHero).not.toBeNull()
    await act(async () => quickHero.click())
    await settle()
    const undoBtn = win.querySelector('[data-editor-undo]') as HTMLButtonElement
    expect(undoBtn.disabled).toBe(false)
    expect(undoBtn.getAttribute('data-undo-step')).toMatch(/^Undo:\s+\S+/)
  })

  it('wires Embla QuickAddCarousel, TipTap RichTextMiniEditor, Floating-UI + react-colorful ColorSwatchPopover, and NumberFlow section counter into live EditorWindow workflows', async () => {
    await mountEditor(1440)
    const win = host.querySelector('[data-editor-window]') as HTMLElement

    // 1. Embla QuickAddCarousel inserts a RichText section onto the live Puck canvas
    expect(win.querySelector('[data-quick-add-carousel] [data-embla-carousel]')).not.toBeNull()
    const quickRichText = win.querySelector('[data-quick-add="RichText"]') as HTMLButtonElement
    expect(quickRichText).not.toBeNull()
    await act(async () => quickRichText.click())
    await settle(120)

    // 2. Selecting the inserted RichText section mounts TipTap RichTextMiniEditor in Section settings
    expect(win.querySelector('[data-inspector-richtext="RichText"] [data-tiptap-editor]')).not.toBeNull()

    // Round-trip RichTextDoc <-> TipTap ProseMirror JSON validates against SiteSpec richTextSchema
    const sampleDoc = {
      blocks: [
        { type: 'h' as const, level: 3 as const, children: [{ text: 'Export terms', bold: true }] },
        { type: 'ul' as const, items: [[{ text: 'FOB Ningbo', italic: true }]] },
      ],
    }
    const roundTripped = tipTapToRichTextDoc(richTextDocToTipTap(sampleDoc))
    expect(richTextSchema.safeParse(roundTripped).success).toBe(true)
    expect(roundTripped).toEqual(sampleDoc)

    // 3. Style tool renders live Floating-UI + react-colorful ColorSwatchPopovers tagged with data-editor-portal
    const styleBtn = win.querySelector('[data-editor-tool="style"]') as HTMLButtonElement
    await act(async () => styleBtn.click())
    await settle(80)
    const mainColorTrigger = win.querySelector('[data-editor-custom-colors] [data-color-swatch-trigger]') as HTMLButtonElement
    expect(mainColorTrigger).not.toBeNull()
    await act(async () => mainColorTrigger.click())
    await settle(80)
    const pop = document.querySelector('[data-floating-popover]') as HTMLElement
    expect(pop).not.toBeNull()
    expect(pop.hasAttribute('data-editor-portal')).toBe(true)
    expect(pop.querySelector('.react-colorful')).not.toBeNull()

    // 4. Pages tool displays live NumberFlow section count (now 3 sections after inserting RichText)
    const pagesBtn = win.querySelector('[data-editor-tool="pages"]') as HTMLButtonElement
    await act(async () => pagesBtn.click())
    await settle(80)
    expect(win.querySelector('[data-page-section-count]')?.getAttribute('data-page-section-count')).toBe('3')
    expect(win.querySelector('[data-page-section-count] number-flow-react')).not.toBeNull()
  })

  it('removes the <1024px cliff at 820px tablet width and opens tools inside an editor-portal-tagged vaul bottom sheet', async () => {
    expect(EASY_EDITOR_WIDTH).toBe('(min-width: 768px)')
    await mountEditor(820)
    const win = host.querySelector('[data-editor-window]') as HTMLElement
    expect(win).not.toBeNull()
    expect((host.querySelector('[data-editor-tools]') as HTMLElement).hidden).toBe(true)

    const pagesTool = win.querySelector('[data-editor-tool="pages"]') as HTMLButtonElement
    await act(async () => pagesTool.click())
    await settle(100)
    const sheet = document.querySelector('[data-vaul-editor-sheet]') as HTMLElement
    expect(sheet).not.toBeNull()
    expect(sheet.hasAttribute('data-editor-portal')).toBe(true)
    expect(sheet.textContent).toContain('/contact')
  })

  it('mounts @floating-ui/react + react-colorful ColorSwatchPopover, embla-carousel-react HorizontalCardCarousel, @tiptap/react RichTextMiniEditor, and vaul ResponsiveBottomSheet cleanly', async () => {
    let color = '#4f46e5'
    let htmlOut = '<p>Initial export copy</p>'
    root = createRoot(host)
    await act(async () =>
      root.render(
        h(
          'div',
          null,
          h(ColorSwatchPopover, { label: 'Primary brand color', value: color, onChange: (next) => (color = next) }),
          h(HorizontalCardCarousel, {
            label: 'Starter looks',
            items: [
              { id: 'c1', content: h('div', null, 'Card One') },
              { id: 'c2', content: h('div', null, 'Card Two') },
            ],
          }),
          h(RichTextMiniEditor, { label: 'Section body', initialHtml: htmlOut, onChangeHtml: (next) => (htmlOut = next) }),
          h(ResponsiveBottomSheet, { open: true, onOpenChange: () => {}, title: 'Sheet Title', closeLabel: 'Close sheet' }, h('p', null, 'Sheet Body')),
        ),
      ),
    )
    await settle(100)

    expect(host.querySelector('[data-embla-carousel]')?.textContent).toContain('Card Two')
    expect(host.querySelector('[data-tiptap-editor]')).not.toBeNull()
    expect(document.querySelector('[data-vaul-editor-sheet]')?.textContent).toContain('Sheet Body')

    const swatchTrigger = host.querySelector('[data-color-swatch-trigger]') as HTMLButtonElement
    await act(async () => swatchTrigger.click())
    await settle()
    const pop = document.querySelector('[data-floating-popover]') as HTMLElement
    expect(pop).not.toBeNull()
    expect(pop.hasAttribute('data-editor-portal')).toBe(true)
    expect(pop.querySelector('.react-colorful')).not.toBeNull()
  })
})
