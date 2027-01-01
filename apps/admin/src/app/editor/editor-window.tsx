'use client'
// The easy editor: it fills the browser window. Below 1024px its tools open in a sheet from the bottom.
import NumberFlow from '@number-flow/react'
import type { BlockRegistry } from '@platform/sitespec'
import { type Config, createUsePuck, type Data, FieldLabel, type NumberField, type Overrides, type Permissions, type Plugin, Puck } from '@puckeditor/core'
import { Bookmark, FileText, LayoutTemplate, Monitor, Palette, Play, Plus, Redo2, Smartphone, Undo2, X } from 'lucide-react'
import { type ComponentProps, createContext, type ReactNode, Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { createEditorOverrides } from '@/editor/editor-overrides'
import {
  type EditorDevice,
  type EditorPlaceProps,
  EditorWindowProvider,
  type EditorWindowState,
  type InsertPlace,
  useEditorWindow,
} from '@/editor/editor-window-context'
import { readyStandIns } from '@/editor/ready-combinations'
import type { RefusedTexts } from '@/editor/refused-text'
import { JumpInside } from '@/editor/save-problem'
import { sectionName } from '@/editor/section-catalog'
import type { SitePageSummary } from '@/server/editor-lifecycle'
import type { SiteRevision } from '@/server/site-saved-combinations'
import { CustomColours } from './custom-colours'
import { pageTypeName } from './page-type-names'
import type { SiteColours } from './use-site-colours'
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
  /** the site's main and accent colour, and how they are stored */
  colours: SiteColours
  refused: RefusedTexts
  pages: readonly SitePageSummary[]
  onSelectPage: (pageId: string) => void
  /** lines the user has to see before going on, such as "someone else is editing" */
  notices: ReactNode
  /** `held`: pressing Save draft again would not help */
  draft: { kind: 'saved' | 'saving' | 'unsaved' | 'problem' | 'conflict' | 'offline'; held?: boolean }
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
/** below this the tools open in a sheet instead of squeezing the page between side panels */
const COMPACT_SHEET_QUERY = '(max-width: 1023px)'
/** The colours keep one height: a sheet that grows with a message moves the open picker away from the pointer */
const SHEET_HEIGHT: Partial<Record<Tool, string>> = { add: 'max-h-[50dvh]', style: 'h-[85dvh]' }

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
const WindowProps = createContext<(EditorWindowProps & { device: EditorDevice; setDevice: (device: EditorDevice) => void }) | null>(null)

/** The type of the section that differs between two steps of the history; null when no section does */
function changedType(from: { state?: { data?: Data } } | undefined, to: { state?: { data?: Data } } | undefined): string | null {
  const before = from?.state?.data?.content
  const after = to?.state?.data?.content
  if (!before || !after) return null
  const was = new Map(before.map((block) => [block.props.id, JSON.stringify(block)]))
  const stays = new Set(after.map((block) => block.props.id))
  const hit =
    after.find((block) => was.get(block.props.id) !== JSON.stringify(block)) ??
    before.find((block) => !stays.has(block.props.id)) ??
    after.find((block, at) => before[at]?.props.id !== block.props.id)
  return hit?.type ?? null
}

function useWindowProps() {
  const props = useContext(WindowProps)
  if (!props) throw new Error('the editor window is missing')
  return props
}

const copyOf = (locale: string) => (locale === 'en' ? en : zhCN)
const usePuckHook = () => useState(() => createUsePuck())[0]

function useCompactSheetViewport(): boolean {
  // the window is only drawn in a browser, so the first answer is already the right one: no panel is mounted twice
  const [compact, setCompact] = useState(() => window.matchMedia(COMPACT_SHEET_QUERY).matches)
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

/** Everything inside Puck: the rail of tools beside Puck's own panels and canvas, plus the sheet on narrow windows. */
function WindowInside({ children }: { children: ReactNode }) {
  const props = useWindowProps()
  const { place, device, setDevice, onSave, notify, plugins, refused } = props
  const copy = copyOf(place.uiLocale)
  const compactSheet = useCompactSheetViewport()
  const usePuck = usePuckHook()
  const dispatch = usePuck((s) => s.dispatch)
  const sidebarTool = usePuck((s) => (s.appState.ui.leftSideBarVisible ? s.appState.ui.plugin.current : null)) as Tool | null
  const selection = usePuck((s) => s.appState.ui.itemSelector)
  const dragging = usePuck((s) => s.appState.ui.isDragging)
  const [sheetTool, setSheetTool] = useState<Tool | null>(null)
  const [insertPlace, setInsertPlace] = useState<InsertPlace>('sensible')
  const parts = usePuck((s) => s.appState.data.content.length)
  const partsBefore = useRef(parts)
  useEffect(() => {
    if (parts > partsBefore.current) setSheetTool((open) => (open === 'add' ? null : open))
    partsBefore.current = parts
  }, [parts])
  const current = compactSheet ? sheetTool : sidebarTool

  useEffect(() => {
    // Puck lets go of the selection while another section is dragged; a panel that closed then would move and rescale the
    // canvas under the pointer, and the drop would go wrong
    if (dragging) return
    if (compactSheet) {
      dispatch({ type: 'setUi', ui: { leftSideBarVisible: false, rightSideBarVisible: Boolean(selection) } })
      return
    }
    const both = window.matchMedia(ROOM_FOR_BOTH).matches
    dispatch({ type: 'setUi', ui: selection ? { rightSideBarVisible: true, ...(both ? {} : { leftSideBarVisible: false }) } : { rightSideBarVisible: false } })
  }, [selection, dispatch, compactSheet, dragging])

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
      refused,
    }
  }, [place, current, dispatch, insertPlace, device, setDevice, onSave, notify, refused, compactSheet])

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
      <JumpInside />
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
        // Adding is no dialog that blocks the page: a section is dragged from the sheet onto it
        <Sheet
          open={sheetTool !== null}
          modal={sheetTool !== 'add'}
          onOpenChange={(open) => {
            if (!open) setSheetTool(null)
          }}
        >
          <SheetContent
            side="bottom"
            closeLabel={copy.closePanel}
            data-editor-portal=""
            aria-describedby={undefined}
            onInteractOutside={(event) => {
              if (sheetTool === 'add') event.preventDefault()
            }}
            // the sheet has the title already; and a card as wide as a tablet would be dragged at that width
            className={`gap-0 p-0 [&>button:last-child]:size-11 [&_[data-panel-title]]:sr-only [&_[data-section-library]_section]:max-w-80 ${sheetTool ? (SHEET_HEIGHT[sheetTool] ?? '') : ''}`}
          >
            <SheetHeader className="min-h-16 justify-center border-b border-line px-4">
              <SheetTitle>{toolTitle(sheetTool)}</SheetTitle>
            </SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto">{renderCompactToolBody(sheetTool)}</div>
          </SheetContent>
        </Sheet>
      ) : null}
    </EditorWindowProvider>
  )
}

function Rail({ current, onPick }: { current: Tool | null; onPick: (tool: Tool) => void }) {
  const { place, plugins } = useWindowProps()
  const copy = copyOf(place.uiLocale)
  const usePuck = usePuckHook()
  const history = usePuck((s) => s.history)
  // the section the step is about, not the one that is selected
  const undoes = usePuck((s) => changedType(s.history.histories[s.history.index - 1], s.history.histories[s.history.index]))
  const redoes = usePuck((s) => changedType(s.history.histories[s.history.index], s.history.histories[s.history.index + 1]))
  const undoStepTitle = history.hasPast && undoes ? `${copy.undo}: ${sectionName(undoes, place.uiLocale)}` : copy.undo
  const redoStepTitle = history.hasFuture && redoes ? `${copy.redo}: ${sectionName(redoes, place.uiLocale)}` : copy.redo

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
      <h2 data-panel-title="" className="text-base font-semibold text-ink">
        {title}
      </h2>
      {hint ? <p className="text-ink-muted">{hint}</p> : null}
      {children}
    </section>
  )
}

/** A part that is still on its way leaves its place empty, and the page beside it in use */
const Later = ({ children }: { children: ReactNode }) => <Suspense fallback={null}>{children}</Suspense>

function AddPanel() {
  const { place } = useWindowProps()
  return (
    <Later>
      <WINDOW_PARTS.SectionLibrary {...place} />
    </Later>
  )
}

function StylePanel() {
  const { place, stylePanel, colours } = useWindowProps()
  const copy = copyOf(place.uiLocale)
  const isOpen = useEditorWindow()?.tool === 'style'
  return (
    <Panel title={copy.style}>
      {/* first: what a pick shows or removes among the looks would push the open picker away from the pointer */}
      {place.canEdit ? <CustomColours colours={colours} title={copy.colours} copy={copy} active={isOpen} /> : null}
      {stylePanel}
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
        <span>{copy.sectionsOnPage}</span>
        <span className="font-semibold text-ink">
          <NumberFlow isolate value={sectionCount} locales={zh ? 'zh-CN' : 'en-US'} />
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

/** The settings of a section, with a short tip that can be opened */
const InspectorFields: NonNullable<Overrides<Config>['fields']> = ({ children, isLoading }) => {
  const { place } = useWindowProps()
  const copy = copyOf(place.uiLocale)
  return (
    <div data-inspector-progressive="" aria-busy={isLoading} className="space-y-3 p-3">
      {children}
      <details data-progressive-disclosure="" className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink-muted">
        <summary className="min-h-11 cursor-pointer select-none content-center font-medium text-ink">{copy.tipsTitle}</summary>
        <p className="mt-1.5 leading-relaxed">{copy.tips}</p>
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
/** On narrow windows the panels are in the sheet; Puck keeps its side bar's copies mounted, so those draw nothing */
function sideBarPanel(Body: () => ReactNode) {
  return function SideBarPanel() {
    return useCompactSheetViewport() ? <span hidden /> : <Body />
  }
}
const WINDOW_PLUGINS: Plugin[] = [
  // Puck's own lists of names, replaced by the tools below
  { name: 'blocks', render: NoHeader },
  { name: 'outline', render: NoHeader },
  { name: 'add', render: sideBarPanel(AddPanel) },
  { name: 'templates', render: sideBarPanel(TemplatesPanel) },
  { name: 'style', render: sideBarPanel(StylePanel) },
  { name: 'motion', render: sideBarPanel(MotionTab) },
  { name: 'pages', render: sideBarPanel(PagesPanel) },
]

export function EditorWindow(props: EditorWindowProps) {
  const { place, registry, depthByBlockId, plugins } = props
  const [device, setDevice] = useState<EditorDevice>('desktop')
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
      components: {
        ...Object.fromEntries(Object.entries(props.config.components).map(([type, part]) => [type, { ...part, label: sectionName(type, uiLocale) }])),
        // what the library's ready-made cards are dragged as
        ...readyStandIns(uiLocale),
      },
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
    <WindowProps.Provider value={{ ...props, device, setDevice }}>
      <div data-editor-window="" aria-busy={props.busy !== null} className="editor-window fixed inset-0 z-40 flex flex-col bg-canvas text-ink">
        <SkipToPage words={copy.skip} />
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

/** For the keyboard: past the tools to the first section of the page. Out of sight until it has the focus. */
function SkipToPage({ words }: { words: string }) {
  const toPage = (): void => {
    const frame = document.querySelector<HTMLIFrameElement>('iframe#preview-frame')
    const section = (frame?.contentDocument ?? document).querySelector<HTMLElement>('[data-puck-component]')
    frame?.focus()
    section?.focus()
  }
  return (
    <button
      type="button"
      data-editor-skip=""
      onClick={toPage}
      className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-[var(--radius-control)] focus:border focus:border-line focus:bg-surface focus:px-4 focus:text-sm focus:text-ink focus:shadow-[var(--shadow-floating)]"
    >
      {words}
    </button>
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
          : {
              saved: copy.saved,
              saving: copy.saving,
              unsaved: copy.unsaved,
              problem: draft.held ? copy.saveHeld : copy.saveProblem,
              conflict: copy.saveConflict,
              offline: copy.offline,
            }[draft.kind]
  const alarming = busy === null && (draft.kind === 'problem' || draft.kind === 'conflict')
  return (
    <header
      role="toolbar"
      aria-label={copy.barLabel}
      className="ew-liquid-glass flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 lg:grid lg:grid-cols-[1fr_auto_1fr] border-b border-line px-3 py-2 shadow-[var(--shadow-card)]"
    >
      <div data-toolbar-group="leading" className="flex min-w-0 items-center gap-3">
        <Button type="button" variant="ghost" data-editor-close="" className="min-h-11 shrink-0 text-ink-muted hover:text-ink" onClick={onClose}>
          <Glyph name="close" size={18} />
          {copy.close}
        </Button>
        <span
          data-autosave-status={draft.kind}
          role={alarming ? 'alert' : 'status'}
          className={`text-sm ${alarming ? 'min-w-0 font-medium text-danger' : 'whitespace-nowrap text-ink-muted'}`}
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
      <div data-toolbar-group="trailing" className="flex items-center justify-end gap-2 max-lg:ml-auto">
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
