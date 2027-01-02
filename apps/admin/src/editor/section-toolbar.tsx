'use client'
// The bar on the selected section of the full-window editor: drag it, move it up or down, change its look, columns and
// space, copy it or delete it. Puck draws the bar's place, moves the section and keeps the undo steps; every button here
// goes through Puck's own actions. What can be chosen is in section-choices.ts.
import { canChooseMotion } from '@platform/renderer/motion-layer'
import { placeInGrid } from '@platform/sitespec'
import { ActionBar, createUsePuck, type Overrides, useGetPuck } from '@puckeditor/core'
import {
  type ComponentPropsWithRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { MAX_TOTAL_BLOCKS, measurePageTree } from './dnd-guards.ts'
import { useEditorWindow } from './editor-window-context.tsx'
import type { EditorLocale } from './fields.tsx'
import { GRID_WORDS, type GridSize, gridColumnsOf, resizeGridItem, SizePicture, sizeId, sizeOptions, sizeWords } from './grid-resize.tsx'
import { LookPictures, useHasLooks } from './look-pictures.tsx'
import en from './motion-panel/en.json'
import zhCN from './motion-panel/zh-CN.json'
import { sectionName } from './section-catalog.ts'
import { type Choice, type ColumnChoice, columnsOf, type SpaceChoice, type SpaceGroup, type SpaceSize, spacesOf } from './section-choices.ts'
import { SectionMotion } from './section-motion.tsx'
import type { ThumbnailSite } from './section-thumbnail.tsx'
import { type AnyBlock, isBlockLike } from './tree.ts'

const COPY = {
  en: {
    bar: (name: string) => `Change this section: ${name}`,
    drag: 'Drag',
    dragLong: 'Drag to another place',
    up: 'Up',
    upLong: 'Move up',
    down: 'Down',
    downLong: 'Move down',
    look: 'Look',
    lookLong: 'Change the look',
    columns: 'Columns',
    columnsLong: 'Change the columns',
    space: 'Space',
    spaceLong: 'Change the space',
    copy: 'Copy',
    copyLong: 'Copy this section',
    remove: 'Delete',
    removeLong: 'Delete this section',
    first: 'This section is at the top already.',
    last: 'This section is at the bottom already.',
    place: (at: number, of: number) => `Now number ${at} of ${of}.`,
    copied: (name: string) => `Copied: ${name}. The copy is right below.`,
    removed: (name: string) => `Deleted: ${name}. Press Undo to bring it back.`,
    needed: 'Buyers need the inquiry form in this section, so it cannot be copied or deleted.',
    full: `This page is full: it holds at most ${MAX_TOTAL_BLOCKS} parts. Delete some first.`,
    ratio: { '1:1': '2 equal columns', '1:2': 'Narrow, then wide', '2:1': 'Wide, then narrow', '1:1:1': '3 equal columns' } as Record<string, string>,
    count: (n: string) => `${n} columns`,
    phone: 'You see the columns in the computer view. On a phone they stand one below the other.',
    about: { around: 'Space above and below', between: 'Space between the items', height: 'Height' },
    size: { none: 'None', tiny: 'Tiny', small: 'Small', medium: 'Medium', large: 'Large', huge: 'Huge' } satisfies Record<SpaceSize, string>,
  },
  'zh-CN': {
    bar: (name: string) => `修改这一段：${name}`,
    drag: '拖动',
    dragLong: '拖到别的位置',
    up: '上移',
    upLong: '往上移',
    down: '下移',
    downLong: '往下移',
    look: '样子',
    lookLong: '换个样子',
    columns: '分栏',
    columnsLong: '换分栏',
    space: '留白',
    spaceLong: '调整留白',
    copy: '复制',
    copyLong: '复制这一段',
    remove: '删除',
    removeLong: '删除这一段',
    first: '已经在最上面了。',
    last: '已经在最下面了。',
    place: (at: number, of: number) => `现在是第 ${at} 个，共 ${of} 个。`,
    copied: (name: string) => `已复制：${name}，就在下面。`,
    removed: (name: string) => `已删除：${name}。点“撤销”可以找回。`,
    needed: '这一段里有买家要用的询盘表单，不能复制或删除。',
    full: `页面已满：最多 ${MAX_TOTAL_BLOCKS} 个部分。请先删除一些。`,
    ratio: { '1:1': '两栏一样宽', '1:2': '左窄右宽', '2:1': '左宽右窄', '1:1:1': '三栏一样宽' } as Record<string, string>,
    count: (n: string) => `${n} 栏`,
    phone: '在电脑视图里能看到分栏。手机上会从上到下排列。',
    about: { around: '上下留白', between: '内容之间的距离', height: '高度' },
    size: { none: '没有', tiny: '很小', small: '小', medium: '中', large: '大', huge: '很大' } satisfies Record<SpaceSize, string>,
  },
} as const

type Panel = 'look' | 'columns' | 'space' | 'size' | 'motion'
type Icon = 'drag' | 'up' | 'down' | Panel | 'copy' | 'remove'

const ICONS: Record<Icon, ReactElement> = {
  drag: <path d="M12 3v18M3 12h18M12 3L9 6M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3" />,
  up: <path d="M12 20V5M5 12l7-7 7 7" />,
  down: <path d="M12 4v15M5 12l7 7 7-7" />,
  look: <path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" />,
  columns: <path d="M4 5h16v14H4zM9.3 5v14M14.7 5v14" />,
  space: <path d="M4 3h16M4 21h16M12 7v10M9 9.5L12 7l3 2.5M9 14.5l3 2.5 3-2.5" />,
  size: <path d="M4 4h16v16H4zM12 12l5 5M17 12v5h-5" />,
  motion: <path d="M12 8a6 6 0 1 0 6 6M18 14a6 6 0 1 0-6-6M3 8h5M2 12h3M3 16h2" />,
  copy: <path d="M9 9h11v11H9zM5 15H4V4h11v1" />,
  remove: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />,
}

const usePuck = createUsePuck()

// ---------------------------------------------------------------- one button of the bar

/** Puck's button takes every attribute of a button; its types name only some of them. */
const BarButton = ActionBar.Action as (props: Omit<ComponentPropsWithRef<'button'>, 'onClick'> & { label: string; onClick?: () => void }) => ReactElement

function Tool({
  icon,
  name,
  label,
  off = false,
  open,
  controls,
  onPress,
  handleRef,
}: {
  icon: Icon
  name: string
  label: string
  /** Stays in reach, and says why when it is pressed */
  off?: boolean
  open?: boolean
  controls?: string
  onPress?: () => void
  handleRef?: (element: Element | null) => void
}): ReactElement {
  return (
    <BarButton
      ref={handleRef}
      label={label}
      aria-label={label}
      aria-disabled={off || undefined}
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      data-section-tool={icon}
      onClick={onPress}
      style={handleRef ? { cursor: 'grab', touchAction: 'none' } : undefined}
    >
      <span
        className={`flex min-h-11 min-w-11 flex-col items-center justify-center gap-0.5 px-1 text-xs font-medium leading-tight ${open ? 'text-brand' : ''} ${off ? 'opacity-40' : ''}`}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="22"
          height="22"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {ICONS[icon]}
        </svg>
        <span className="max-sm:hidden">{name}</span>
      </span>
    </BarButton>
  )
}

// ---------------------------------------------------------------- pictures of columns and space

function ColumnsPicture({ shares }: { shares: readonly number[] }): ReactElement {
  const total = shares.reduce((sum, share) => sum + share, 0)
  const room = 100 - (shares.length - 1) * 6
  let x = 4
  return (
    <svg aria-hidden="true" viewBox="0 0 108 56" className="h-14 w-full">
      {shares.map((share, i) => {
        const width = (room * share) / total
        const left = x
        x += width + 6
        // biome-ignore lint/suspicious/noArrayIndexKey: a column is its position
        return <rect key={i} x={left} y="6" width={width} height="44" rx="4" fill="currentColor" opacity="0.55" />
      })}
    </svg>
  )
}

const GAP: Record<SpaceSize, number> = { none: 1, tiny: 4, small: 8, medium: 15, large: 23, huge: 31 }

/** Two lines with the space between them, or a section with the space around it */
function SpacePicture({ size, about }: { size: SpaceSize; about: SpaceGroup['about'] }): ReactElement {
  const gap = GAP[size]
  return (
    <svg aria-hidden="true" viewBox="0 0 80 64" className="h-16 w-full">
      {about === 'between' ? (
        <>
          <rect x={8} y="14" width={(64 - gap) / 2} height="36" rx="3" fill="currentColor" opacity="0.55" />
          <rect x={8 + (64 + gap) / 2} y="14" width={(64 - gap) / 2} height="36" rx="3" fill="currentColor" opacity="0.55" />
        </>
      ) : (
        <>
          <path d={`M8 ${32 - gap}H72M8 ${32 + gap}H72`} stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" />
          {about === 'around' ? <rect x="16" y="26" width="48" height="12" rx="3" fill="currentColor" opacity="0.55" /> : null}
        </>
      )}
    </svg>
  )
}

function ChoiceButton({ pressed, onPress, size, children }: { pressed: boolean; onPress: () => void; size?: string; children: ReactNode }): ReactElement {
  return (
    <button
      type="button"
      data-size-option={size}
      aria-pressed={pressed}
      onClick={onPress}
      className="flex min-h-11 min-w-0 cursor-pointer flex-col items-center gap-1 rounded-[var(--radius-control)] border-2 border-line bg-surface p-2 text-center text-sm text-ink-muted hover:border-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:font-medium aria-pressed:text-brand"
    >
      {children}
    </button>
  )
}

// ---------------------------------------------------------------- the bar

const BAR_STYLE = {
  '--puck-actionbar-color-bg': 'var(--color-surface)',
  '--puck-actionbar-color-text': 'var(--color-ink)',
  '--puck-actionbar-opacity-text': '1',
  '--puck-actionbar-action-space': '0px',
  '--puck-actionbar-action-size': '22px',
  '--puck-actionbar-color-action-hover': 'var(--color-brand)',
  '--puck-actionbar-color-action-active': 'var(--color-brand)',
} as CSSProperties

const holdsAny = (block: AnyBlock, ids: readonly string[]): boolean =>
  ids.includes(String(block.props.id)) ||
  Object.values(block.props).some((value) => Array.isArray(value) && value.some((item) => isBlockLike(item) && holdsAny(item, ids)))

/** The sections beside this one, in the page or in the section around it */
function siblingsOf(data: { content: readonly unknown[] }, zone: string, getItemById: (id: string) => { props: object } | undefined): number {
  const [parentId, slot] = zone.split(':') as [string, string]
  if (parentId === 'root') return data.content.length
  const items = (getItemById(parentId)?.props as Record<string, unknown> | undefined)?.[slot]
  return Array.isArray(items) ? items.length : 0
}

/** Puck draws one bar for every section it shows an outline on; only the selected one has buttons. */
export const SectionToolbar: NonNullable<Overrides['actionBar']> = ({ parentAction, dragHandleRef }) => {
  const root = useRef<HTMLDivElement>(null)
  const [own, setOwn] = useState<string | null>(null)
  const editor = useEditorWindow()
  const selected = usePuck((s) => (s.selectedItem ? String(s.selectedItem.props.id) : null))

  // Puck does not tell the bar which section it belongs to; the outline next to it (editor-overrides.tsx) does
  useLayoutEffect(() => {
    const outline = root.current?.closest('[data-puck-overlay]')?.querySelector<HTMLElement>('[data-overlay-for]')
    if (outline?.dataset.overlayFor) setOwn(outline.dataset.overlayFor)
  })

  return (
    <div ref={root} style={{ position: 'relative' }}>
      {editor?.canEdit && own !== null && own === selected ? (
        <Buttons id={own} uiLocale={editor.uiLocale} contentLocale={editor.contentLocale} parentAction={parentAction} dragHandleRef={dragHandleRef} />
      ) : null}
    </div>
  )
}

function Buttons({
  id,
  uiLocale,
  contentLocale,
  parentAction,
  dragHandleRef,
}: {
  id: string
  uiLocale: EditorLocale
  contentLocale: EditorLocale
  parentAction: ReactNode
  dragHandleRef?: (element: Element | null) => void
}): ReactElement | null {
  const c = COPY[uiLocale]
  const motionCopy = (uiLocale === 'en' ? en : zhCN).section
  const editor = useEditorWindow()
  const getPuck = useGetPuck()
  const item = usePuck((s) => s.selectedItem) as AnyBlock | null
  const config = usePuck((s) => s.config)
  const zone = usePuck((s) => s.getSelectorForId(id)?.zone)
  const index = usePuck((s) => s.getSelectorForId(id)?.index)
  const count = usePuck((s) => (zone === undefined ? 0 : siblingsOf(s.appState.data, zone, s.getItemById)))
  const [panel, setPanel] = useState<Panel | null>(null)
  const [said, setSaid] = useState<string | GridSize>('')
  const box = useRef<HTMLDivElement>(null)
  const panelId = useId()

  const site = (config.root?.metadata as { site?: ThumbnailSite } | undefined)?.site
  const type = item?.type ?? ''
  const props = item?.props
  const inside = zone !== undefined && !zone.startsWith('root:')
  const gridColumns = usePuck((s) => gridColumnsOf(s.getSelectorForId(id)?.zone, s.getItemById))
  const hasLooks = useHasLooks(type, props)
  const columns = useMemo(() => (props ? columnsOf(type, props, site) : null), [type, props, site])
  const spaces = useMemo(() => (props ? spacesOf(type, props, inside) : []), [type, props, inside])

  // Puck hangs the bar from the section's right edge, so on a narrow section it can stick out of the window
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the bar gets another width
  useLayoutEffect(() => {
    const element = box.current
    const view = element?.ownerDocument.defaultView
    if (!element || !view) return
    const place = (): void => {
      element.style.translate = ''
      element.style.maxWidth = ''
      const scale = element.getBoundingClientRect().width / element.offsetWidth || 1
      // the canvas of a tablet is narrower on screen than the bar: it then takes more lines. The canvas itself is scaled
      // down, the bar is scaled back, so what counts is how wide the canvas is on screen.
      const screen = view.frameElement?.getBoundingClientRect().width
      if (screen) element.style.maxWidth = `${screen - 8}px`
      const rect = element.getBoundingClientRect()
      const by = rect.left < 4 ? 4 - rect.left : Math.min(0, view.innerWidth - 4 - rect.right)
      // at the top of the page the bar lies inside the section, and over the size handle of a low grid item: it then
      // goes below the handle, and below "Add a tile" where it would lie over that
      let down = 0
      for (const selector of ['[data-grid-handle]', '.ec-grid-more > button']) {
        const kept = view.document.querySelector(selector)?.getBoundingClientRect()
        if (kept && kept.right > rect.left + by && kept.left < rect.right + by && kept.bottom > rect.top + down && kept.top < rect.bottom + down)
          down = kept.bottom + 4 - rect.top
      }
      if (by !== 0 || down !== 0) element.style.translate = `${by / scale}px ${down / scale}px`
      // a moved bar leaves its box behind, in this wrapper and in Puck's around it: they must not take the mouse there
      // written only when it changes: Puck's own wrapper is watched below, so a write there brings place() back
      for (const around of [element.parentElement, element.parentElement?.parentElement])
        if (around && around.style.pointerEvents !== (down ? 'none' : '')) around.style.pointerEvents = down ? 'none' : ''
      element.style.pointerEvents = down ? 'auto' : ''
    }
    place()
    // Puck may move its outline, which the bar hangs from, or its own wrapper around the bar, after the bar is placed
    const again = () => view.requestAnimationFrame(place)
    again()
    const overlay = element.closest('[data-puck-overlay]')
    const moved = overlay ? new MutationObserver(again) : null
    for (const hung of [overlay, element.parentElement?.parentElement])
      if (overlay && hung) moved?.observe(hung, { attributes: true, attributeFilter: ['style'] })
    view.addEventListener('resize', place)
    // the canvas is scaled again when a panel beside it opens or closes: its frame's parent carries the scale
    const scaled = view.frameElement?.parentElement
    const watch = scaled ? new MutationObserver(() => view.requestAnimationFrame(place)) : null
    if (scaled) watch?.observe(scaled, { attributes: true, attributeFilter: ['style'] })
    return () => {
      view.removeEventListener('resize', place)
      watch?.disconnect()
      moved?.disconnect()
    }
  }, [index, zone, hasLooks, columns === null, spaces.length === 0])

  if (!item || !props || zone === undefined || index === undefined) return null
  const name = sectionName(type, uiLocale)
  const allowed = getPuck().getPermissions({ item: item as never })
  const needed = holdsAny(item, editor?.requiredBlockIds ?? [])

  const reveal = (sectionId: string): void => {
    setTimeout(() => {
      const found = box.current?.ownerDocument.querySelector(`[data-puck-component="${CSS.escape(sectionId)}"]`)
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      found?.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' })
    }, 120)
  }

  const move = (by: -1 | 1): void => {
    const to = index + by
    if (to < 0 || to >= count) {
      setSaid(by < 0 ? c.first : c.last)
      return
    }
    const { dispatch } = getPuck()
    dispatch({ type: 'reorder', sourceIndex: index, destinationIndex: to, destinationZone: zone })
    // Puck keeps the selection on the place, not on the section that moved
    dispatch({ type: 'setUi', ui: { itemSelector: { index: to, zone } }, recordHistory: false })
    setSaid(c.place(to + 1, count))
    reveal(id)
  }

  const copy = (): void => {
    if (needed || allowed.duplicate === false) {
      editor?.notify(c.needed, 'info')
      return
    }
    const { appState, dispatch } = getPuck()
    const more = measurePageTree({ content: [item] }).totalBlocks
    if (measurePageTree(appState.data).totalBlocks + more > MAX_TOTAL_BLOCKS) {
      editor?.notify(c.full, 'danger')
      return
    }
    dispatch({ type: 'duplicate', sourceIndex: index, sourceZone: zone })
    editor?.notify(c.copied(name), 'success')
    const made = getPuck().selectedItem?.props.id
    if (made) reveal(String(made))
  }

  const remove = (): void => {
    if (needed || allowed.delete === false) {
      editor?.notify(c.needed, 'info')
      return
    }
    const { dispatch } = getPuck()
    dispatch({ type: 'remove', index, zone })
    // the next section would take over the selection, and a second press would delete it too
    dispatch({ type: 'setUi', ui: { itemSelector: null }, recordHistory: false })
    editor?.notify(c.removed(name), 'success')
  }

  const choose = (choice: Choice): void => {
    const now = getPuck().getItemById(id)
    if (!now) return
    getPuck().dispatch({
      type: 'replace',
      destinationIndex: index,
      destinationZone: zone,
      data: { ...now, props: { ...choice.apply(now.props), id } },
    })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' && panel) {
      event.stopPropagation()
      box.current?.querySelector<HTMLElement>(`[data-section-tool="${panel}"]`)?.focus()
      setPanel(null)
      return
    }
    const bar = (event.target as HTMLElement).closest('[role="toolbar"]')
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
    if (!bar || step === undefined) return
    const buttons = [...bar.querySelectorAll('button')]
    const at = buttons.indexOf((event.target as HTMLElement).closest('button') as HTMLButtonElement)
    if (at < 0) return
    event.preventDefault()
    event.stopPropagation()
    buttons[(at + step + buttons.length) % buttons.length]?.focus()
  }

  const opener = (which: Panel, short: string, label: string) => (
    <Tool icon={which} name={short} label={label} open={panel === which} controls={panelId} onPress={() => setPanel((now) => (now === which ? null : which))} />
  )
  const group = 'flex items-center'

  return (
    // Puck takes a press beside the page as the end of the selection, so none of the presses in here may reach it
    // biome-ignore lint/a11y/noStaticElementInteractions: only listens to the buttons in it
    <div
      ref={box}
      data-section-toolbar={id}
      style={BAR_STYLE}
      className="relative w-max max-w-[calc(100vw-8px)] cursor-default font-sans"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      <div className="rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-floating)]">
        <ActionBar>
          <div role="toolbar" aria-label={c.bar(name)} className="flex flex-wrap items-center gap-x-1 px-1">
            <div className={group}>
              {parentAction}
              {dragHandleRef && allowed.drag !== false ? <Tool icon="drag" name={c.drag} label={c.dragLong} handleRef={dragHandleRef} /> : null}
              {allowed.drag !== false ? (
                <>
                  <Tool icon="up" name={c.up} label={c.upLong} off={index === 0} onPress={() => move(-1)} />
                  <Tool icon="down" name={c.down} label={c.downLong} off={index >= count - 1} onPress={() => move(1)} />
                </>
              ) : null}
            </div>
            <div className={group}>
              {hasLooks ? opener('look', c.look, c.lookLong) : null}
              {columns ? opener('columns', c.columns, c.columnsLong) : null}
              {spaces.length > 0 ? opener('space', c.space, c.spaceLong) : null}
              {gridColumns ? opener('size', GRID_WORDS[uiLocale].tool, GRID_WORDS[uiLocale].toolLong) : null}
              {canChooseMotion(type) ? opener('motion', motionCopy.tool, motionCopy.toolLong) : null}
            </div>
            <div className={group}>
              <Tool icon="copy" name={c.copy} label={c.copyLong} off={needed} onPress={copy} />
              <Tool icon="remove" name={c.remove} label={c.removeLong} off={needed} onPress={remove} />
            </div>
          </div>
        </ActionBar>
      </div>
      <p role="status" className="sr-only">
        {typeof said === 'string' ? said : sizeWords(said, placeInGrid(props._place, gridColumns), uiLocale)}
      </p>
      {panel ? (
        <section
          id={panelId}
          aria-label={{ look: c.lookLong, columns: c.columnsLong, space: c.spaceLong, size: GRID_WORDS[uiLocale].toolLong, motion: motionCopy.toolLong }[panel]}
          data-section-panel={panel}
          className="absolute end-0 top-full z-10 mt-2 flex max-h-[60vh] w-[min(26rem,calc(100vw-8px))] flex-col gap-4 overflow-y-auto rounded-[var(--radius-card)] border border-line bg-surface p-3 text-sm text-ink shadow-[var(--shadow-floating)]"
        >
          {panel === 'look' ? <LookPictures type={type} props={props} uiLocale={uiLocale} contentLocale={contentLocale} onChoose={choose} /> : null}
          {panel === 'motion' ? <SectionMotion id={id} type={type} props={props} uiLocale={uiLocale} onChoose={choose} /> : null}
          {panel === 'columns' && columns ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                {columns.options.map((option: ColumnChoice) => (
                  <ChoiceButton key={option.id} pressed={option.id === columns.current} onPress={() => choose(option)}>
                    <ColumnsPicture shares={option.shares} />
                    {c.ratio[option.id] ?? c.count(option.id)}
                  </ChoiceButton>
                ))}
              </div>
              {editor?.device === 'phone' ? <p className="text-ink-muted">{c.phone}</p> : null}
            </>
          ) : null}
          {panel === 'size' && gridColumns ? (
            <>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(4.5rem,1fr))] gap-2">
                {sizeOptions(gridColumns, uiLocale).map((option) => (
                  <ChoiceButton
                    key={option.id}
                    size={option.id}
                    pressed={option.id === sizeId(placeInGrid(props._place, gridColumns))}
                    onPress={() => {
                      if (resizeGridItem(getPuck, id, option)) setSaid(option)
                    }}
                  >
                    <SizePicture cols={option.cols} rows={option.rows} columns={gridColumns} />
                    {option.label}
                  </ChoiceButton>
                ))}
              </div>
              {editor?.device === 'phone' ? <p className="text-ink-muted">{GRID_WORDS[uiLocale].phone}</p> : null}
            </>
          ) : null}
          {panel === 'space'
            ? spaces.map((spaceGroup) => (
                <fieldset key={spaceGroup.about} className="flex flex-col gap-2">
                  <legend className="mb-2 font-medium">{c.about[spaceGroup.about]}</legend>
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(4.5rem,1fr))] gap-2">
                    {spaceGroup.options.map((option: SpaceChoice) => (
                      <ChoiceButton key={option.id} pressed={option.id === spaceGroup.current} onPress={() => choose(option)}>
                        <SpacePicture size={option.size} about={spaceGroup.about} />
                        {c.size[option.size]}
                      </ChoiceButton>
                    ))}
                  </div>
                </fieldset>
              ))
            : null}
        </section>
      ) : null}
    </div>
  )
}
