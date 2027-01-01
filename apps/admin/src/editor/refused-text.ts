// A formatted text the schema refuses is not written into the page. It is kept here, per section and field, for as long as
// the editor is open: it is shown again in its box, it stops Publish, and leaving the editor asks first.
import type { Data } from '@puckeditor/core'
import type { JSONContent } from '@tiptap/react'
import { createContext } from 'react'
import { valueAt } from './inline-edit.ts'
import type { RichTextProblem } from './rich-text-tiptap.ts'
import { type AnyBlock, walkAll } from './tree.ts'

export interface RefusedText {
  blockId: string
  /** the property of the section; for a text inside an entry of a list, any name of its own */
  field: string
  /** the stored text it was typed over, or the whole entry: once that is something else, or gone, this draft no longer counts */
  base: string
  /** set for a text inside an entry of a list: which list, which text of the entry, and where the entry was last */
  entry?: { list: string; key: string; at: number }
  content: JSONContent
  problem: RichTextProblem
}

export interface RefusedTexts {
  get: (blockId: string, field: string) => RefusedText | undefined
  put: (text: RefusedText) => void
  drop: (blockId: string, field: string) => void
  /** what waits for the text `key` of the entry that is now at `at` */
  atEntry: (blockId: string, list: string, items: readonly unknown[], at: number, key: string) => RefusedText | undefined
  /** to be told of every change the editor of a list makes to it, before it is written */
  follow: (blockId: string, list: string, before: readonly unknown[], after: readonly unknown[]) => void
}

/** Where an editor keeps them, for the fields inside it */
export const RefusedContext = createContext<RefusedTexts | null>(null)

/** Where the entry is now: entries are known by what they hold, so a move, an undo or a change from outside is followed. */
function entryPlace(items: unknown, held: RefusedText): number {
  if (!Array.isArray(items)) return -1
  const places = items.flatMap((item, at) => (JSON.stringify(item) === held.base ? [at] : []))
  const last = held.entry?.at ?? 0
  // of entries that are alike in everything, the one where it was
  return places.sort((a, b) => Math.abs(a - last) - Math.abs(b - last))[0] ?? -1
}

export function refusedAtEntry(
  refused: ReadonlyMap<string, RefusedText>,
  blockId: string,
  list: string,
  items: readonly unknown[],
  at: number,
  key: string,
): RefusedText | undefined {
  return [...refused.values()].find((one) => one.blockId === blockId && one.entry?.list === list && one.entry.key === key && entryPlace(items, one) === at)
}

/**
 * What waits in the entries of a list after its editor changed it: it moves with its entry (the same object in `after`) and
 * goes with one that was taken out. An entry rewritten in place is left to `rewrittenEntries`: the editor of a list hears of
 * the page late, so only the page itself says what an entry holds now.
 */
export function followEntries(
  refused: ReadonlyMap<string, RefusedText>,
  blockId: string,
  list: string,
  before: readonly unknown[],
  after: readonly unknown[],
): ReadonlyMap<string, RefusedText> {
  const next = new Map(refused)
  for (const [id, one] of refused) {
    if (one.blockId !== blockId || one.entry?.list !== list) continue
    const was = entryPlace(before, one)
    if (was < 0) continue
    const now = after.indexOf(before[was])
    if (now >= 0) next.set(id, { ...one, entry: { ...one.entry, at: now } })
    else if (after.length !== before.length) next.delete(id)
  }
  return next
}

export const refusedKey = (blockId: string, field: string): string => `${blockId}\n${field}`

/** Each refused text beside what its section holds in this page; a section may sit in another one, at any depth */
function inPage(refused: ReadonlyMap<string, RefusedText>, data: Data): { block: AnyBlock | undefined; stored: string | undefined; text: RefusedText }[] {
  if (refused.size === 0) return []
  const blocks: AnyBlock[] = []
  walkAll([...data.content, ...Object.values(data.zones ?? {}).flat()], (block) => blocks.push(block))
  return [...refused.values()].map((text) => {
    const block = blocks.find((each) => each.props.id === text.blockId)
    if (!text.entry) return { block, stored: block && JSON.stringify(block.props[text.field]), text }
    return { block, stored: entryPlace(block?.props[text.entry.list], text) < 0 ? undefined : text.base, text }
  })
}

/**
 * What waits for an entry that this change of the page rewrote where it stands: a title typed, undone or redone. The others
 * in the list are as they were, and so is the text that waits. It comes back with what the entry holds now.
 */
export function rewrittenEntries(refused: ReadonlyMap<string, RefusedText>, before: Data, after: Data): RefusedText[] {
  const later = inPage(refused, after)
  return inPage(refused, before).flatMap(({ block, text }, n) => {
    const { entry } = text
    const [old, now] = [entry && block?.props[entry.list], entry && later[n]?.block?.props[entry.list]]
    if (!entry || !Array.isArray(old) || !Array.isArray(now) || old.length !== now.length) return []
    const changed = old.flatMap((item, at) => (JSON.stringify(item) === JSON.stringify(now[at]) ? [] : [at]))
    const [at] = changed
    if (changed.length !== 1 || at === undefined || at !== entryPlace(old, text)) return []
    const under = (item: unknown) => JSON.stringify(valueAt(item, entry.key.split('.')))
    return under(old[at]) === under(now[at]) ? [{ ...text, base: JSON.stringify(now[at]), entry: { ...entry, at } }] : []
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
