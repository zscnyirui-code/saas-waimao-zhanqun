// Finds which of a block's words and pictures a spot on the canvas shows. The canvas keeps the storefront's own markup, so
// nothing is added to it: the block is drawn once more, out of sight, with a mark around every value, and the marks are
// read back at the same places in the markup on screen. (The idea of Vercel's "stega" content links, with plain marks.)
import type { BlockPart, EditableValue, PropPath } from './inline-edit.ts'

const OPEN = '\uE000'
const READ = '\uE001'
const CLOSE = '\uE002'
const TEXT_MARK = /\uE000(\d+)\uE001([^\uE000\uE002]*)\uE002/g
/** One end of a marked value: words with a line break are drawn as several nodes, so their two ends may lie apart */
const MARK_END = /\uE000(\d+)\uE001|\uE002/g
const PICTURE_MARK = /ecpicture(\d+)x/g

/** Draws the block with these values in place of its own */
export type DrawWith = (replacements: readonly { value: EditableValue | BlockPart; as: unknown }[]) => string

/** `parts`: the text nodes and line breaks, side by side, that show the value: from `start` in the first to `end` in the last */
export type CanvasTarget =
  | { readonly value: EditableValue & { kind: 'text' | 'fact' }; readonly parts: readonly ChildNode[]; readonly start: number; readonly end: number }
  | { readonly value: EditableValue & { kind: 'picture' }; readonly node: Element }

const pictureInUrl = (assetId: string): string => encodeURIComponent(assetId.replaceAll('-', ''))

/** The markup with a mark around each value, and the values that can carry one without changing anything else */
function marked(html: string, values: readonly EditableValue[], shown: (value: EditableValue) => string, draw: DrawWith): string | null {
  const withoutMarks = (text: string): string =>
    text.replace(TEXT_MARK, '$2').replace(PICTURE_MARK, (_mark, index: string) => pictureInUrl(values[Number(index)]?.value ?? ''))
  const drawn = (indexes: readonly number[]): string | null => {
    try {
      const out = draw(
        indexes.map((index) => {
          const value = values[index] as EditableValue
          return { value, as: value.kind === 'picture' ? `ecpicture${index}x` : `${OPEN}${index}${READ}${shown(value)}${CLOSE}` }
        }),
      )
      return withoutMarks(out) === html ? out : null
    } catch {
      return null
    }
  }
  const all = values.map((_value, index) => index)
  // a value that also decides something, such as part of an address, is left out on its own
  return drawn(all) ?? drawn(all.filter((index) => drawn([index]) !== null))
}

/**
 * `root` holds `html` as its content. Anything on screen that is not where the marked copy says is skipped, so a wrong
 * match never edits the wrong words.
 */
export function canvasTargets(
  root: Element,
  html: string,
  values: readonly EditableValue[],
  shown: (value: EditableValue) => string,
  draw: DrawWith,
): CanvasTarget[] {
  const copy = values.length > 0 ? marked(html, values, shown, draw) : null
  if (copy === null) return []
  // a document of its own loads no pictures and runs nothing
  const twin = root.ownerDocument.implementation.createHTMLDocument('').createElement('div')
  twin.innerHTML = copy
  const out: CanvasTarget[] = []
  /** `there` is an element of the marked copy, `here` the one on screen that stands at its place */
  const pair = (there: Node, here: Node): void => {
    let at = 0
    let open: { value: EditableValue; parts: ChildNode[]; start: number } | null = null
    for (const child of there.childNodes) {
      if (child.nodeType !== 3) {
        const shownThere = here.childNodes[at++]
        if (!shownThere || shownThere.nodeName !== child.nodeName) {
          open = null
          continue
        }
        if (open && child.nodeName === 'BR') open.parts.push(shownThere)
        else {
          open = null
          element(child as Element, shownThere as Element)
        }
        continue
      }
      const text = child.nodeValue ?? ''
      const words = text.replace(MARK_END, '')
      // a mark alone, beside a line break, has no node on screen
      const node = words === '' ? undefined : here.childNodes[at++]
      if (words !== '' && (node?.nodeType !== 3 || node.nodeValue !== words)) {
        open = null
        continue
      }
      let removed = 0
      for (const mark of text.matchAll(MARK_END)) {
        const position = mark.index - removed
        removed += mark[0].length
        if (mark[1] !== undefined) {
          const value = values[Number(mark[1])]
          open = value ? { value, parts: [], start: position } : null
          continue
        }
        if (open && open.value.kind !== 'picture') {
          if (node) open.parts.push(node)
          const last = open.parts.at(-1)
          const end = node ? position : (last?.nodeValue?.length ?? 0)
          if (last) out.push({ value: open.value, parts: open.parts, start: open.start, end })
        }
        open = null
      }
      if (open && node) open.parts.push(node)
    }
  }
  const element = (there: Element, here: Element): void => {
    const index = there.nodeName === 'IMG' ? /ecpicture(\d+)x/.exec(there.getAttribute('src') ?? '')?.[1] : undefined
    const value = index === undefined ? undefined : values[Number(index)]
    if (value?.kind === 'picture') out.push({ value, node: here })
    pair(there, here)
  }
  pair(twin, root)
  return out
}

/** A link or an icon and the elements that show it: an `<a>`, a drawing, or the entry that carries the icon's name */
export interface PartTarget {
  readonly part: BlockPart
  readonly nodes: readonly Element[]
}

const MARK_LINK = { kind: 'url', href: 'https://ecpart.invalid/' }

/** Where two drawings differ, as places among the elements; false when they are not built alike */
function differences(plain: Element, other: Element, place: readonly number[], out: number[][]): boolean {
  if (plain.nodeName !== other.nodeName) return false
  const attributes = (element: Element) => [...element.attributes].map(({ name, value }) => `${name}=${value}`).join('\u0000')
  if (plain.nodeName.toLowerCase() === 'svg') {
    if (plain.outerHTML !== other.outerHTML) out.push([...place])
    return true
  }
  if (attributes(plain) !== attributes(other)) out.push([...place])
  if (plain.childNodes.length !== other.childNodes.length) return false
  let n = 0
  return [...plain.childNodes].every((child, i) => {
    const twin = other.childNodes[i] as ChildNode
    if (child.nodeType !== 1) return child.nodeType === twin.nodeType && child.nodeValue === twin.nodeValue
    return twin.nodeType === 1 && differences(child as Element, twin as Element, [...place, n++], out)
  })
}

/**
 * Draws the block once per link and icon with another one in its place: what differs from the markup on screen is where
 * that one is shown. A drawing that differs in anything else is left alone, so a wrong match never edits the wrong value.
 */
export function partTargets(root: Element, html: string, parts: readonly BlockPart[], stored: (path: PropPath) => unknown, draw: DrawWith): PartTarget[] {
  if (parts.length === 0) return []
  const parse = (markup: string) => {
    const box = root.ownerDocument.implementation.createHTMLDocument('').createElement('div')
    box.innerHTML = markup
    return box
  }
  const plain = parse(html)
  return parts.flatMap((part) => {
    const now = stored(part.path)
    // nothing is drawn for what is not there, or for "no icon"
    if (now === undefined || now === 'none') return []
    const places: number[][] = []
    try {
      const other = parse(draw([{ value: part, as: part.kind === 'link' ? MARK_LINK : now === 'ship' ? 'truck' : 'ship' }]))
      if (!differences(plain, other, [], places)) return []
    } catch {
      return []
    }
    const nodes = places.flatMap((place) => {
      const node = place.reduce<Element | undefined>((at, n) => at?.children[n], root)
      return node && node !== root && (part.kind === 'icon' || node.nodeName === 'A') ? [node] : []
    })
    return nodes.length > 0 ? [{ part, nodes }] : []
  })
}
