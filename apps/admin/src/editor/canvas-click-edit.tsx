'use client'
// Click to edit, for the full-window editor: wrapped around the canvas, it lets a click on words type over them, and a click
// on a picture or a product choose another one. Every change goes through Puck, so undo, autosave and publish see it.
import { STARTER_CC0_MEDIA, starterCc0Label } from '@platform/renderer/example-content'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type BlockDefinition, idSchema, isSafeUrl } from '@platform/sitespec'
import { createUsePuck, useGetPuck } from '@puckeditor/core'
import { Command } from 'cmdk'
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { editorPhotosAction } from '@/app/editor/photo-actions'
import { Dialog } from '@/components/ui/dialog'
import { PaletteInput } from '@/components/ui/palette-input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/tooltip'
import { type CanvasBlock, type CanvasEdit, CanvasEditContext } from './canvas-html.tsx'
import { type EditorPlaceProps, useEditorWindow } from './editor-window-context.tsx'
import { type EditorMediaAsset, evaluateFactualPhotoSelection, isFactualPhotoSlot, NOT_APPROVED_COPY } from './factual-photo-guard.ts'
import { type EditorLocale, LinkEditorBody, linkRefusals, SAMPLE_ASSET_ID } from './fields.tsx'
import { IconPicker } from './icon-picker.tsx'
import { applyPropEdit, type BlockPart, blockParts, type PropPath, valueAt } from './inline-edit.ts'
import { altAfterChange } from './picture-places.ts'
import { useSectionKeys } from './section-keys.ts'
import { storedProps, useCanvasPages, useCanvasProductIds, useCanvasProducts } from './storefront-block.tsx'

const COPY = {
  en: {
    picture: 'Choose a picture',
    product: 'Choose a product',
    productHint: 'Only products that are live on your website are here.',
    productDetails: 'Change a product’s name, picture or price',
    search: 'Search by name',
    noMatch: 'Nothing has that name.',
    noPictures: 'You have no pictures yet.',
    noProducts: 'You have no live products yet.',
    upload: 'Upload a new picture',
    current: 'In use',
    starterNote: 'Built-in B2B scene (CC0)',
    loading: 'Loading…',
    failed: 'Your pictures could not be loaded.',
    retry: 'Try again',
    close: 'Close',
    empty: 'This text cannot be empty.',
    refused: 'This could not be changed here. Use the settings on the right.',
    fact: 'This comes from your confirmed facts, which are changed in the fact ledger. Fields of a list entry that hold no fact can be changed in the section settings.',
    ownList: 'This section now shows the products you choose. New products no longer appear in it by themselves.',
    link: 'Link',
    icon: 'Icon',
    apply: 'Apply',
    parts: 'Links and icons of this section',
    missingPage: 'This page is not on your website any more. Choose another one.',
    choosePage: 'Choose a page of your website first.',
    chooseProduct: 'Choose a product of your website first.',
    chooseCategory: 'Choose a category first.',
    menu: 'This link comes from your site’s menu. Change it in the menu settings of your site.',
    inquiry: 'This button opens your inquiry form, so it has no address to change here.',
  },
  'zh-CN': {
    picture: '选择图片',
    product: '选择产品',
    productHint: '这里只有网站上已上架的产品。',
    productDetails: '修改产品的名称、图片或价格',
    search: '按名称搜索',
    noMatch: '没有这个名称。',
    noPictures: '还没有图片。',
    noProducts: '还没有已上架的产品。',
    upload: '上传新图片',
    current: '正在使用',
    starterNote: '内置行业场景图（CC0）',
    loading: '正在读取…',
    failed: '没能读取你的图片。',
    retry: '重试',
    close: '关闭',
    empty: '这段文字不能为空。',
    refused: '这里改不了，请用右侧的设置修改。',
    fact: '这是已确认的事实，只能到事实账本里修改。列表里不含事实的字段可以在区块设置里改。',
    ownList: '这个区域现在只显示你挑选的产品，以后新上架的产品不会自动出现在这里。',
    link: '链接',
    icon: '图标',
    apply: '应用',
    parts: '这个区域的链接和图标',
    missingPage: '这个页面在网站上已经不存在，请另选一个。',
    choosePage: '请先选择网站里的页面。',
    chooseProduct: '请先选择一个产品。',
    chooseCategory: '请先选择一个分类。',
    menu: '这个链接来自网站菜单，请到网站的菜单设置里修改。',
    inquiry: '这个按钮打开询盘表单，这里没有可改的地址。',
  },
} as const satisfies Record<EditorLocale, Record<string, string>>

type Asking = { kind: 'picture'; block: CanvasBlock; path: PropPath } | { kind: 'product'; block: CanvasBlock; shown: readonly string[]; index: number }

/** The canvas goes in `children` (`Puck.Preview`) */
export function CanvasClickEdit({ uiLocale, contentLocale, canEdit, children }: EditorPlaceProps & { children: ReactNode }): ReactNode {
  const t = COPY[uiLocale]
  const [usePuck] = useState(() => createUsePuck())
  const editing = usePuck((s) => s.appState.ui.previewMode) !== 'interactive' && canEdit
  const getPuck = useGetPuck()
  const notify = useEditorWindow()?.notify
  const [asking, setAsking] = useState<Asking | null>(null)
  /** the link that was clicked, which gets a button of its own */
  const [offer, setOffer] = useState<{ blockId: string; path: PropPath } | null>(null)
  const [panel, setPanel] = useState<Panel | null>(null)
  const selected = usePuck((s) => s.selectedItem) as { type: string; props: Record<string, unknown> } | null
  const selectedId = selected ? String(selected.props.id) : null
  /** where each block on screen shows its links and icons */
  const finders = useRef(new Map<string, (path: string) => Element | undefined>())
  const register = useCallback((blockId: string, find: (path: string) => Element | undefined) => {
    finders.current.set(blockId, find)
    return () => {
      if (finders.current.get(blockId) === find) finders.current.delete(blockId)
    }
  }, [])
  const linkButton = useRef<HTMLButtonElement>(null)
  const keys = useSectionKeys({ locale: uiLocale, editing, getPuck })

  // every change of the page, also undo and delete, is looked at
  const data = usePuck((s) => s.appState.data)
  // Puck lets go of the selection while a section is dragged. The list, and the room it takes at the foot of the
  // page, stay until the drop, or a page scrolled to its end would move under the pointer
  const dragging = usePuck((s) => s.appState.ui.isDragging)
  const parts = useRef<ReactNode>(null)
  const lastSelected = useRef(selectedId)
  // another section was chosen, or the chosen one let go: what stood beside it goes
  useEffect(() => {
    const before = lastSelected.current
    lastSelected.current = selectedId
    const left = (blockId: string) => blockId !== selectedId && (selectedId !== null || blockId === before)
    setOffer((now) => (now && left(now.blockId) ? null : now))
    setPanel((now) => (now && left(now.blockId) ? null : now))
  }, [selectedId])
  /** the section that Enter chose, whose first button is to get the focus */
  const [wantList, setWantList] = useState<string | null>(null)
  useEffect(() => {
    if (!wantList || wantList !== selectedId) return
    document.querySelector<HTMLElement>('button[data-ec-part]')?.focus({ preventScroll: true })
    setWantList(null)
  }, [wantList, selectedId])
  useEffect(() => {
    if (!offer) return
    // a click elsewhere in the window; clicks on the canvas come through `offerLink`
    const away = (event: Event): void => {
      if (!(event.target as Element).closest?.('[data-ec-link-open], [data-ec-link-panel]')) setOffer(null)
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [offer])

  /** The block's properties as the page holds them now, which may be newer than the ones that were clicked */
  const propsNow = (block: CanvasBlock) => (getPuck().getSelectorForId(block.id) ? getPuck().getItemById(block.id)?.props : undefined)

  const change = (block: CanvasBlock, path: PropPath, value: unknown): boolean => {
    const { dispatch, getItemById, getSelectorForId } = getPuck()
    const at = getSelectorForId(block.id)
    const item = at && getItemById(block.id)
    // deleted in the meantime
    if (!at || !item) return false
    const result = applyPropEdit(block.def, item.props, path, value)
    if (!result.ok) {
      notify?.(t[result.reason], 'danger')
      return false
    }
    dispatch({ type: 'replace', destinationIndex: at.index, destinationZone: at.zone, data: { ...item, props: result.props as typeof item.props } })
    return true
  }

  const openPanel = (next: Omit<Panel, 'was'>): void => {
    const now = blockNow(next.blockId)
    if (!now) return
    setPanel({ ...next, was: entryOf(now, next.path) })
    // the focus then has a button to come back to
    setOffer((now) => (next.from === 'link-button' ? now : null))
  }
  const latest = useRef({ change, explain: () => {}, openPanel, say: (_words: 'menu' | 'inquiry') => {} })
  latest.current = { change, explain: () => notify?.(t.fact, 'info'), openPanel, say: (words) => notify?.(t[words], 'info') }
  // one value for as long as editing is on, so the blocks are not drawn again with every change
  const edit = useMemo<CanvasEdit | null>(
    () =>
      editing
        ? {
            locale: uiLocale,
            changeText: (block, path, words) => void latest.current.change(block, path, words),
            choosePicture: (block, path) => setAsking({ kind: 'picture', block, path }),
            chooseProduct: (block, shown, index) => setAsking({ kind: 'product', block, shown, index }),
            explainFact: () => latest.current.explain(),
            offerLink: (at) => {
              setPanel(null)
              setOffer(at && { blockId: at.blockId, path: at.path })
            },
            chooseIcon: (block, path) => latest.current.openPanel({ kind: 'icon', blockId: block.id, path, from: 'canvas' }),
            explainLink: (from) => latest.current.say(from),
            register,
            keys: keys.listen,
            selectSection: (blockId) => {
              const at = getPuck().getSelectorForId(blockId)
              if (!at) return
              getPuck().dispatch({ type: 'setUi', ui: { itemSelector: at }, recordHistory: false })
              setWantList(blockId)
            },
          }
        : null,
    [editing, uiLocale, register, getPuck, keys.listen],
  )

  /** The block with this id as the page holds it now */
  const blockNow = (blockId: string): CanvasBlock | null => {
    const item = getPuck().getSelectorForId(blockId) ? getPuck().getItemById(blockId) : undefined
    const def = item && FULL_BLOCK_REGISTRY.get(item.type)
    return item && def ? { def, id: blockId, props: storedProps(def, item.props as Record<string, unknown>) } : null
  }
  const partButtons = editing && selected ? partsOfSection(selected, t) : []
  const partButton = (path: PropPath) =>
    [...document.querySelectorAll<HTMLElement>('button[data-ec-part]')].find((button) => button.dataset.ecPath === path.join('.'))
  const shownAt = (blockId: string, path: PropPath) => finders.current.get(blockId)?.(path.join('.'))
  /** Where the panel hangs, and where the focus goes when it closes */
  const opener = (now: Panel): HTMLElement | null | undefined => (now.from === 'link-button' ? linkButton.current : partButton(now.path))
  const current = panel && editing ? blockNow(panel.blockId) : null
  // a panel belongs to the entry it was opened for: moved, changed or gone, nothing is written to what stands there now
  const panelBlock = panel && current && entryOf(current, panel.path) === panel.was ? current : null
  // biome-ignore lint/correctness/useExhaustiveDependencies: `data` is what says that the page changed
  useEffect(() => {
    if (panel && !panelBlock) setPanel(null)
    const offered = offer && blockNow(offer.blockId)
    if (offer && (!offered || valueAt(offered.props, offer.path) === undefined)) setOffer(null)
  }, [data, panel, offer])
  // biome-ignore lint/correctness/useExhaustiveDependencies: a section in the air goes back when the page changes
  useEffect(() => keys.cancel(), [data])
  const panelNow = useRef(panel)
  panelNow.current = panel
  /** `back`: the focus returns to what opened the panel, unless it was given to something else */
  const close = (back = true): void => {
    const was = back ? panelNow.current : null
    setPanel(null)
    panelNow.current = null
    // after the panel has gone, so that its focus scope does not take the focus back
    if (was) setTimeout(() => opener(was)?.focus({ preventScroll: true }))
  }

  const takePicture = (block: CanvasBlock, path: PropPath, photo: EditorMediaAsset, library: readonly EditorMediaAsset[]): void => {
    const before = valueAt(propsNow(block), path) as object | undefined
    change(block, path, { ...before, assetId: photo.assetId, alt: altAfterChange(before, photo, contentLocale, library) })
  }

  const takeProduct = ({ block, shown, index }: Extract<Asking, { kind: 'product' }>, picked: string): void => {
    const props = propsNow(block)
    const old = shown[index]
    if (!props || picked === old) return
    const direct = Array.isArray(props.productIds)
    const source = props.source as { kind?: string; productIds?: string[] } | undefined
    const own: readonly string[] | undefined = direct ? props.productIds : source?.kind === 'manual' ? source.productIds : undefined
    // a product that is already in the section changes places with the one that was clicked
    const productIds = (own ?? shown).map((id) => (id === old ? picked : id === picked ? old : id))
    const done = change(block, [direct ? 'productIds' : 'source'], direct ? productIds : { kind: 'manual', productIds })
    if (done && !own) notify?.(t.ownList, 'info')
  }

  if (!dragging)
    parts.current =
      partButtons.length > 0 && selectedId ? (
        <PartList label={t.parts} parts={partButtons} onOpen={(part) => openPanel({ kind: part.kind, blockId: selectedId, path: part.path, from: 'list' })} />
      ) : null

  return (
    <CanvasEditContext.Provider value={edit}>
      {children}
      {editing ? (
        <p role="status" aria-live="polite" data-ec-move-status="" className="sr-only">
          {keys.said}
        </p>
      ) : null}
      {editing && offer ? (
        <LinkOffer
          key={`offer:${offer.blockId}:${offer.path.join('.')}`}
          button={linkButton}
          path={offer.path.join('.')}
          words={t.link}
          anchor={() => shownAt(offer.blockId, offer.path)}
          onOpen={() => openPanel({ kind: 'link', blockId: offer.blockId, path: offer.path, from: 'link-button' })}
        />
      ) : null}
      {parts.current}
      {panel && panelBlock ? (
        <PartPanel
          key={`panel:${panel.blockId}:${panel.path.join('.')}`}
          locale={uiLocale}
          panel={panel}
          block={panelBlock}
          anchor={() => (panel.from === 'canvas' ? (shownAt(panel.blockId, panel.path) ?? opener(panel)) : opener(panel))}
          unseen={() => {
            const node = shownAt(panel.blockId, panel.path)
            return Boolean(node && node.nodeName.toLowerCase() !== 'svg' && !node.querySelector('svg'))
          }}
          onChange={(value) => {
            const latest = blockNow(panel.blockId)
            if (!latest || entryOf(latest, panel.path) !== panel.was) {
              close()
              return
            }
            const now = valueAt(latest.props, panel.path)
            if (JSON.stringify(now) !== JSON.stringify(value) && !change(latest, panel.path, value)) return
            close()
          }}
          onClose={close}
        />
      ) : null}
      {/* their presses are not presses beside the page, which Puck takes as the end of the selection */}
      <div className="contents" {...KEEP}>
        {asking?.kind === 'picture' ? (
          <PictureChoice
            locale={uiLocale}
            contentLocale={contentLocale}
            current={String(valueAt(asking.block.props, [...asking.path, 'assetId']) ?? '')}
            realPhotosOnly={isFactualPhotoSlot({
              blockType: asking.block.def.type,
              fieldName: asking.path.filter((part): part is string => typeof part === 'string').join('.') || String(asking.path[0] ?? ''),
            })}
            onPick={(photo, library) => takePicture(asking.block, asking.path, photo, library)}
            onClose={() => setAsking(null)}
          />
        ) : null}
        {asking?.kind === 'product' ? (
          <ProductChoice
            locale={uiLocale}
            current={asking.shown[asking.index] ?? ''}
            onPick={(id) => takeProduct(asking, id)}
            onClose={() => setAsking(null)}
          />
        ) : null}
      </div>
    </CanvasEditContext.Provider>
  )
}

interface Panel {
  kind: 'link' | 'icon'
  blockId: string
  path: PropPath
  /** what opened it, which gets the focus back */
  from: 'link-button' | 'list' | 'canvas'
  /** the property it was opened for, as it read then */
  was: string
}

/** The whole property: an entry that moved in its list, or a neighbour that came or went, reads differently */
const entryOf = (block: CanvasBlock, path: PropPath): string => JSON.stringify(block.props[String(path[0])] ?? null)

interface NamedPart extends BlockPart {
  readonly name: string
}

/** The words that stand with a link or an icon, by which its button is told from the others */
function wordsWith(props: Record<string, unknown>, path: PropPath): string {
  const holder = valueAt(props, path.slice(0, -1)) as Record<string, unknown> | undefined
  const key = String(path.at(-1))
  const names = key === 'link' || key === 'icon' ? ['label', 'linkLabel', 'title', 'name', 'text'] : [`${key.replace(/Link$/, '')}Label`]
  const found = names.map((name) => holder?.[name]).find((words) => typeof words === 'string' && words !== '')
  return typeof found === 'string' ? found.slice(0, 40) : ''
}

function partsOfSection(selected: { type: string; props: Record<string, unknown> }, t: { link: string; icon: string }): NamedPart[] {
  const def: BlockDefinition | undefined = FULL_BLOCK_REGISTRY.get(selected.type)
  if (!def) return []
  const props = storedProps(def, selected.props)
  const used = new Map<string, number>()
  return blockParts(def, props)
    .filter((part) => !part.locked)
    .map((part) => {
      const words = wordsWith(props, part.path)
      const name = words ? `${t[part.kind]}: ${words}` : t[part.kind]
      const n = (used.get(name) ?? 0) + 1
      used.set(name, n)
      return { ...part, name: n > 1 ? `${name} (${n})` : name }
    })
}

/** A click in here is not a click on the canvas, which would take the choice of the section away */
const keep = (event: SyntheticEvent): void => event.stopPropagation()
/** Nor its keys (Delete would delete the section), but for undo and redo outside a field */
const keepKeys = (event: ReactKeyboardEvent): void => {
  if (!(event.ctrlKey || event.metaKey) || (event.target as Element).closest('input, select, textarea')) event.stopPropagation()
}
const KEEP = { onClick: keep, onPointerDown: keep, onMouseDown: keep, onKeyDown: keepKeys }

/** Where an element is in the window, also one in the canvas frame, which may be scaled */
function placeOf(element: Element): { left: number; top: number; width: number; height: number } {
  const box = element.getBoundingClientRect()
  const frame = element.ownerDocument === document ? null : (element.ownerDocument.defaultView?.frameElement as HTMLElement | null)
  if (!frame) return { left: box.left, top: box.top, width: box.width, height: box.height }
  const outer = frame.getBoundingClientRect()
  const scale = frame.offsetWidth ? outer.width / frame.offsetWidth : 1
  return { left: outer.left + box.left * scale, top: outer.top + box.top * scale, width: box.width * scale, height: box.height * scale }
}

/** The place of an element, followed while it scrolls, zooms or is drawn anew */
function usePlace(find: () => Element | null | undefined): ReturnType<typeof placeOf> | null {
  const latest = useRef(find)
  latest.current = find
  const last = useRef('')
  const place = useRef<ReturnType<typeof placeOf> | null>(null)
  const [, again] = useReducer((n: number) => n + 1, 0)
  const look = useCallback(() => {
    const element = latest.current()
    const next = element ? placeOf(element) : null
    const key = JSON.stringify(next)
    if (key === last.current) return
    last.current = key
    place.current = next
    again()
  }, [])
  useLayoutEffect(look)
  useEffect(() => {
    let frame = requestAnimationFrame(function follow() {
      look()
      frame = requestAnimationFrame(follow)
    })
    return () => cancelAnimationFrame(frame)
  }, [look])
  return place.current
}

const within = (at: number, size: number, room: number): number => Math.max(8, Math.min(at, room - size - 8))

type Place = ReturnType<typeof placeOf>

/**
 * Right of the words, so that what stands under them stays in reach; else under, left of or above them, and past the tools
 * of the section where all of those are taken
 */
function beside(at: Place, tools: Place | null): { left: number; top: number } {
  const [wide, high] = [72, 44]
  const middle = at.top + at.height / 2 - high / 2
  const spots: [number, number][] = [
    [at.left + at.width + 8, middle],
    [at.left, at.top + at.height + 8],
    [at.left - wide - 8, middle],
    [at.left, at.top - high - 8],
    ...(tools
      ? ([
          [tools.left + tools.width + 8, middle],
          [at.left, tools.top + tools.height + 8],
        ] as [number, number][])
      : []),
  ]
  const clear = ([left, top]: [number, number]) =>
    left >= 8 &&
    top >= 8 &&
    left + wide <= window.innerWidth - 8 &&
    top + high <= window.innerHeight - 8 &&
    !(tools && left < tools.left + tools.width && tools.left < left + wide && top < tools.top + tools.height && tools.top < top + high)
  const [left, top] = spots.find(clear) ?? (spots[1] as [number, number])
  return { left: within(left, wide, window.innerWidth), top: within(top, high, window.innerHeight) }
}

const FLOATING =
  'ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand'

function LinkOffer({
  button,
  path,
  words,
  anchor,
  onOpen,
}: {
  button: React.RefObject<HTMLButtonElement | null>
  path: string
  words: string
  anchor: () => Element | undefined
  onOpen: () => void
}): ReactNode {
  const at = usePlace(anchor)
  // the tools of the chosen section, which the button keeps clear of
  const tools = usePlace(() => anchor()?.ownerDocument.querySelector('[data-section-toolbar]'))
  // nor while the link is scrolled out of the canvas
  const view = anchor()?.ownerDocument.defaultView?.frameElement?.getBoundingClientRect()
  if (!at || (view && (at.top + at.height < view.top || at.top > view.bottom))) return null
  const place = beside(at, tools)
  return createPortal(
    <div
      {...KEEP}
      style={{
        position: 'fixed',
        zIndex: 40,
        ...place,
      }}
    >
      <button ref={button} type="button" data-ec-link-open="" data-ec-path={path} onClick={onOpen} className={`${FLOATING} shadow-[var(--shadow-floating)]`}>
        {words}
      </button>
    </div>,
    document.body,
  )
}

/** The links and icons of the selected section, for whoever does not point at them: at the foot of the canvas */
function PartList({ label, parts, onOpen }: { label: string; parts: readonly NamedPart[]; onOpen: (part: NamedPart) => void }): ReactNode {
  // beside the canvas and not in it: the canvas is scaled, and the tab order stays near it
  const home = document.getElementById('puck-canvas-root')?.parentElement ?? document.body
  const at = usePlace(() => (home === document.body ? null : home))
  // the page gets as much room at its foot as the bar covers, so that its last lines can be scrolled into sight
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const frame = document.querySelector<HTMLIFrameElement>('iframe#preview-frame')
    // the sections overflow the frame's own root, so room on `body` would not be scrolled to
    const page = frame?.contentDocument?.querySelector<HTMLElement>('[data-puck-dropzone="root:default-zone"]')
    if (!frame || !page || !bar.current) return
    const scale = frame.offsetWidth ? frame.getBoundingClientRect().width / frame.offsetWidth : 1
    page.style.paddingBottom = `${Math.ceil((bar.current.offsetHeight + 16) / scale)}px`
    return () => {
      page.style.paddingBottom = ''
    }
  }, [])
  return createPortal(
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would be announced as part of a form
    <div
      ref={bar}
      {...KEEP}
      role="group"
      aria-label={label}
      className="flex gap-2 overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface p-1.5 shadow-[var(--shadow-floating)]"
      style={{
        position: 'fixed',
        zIndex: 30,
        left: (at?.left ?? 0) + 8,
        bottom: at ? window.innerHeight - at.top - at.height + 8 : 8,
        maxWidth: (at?.width ?? window.innerWidth) - 16,
      }}
    >
      {parts.map((part) => (
        <button
          key={part.path.join('.')}
          type="button"
          data-ec-part={part.kind}
          data-ec-path={part.path.join('.')}
          onClick={() => onOpen(part)}
          className={`${FLOATING} whitespace-nowrap`}
        >
          {part.name}
        </button>
      ))}
    </div>,
    home,
  )
}

/** The link control of the settings, or the icons, in a popover beside what was clicked */
function PartPanel({
  locale,
  panel,
  block,
  anchor,
  unseen,
  onChange,
  onClose,
}: {
  locale: EditorLocale
  panel: Panel
  block: CanvasBlock
  anchor: () => Element | null | undefined
  unseen: () => boolean
  onChange: (value: unknown) => void
  onClose: (back?: boolean) => void
}): ReactNode {
  const at = usePlace(anchor)
  /** the panel was left for something else, which keeps the focus */
  const left = useRef(false)
  const search = useRef<HTMLInputElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [hidden] = useState(() => panel.kind === 'icon' && unseen())
  const stored = valueAt(block.props, panel.path)
  // without something to hang on, nothing is drawn
  if (!at) return null
  return (
    <Popover open onOpenChange={(open) => !open && onClose(!left.current)}>
      <PopoverTrigger asChild>
        <span aria-hidden="true" style={{ position: 'fixed', pointerEvents: 'none', ...at }} />
      </PopoverTrigger>
      <PopoverContent
        {...KEEP}
        ref={content}
        // beside the Link button, so that the words under it stay in reach
        side={panel.from === 'link-button' ? 'right' : 'bottom'}
        align={panel.from === 'link-button' ? 'start' : 'center'}
        collisionPadding={8}
        aria-label={panel.kind === 'link' ? COPY[locale].link : COPY[locale].icon}
        className="max-h-[var(--radix-popover-content-available-height)] w-[min(20rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain p-3"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          ;(panel.kind === 'icon' ? search.current : content.current?.querySelector<HTMLElement>('select'))?.focus()
        }}
        onInteractOutside={() => {
          left.current = true
        }}
        // the focus goes to what opened the panel
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        {panel.kind === 'icon' ? (
          <div data-ec-icon-panel="">
            <IconPicker
              locale={locale}
              current={String(stored ?? '')}
              none={applyPropEdit(block.def, block.props, panel.path, 'none').ok}
              unseen={hidden}
              search={search}
              onPick={onChange}
            />
          </div>
        ) : (
          <LinkPanel locale={locale} block={block} path={panel.path} onApply={onChange} onUnchanged={() => onClose()} />
        )}
      </PopoverContent>
    </Popover>
  )
}

/** The settings' own link control on a copy of the link: nothing is written before Apply */
function LinkPanel({
  locale,
  block,
  path,
  onApply,
  onUnchanged,
}: {
  locale: EditorLocale
  block: CanvasBlock
  path: PropPath
  onApply: (value: unknown) => void
  onUnchanged: () => void
}): ReactNode {
  const t = COPY[locale]
  const [draft, setDraft] = useState<unknown>(() => valueAt(block.props, path))
  const [refusal, setRefusal] = useState<string | null>(null)
  const pages = useCanvasPages()
  const products = useCanvasProductIds()
  const link = draft as { kind?: string; href?: string; pageId?: string; productId?: string; categoryId?: string } | undefined
  const missing = link?.kind === 'page' && pages && idSchema.safeParse(link.pageId).success && !pages.some((page) => page.id === link.pageId)

  /** The control fills in a sample, which is no page, product or category of this website */
  const unchosen = (): string | null => {
    if (link?.kind === 'page')
      return link.pageId?.toLowerCase() === SAMPLE_ASSET_ID || (pages && !pages.some((page) => page.id === link.pageId)) ? t.choosePage : null
    if (link?.kind === 'product')
      return link.productId?.toLowerCase() === SAMPLE_ASSET_ID || (products && !products.includes(link.productId ?? '')) ? t.chooseProduct : null
    return link?.kind === 'category' && link.categoryId?.toLowerCase() === SAMPLE_ASSET_ID ? t.chooseCategory : null
  }

  const apply = (): void => {
    // also a link to a page that has gone since: left as it is, there is nothing to refuse
    if (JSON.stringify(draft) === JSON.stringify(valueAt(block.props, path))) {
      onUnchanged()
      return
    }
    const words = linkRefusals(locale)
    const target = link?.kind === 'page' ? link.pageId : link?.kind === 'product' ? link.productId : link?.kind === 'category' ? link.categoryId : null
    // the control says by itself why a filled-in value is wrong; an emptied one is said here
    if (link?.kind === 'url' && !isSafeUrl(link.href ?? '')) setRefusal(link.href ? '' : words.href)
    else if (target !== null && !idSchema.safeParse(target).success) setRefusal(target ? '' : words.id)
    else if (unchosen()) setRefusal(unchosen())
    else if (!applyPropEdit(block.def, block.props, path, draft).ok) setRefusal(t.refused)
    else onApply(draft)
  }

  return (
    <div
      data-ec-link-panel=""
      className="flex flex-col gap-2 [&_input:not([type=checkbox])]:min-h-11! [&_input[type=checkbox]]:size-5 [&_label:has([type=checkbox])]:min-h-11! [&_select]:min-h-11!"
    >
      <LinkEditorBody
        value={draft}
        onChange={(next) => {
          setDraft(next)
          setRefusal(null)
        }}
        locale={locale}
        allowClear={applyPropEdit(block.def, block.props, path, undefined).ok}
        idPrefix="ec-canvas-link"
      />
      {missing ? (
        <p data-ec-link-missing="" role="status" className="text-xs text-danger">
          {t.missingPage}
        </p>
      ) : null}
      {refusal ? (
        <p role="alert" className="text-xs text-danger">
          {refusal}
        </p>
      ) : null}
      <button type="button" data-ec-link-apply="" onClick={apply} className={FLOATING}>
        {t.apply}
      </button>
    </div>
  )
}

interface Tile {
  readonly id: string
  readonly name: string
  readonly picture: string | null | undefined
  readonly note?: string
  readonly off?: boolean
}

/** Pictures large enough to choose by looking, with a search for whoever has many. The list and its keys are cmdk's. */
function Tiles({
  locale,
  tiles,
  current,
  none,
  onPick,
}: {
  locale: EditorLocale
  tiles: readonly Tile[]
  current: string
  none: string
  onPick: (id: string) => void
}): ReactNode {
  const t = COPY[locale]
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  if (tiles.length === 0) return <p className="py-6 text-center text-sm text-ink-muted">{none}</p>
  const wanted = query.trim().toLowerCase()
  const matching = tiles.filter((tile) => tile.name.toLowerCase().includes(wanted))
  return (
    <Command shouldFilter={false} defaultValue={current} className="flex flex-col gap-3">
      <PaletteInput
        ref={search}
        value={query}
        onValueChange={setQuery}
        placeholder={t.search}
        aria-label={t.search}
        className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
      />
      <Command.List>
        {matching.length === 0 ? <p className="py-6 text-center text-sm text-ink-muted">{t.noMatch}</p> : null}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {matching.map((tile) => (
            <Command.Item
              key={tile.id}
              value={tile.id}
              disabled={tile.off}
              data-tile={tile.id}
              onSelect={() => onPick(tile.id)}
              className="flex min-w-0 cursor-pointer flex-col gap-2 rounded-[var(--radius-control)] border-2 border-line p-2 text-sm text-ink data-[disabled=true]:cursor-not-allowed data-[selected=true]:border-brand data-[disabled=true]:opacity-45"
            >
              {tile.picture ? (
                // biome-ignore lint/performance/noImgElement: a signed-in, per-tenant file the image optimizer cannot read
                <img src={tile.picture} alt="" loading="lazy" className="aspect-[4/3] w-full rounded-[4px] bg-surface-muted object-cover" />
              ) : (
                <span aria-hidden="true" className="aspect-[4/3] w-full rounded-[4px] bg-surface-muted" />
              )}
              <span className="truncate">{tile.name}</span>
              {tile.id === current ? <span className="text-xs text-brand">{t.current}</span> : null}
              {tile.note ? <span className="text-xs text-ink-muted">{tile.note}</span> : null}
            </Command.Item>
          ))}
        </div>
      </Command.List>
    </Command>
  )
}

const LINK = 'inline-flex min-h-11 items-center text-sm text-brand underline'

function PictureChoice({
  locale,
  contentLocale,
  current,
  realPhotosOnly,
  onPick,
  onClose,
}: {
  locale: EditorLocale
  contentLocale: EditorLocale
  current: string
  /** the place shows a product or the factory, so a generated picture may not go there */
  realPhotosOnly: boolean
  /** `library` is the list the choice was made from, with what is saved about the picture that stood there */
  onPick: (photo: EditorMediaAsset, library: readonly EditorMediaAsset[]) => void
  onClose: () => void
}): ReactNode {
  const t = COPY[locale]
  const [photos, setPhotos] = useState<readonly EditorMediaAsset[] | null>()
  const [load, setLoad] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `load` asks for the list again
  useEffect(() => {
    let wanted = true
    editorPhotosAction(contentLocale).then(
      (list) => wanted && setPhotos(list),
      () => wanted && setPhotos(null),
    )
    return () => {
      wanted = false
    }
  }, [contentLocale, load])
  useEffect(() => {
    // back from uploading in the other tab
    const again = (): void => setLoad((n) => n + 1)
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [])

  const tiles = (photos ?? []).map((photo): Tile => {
    const decision = evaluateFactualPhotoSelection({ factualPhotoSlot: realPhotosOnly, asset: photo, locale, surface: 'desktop' })
    const words = NOT_APPROVED_COPY[locale]
    const note = !decision.allowed ? decision.detail : photo.publicReady === false ? words[photo.cannotUse ? 'cannotLabel' : 'label'] : undefined
    return {
      id: photo.assetId,
      name: photo.label || photo.alt || '',
      picture: photo.thumbnailUrl,
      note,
      off: !decision.allowed || photo.cannotUse !== undefined,
    }
  })
  const cc0Assets: EditorMediaAsset[] = realPhotosOnly
    ? []
    : STARTER_CC0_MEDIA.map((item) => ({
        assetId: item.assetId,
        label: starterCc0Label(item, contentLocale),
        alt: starterCc0Label(item, contentLocale),
        origin: 'STOCK_LICENSED',
        isFactualDepiction: false,
        publicReady: true,
        thumbnailUrl: item.publicPath,
      }))
  const cc0Tiles: Tile[] = cc0Assets.map((asset) => ({
    id: asset.assetId,
    name: asset.label ?? '',
    picture: asset.thumbnailUrl,
    note: t.starterNote,
    off: false,
  }))
  // what cannot be used is still there, after what can
  const sorted = [...tiles.filter((tile) => !tile.off), ...cc0Tiles, ...tiles.filter((tile) => tile.off)]

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t.picture}
      closeLabel={t.close}
      className="w-[min(44rem,calc(100vw-1.5rem))]"
      footer={
        <a href="/assets/upload" target="_blank" rel="noopener" className={LINK}>
          {t.upload}
        </a>
      }
    >
      {photos === undefined ? <p role="status">{t.loading}</p> : null}
      {photos === null ? (
        <div role="alert" className="flex items-center gap-3 text-sm text-danger">
          {t.failed}
          <button type="button" onClick={() => setLoad((n) => n + 1)} className={LINK}>
            {t.retry}
          </button>
        </div>
      ) : null}
      {photos ? (
        <Tiles
          locale={locale}
          tiles={sorted}
          current={current}
          none={t.noPictures}
          onPick={(id) => {
            const photo = photos.find((one) => one.assetId === id) ?? cc0Assets.find((one) => one.assetId === id)
            if (photo && id !== current) {
              const decision = evaluateFactualPhotoSelection({ factualPhotoSlot: realPhotosOnly, asset: photo, locale, surface: 'desktop' })
              if (decision.allowed) onPick(photo, photos)
            }
            onClose()
          }}
        />
      ) : null}
    </Dialog>
  )
}

function ProductChoice({
  locale,
  current,
  onPick,
  onClose,
}: {
  locale: EditorLocale
  current: string
  onPick: (id: string) => void
  onClose: () => void
}): ReactNode {
  const t = COPY[locale]
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t.product}
      description={t.productHint}
      closeLabel={t.close}
      className="w-[min(44rem,calc(100vw-1.5rem))]"
      footer={
        <a href="/products" target="_blank" rel="noopener" className={LINK}>
          {t.productDetails}
        </a>
      }
    >
      <Tiles
        locale={locale}
        tiles={useCanvasProducts()}
        current={current}
        none={t.noProducts}
        onPick={(id) => {
          onPick(id)
          onClose()
        }}
      />
    </Dialog>
  )
}
