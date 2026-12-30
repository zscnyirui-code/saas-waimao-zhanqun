// Finds which of a block's words and pictures a spot on the canvas shows. The canvas keeps the storefront's own markup, so
// nothing is added to it: the block is drawn once more, out of sight, with a mark around every value, and the marks are
// read back at the same places in the markup on screen. (The idea of Vercel's "stega" content links, with plain marks.)
import type { EditableValue } from './inline-edit.ts'

const OPEN = '\uE000'
const READ = '\uE001'
const CLOSE = '\uE002'
const TEXT_MARK = /\uE000(\d+)\uE001([^\uE000\uE002]*)\uE002/g
const PICTURE_MARK = /ecpicture(\d+)x/g

/** Draws the block with these values in place of its own */
export type DrawWith = (replacements: readonly { value: EditableValue; as: string }[]) => string

export type CanvasTarget =
  | { readonly value: EditableValue & { kind: 'text' | 'fact' }; readonly node: Text; readonly start: number; readonly end: number }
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
  const pair = (there: Node, here: Node | undefined): void => {
    if (!here || here.nodeType !== there.nodeType) return
    if (there.nodeType === 3) {
      const text = there.nodeValue ?? ''
      if (!text.includes(OPEN) || text.replace(TEXT_MARK, '$2') !== here.nodeValue) return
      let taken = 0
      for (const mark of text.matchAll(TEXT_MARK)) {
        const words = mark[2] ?? ''
        const start = mark.index - taken
        taken += mark[0].length - words.length
        const value = values[Number(mark[1])]
        if (value && value.kind !== 'picture') out.push({ value, node: here as Text, start, end: start + words.length })
      }
      return
    }
    const index = there.nodeName === 'IMG' ? /ecpicture(\d+)x/.exec((there as Element).getAttribute('src') ?? '')?.[1] : undefined
    const value = index === undefined ? undefined : values[Number(index)]
    if (value?.kind === 'picture') out.push({ value, node: here as Element })
    there.childNodes.forEach((child, n) => {
      pair(child, here.childNodes[n])
    })
  }
  twin.childNodes.forEach((child, n) => {
    pair(child, root.childNodes[n])
  })
  return out
}
