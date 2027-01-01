// Counting and cutting texts that have a limit. Length is what the schemas count: `string.length`.
import en from '@/app/editor/window-messages/en.json'
import zhCN from '@/app/editor/window-messages/zh-CN.json'

type Locale = 'zh-CN' | 'en'

/** From this length on the counter shows */
export const counterFrom = (limit: number): number => Math.max(Math.ceil(limit * 0.8), limit - 10)

/** The first `room` characters, never half of a surrogate pair */
export function cutAt(text: string, room: number): string {
  if (text.length <= room) return text
  let end = Math.max(room, 0)
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return text.slice(0, end)
}

/**
 * How much of what is put in is taken, when `removed` characters make way for it and `outside` stay. Where the rest alone
 * fills the field, as much may be put in as is taken out; words that alone do not fit the field are cut to it.
 */
export const roomFor = (inserted: number, removed: number, outside: number, limit: number): number =>
  inserted > limit && outside < limit ? limit - outside : Math.max(removed, limit - outside)

export interface Kept {
  value: string
  /** where the cursor goes when something was cut */
  caret: number
  /** what was put in */
  inserted: string
  cut: boolean
}

/**
 * What a field keeps of a change. Only what was put in is cut, never what stood there before, so a text that is too long
 * already stays whole and can be made shorter. `start` and `caret` are where the change began and ends, when the field knows.
 */
export function keepWithin(before: string, next: string, limit: number, start?: number, caret?: number): Kept {
  let tail = caret === undefined ? -1 : next.length - caret
  if (tail < 0 || !before.endsWith(next.slice(next.length - tail))) {
    tail = 0
    while (tail < before.length && tail < next.length && before.at(-1 - tail) === next.at(-1 - tail)) tail++
  }
  // only taken away: nothing to cut, whatever was selected before
  const end = next.length - tail
  if (next.length < before.length && before.startsWith(next.slice(0, end))) return { value: next, caret: end, inserted: '', cut: false }
  const most = Math.min(start ?? next.length, before.length - tail, next.length - tail)
  let from = 0
  while (from < most && before[from] === next[from]) from++
  const inserted = next.slice(from, next.length - tail)
  const removed = before.length - from - tail
  const outside = from + tail
  const room = roomFor(inserted.length, removed, outside, limit)
  if (next.length <= limit || inserted.length <= room) return { value: next, caret: next.length - tail, inserted, cut: false }
  const kept = cutAt(inserted, room)
  return { value: before.slice(0, from) + kept + before.slice(before.length - tail), caret: from + kept.length, inserted, cut: true }
}

const words = (locale: Locale) => (locale === 'en' ? en : zhCN)

/** "70/80" near the limit, and by how much beyond it; empty before */
export function countNote(length: number, limit: number, locale: Locale): string {
  if (length < counterFrom(limit)) return ''
  const over = length - limit
  if (over <= 0) return `${length}/${limit}`
  const t = words(locale)
  return `${length}/${limit} · ${(over === 1 ? t.textOverOne : t.textOver).replace('{count}', String(over))}`
}

export const cutNote = (limit: number, locale: Locale): string => words(locale).textCut.replace('{limit}', String(limit))

/** Why a letter is not taken by a text that is over its limit */
export const fullNote = (locale: Locale): string => words(locale).textFull

/** Why a formatted text with more paragraphs than the page takes is not taken over */
export const partsRefusal = (locale: Locale): string => words(locale).rtTooLong
