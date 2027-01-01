'use client'
// Storefront markup on the canvas, and what a click on it does while click editing is on: words are typed over in place, a
// picture or a product asks for another one. Without a CanvasEditContext the markup only looks like the website.
import type { BlockDefinition } from '@platform/sitespec'
import {
  createContext,
  type PointerEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
} from 'react'
import { type CanvasTarget, canvasTargets, type DrawWith, type PartTarget, partTargets } from './canvas-targets.ts'
import type { EditorLocale } from './fields.tsx'
import { blockParts, type EditableValue, type PropPath, textLimit, valueAt } from './inline-edit.ts'
import { limitNotes } from './limit-notes.ts'
import { cutAt, keepWithin, roomFor } from './text-limit.ts'

/** A block on the canvas and the properties the page stores for it */
export interface CanvasBlock {
  readonly def: BlockDefinition
  readonly id: string
  readonly props: Record<string, unknown>
}

export interface CanvasEdit {
  readonly locale: EditorLocale
  /** the new words of one text; empty when they were all deleted */
  readonly changeText: (block: CanvasBlock, path: PropPath, words: string) => void
  readonly choosePicture: (block: CanvasBlock, path: PropPath) => void
  /** `shown`: the products the block shows now, in order; `index`: the one that was clicked */
  readonly chooseProduct: (block: CanvasBlock, shown: readonly string[], index: number) => void
  /** the click was on a confirmed fact, which is changed in the fact ledger only */
  readonly explainFact: () => void
  /** the click was on a link of the block's own; null: it was on no link, and what was offered goes */
  readonly offerLink?: (at: { readonly blockId: string; readonly path: PropPath } | null) => void
  readonly chooseIcon?: (block: CanvasBlock, path: PropPath) => void
  /** the click was on a link that is not the block's own, which is changed elsewhere */
  readonly explainLink?: (from: ForeignLink) => void
  /** Enter on a section that has the focus chooses it, which opens the list of its links and icons to the keyboard */
  readonly selectSection?: (blockId: string) => void
  /** lets the keys of the editor work on the sections of the canvas: Space picks one up (section-keys.ts) */
  readonly keys?: (doc: Document) => () => void
  /** lets the editor find where a block on screen shows one of its links or icons */
  readonly register?: (blockId: string, find: (path: string) => Element | undefined) => () => void
}

export type ForeignLink = 'menu' | 'inquiry'

/** Set by CanvasClickEdit around the canvas; null everywhere else (advanced editor, thumbnails, a page that may not be edited) */
export const CanvasEditContext = createContext<CanvasEdit | null>(null)

const LABEL: Record<EditorLocale, string> = { en: 'Edit this text', 'zh-CN': '修改这段文字' }

type TextTarget = Extract<CanvasTarget, { parts: readonly ChildNode[] }>
type Spot =
  | { kind: 'text'; element: Element; target: TextTarget }
  | { kind: 'picture'; element: Element; path: PropPath }
  | { kind: 'product'; element: Element }
  | { kind: 'icon'; element: Element; path: PropPath; locked: boolean }
  | { kind: 'link'; element: Element; path: PropPath; locked: boolean }
interface Typing {
  finish: (save: boolean) => void
}

/** Where in the text a click landed */
function caretAt(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
  if (typeof doc.caretPositionFromPoint === 'function') {
    const caret = doc.caretPositionFromPoint(x, y)
    return caret && { node: caret.offsetNode, offset: caret.offset }
  }
  const range = typeof doc.caretRangeFromPoint === 'function' ? doc.caretRangeFromPoint(x, y) : null
  return range && { node: range.startContainer, offset: range.startOffset }
}

/** The words of these nodes, a line break as the one it was typed as */
const wordsOf = (nodes: Iterable<Node>): string => [...nodes].map((node) => (node.nodeName === 'BR' ? '\n' : (node.textContent ?? ''))).join('')

/** How far into the words of this target a place on screen is; undefined when it is not in them */
function offsetIn({ parts, start, end }: TextTarget, caret: { node: Node; offset: number } | null): number | undefined {
  if (!caret) return undefined
  let { node, offset } = caret
  // on a line without words the cursor stands in the element itself, counted in its child nodes
  if (node === parts[0]?.parentNode) {
    const next = node.childNodes[offset]
    const at = next ?? node.lastChild
    if (!at) return undefined
    offset = next ? 0 : (at.textContent?.length ?? 0)
    node = at
  }
  const k = parts.indexOf(node as ChildNode)
  if (k < 0 || (k === 0 && offset < start) || (k === parts.length - 1 && offset > end)) return undefined
  return Math.max(wordsOf(parts.slice(0, k)).length + offset - start, 0)
}

/** Lets the merchant type over one text where it stands. The markup is put back as it was before `done` gets the new words. */
function startTyping({
  target: { parts, start, end },
  root,
  limit,
  label,
  offset,
  done,
  locale,
}: {
  locale: 'zh-CN' | 'en'
  target: TextTarget
  root: Element
  limit: number
  label: string
  /** where the cursor goes, counted from the start of the text; the end when undefined */
  offset: number | undefined
  done: (words: string | null) => void
}): Typing {
  const doc = root.ownerDocument
  const first = parts[0] as ChildNode
  const last = parts.at(-1) as ChildNode
  const parent = first.parentElement as HTMLElement
  const whole = start === 0 && (last.nodeName === 'BR' || end === (last as Text).length)
  // a button or a fold-out heading acts on the space key itself, so there the words get an element of their own
  const pressable = parent.closest('button, summary')
  let host = parent
  let shown: Node[] = [...parts]
  if (parent === root || pressable || parent.childNodes.length > parts.length || !whole) {
    // the words are cut free of what stands before and behind them in the same node
    if (last.nodeType === 3 && end < (last as Text).length) (last as Text).splitText(end)
    if (first.nodeType === 3 && start > 0) shown[0] = (first as Text).splitText(start)
    if (parts.length === 1) shown = [shown[0] as Node]
    host = doc.createElement('span')
    ;(shown[0] as ChildNode).before(host)
    host.append(...shown)
  }
  /** words or a break behind these ones in the same line, without which a break at their end cannot be seen */
  const followed = (): boolean => {
    for (let at: Element = host; at !== root && /^(?:SPAN|STRONG|EM|A)$/.test(at.nodeName); at = at.parentElement as Element)
      for (let next = at.nextSibling; next; next = next.nextSibling) if (next.nodeName === 'BR' || next.textContent?.trim()) return true
    return false
  }
  /** what is put back when the typing is over */
  const before = shown.map((node) => node.cloneNode(true))
  const words = wordsOf(shown)

  const typed = (): string => {
    const text = wordsOf(host.childNodes)
    // behind a last line that was emptied a browser keeps one break more, to hold the cursor
    return text.endsWith('\n\n') && !words.endsWith('\n\n') ? text.slice(0, -1) : text
  }
  const selected = (): string => doc.getSelection()?.toString() ?? ''
  const notes = limit === Number.POSITIVE_INFINITY ? null : limitNotes(doc, host, limit, locale)
  /** the text as it was when a keyboard for Chinese began to write */
  let composedOn = ''
  /** what is said when words are not taken whole: a single key in a text that is over the limit already was not cut */
  const why = (text: string): 'cut' | 'full' => (typed().length > limit && [...text].length === 1 ? 'full' : 'cut')
  const insert = (text: string): void => {
    const removed = selected().length
    const kept = cutAt(text, roomFor(text.length, removed, typed().length - removed, limit))
    const word = kept.length < text.length ? why(text) : undefined
    // the browser's own undo keeps working with this one, and nothing has replaced it
    if (kept) doc.execCommand('insertText', false, kept)
    notes?.show(typed(), word)
  }
  const putCaret = (at: number): void => {
    let left = Math.max(at, 0)
    let spot: [Node, number] | undefined
    for (const node of host.childNodes) {
      const length = node.nodeName === 'BR' ? 1 : (node.textContent?.length ?? 0)
      if (node.nodeType === 3) {
        spot = [node, Math.min(left, length)]
        if (left <= length) break
      }
      left = Math.max(left - length, 0)
    }
    if (spot) doc.getSelection()?.collapse(...spot)
  }

  const listeners: { [K in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[K]) => void } = {
    keydown: (event) => {
      // Puck's shortcuts would delete or move the block
      event.stopPropagation()
      // the Enter that picks a word in a Chinese keyboard is not the end of typing (229: Safari)
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault()
        finish(event.key === 'Enter')
      } else if (event.key === ' ' && pressable) {
        event.preventDefault()
        insert(' ')
      }
    },
    beforeinput: (event) => {
      // a text that is too long already may be typed over, not made longer
      const length = typed().length
      const tooLong = !event.isComposing && event.data !== null && length - selected().length + event.data.length > Math.max(limit, length)
      if (tooLong || /^(?:format|insertParagraph|insertLineBreak)/.test(event.inputType)) event.preventDefault()
      if (tooLong && length > limit) notes?.show(typed(), 'full')
    },
    compositionstart: () => {
      composedOn = typed()
    },
    input: (event) => {
      if (!(event as InputEvent).isComposing) notes?.show(typed())
    },
    compositionend: () => {
      const kept = keepWithin(composedOn, typed(), limit)
      if (kept.cut) {
        host.replaceChildren(...kept.value.split('\n').flatMap((line, n) => [...(n ? [doc.createElement('br')] : []), doc.createTextNode(line)]))
        putCaret(kept.caret)
      }
      notes?.show(typed(), kept.cut ? 'cut' : undefined)
    },
    paste: (event) => {
      event.preventDefault()
      insert((event.clipboardData?.getData('text/plain') ?? '').replace(/\s+/g, ' '))
    },
    drop: (event) => event.preventDefault(),
    // selecting words with the mouse must not drag the block away. (Puck's registerOverlayPortal would do this too, but
    // then a click on the words also reaches the page behind them and closes the block's settings.)
    pointerdown: (event) => event.stopPropagation(),
    blur: () => finish(true),
  }
  const each = (act: 'addEventListener' | 'removeEventListener'): void => {
    for (const [name, listener] of Object.entries(listeners)) host[act](name, listener as EventListener)
  }

  let finished = false
  function finish(save: boolean): void {
    if (finished) return
    finished = true
    each('removeEventListener')
    notes?.remove()
    let next = typed().replaceAll('\u00a0', ' ')
    // typed over and left at the end of its line: a last line that was emptied leaves no unseen break to be stored
    if (next !== words && !followed()) next = next.replace(/\n+$/, '')
    if (host === parent) {
      for (const name of ['contenteditable', 'role', 'aria-label', 'data-ec-typing']) host.removeAttribute(name)
      host.replaceChildren(...before)
    } else {
      host.replaceWith(...before)
      parent.normalize()
    }
    done(save && next !== words ? (next.trim() === '' ? '' : next) : null)
  }

  host.setAttribute('contenteditable', 'plaintext-only')
  if (host.contentEditable !== 'plaintext-only') host.setAttribute('contenteditable', 'true')
  host.setAttribute('role', 'textbox')
  host.setAttribute('aria-label', label)
  host.setAttribute('data-ec-typing', '')
  each('addEventListener')
  notes?.show(typed())
  host.focus({ preventScroll: true })
  putCaret(offset ?? words.length)
  return { finish }
}

/** What the merchant unfolded or slid to on the canvas, which new markup would put back */
interface View {
  open: Set<number>
  slides: Map<number, number>
}

function showView(root: Element, { open, slides }: View): void {
  root.querySelectorAll('details').forEach((details, n) => {
    if (open.has(n)) details.open = true
  })
  root.querySelectorAll('[data-carousel]').forEach((carousel, n) => {
    const at = slides.get(n)
    if (at === undefined) return
    carousel.querySelectorAll('.carousel-slide').forEach((slide, i) => {
      slide.classList.toggle('is-active', i === at)
    })
  })
}

/** Fold-outs and slides move on the canvas as they do for a buyer, so what is inside them can be clicked too */
function changeView(root: Element, view: View, clicked: Element, unfoldOnly: boolean): boolean {
  const details = clicked.closest('summary')?.parentElement as HTMLDetailsElement | null | undefined
  if (details) {
    const n = [...root.querySelectorAll('details')].indexOf(details)
    details.open = unfoldOnly || !details.open
    view.open[details.open ? 'add' : 'delete'](n)
    return true
  }
  const step = clicked.closest('.carousel-next') ? 1 : clicked.closest('.carousel-prev') ? -1 : 0
  const carousel = clicked.closest('[data-carousel]')
  const slides = carousel ? [...carousel.querySelectorAll('.carousel-slide')] : []
  if (!carousel || step === 0 || slides.length === 0) return false
  const at = slides.findIndex((slide) => slide.classList.contains('is-active'))
  view.slides.set([...root.querySelectorAll('[data-carousel]')].indexOf(carousel), (at + step + slides.length) % slides.length)
  showView(root, view)
  return true
}

export function CanvasHtml({
  as: Tag = 'div',
  className,
  html,
  block,
  values,
  draw,
  shown,
  drawnValue,
  foreign,
}: {
  as?: 'div' | 'h2'
  className: string
  html: string
  block: CanvasBlock
  /** the block's words and pictures; asked for only once the pointer is over the block */
  values: () => readonly EditableValue[]
  draw: DrawWith
  /** the words a value shows on the page */
  shown: (value: EditableValue) => string
  /** what stands at a path in the properties that were drawn; without it the block's links and icons are not looked for */
  drawnValue?: (path: PropPath) => unknown
  /** whose link this is, when it is not one of the block's properties */
  foreign?: (link: Element) => ForeignLink | null
}): ReactNode {
  const edit = useContext(CanvasEditContext)
  const root = useRef<HTMLElement | null>(null)
  const typing = useRef<Typing | null>(null)
  const view = useRef<View>({ open: new Set(), slides: new Map() })
  const found = useRef<{ html: string; targets: CanvasTarget[] } | null>(null)
  const foundParts = useRef<{ html: string; targets: PartTarget[] } | null>(null)
  const hovered = useRef<Element | null>(null)
  const pressed = useRef<{ x: number; y: number } | null>(null)
  const [, drawAgain] = useReducer((n: number) => n + 1, 0)
  // new markup would throw away the words being typed, so it waits until they are done
  const onScreen = useRef(html)
  if (!typing.current) onScreen.current = html
  const current = onScreen.current
  // the same words keep the same nodes: pictures are not loaded again on every keystroke
  const inner = useMemo(() => ({ __html: current }), [current])

  const editing = edit !== null
  // biome-ignore lint/correctness/useExhaustiveDependencies: new markup is what puts the view back
  useLayoutEffect(() => {
    hovered.current = null
    // the elements are new, also when the markup reads as one seen before (undo)
    found.current = null
    foundParts.current = null
    if (editing && root.current) showView(root.current, view.current)
  }, [editing, current])
  useLayoutEffect(() => () => typing.current?.finish(true), [])

  const parts = (): PartTarget[] => {
    if (!root.current) return []
    if (foundParts.current?.html !== current) {
      const own = drawnValue ? blockParts(block.def, block.props) : []
      foundParts.current = { html: current, targets: partTargets(root.current, current, own, drawnValue ?? ((path) => valueAt(block.props, path)), draw) }
    }
    return foundParts.current.targets
  }
  /** the link or icon that one of these elements is, or stands in */
  const partAt = (kind: 'link' | 'icon', elements: readonly Element[]): Spot | null => {
    for (const element of elements)
      for (const { part, nodes } of parts()) {
        const node = part.kind === kind ? nodes.find((one) => one.contains(element)) : undefined
        if (node) return { kind, element: node, path: part.path, locked: part.locked }
      }
    return null
  }
  const finder = useRef<(path: string) => Element | undefined>(() => undefined)
  finder.current = (path) => parts().find(({ part }) => part.path.join('.') === path)?.nodes[0]
  const register = edit?.register
  useLayoutEffect(() => register?.(block.id, (path) => finder.current(path)), [register, block.id])
  const listen = edit?.keys
  useLayoutEffect(() => {
    const doc = root.current?.ownerDocument
    if (listen && doc) return listen(doc)
  }, [listen])
  const select = edit?.selectSection
  useLayoutEffect(() => {
    const doc = root.current?.ownerDocument
    if (!select || !doc) return
    const enter = (event: Event): void => {
      // Puck marks the section after this effect has run, so it is looked for when the key is pressed
      const section = root.current?.closest('[data-puck-component]')
      if ((event as KeyboardEvent).key !== 'Enter' || !section || event.target !== section) return
      event.preventDefault()
      event.stopPropagation()
      select(block.id)
    }
    // before Puck, which has no use of its own for the key here
    doc.addEventListener('keydown', enter, true)
    return () => doc.removeEventListener('keydown', enter, true)
  }, [select, block.id])

  const targets = (): CanvasTarget[] => {
    if (!root.current) return []
    if (found.current?.html !== current) found.current = { html: current, targets: canvasTargets(root.current, current, values(), shown, draw) }
    return found.current.targets
  }

  /** What is under the pointer: words first, then a product, then a picture, also one that lies behind other things */
  const spotAt = (event: { clientX: number; clientY: number; target: EventTarget }): Spot | null => {
    const home = root.current
    if (!home) return null
    const doc = home.ownerDocument
    const under =
      typeof doc.elementsFromPoint === 'function' ? doc.elementsFromPoint(event.clientX, event.clientY).filter((element) => home.contains(element)) : []
    const stack = under.length > 0 ? under : [event.target as Element]
    const top = stack[0] as Element
    const texts = targets().filter((target): target is TextTarget => target.value.kind !== 'picture' && (target as TextTarget).parts[0]?.parentNode === top)
    if (texts[0]) {
      const caret = caretAt(doc, event.clientX, event.clientY)
      const exact = caret && texts.find((target) => offsetIn(target, caret) !== undefined)
      // a place that is known and is in none of these words opens nothing, rather than the words beside it
      if (!exact && caret && (top.contains(caret.node) || texts.length > 1)) return null
      return { kind: 'text', element: top, target: exact ?? texts[0] }
    }
    const product = top.closest('[data-product-id]')
    if (product && home.contains(product)) return { kind: 'product', element: product }
    for (const element of stack) {
      const picture = targets().find((target) => target.value.kind === 'picture' && (target as { node: Element }).node === element)
      if (picture) return { kind: 'picture', element, path: picture.value.path }
    }
    return partAt('icon', stack) ?? partAt('link', [top])
  }

  const type = (target: TextTarget, event: ReactMouseEvent): void => {
    const home = root.current
    if (!edit || !home) return
    const caret = caretAt(home.ownerDocument, event.clientX, event.clientY)
    const { path } = target.value
    typing.current = startTyping({
      target,
      root: home,
      limit: textLimit(block.def, block.props, path) ?? Number.POSITIVE_INFINITY,
      label: LABEL[edit.locale],
      locale: edit.locale,
      offset: offsetIn(target, caret),
      done: (words) => {
        typing.current = null
        found.current = null
        if (words !== null) edit.changeText(block, path, words)
        drawAgain()
      },
    })
  }

  const point = (spot: Spot | null): void => {
    hovered.current?.removeAttribute('data-ec-edit')
    hovered.current = spot?.element ?? null
    if (!spot) root.current?.removeAttribute('data-ec-at')
    else {
      const kind = spot.kind === 'text' ? spot.target.value.kind : spot.kind
      spot.element.setAttribute('data-ec-edit', kind)
      root.current?.setAttribute('data-ec-at', kind)
    }
  }

  const onClick = (event: ReactMouseEvent): void => {
    const clicked = event.target as Element
    const inTyping = clicked.closest('[data-ec-typing]')
    // a link is never followed, also not one around or inside the words being typed
    if (!inTyping || clicked.closest('a[href], area[href]')) event.preventDefault()
    // the words being typed get their own clicks, to move the cursor
    if (inTyping) return
    const home = root.current
    if (!edit || !home) return
    // letting go at the end of a drag is not a click on what lies there
    const from = pressed.current
    pressed.current = null
    if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > 5) return
    typing.current?.finish(true)
    edit.offerLink?.(null)
    const spot = spotAt(event)
    // a link around words is offered beside them; around a picture or a product the click keeps its own meaning
    const link =
      spot?.kind === 'picture' || spot?.kind === 'product' || spot?.kind === 'icon' ? null : partAt('link', [spot?.element ?? (event.target as Element)])
    const anchor = (event.target as Element).closest('a')
    if (!link && anchor && spot?.kind !== 'product' && spot?.kind !== 'picture') {
      const from = foreign?.(anchor)
      if (from) edit.explainLink?.(from)
    }
    if (link?.kind === 'link' && !link.locked && spot?.kind !== 'link' && !(spot?.kind === 'text' && spot.target.value.kind === 'fact'))
      edit.offerLink?.({ blockId: block.id, path: link.path })
    const moved = changeView(home, view.current, event.target as Element, spot?.kind === 'text')
    if (!spot || (moved && spot.kind !== 'text')) return
    point(null)
    if (spot.kind === 'picture') edit.choosePicture(block, spot.path)
    else if (spot.kind === 'product') {
      const cards = [...home.querySelectorAll('[data-product-id]')]
      edit.chooseProduct(
        block,
        cards.map((card) => card.getAttribute('data-product-id') ?? ''),
        cards.indexOf(spot.element),
      )
    } else if (spot.kind === 'icon' || spot.kind === 'link') {
      if (spot.locked) edit.explainFact()
      else if (spot.kind === 'icon') edit.chooseIcon?.(block, spot.path)
      else edit.offerLink?.({ blockId: block.id, path: spot.path })
    } else if (spot.target.value.kind === 'fact') edit.explainFact()
    else type(spot.target, event)
  }

  return (
    <Tag
      ref={root as never}
      className={className}
      onClickCapture={onClick}
      // a middle click would open the link in a new tab
      onAuxClickCapture={(event: ReactMouseEvent) => event.preventDefault()}
      {...(editing
        ? {
            'data-ec-on': '',
            onPointerOverCapture: (event: PointerEvent) => !typing.current && point(spotAt(event)),
            onPointerLeave: () => point(null),
            onPointerDownCapture: ({ clientX, clientY }: PointerEvent) => {
              pressed.current = { x: clientX, y: clientY }
            },
          }
        : {})}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: renderBlock escapes every value, and the published page is this same markup
      dangerouslySetInnerHTML={inner}
    />
  )
}
