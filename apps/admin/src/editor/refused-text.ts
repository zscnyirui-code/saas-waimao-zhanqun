// A formatted text or a number the schema refuses is not written into the page. It is kept here, per section and field, for as long as
// the editor is open: it is shown again in its box, it stops Publish, and leaving the editor asks first.
import type { Data } from '@puckeditor/core'
import type { JSONContent } from '@tiptap/react'
import { createContext } from 'react'
import type { RichTextProblem } from './rich-text-tiptap.ts'
import { type AnyBlock, walkAll } from './tree.ts'

export interface RefusedText {
  blockId: string
  field: string
  /** the stored text it was typed over: once that is something else, or gone, this draft no longer counts */
  base: string
  content?: JSONContent
  problem?: RichTextProblem
  /** a number of an entry, as typed; `field` is then `list.index.key` and `base` the entry it was typed in */
  number?: string
}

export interface RefusedTexts {
  get: (blockId: string, field: string) => RefusedText | undefined
  put: (text: RefusedText) => void
  drop: (blockId: string, field: string) => void
}

/** For the number boxes, in either editor */
export const RefusedContext = createContext<RefusedTexts | null>(null)

export const refusedKey = (blockId: string, field: string): string => `${blockId}\n${field}`

/** Each refused text beside what its section holds in this page; a section may sit in another one, at any depth */
function inPage(refused: ReadonlyMap<string, RefusedText>, data: Data): { block: AnyBlock | undefined; stored: string | undefined; text: RefusedText }[] {
  if (refused.size === 0) return []
  const blocks: AnyBlock[] = []
  walkAll([...data.content, ...Object.values(data.zones ?? {}).flat()], (block) => blocks.push(block))
  return [...refused.values()].map((text) => {
    const block = blocks.find((each) => each.props.id === text.blockId)
    const [name = '', index] = text.field.split('.')
    const value = index === undefined ? block?.props[name] : (block?.props[name] as unknown[] | undefined)?.[Number(index)]
    return { block, stored: block && JSON.stringify(value), text }
  })
}

/** The refused texts whose section is still on the page with the text they were typed over, each with its section's type */
export function pendingRefusals(refused: ReadonlyMap<string, RefusedText>, data: Data): { type: string; text: RefusedText }[] {
  return inPage(refused, data).flatMap(({ block, stored, text }) => (block && stored === text.base ? [{ type: block.type, text }] : []))
}

/** The refused texts whose stored text was changed between these two states of the page, by undo or by typing on the canvas */
export function overtakenRefusals(refused: ReadonlyMap<string, RefusedText>, before: Data, after: Data): { type: string; text: RefusedText }[] {
  const earlier = inPage(refused, before)
  return inPage(refused, after).flatMap(({ block, stored, text }, at) =>
    block && stored !== text.base && stored !== earlier[at]?.stored ? [{ type: block.type, text }] : [],
  )
}
