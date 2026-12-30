'use client'
// The easy editor: it fills the browser window. A bar on top, tools on the left, the page at its real width in the middle,
// and the settings of a section on the right only while one is selected. Puck draws the canvas and does the dragging, the
// undo steps and the selection; this file only arranges it.
import type { BlockRegistry } from '@platform/sitespec'
import { type Config, createUsePuck, type Data, FieldLabel, type NumberField, type Overrides, type Permissions, type Plugin, Puck } from '@puckeditor/core'
import { type ComponentProps, createContext, type ReactElement, type ReactNode, Suspense, useContext, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { createEditorOverrides } from '@/editor/editor-overrides'
import {
  type EditorDevice,
  type EditorPlaceProps,
  EditorWindowProvider,
  type EditorWindowState,
  type InsertPlace,
  useEditorWindow,
} from '@/editor/editor-window-context'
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

type Tool = 'add' | 'combinations' | 'templates' | 'style' | 'motion' | 'pages'

const ICONS: Record<Tool | 'undo' | 'redo' | 'close' | 'desktop' | 'phone', ReactElement> = {
  add: <path d="M12 5v14M5 12h14" />,
  combinations: <path d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />,
  templates: <path d="M3 4h18v5H3zM3 13h8v7H3zM15 13h6v7h-6z" />,
  style: (
    <>
      <path d="M12 3a9 9 0 1 0 0 18c1.7 0 2-1.1 1.4-2.2-.7-1.3.2-2.8 1.8-2.8H18a3 3 0 0 0 3-3c0-5.5-4-10-9-10z" />
      <path d="M7.5 12h.01M10 7.5h.01M15 7.5h.01" />
    </>
  ),
  motion: <path d="M5 4l14 8-14 8z" />,
  pages: (
    <>
      <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z" />
      <path d="M14 3v5h5" />
    </>
  ),
  undo: <path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" />,
  redo: <path d="M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3" />,
  close: <path d="M18 6L6 18M6 6l12 12" />,
  desktop: <path d="M3 4h18v12H3zM8 21h8M12 16v5" />,
  phone: <path d="M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 18h2" />,
}

function Glyph({ name, size = 22 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {ICONS[name]}
    </svg>
  )
}

/** Handed past Puck, whose overrides have to stay the same functions while the user types. */
const WindowProps = createContext<(EditorWindowProps & { device: EditorDevice; setDevice: (device: EditorDevice) => void }) | null>(null)

function useWindowProps() {
  const props = useContext(WindowProps)
  if (!props) throw new Error('the editor window is missing')
  return props
}

const copyOf = (locale: string) => (locale === 'en' ? en : zhCN)
const usePuckHook = () => useState(() => createUsePuck())[0]

/** Everything inside Puck: the rail of tools beside Puck's own panels and canvas. */
function WindowInside({ children }: { children: ReactNode }) {
  const props = useWindowProps()
  const { place, device, setDevice, onSave, notify } = props
  const usePuck = usePuckHook()
  const dispatch = usePuck((s) => s.dispatch)
  const current = usePuck((s) => (s.appState.ui.leftSideBarVisible ? s.appState.ui.plugin.current : null)) as Tool | null
  const selection = usePuck((s) => s.appState.ui.itemSelector)
  const [insertPlace, setInsertPlace] = useState<InsertPlace>('sensible')

  // the settings follow the selection; pressing a section a second time brings them back
  useEffect(() => {
    const both = window.matchMedia(ROOM_FOR_BOTH).matches
    dispatch({ type: 'setUi', ui: selection ? { rightSideBarVisible: true, ...(both ? {} : { leftSideBarVisible: false }) } : { rightSideBarVisible: false } })
  }, [selection, dispatch])

  useEffect(() => {
    dispatch({
      type: 'setUi',
      ui: (ui) => ({ viewports: { ...ui.viewports, controlsVisible: false, current: { width: WIDTHS[device], height: 'auto' } } }),
    })
  }, [device, dispatch])

  const state = useMemo<EditorWindowState & { show: (tool: Tool | null) => void; current: Tool | null }>(() => {
    const show = (tool: Tool | null): void => {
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
  }, [place, current, dispatch, insertPlace, device, setDevice, onSave, notify])

  return (
    <EditorWindowProvider value={state}>
      <div className="flex h-full min-h-0">
        <Rail
          current={current}
          onPick={(tool) => {
            // the library opened from here puts a section wherever it suits; a plus button names the place
            setInsertPlace('sensible')
            state.show(tool === current ? null : tool)
          }}
        />
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </EditorWindowProvider>
  )
}

function Rail({ current, onPick }: { current: Tool | null; onPick: (tool: Tool) => void }) {
  const { place, plugins } = useWindowProps()
  const copy = copyOf(place.uiLocale)
  const usePuck = usePuckHook()
  const history = usePuck((s) => s.history)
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
    <nav aria-label={copy.tools} data-editor-rail="" className="flex w-22 shrink-0 flex-col gap-1 overflow-y-auto border-r border-line bg-surface p-1.5">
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
        <button type="button" data-editor-undo="" className={item} disabled={!history.hasPast} onClick={() => history.back()}>
          <Glyph name="undo" />
          {copy.undo}
        </button>
        <button type="button" data-editor-redo="" className={item} disabled={!history.hasFuture} onClick={() => history.forward()}>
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

function AddPanel() {
  const { place } = useWindowProps()
  return (
    <Later>
      <WINDOW_PARTS.SectionLibrary {...place} />
    </Later>
  )
}

function StylePanel() {
  const { place, stylePanel } = useWindowProps()
  return <Panel title={copyOf(place.uiLocale).style}>{stylePanel}</Panel>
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
  return (
    <Panel title={copy.pages} hint={copy.pagesHint}>
      <ul className="space-y-1.5">
        {pages.map((page) => (
          <li key={page.pageId}>
            <button
              type="button"
              aria-current={page.pageId === place.pageId ? 'page' : undefined}
              className="ui-interactive flex min-h-11 w-full flex-col items-start justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 text-left hover:bg-surface-hover aria-[current=page]:border-brand aria-[current=page]:text-brand"
              onClick={() => onSelectPage(page.pageId)}
            >
              <span className="font-medium">{pageTypeName(page.pageType, place.uiLocale !== 'en')}</span>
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
  const copy = copyOf(place.uiLocale)
  const { uiLocale, requiredBlockIds } = place

  const overrides = useMemo<Partial<Overrides<Config>>>(() => {
    // the names the library gives the sections, also on the outline around one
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
  // and above the settings on the right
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
    <WindowProps.Provider value={{ ...props, device, setDevice }}>
      <div data-editor-window="" aria-busy={props.busy !== null} className="editor-window fixed inset-0 z-40 flex flex-col bg-canvas text-ink">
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
      className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 border-b border-line bg-surface px-3 py-2 shadow-[var(--shadow-card)]"
    >
      <div className="flex min-w-0 items-center gap-3">
        <Button type="button" variant="outline" data-editor-close="" className="min-h-11 shrink-0" onClick={onClose}>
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
      <fieldset className="flex rounded-[var(--radius-control)] border border-line bg-canvas p-0.5">
        <legend className="sr-only">{copy.device}</legend>
        {(['desktop', 'phone'] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            data-editor-device={kind}
            aria-pressed={device === kind}
            className="ui-interactive inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] px-3 text-sm font-medium text-ink-muted hover:text-ink aria-pressed:bg-surface aria-pressed:text-brand aria-pressed:shadow-[var(--shadow-card)]"
            onClick={() => setDevice(kind)}
          >
            <Glyph name={kind} size={18} />
            {copy[kind]}
          </button>
        ))}
      </fieldset>
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          data-editor-advanced=""
          className="ui-interactive min-h-11 rounded-[var(--radius-control)] px-2 text-sm text-ink-muted hover:text-ink"
          onClick={onAdvanced}
        >
          {copy.advanced}
        </button>
        <Button type="button" variant="outline" className="min-h-11" disabled={busy !== null || !canSave} onClick={() => void onSave()}>
          {copy.save}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" disabled={busy !== null} onClick={onPreview}>
          {copy.preview}
        </Button>
        <Button
          type="button"
          className="min-h-11"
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
