'use client'
// The easy editor: it fills the browser window. Apple HIG 3-group Liquid Glass TopBar (single prominent Publish CTA),
// left tool rail with lucide-react icons & named undo/redo, responsive vaul bottom sheets on 768px–1023px viewports,
// Embla quick-add carousel, Floating-UI + react-colorful custom brand color popovers, TipTap structured rich-text formatting,
// NumberFlow animated section count, progressive disclosure in the right inspector, and live canvas motion preview.
import type { BlockRegistry, RichTextDoc, ThemeOverrides } from '@platform/sitespec'
import {
  type Config,
  createUsePuck,
  type Data,
  FieldLabel,
  type NumberField,
  type Overrides,
  type Permissions,
  type Plugin,
  Puck,
  useGetPuck,
} from '@puckeditor/core'
import { Bookmark, FileText, LayoutTemplate, Monitor, Palette, Play, Plus, Redo2, Smartphone, Undo2, X } from 'lucide-react'
import { type ComponentProps, createContext, type ReactNode, Suspense, useContext, useEffect, useMemo, useState } from 'react'
import { NumberTicker } from '@/components/magicui/number-ticker'
import { Button } from '@/components/ui/button'
import { MAX_TOTAL_BLOCKS, measurePageTree } from '@/editor/dnd-guards'
import { createEditorOverrides } from '@/editor/editor-overrides'
import {
  type EditorDevice,
  type EditorPlaceProps,
  EditorWindowProvider,
  type EditorWindowState,
  type InsertPlace,
  useEditorWindow,
} from '@/editor/editor-window-context'
import { ColorSwatchPopover, HorizontalCardCarousel, ResponsiveBottomSheet, RichTextMiniEditor } from '@/editor/oss-primitives'
import { sectionName } from '@/editor/section-catalog'
import type { SitePageSummary } from '@/server/editor-lifecycle'
import type { SiteRevision } from '@/server/site-saved-combinations'
import { pageTypeName } from './page-type-names'
import en from './window-messages/en.json'
import zhCN from './window-messages/zh-CN.json'
import { WINDOW_PARTS } from './window-parts'
import './editor-window.css'

/** What stays in the bar after a publish, until it is hidden or the next publish. */
export type PublishLine =
  | { kind: 'live'; hostname: string | null; time?: string; details: boolean }
  | { kind: 'failed'; why?: string; details: boolean }
  | { kind: 'unknown'; hostname: string | null }

export interface EditorWindowProps {
  place: EditorPlaceProps
  registry: BlockRegistry
  depthByBlockId: ReadonlyMap<string, number>
  /** remounts the canvas when the page was changed from outside it */
  canvasKey: number
  config: Config
  data: Data
  onChange: (data: Data) => void
  plugins: Plugin[]
  permissions?: Partial<Permissions>
  dictionary?: ComponentProps<typeof Puck>['dictionary']
  /** the panel with the site's colors and fonts */
  stylePanel: ReactNode
  /** live color and font choices shown on the canvas */
  themeOverrides?: ThemeOverrides
  onThemeOverridesChange?: (overrides: ThemeOverrides) => void
  pages: readonly SitePageSummary[]
  onSelectPage: (pageId: string) => void
  /** lines the user has to see before going on, such as "someone else is editing" */
  notices: ReactNode
  draft: { kind: 'saved' | 'saving' | 'unsaved' | 'problem' | 'conflict' | 'offline' }
  busy: 'save' | 'preview' | 'publish' | 'checking' | null
  canSave: boolean
  canPublish: boolean
  onSave: () => Promise<boolean>
  onPreview: () => void
  onPublish: () => void
  onClose: () => void
  onAdvanced: () => void
  publishLine: PublishLine | null
  onHidePublishLine: () => void
  onShowPublishDetails: () => void
  onCheckAgain: () => void
  onApplied: () => void
  /** told the site's stamp before and after a panel saved something, so the next save of the colors is no conflict */
  onSiteChange: (revision: SiteRevision) => void
  notify: EditorWindowState['notify']
}

const WIDTHS: Record<EditorDevice, number> = { desktop: 1280, phone: 390 }
/** below this the window shows one side panel at a time, so the page stays readable */
const ROOM_FOR_BOTH = '(min-width: 1680px)'
/** 768px–1023px uses vaul bottom sheets instead of squeezing sidebars beside the canvas */
const COMPACT_SHEET_QUERY = '(max-width: 1023px)'
const ROOT_ZONE = 'root:default-zone'
const QUICK_ADD_TYPES = ['Hero', 'FeatureStrip', 'ProductGrid', 'RichText', 'Faq'] as const
const CLOSING_SECTIONS = new Set(['InquiryForm', 'ContactForm', 'InquiryBar', 'InquiryCart', 'ChatLauncher', 'Footer', 'CookieNotice'])

type Tool = 'add' | 'combinations' | 'templates' | 'style' | 'motion' | 'pages'

const LUCIDE_ICONS = {
  add: Plus,
  combinations: Bookmark,
  templates: LayoutTemplate,
  style: Palette,
  motion: Play,
  pages: FileText,
  undo: Undo2,
  redo: Redo2,
  close: X,
  desktop: Monitor,
  phone: Smartphone,
} as const

function Glyph({ name, size = 20 }: { name: keyof typeof LUCIDE_ICONS; size?: number }) {
  const Icon = LUCIDE_ICONS[name]
  return <Icon aria-hidden="true" focusable="false" size={size} strokeWidth={2} />
}

/** Handed past Puck, whose overrides have to stay the same functions while the user types. */
const WindowProps = createContext<
  | (EditorWindowProps & {
      device: EditorDevice
      setDevice: (device: EditorDevice) => void
      motionPreviewActive: boolean
      setMotionPreviewActive: (active: boolean) => void
    })
  | null
>(null)

function useWindowProps() {
  const props = useContext(WindowProps)
  if (!props) throw new Error('the editor window is missing')
  return props
}

const copyOf = (locale: string) => (locale === 'en' ? en : zhCN)
const usePuckHook = () => useState(() => createUsePuck())[0]

function useCompactSheetViewport(): boolean {
  const [compact, setCompact] = useState(false)
  useEffect(() => {
    const mql = window.matchMedia(COMPACT_SHEET_QUERY)
    setCompact(mql.matches)
    const onChange = (event: MediaQueryListEvent) => setCompact(event.matches)
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    }
    return undefined
  }, [])
  return compact
}

/** Everything inside Puck: the rail of tools beside Puck's own panels and canvas, plus vaul bottom sheets on 768px–1023px. */
function WindowInside({ children }: { children: ReactNode }) {
  const props = useWindowProps()
  const { place, device, setDevice, onSave, notify, plugins, setMotionPreviewActive } = props
  const copy = copyOf(place.uiLocale)
  const compactSheet = useCompactSheetViewport()
  const usePuck = usePuckHook()
  const dispatch = usePuck((s) => s.dispatch)
  const sidebarTool = usePuck((s) => (s.appState.ui.leftSideBarVisible ? s.appState.ui.plugin.current : null)) as Tool | null
  const selection = usePuck((s) => s.appState.ui.itemSelector)
  const [sheetTool, setSheetTool] = useState<Tool | null>(null)
  const [insertPlace, setInsertPlace] = useState<InsertPlace>('sensible')
  const current = compactSheet ? sheetTool : sidebarTool

  useEffect(() => {
    setMotionPreviewActive(current === 'motion')
  }, [current, setMotionPreviewActive])

  useEffect(() => {
    if (compactSheet) {
      dispatch({ type: 'setUi', ui: { leftSideBarVisible: false, rightSideBarVisible: Boolean(selection) } })
      return
    }
    const both = window.matchMedia(ROOM_FOR_BOTH).matches
    dispatch({ type: 'setUi', ui: selection ? { rightSideBarVisible: true, ...(both ? {} : { leftSideBarVisible: false }) } : { rightSideBarVisible: false } })
  }, [selection, dispatch, compactSheet])

  useEffect(() => {
    dispatch({
      type: 'setUi',
      ui: (ui) => ({ viewports: { ...ui.viewports, controlsVisible: false, current: { width: WIDTHS[device], height: 'auto' } } }),
    })
  }, [device, dispatch])

  const state = useMemo<EditorWindowState & { show: (tool: Tool | null) => void; current: Tool | null }>(() => {
    const show = (tool: Tool | null): void => {
      if (compactSheet) {
        setSheetTool(tool)
        dispatch({ type: 'setUi', ui: { leftSideBarVisible: false } })
        return
      }
      const both = window.matchMedia(ROOM_FOR_BOTH).matches
      dispatch({
        type: 'setUi',
        ui: tool ? { plugin: { current: tool }, leftSideBarVisible: true, ...(both ? {} : { rightSideBarVisible: false }) } : { leftSideBarVisible: false },
      })
    }
    return {
      ...place,
      current,
      show,
      tool: current === 'add' || current === 'templates' || current === 'style' || current === 'motion' ? current : null,
      openTool: show,
      insertPlace,
      openLibraryAt: (next) => {
        setInsertPlace(next)
        show('add')
      },
      device,
      setDevice,
      saveNow: onSave,
      notify,
    }
  }, [place, current, dispatch, insertPlace, device, setDevice, onSave, notify, compactSheet])

  const toolTitle = (tool: Tool | null): string => {
    if (!tool) return ''
    const map: Record<Tool, string> = {
      add: copy.add,
      combinations: copy.kept,
      templates: copy.templates,
      style: copy.style,
      motion: copy.motion,
      pages: copy.pages,
    }
    return map[tool]
  }

  const renderCompactToolBody = (tool: Tool | null): ReactNode => {
    if (!tool) return null
    if (tool === 'add') return <AddPanel />
    if (tool === 'templates') return <TemplatesPanel />
    if (tool === 'style') return <StylePanel />
    if (tool === 'motion') return <MotionTab />
    if (tool === 'pages') return <PagesPanel />
    const external = plugins.find((p) => p.name === tool)
    const Render = external?.render
    return Render ? <Render /> : null
  }

  return (
    <EditorWindowProvider value={state}>
      <div className="flex h-full min-h-0">
        <Rail
          current={current}
          onPick={(tool) => {
            setInsertPlace('sensible')
            state.show(tool === current ? null : tool)
          }}
        />
        <div className="min-w-0 flex-1">{children}</div>
      </div>
      {compactSheet ? (
        <ResponsiveBottomSheet
          open={sheetTool !== null}
          onOpenChange={(open) => {
            if (!open) setSheetTool(null)
          }}
          title={toolTitle(sheetTool)}
          closeLabel={copy.closePanel}
        >
          {renderCompactToolBody(sheetTool)}
        </ResponsiveBottomSheet>
      ) : null}
    </EditorWindowProvider>
  )
}

function Rail({ current, onPick }: { current: Tool | null; onPick: (tool: Tool) => void }) {
  const { place, plugins } = useWindowProps()
  const copy = copyOf(place.uiLocale)
  const usePuck = usePuckHook()
  const history = usePuck((s) => s.history)
  const selectedLabel = usePuck((s) => {
    const sel = s.appState.ui.itemSelector
    const item = sel ? s.appState.data.content[sel.index] : s.appState.data.content[0]
    return item ? sectionName(item.type, place.uiLocale) : ''
  })
  const undoStepTitle = history.hasPast && selectedLabel ? `${copy.undo}: ${selectedLabel}` : copy.undo
  const redoStepTitle = history.hasFuture && selectedLabel ? `${copy.redo}: ${selectedLabel}` : copy.redo

  const tools: { tool: Tool; label: string }[] = [
    { tool: 'add', label: copy.add },
    ...(plugins.some((plugin) => plugin.name === 'combinations') ? [{ tool: 'combinations' as const, label: copy.kept }] : []),
    { tool: 'templates', label: copy.templates },
    { tool: 'style', label: copy.style },
    { tool: 'motion', label: copy.motion },
    { tool: 'pages', label: copy.pages },
  ]
  const item =
    'ui-interactive flex min-h-14 w-full flex-col items-center justify-center gap-1 rounded-[var(--radius-control)] px-1 py-1.5 text-center text-xs font-medium leading-tight text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-40'
  return (
    <nav aria-label={copy.tools} data-editor-rail="" className="ew-liquid-glass flex w-22 shrink-0 flex-col gap-1 overflow-y-auto border-r border-line p-1.5">
      {tools.map(({ tool, label }) => (
        <button
          key={tool}
          type="button"
          data-editor-tool={tool}
          aria-pressed={current === tool}
          className={`${item} aria-pressed:bg-brand-soft aria-pressed:text-brand`}
          onClick={() => onPick(tool)}
        >
          <Glyph name={tool} />
          {label}
        </button>
      ))}
      <div className="mt-auto space-y-1">
        <button
          type="button"
          data-editor-undo=""
          data-undo-step={undoStepTitle}
          title={undoStepTitle}
          className={item}
          disabled={!history.hasPast}
          onClick={() => history.back()}
        >
          <Glyph name="undo" />
          {copy.undo}
        </button>
        <button
          type="button"
          data-editor-redo=""
          data-redo-step={redoStepTitle}
          title={redoStepTitle}
          className={item}
          disabled={!history.hasFuture}
          onClick={() => history.forward()}
        >
          <Glyph name="redo" />
          {copy.redo}
        </button>
      </div>
    </nav>
  )
}

function Panel({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-3 p-4 text-sm">
      <h2 className="text-base font-semibold text-ink">{title}</h2>
      {hint ? <p className="text-ink-muted">{hint}</p> : null}
      {children}
    </section>
  )
}

/** A part that is still on its way leaves its place empty, and the page beside it in use */
const Later = ({ children }: { children: ReactNode }) => <Suspense fallback={null}>{children}</Suspense>

function QuickAddCarousel() {
  const { place, notify } = useWindowProps()
  const getPuck = useGetPuck()
  const zh = place.uiLocale !== 'en'
  const available = QUICK_ADD_TYPES.filter((type) => Boolean(getPuck().config.components[type]))
  if (!place.canEdit || available.length === 0) return null

  const quickInsert = (type: string): void => {
    const { appState, dispatch, resolveDataById } = getPuck()
    const { totalBlocks } = measurePageTree(appState.data)
    if (totalBlocks >= MAX_TOTAL_BLOCKS) {
      notify(zh ? `页面已满（最多 ${MAX_TOTAL_BLOCKS} 段）。` : `This page already holds ${MAX_TOTAL_BLOCKS} sections.`, 'danger')
      return
    }
    const uid =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const id = `${type}-${uid}`
    let at = appState.data.content.length
    if (type === 'Hero') {
      at = 0
    } else {
      while (at > 0 && CLOSING_SECTIONS.has(appState.data.content[at - 1]?.type ?? '')) at -= 1
    }
    dispatch({ type: 'insert', componentType: type, destinationIndex: at, destinationZone: ROOT_ZONE, id, recordHistory: true })
    dispatch({ type: 'setUi', ui: { itemSelector: { index: at, zone: ROOT_ZONE } } })
    resolveDataById(id, 'insert')
    const label = sectionName(type, place.uiLocale)
    notify(zh ? `已加入：${label}` : `Added: ${label}`, 'success')
  }

  return (
    <div data-quick-add-carousel="" className="border-b border-line bg-canvas/70 px-4 py-3">
      <HorizontalCardCarousel
        label={zh ? '常用段落快捷添加' : 'Quick add popular sections'}
        prevLabel={zh ? '向前滚动' : 'Previous'}
        nextLabel={zh ? '向后滚动' : 'Next'}
        itemClassName="basis-40"
        items={available.map((type) => {
          const label = sectionName(type, place.uiLocale)
          return {
            id: type,
            content: (
              <button
                type="button"
                data-quick-add={type}
                onClick={() => quickInsert(type)}
                className="ui-interactive flex min-h-11 w-full items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-left text-xs font-medium text-ink hover:border-brand hover:bg-surface-hover"
              >
                <Glyph name="add" size={14} />
                <span className="truncate">{label}</span>
              </button>
            ),
          }
        })}
      />
    </div>
  )
}

function AddPanel() {
  const { place } = useWindowProps()
  return (
    <div>
      <QuickAddCarousel />
      <Later>
        <WINDOW_PARTS.SectionLibrary {...place} />
      </Later>
    </div>
  )
}

function StylePanel() {
  const { place, stylePanel, themeOverrides, onThemeOverridesChange } = useWindowProps()
  const zh = place.uiLocale !== 'en'
  const primary = themeOverrides?.color?.primary ?? '#4f46e5'
  const accent = themeOverrides?.color?.accent ?? '#0ea5e9'
  return (
    <Panel title={copyOf(place.uiLocale).style}>
      {stylePanel}
      {place.canEdit && onThemeOverridesChange ? (
        <div data-editor-custom-colors="" className="space-y-2 rounded-[var(--radius-card)] border border-line bg-canvas p-3">
          <p className="text-xs font-semibold text-ink">{zh ? '自选主色与点缀色' : 'Custom colors'}</p>
          <div className="flex flex-wrap items-center gap-2">
            <ColorSwatchPopover
              label={zh ? '主色' : 'Main color'}
              value={primary}
              onChange={(hex) =>
                onThemeOverridesChange({
                  ...themeOverrides,
                  color: { ...themeOverrides?.color, primary: hex },
                })
              }
            />
            <ColorSwatchPopover
              label={zh ? '点缀色' : 'Accent color'}
              value={accent}
              onChange={(hex) =>
                onThemeOverridesChange({
                  ...themeOverrides,
                  color: { ...themeOverrides?.color, accent: hex },
                })
              }
            />
          </div>
        </div>
      ) : null}
    </Panel>
  )
}

function TemplatesPanel() {
  const { place, onApplied } = useWindowProps()
  // Puck keeps every panel mounted. This one counts and draws the shop's own sections, so it reads them each time it opens.
  const isOpen = useEditorWindow()?.tool === 'templates'
  return <Later>{isOpen ? <WINDOW_PARTS.TemplateStart {...place} onApplied={onApplied} /> : null}</Later>
}

function MotionTab() {
  const { place, onSiteChange } = useWindowProps()
  return (
    <Later>
      <WINDOW_PARTS.MotionPanel {...place} onSiteChange={onSiteChange} />
    </Later>
  )
}

function PagesPanel() {
  const { place, pages, onSelectPage } = useWindowProps()
  const copy = copyOf(place.uiLocale)
  const zh = place.uiLocale !== 'en'
  const usePuck = usePuckHook()
  const sectionCount = usePuck((s) => s.appState.data.content.length)
  return (
    <Panel title={copy.pages} hint={copy.pagesHint}>
      <div
        data-page-section-count={String(sectionCount)}
        className="flex items-center justify-between rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink-muted"
      >
        <span>{zh ? '当前页段落数' : 'Sections on this page'}</span>
        <span className="font-semibold text-ink">
          <NumberTicker value={sectionCount} locale={zh ? 'zh-CN' : 'en-US'} />
        </span>
      </div>
      <ul className="space-y-1.5">
        {pages.map((page) => (
          <li key={page.pageId}>
            <button
              type="button"
              aria-current={page.pageId === place.pageId ? 'page' : undefined}
              className="ui-interactive flex min-h-11 w-full flex-col items-start justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 text-left hover:bg-surface-hover aria-[current=page]:border-brand aria-[current=page]:text-brand"
              onClick={() => onSelectPage(page.pageId)}
            >
              <span className="font-medium">{pageTypeName(page.pageType, zh)}</span>
              <span className="max-w-full truncate text-xs text-ink-muted">{page.route}</span>
            </button>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

function WindowPreview({ children }: { children: ReactNode }) {
  const { place } = useWindowProps()
  return (
    <Later>
      <WINDOW_PARTS.CanvasClickEdit {...place}>{children}</WINDOW_PARTS.CanvasClickEdit>
    </Later>
  )
}

/** The plus button on the edge of the section in use. */
function PlusPlace({ sectionId }: { sectionId: string }) {
  const { place } = useWindowProps()
  return <Later>{place.canEdit ? <WINDOW_PARTS.SectionPlus sectionId={sectionId} /> : null}</Later>
}

/** The bar on the selected section */
const SectionBar: NonNullable<Overrides<Config>['actionBar']> = (props) => (
  <Later>
    <WINDOW_PARTS.SectionToolbar {...props} />
  </Later>
)

const RICH_TEXT_PROP_BY_SECTION: Readonly<Record<string, 'content' | 'story'>> = {
  RichText: 'content',
  ArticleBody: 'content',
  AboutStory: 'story',
}

function hasFactReference(doc: unknown): boolean {
  if (!doc || typeof doc !== 'object') return false
  const blocks = (doc as { blocks?: unknown }).blocks
  if (!Array.isArray(blocks)) return false
  return blocks.some((blk) => {
    if (!blk || typeof blk !== 'object') return false
    const b = blk as { children?: unknown; items?: unknown }
    const list = Array.isArray(b.children) ? b.children : Array.isArray(b.items) ? b.items.flat() : []
    return list.some((node) => Boolean(node && typeof node === 'object' && '$fact' in node))
  })
}

function SelectedRichTextToolbar() {
  const { place } = useWindowProps()
  const zh = place.uiLocale !== 'en'
  const usePuck = usePuckHook()
  const dispatch = usePuck((s) => s.dispatch)
  const selection = usePuck((s) => s.appState.ui.itemSelector)
  const selectedItem = usePuck((s) => s.selectedItem)

  if (!place.canEdit || !selection || !selectedItem) return null
  const propKey = RICH_TEXT_PROP_BY_SECTION[selectedItem.type]
  if (!propKey) return null
  const rawDoc = (selectedItem.props as Record<string, unknown>)[propKey]
  if (!rawDoc || typeof rawDoc !== 'object' || !Array.isArray((rawDoc as { blocks?: unknown }).blocks) || hasFactReference(rawDoc)) {
    return null
  }
  const selectedId = String((selectedItem.props as { id?: unknown }).id ?? selection.index)

  return (
    <div data-inspector-richtext={selectedItem.type} className="space-y-1.5">
      <p className="text-xs font-semibold text-ink">{zh ? '排版文字' : 'Formatted text'}</p>
      <RichTextMiniEditor
        key={selectedId}
        label={zh ? '排版文字' : 'Formatted text'}
        zh={zh}
        doc={rawDoc as RichTextDoc}
        onChangeDoc={(nextDoc) => {
          dispatch({
            type: 'replace',
            destinationIndex: selection.index,
            destinationZone: selection.zone || ROOT_ZONE,
            data: {
              ...selectedItem,
              props: {
                ...selectedItem.props,
                [propKey]: nextDoc,
              },
            },
          })
        }}
      />
    </div>
  )
}

/** Apple HIG Rule 6 — Progressive Disclosure wrapper around section inspector fields */
const InspectorFields: NonNullable<Overrides<Config>['fields']> = ({ children, isLoading }) => {
  const { place } = useWindowProps()
  const zh = place.uiLocale !== 'en'
  return (
    <div data-inspector-progressive="" aria-busy={isLoading} className="space-y-3 p-3">
      <SelectedRichTextToolbar />
      {children}
      <details data-progressive-disclosure="" className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink-muted">
        <summary className="cursor-pointer select-none font-medium text-ink">{zh ? '编辑小贴士' : 'Editing tips'}</summary>
        <p className="mt-1.5 leading-relaxed">
          {zh
            ? '也可以直接在页面上点击文字或图片立即修改，拖动手柄调整上下顺序。'
            : 'Click any text or picture directly on the page to change it in place, or drag the handle to reorder sections.'}
        </p>
      </details>
    </div>
  )
}

/** How many: two large buttons instead of a box to type a number in */
const NumberSteps: NonNullable<NonNullable<Overrides<Config>['fieldTypes']>['number']> = ({ field, value, onChange, name, readOnly }) => {
  const { place } = useWindowProps()
  const copy = copyOf(place.uiLocale)
  const { min = 0, max = Number.POSITIVE_INFINITY } = field as NumberField
  const now = typeof value === 'number' ? value : min
  const words = field.label ?? name
  const step = 'ui-interactive min-h-11 w-14 text-xl font-medium text-ink hover:bg-surface-hover aria-disabled:opacity-40'
  const to = (next: number) => () => {
    if (!readOnly && next >= min && next <= max) onChange(next)
  }
  return (
    <FieldLabel label={words} el="div">
      <fieldset className="flex w-fit items-center overflow-hidden rounded-[var(--radius-control)] border border-line bg-surface">
        <legend className="sr-only">{words}</legend>
        <button type="button" aria-label={copy.fewer} aria-disabled={readOnly || now <= min} className={step} onClick={to(now - 1)}>
          −
        </button>
        <output aria-live="polite" data-number-of={name} className="min-w-12 text-center text-base font-medium">
          {now}
        </output>
        <button type="button" aria-label={copy.more} aria-disabled={readOnly || now >= max} className={step} onClick={to(now + 1)}>
          +
        </button>
      </fieldset>
    </FieldLabel>
  )
}

const NoHeader = () => <></>
const WINDOW_PLUGINS: Plugin[] = [
  // Puck's own lists of names, replaced by the tools below
  { name: 'blocks', render: NoHeader },
  { name: 'outline', render: NoHeader },
  { name: 'add', render: AddPanel },
  { name: 'templates', render: TemplatesPanel },
  { name: 'style', render: StylePanel },
  { name: 'motion', render: MotionTab },
  { name: 'pages', render: PagesPanel },
]

export function EditorWindow(props: EditorWindowProps) {
  const { place, registry, depthByBlockId, plugins } = props
  const [device, setDevice] = useState<EditorDevice>('desktop')
  const [motionPreviewActive, setMotionPreviewActive] = useState(false)
  const copy = copyOf(place.uiLocale)
  const { uiLocale, requiredBlockIds } = place

  const overrides = useMemo<Partial<Overrides<Config>>>(() => {
    const named: BlockRegistry = {
      size: registry.size,
      has: (type) => registry.has(type),
      list: () => registry.list(),
      types: () => registry.types(),
      get: (type) => {
        const def = registry.get(type)
        return def && { ...def, label: { ...def.label, [uiLocale]: sectionName(type, uiLocale) } }
      },
    }
    const base = createEditorOverrides({ locale: uiLocale, requiredBlockIds, registry: named, depthByBlockId })
    return {
      ...base,
      fields: InspectorFields,
      fieldTypes: { ...base.fieldTypes, number: NumberSteps },
      header: NoHeader,
      puck: WindowInside,
      preview: WindowPreview,
      componentOverlay: (overlay) => {
        const children = (
          <>
            {overlay.children}
            {overlay.hover || overlay.isSelected ? <PlusPlace sectionId={overlay.componentId} /> : null}
          </>
        )
        return base.componentOverlay?.({ ...overlay, children }) ?? children
      },
      actionBar: SectionBar,
    }
  }, [uiLocale, requiredBlockIds, registry, depthByBlockId])

  const config = useMemo<Config>(
    () => ({
      ...props.config,
      components: Object.fromEntries(Object.entries(props.config.components).map(([type, part]) => [type, { ...part, label: sectionName(type, uiLocale) }])),
    }),
    [props.config, uiLocale],
  )
  const allPlugins = useMemo(() => [...WINDOW_PLUGINS, ...plugins], [plugins])
  const viewports = useMemo(() => Object.values(WIDTHS).map((width) => ({ width, height: 'auto' as const })), [])
  const [initialUi] = useState(() => ({
    leftSideBarVisible: true,
    rightSideBarVisible: false,
    leftSideBarWidth: 320,
    rightSideBarWidth: 320,
    plugin: { current: 'add' },
    viewports: { current: { width: WIDTHS.desktop, height: 'auto' as const }, controlsVisible: false, options: [] },
  }))

  return (
    <WindowProps.Provider value={{ ...props, device, setDevice, motionPreviewActive, setMotionPreviewActive }}>
      <div
        data-editor-window=""
        data-canvas-motion-preview={motionPreviewActive ? 'active' : 'idle'}
        aria-busy={props.busy !== null}
        className="editor-window fixed inset-0 z-40 flex flex-col bg-canvas text-ink"
      >
        <TopBar />
        <div className="min-h-0 empty:hidden [&>*]:m-2">{props.notices}</div>
        <PublishResultLine />
        <div className="min-h-0 flex-1">
          <Puck
            key={props.canvasKey}
            config={config}
            data={props.data}
            onChange={props.onChange}
            overrides={overrides}
            plugins={allPlugins}
            ui={initialUi}
            viewports={viewports}
            permissions={props.permissions}
            dictionary={props.dictionary}
            dnd={{ enableDragHandle: true, behavior: 'auto' }}
            height="100%"
            headerTitle={copy.barLabel}
          />
        </div>
      </div>
    </WindowProps.Provider>
  )
}

function TopBar() {
  const { place, device, setDevice, draft, busy, canSave, canPublish, onSave, onPreview, onPublish, onClose, onAdvanced } = useWindowProps()
  const copy = copyOf(place.uiLocale)
  const words =
    busy === 'publish'
      ? copy.publishing
      : busy === 'checking'
        ? copy.checking
        : busy === 'save'
          ? copy.saving
          : { saved: copy.saved, saving: copy.saving, unsaved: copy.unsaved, problem: copy.saveProblem, conflict: copy.saveConflict, offline: copy.offline }[
              draft.kind
            ]
  const alarming = busy === null && (draft.kind === 'problem' || draft.kind === 'conflict')
  return (
    <header
      role="toolbar"
      aria-label={copy.barLabel}
      className="ew-liquid-glass grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 border-b border-line px-3 py-2 shadow-[var(--shadow-card)]"
    >
      <div data-toolbar-group="leading" className="flex min-w-0 items-center gap-3">
        <Button type="button" variant="ghost" data-editor-close="" className="min-h-11 shrink-0 text-ink-muted hover:text-ink" onClick={onClose}>
          <Glyph name="close" size={18} />
          {copy.close}
        </Button>
        <span
          data-autosave-status={draft.kind}
          role={alarming ? 'alert' : 'status'}
          className={`min-w-0 text-sm ${alarming ? 'font-medium text-danger' : 'truncate text-ink-muted'}`}
        >
          {words}
        </span>
      </div>
      <fieldset data-toolbar-group="center" className="flex rounded-[var(--radius-pill)] border border-line bg-surface-muted/80 p-0.5">
        <legend className="sr-only">{copy.device}</legend>
        {(['desktop', 'phone'] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            data-editor-device={kind}
            aria-pressed={device === kind}
            className="ui-interactive inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-pill)] px-3.5 text-sm font-medium text-ink-muted hover:text-ink aria-pressed:bg-surface aria-pressed:text-brand aria-pressed:shadow-[var(--shadow-card)]"
            onClick={() => setDevice(kind)}
          >
            <Glyph name={kind} size={18} />
            {copy[kind]}
          </button>
        ))}
      </fieldset>
      <div data-toolbar-group="trailing" className="flex items-center justify-end gap-2">
        <button
          type="button"
          data-editor-advanced=""
          className="ui-interactive min-h-11 rounded-[var(--radius-control)] px-2 text-sm text-ink-muted hover:text-ink"
          onClick={onAdvanced}
        >
          {copy.advanced}
        </button>
        <Button
          type="button"
          variant="ghost"
          className="min-h-11 text-ink-muted hover:text-ink"
          disabled={busy !== null || !canSave}
          onClick={() => void onSave()}
        >
          {copy.save}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" disabled={busy !== null} onClick={onPreview}>
          {copy.preview}
        </Button>
        <Button
          type="button"
          data-prominent-cta="publish"
          className="min-h-11 px-5 font-semibold shadow-[var(--shadow-card)]"
          disabled={busy !== null || !canPublish}
          aria-describedby={canPublish ? undefined : 'editor-publish-who'}
          onClick={onPublish}
        >
          {copy.publish}
        </Button>
      </div>
    </header>
  )
}

function PublishResultLine() {
  const { place, busy, publishLine: line, onHidePublishLine, onShowPublishDetails, onCheckAgain } = useWindowProps()
  const copy = copyOf(place.uiLocale)
  if (!line || busy === 'publish' || busy === 'checking') return null
  const hostname = line.kind === 'failed' ? null : line.hostname
  const words =
    line.kind === 'live'
      ? line.time
        ? copy.publishedAt.replace('{time}', line.time)
        : copy.published
      : line.kind === 'failed'
        ? copy.notPublished
        : copy.unknown
  const tone = {
    live: 'border-ok/30 bg-ok-soft text-ok',
    failed: 'border-danger/30 bg-danger-soft text-danger',
    unknown: 'border-warn/30 bg-warn-soft text-warn',
  }[line.kind]
  return (
    <div
      role={line.kind === 'live' ? 'status' : 'alert'}
      data-publish-line={line.kind}
      className={`flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2 text-sm font-medium ${tone}`}
    >
      <span>{words}</span>
      {line.kind === 'failed' && line.why ? <span className="min-w-0 break-words font-normal text-ink">{line.why}</span> : null}
      {line.kind === 'unknown' ? <span className="font-normal text-ink">{copy.unknownHelp}</span> : null}
      {hostname ? (
        <a href={`https://${hostname}`} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center underline">
          {copy.openSite}
        </a>
      ) : null}
      {line.kind === 'unknown' ? (
        <button type="button" className="min-h-11 underline" onClick={onCheckAgain}>
          {copy.checkAgain}
        </button>
      ) : line.details ? (
        <button type="button" className="min-h-11 underline" onClick={onShowPublishDetails}>
          {copy.details}
        </button>
      ) : null}
      <button type="button" aria-label={copy.dismiss} className="ml-auto inline-flex min-h-11 min-w-11 items-center justify-center" onClick={onHidePublishLine}>
        <Glyph name="close" size={18} />
      </button>
    </div>
  )
}
