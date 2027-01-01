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
 * goes with one that was taken out. An entry rewritten in place is left to `overtakenRefusals`: the editor of a list hears of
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

/** The refused texts whose section is still on the page with the text they were typed over, each with its section's type */
export function pendingRefusals(refused: ReadonlyMap<string, RefusedText>, data: Data): { type: string; text: RefusedText }[] {
  return inPage(refused, data).flatMap(({ block, stored, text }) => (block && stored === text.base ? [{ type: block.type, text }] : []))
}

/**
 * What became of the entry a text waits in after a change its list did not report (an undo, say): the same text with the
 * new place or entry it belongs to, or null when it cannot stay. Entries can be alike in everything, so what the list held
 * before decides, never the content alone.
 */
function entryAfter(held: RefusedText, was: unknown, is: unknown): RefusedText | null | undefined {
  const entry = held.entry
  if (!entry || !Array.isArray(was)) return undefined
  const at = entryPlace(was, held)
  const items = Array.isArray(is) ? is : []
  const now = items.map((item) => JSON.stringify(item))
  if (at < 0 || now[entry.at] === held.base) return undefined
  const before = was.map((item) => JSON.stringify(item))
  if (now.length === before.length && now.every((item, place) => place === at || item === before[place])) {
    // rewritten where it is: it stays unless the very text it waits for was changed
    const value = (item: unknown): string | undefined => JSON.stringify(valueAt(item, entry.key.split('.')))
    return value(items[at]) === value(was[at]) ? { ...held, base: now[at] as string, entry: { ...entry, at } } : null
  }
  const copies = (all: string[]): number => all.filter((item) => item === held.base).length
  const moved = copies(now) >= copies(before) ? entryPlace(items, held) : -1
  return moved < 0 ? null : { ...held, entry: { ...entry, at: moved } }
}

/**
 * The refused texts a change of the page touched, by undo or by typing on the canvas: those whose stored text was changed,
 * and those of a list entry that has to be told where it belongs now (`now`).
 */
export function overtakenRefusals(
  refused: ReadonlyMap<string, RefusedText>,
  before: Data,
  after: Data,
): { type: string; text: RefusedText; now?: RefusedText }[] {
  const earlier = inPage(refused, before)
  return inPage(refused, after).flatMap(({ block, stored, text }, at) => {
    if (!block) return []
    if (!text.entry) return stored !== text.base && stored !== earlier[at]?.stored ? [{ type: block.type, text }] : []
    const now = entryAfter(text, earlier[at]?.block?.props[text.entry.list], block.props[text.entry.list])
    return now === undefined ? [] : [{ type: block.type, text, now: now ?? undefined }]
  })
}
