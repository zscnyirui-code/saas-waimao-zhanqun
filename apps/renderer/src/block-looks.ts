// Blocks whose looks are a setting of the block (`look`), beside those with named variants. The first look is the drawing
// the block always had, so nothing marks it: a page stored before there were looks stays as it is, to the letter.
// Browser code: no node modules here.
import { ALL_BLOCKS } from './extended-blocks.ts'

type LookField = { unwrap?: () => { options?: readonly string[] } }

/** The values of each block's `look`, today's drawing first */
export const LOOKS_BY_TYPE: ReadonlyMap<string, readonly string[]> = new Map(
  ALL_BLOCKS.flatMap((def) => {
    const field = (def.props as { shape?: { look?: LookField } }).shape?.look?.unwrap?.()
    return field?.options ? [[def.type, field.options] as const] : []
  }),
)

/** The class of a chosen look, or '' for the first one, for none, and for a word that is no look of this block */
export function lookClass(type: string, look: unknown): string {
  const at = LOOKS_BY_TYPE.get(type)?.indexOf(look as string) ?? -1
  return at > 0 ? `${type.toLowerCase()}-look-${look as string}` : ''
}

/** Puts the class of the chosen look on the root tag of a block's HTML */
export function applyLook(html: string, type: string, look: unknown): string {
  const name = lookClass(type, look)
  return name ? html.replace(/^(<[^>]*? class="[^"]*)"/, (_, tag: string) => `${tag} ${name}"`) : html
}
