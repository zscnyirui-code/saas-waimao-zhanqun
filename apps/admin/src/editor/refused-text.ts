// A formatted text the schema refuses is not written into the page. It is kept here, per section and field, for as long as
// the editor is open: it is shown again in its box, it stops Publish, and leaving the editor asks first.
import type { Data } from '@puckeditor/core'
import type { JSONContent } from '@tiptap/react'
import type { RichTextProblem } from './rich-text-tiptap.ts'

export interface RefusedText {
  blockId: string
  field: string
  /** the stored text it was typed over: once that is something else, or gone, this draft no longer counts */
  base: string
  content: JSONContent
  problem: RichTextProblem
}

export interface RefusedTexts {
  get: (blockId: string, field: string) => RefusedText | undefined
  put: (text: RefusedText) => void
  drop: (blockId: string, field: string) => void
}

export const refusedKey = (blockId: string, field: string): string => `${blockId}\n${field}`

/** The refused texts whose section is still on the page with the text they were typed over, each with its section's type */
export function pendingRefusals(refused: ReadonlyMap<string, RefusedText>, data: Data): { type: string; text: RefusedText }[] {
  if (refused.size === 0) return []
  const blocks = [...data.content, ...Object.values(data.zones ?? {}).flat()]
  return [...refused.values()].flatMap((text) => {
    const block = blocks.find((each) => each.props.id === text.blockId)
    const stored = (block?.props as Record<string, unknown> | undefined)?.[text.field]
    return block && JSON.stringify(stored) === text.base ? [{ type: block.type, text }] : []
  })
}
