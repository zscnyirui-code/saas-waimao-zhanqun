// For the tests of texts that are longer than their field allows: limits read from the schemas, and a strict stand-in for the
// browser. happy-dom puts no letters in, so this does what a browser does: `beforeinput` (can be refused), then the `maxlength`
// of the field (plain code units, so it may halve an emoji: the editor has to mend that), then `input`.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { BlockDefinition } from '@platform/sitespec'
import { act } from 'react'
import { expect } from 'vitest'
import { z } from 'zod'
import { type Block, content, settle } from './c3-pr2299-window.ts'

export type Lang = 'en' | 'zh-CN'
export type Props = Record<string, unknown>
export type Field = HTMLInputElement | HTMLTextAreaElement

// ---------------------------------------------------------------- what the schemas say

export interface Json {
  type?: string
  const?: unknown
  enum?: unknown[]
  format?: string
  pattern?: string
  maxLength?: number
  minimum?: number
  minItems?: number
  required?: string[]
  properties?: Record<string, Json>
  items?: Json
  anyOf?: Json[]
  oneOf?: Json[]
}
export const jsonOf = (schema: z.ZodType) => z.toJSONSchema(schema, { unrepresentable: 'any', io: 'input' }) as Json
export const defOf = (type: string): BlockDefinition => {
  const found = FULL_BLOCK_REGISTRY.get(type)
  if (!found) throw new Error(type)
  return found
}
const branches = (schema: Json): Json[] => (schema.oneOf ?? schema.anyOf)?.flatMap(branches) ?? [schema]
const isFact = (schema: Json) => schema.properties?.$fact !== undefined
const isLink = (schema: Json) => branches(schema).some((one) => one.properties?.href) && branches(schema).some((one) => one.properties?.pageId)
const isArticle = (schema: Json) => schema.properties?.blocks?.type === 'array'

/** The one limit at a path, or undefined. Every branch that has the path is asked. */
export function limitAt(schema: Json, path: readonly string[]): number | undefined {
  const [key, ...rest] = path
  const found = branches(schema).flatMap((one) => {
    if (key === undefined) return one.type === 'string' && one.maxLength !== undefined ? [one.maxLength] : []
    const inner = one.properties?.[key] ?? (/^(\d+|\*)$/.test(key) ? one.items : undefined)
    const limit = inner && limitAt(inner, rest)
    return limit === undefined ? [] : [limit]
  })
  if (new Set(found).size > 1) throw new Error(`${path.join('.')} has several limits`)
  return found[0]
}

const OWN = (def: BlockDefinition) => ['id', '_v', 'hidden', ...(def.slots ?? [])]
/** Every free text of a block, `*` for an entry of a list; formatted text is left to its own test */
export function textsOf(def: BlockDefinition): string[] {
  const out = new Set<string>()
  const walk = (schema: Json, path: string[]): void => {
    for (const one of branches(schema)) {
      if (isArticle(one) || isFact(one)) continue
      if (one.type === 'string' && !one.enum && one.const === undefined && one.format !== 'uuid') out.add(path.join('.'))
      for (const [key, inner] of Object.entries(one.properties ?? {})) if (path.length > 0 || !OWN(def).includes(key)) walk(inner, [...path, key])
      if (one.items) walk(one.items, [...path, '*'])
    }
  }
  walk(jsonOf(def.props), [])
  return [...out]
}

/** What a section shows of the shop's own goods; with none of it, and `examples` on, it draws samples */
const NO_PRODUCTS: Props = { source: { kind: 'all' }, productIds: [], items: [] }
const withSamples = (props: Props): Props => ({
  ...props,
  ...Object.fromEntries(Object.entries(NO_PRODUCTS).filter(([key]) => key in props)),
  examples: true,
})
/** Whether the settings offer this one on a block with these values: the pictures of the samples only while samples are drawn */
export const offers = (props: Props, key: string): boolean =>
  key !== 'examplePictures' || (props.examples === true && JSON.stringify(withSamples(props)) === JSON.stringify(props))

/** The start of every address that is typed: some editors store a link only once it is one */
export const ADDRESS = 'https://a.example/'
const LIKE = ['words', '1:1', 'dQw4w9WgXcQ', '123456789', '2026-12-31']
/** The block with everything in it that the schema knows, once per branch of its unions; facts only where they must be. No two texts are
 * the same. The pictures of the samples stand in one more example, last, that draws samples; all others have products of their own. */
export function examplesOf(def: BlockDefinition): Props[] {
  let ways = 1
  let count = 0
  const fill = (schema: Json, way: number): unknown => {
    const all = branches(schema).filter((one) => one.type !== 'null' && !(isFact(one) && branches(schema).length > 1))
    if (!isLink(schema)) ways = Math.max(ways, all.length)
    const one = (isLink(schema) ? all.find((branch) => branch.properties?.href) : all[way % all.length]) as Json
    if (one.const !== undefined) return one.const
    if (one.enum) return one.enum[0]
    if (isArticle(one)) return { blocks: [{ type: 'p', children: [{ text: 'Words' }] }] }
    if (one.type === 'string') {
      if (one.format === 'uuid') return '55555555-5555-4555-8555-555555555555'
      if (!one.pattern) return `${one.maxLength === 2000 ? ADDRESS : ''}qz${++count}`
      return LIKE.find((words) => new RegExp(one.pattern as string).test(words))
    }
    if (one.type === 'number' || one.type === 'integer') return one.minimum ?? 1
    if (one.type === 'boolean') return false
    if (one.type === 'array') return Array.from({ length: Math.max(1, one.minItems ?? 0) }, () => fill(one.items ?? {}, way))
    const taken = Object.entries(one.properties ?? {}).filter(([key, inner]) => !isFact(inner) || one.required?.includes(key))
    return Object.fromEntries(taken.map(([key, inner]) => [key, isFact(inner) ? { $fact: '11111111-1111-4111-8111-111111111111' } : fill(inner, way)]))
  }
  const whole = jsonOf(def.props)
  const made = (way: number) =>
    Object.fromEntries(Object.entries(whole.properties ?? {}).flatMap(([key, inner]) => (OWN(def).includes(key) ? [] : [[key, fill(inner, way)]])))
  const out = [made(0)]
  for (let way = 1; way < ways; way++) out.push(made(way))
  if (whole.properties?.examplePictures) {
    for (const props of out) delete props.examplePictures
    out.push(withSamples(made(0)))
  }
  return out.map((props) => ({ ...props, ...Object.fromEntries((def.slots ?? []).map((slot) => [slot, []])) }))
}

/** Where in a value these exact words stand */
export function pathOf(value: unknown, words: string): string[] | null {
  if (value === words) return []
  if (value === null || typeof value !== 'object') return null
  for (const [key, inner] of Object.entries(value)) {
    const rest = pathOf(inner, words)
    if (rest) return [key, ...rest]
  }
  return null
}
export const valueAt = (value: unknown, path: readonly string[]) => path.reduce<unknown>((inner, key) => (inner as Props | undefined)?.[key], value)
export const propsOf = (id: string, blocks: readonly Block[] = content()): Props => {
  const find = (list: readonly unknown[]): Props | undefined => {
    for (const block of list as Block[]) {
      if (block?.props?.id === id) return block.props
      for (const inner of Object.values(block?.props ?? {})) {
        const found = Array.isArray(inner) ? find(inner) : undefined
        if (found) return found
      }
    }
    return undefined
  }
  return find(blocks) ?? {}
}

// ---------------------------------------------------------------- the settings beside the page

export const panel = () => {
  const found = document.querySelector<HTMLElement>('form[class*="PuckFields"]')
  if (!found) throw new Error('no settings are open')
  return found
}
export const fieldsIn = (within: ParentNode) =>
  [...within.querySelectorAll<Field>('input, textarea')].filter((field) => field.nodeName === 'TEXTAREA' || ['text', 'url'].includes(field.type))
export const fieldWith = (words: string, within: ParentNode = panel()): Field => {
  const found = fieldsIn(within).filter((field) => field.value === words)
  if (found.length !== 1) throw new Error(`${found.length} fields hold "${words.slice(0, 30)}…" (${words.length} characters), not one`)
  return found[0] as Field
}
/** Opens every folded entry of Puck's own lists, also those inside an entry */
export async function unfold(): Promise<void> {
  const opened = new Set<Element>()
  for (let again = true; again; ) {
    const row = [...panel().querySelectorAll('[data-dnd-container] > div')].find((one) => !opened.has(one) && fieldsIn(one).length === 0)
    again = row !== undefined
    if (!row) break
    opened.add(row)
    await act(async () => (row.firstElementChild as HTMLElement).click())
  }
}

// ---------------------------------------------------------------- the keyboard, as a browser has it

const send = (field: Element, type: string, state: Record<string, unknown> = {}): boolean => {
  const event = new Event(type, { bubbles: true, cancelable: type === 'beforeinput' || type === 'paste' })
  for (const [key, value] of Object.entries(state)) Object.defineProperty(event, key, { value })
  return field.dispatchEvent(event)
}
const setValue = (field: Field, value: string, caret: number) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value)
  field.setSelectionRange(caret, caret)
}
const put = (field: Field, words: string, inputType: string): void => {
  if (!send(field, 'beforeinput', { data: inputType === 'insertFromPaste' ? null : words, inputType, isComposing: false })) return
  const [start, end] = [field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length]
  const most = field.getAttribute('maxlength')
  const fits = most === null ? words : words.slice(0, Math.max(0, Number(most) - field.value.length + end - start))
  if (fits === '' && words !== '') return
  setValue(field, field.value.slice(0, start) + fits + field.value.slice(end), start + fits.length)
  send(field, 'input', { data: words, inputType, isComposing: false })
}
/** Puts the cursor there, or selects everything */
export const cursor = (field: Field, at: number | 'end' | 'all') =>
  act(async () => {
    field.focus()
    field.setSelectionRange(at === 'all' ? 0 : at === 'end' ? field.value.length : at, at === 'all' || at === 'end' ? field.value.length : at)
  })
/** Letters that arrive together, in place of what is selected */
export const insert = (field: Field, words: string) => act(async () => put(field, words, 'insertText'))
export async function type(field: Field, words: string) {
  for (const letter of words) await insert(field, letter)
}
export const backspace = (field: Field) =>
  act(async () => {
    const at = field.selectionStart ?? field.value.length
    setValue(field, field.value.slice(0, at - 1) + field.value.slice(at), at - 1)
    send(field, 'input', { data: null, inputType: 'deleteContentBackward', isComposing: false })
  })
export const clipboard = (words: string) => ({
  getData: (kind: string) => (/plain|text$/i.test(kind) ? words : ''),
  types: ['text/plain'],
  files: [],
  items: [],
})
export async function paste(field: Field, words: string) {
  // the way a handler puts words in and keeps the browser's own undo
  Object.assign(document, { execCommand: (_name: string, _ui: boolean, text: string) => put(document.activeElement as Field, text, 'insertText') ?? true })
  await act(async () => {
    if (send(field, 'paste', { clipboardData: clipboard(words) })) put(field, words, 'insertFromPaste')
  })
  await settle()
}
/** Keys faster than the page answers: nothing is waited for between them */
export const burst = (field: Field, words: string) =>
  act(async () => {
    for (const letter of words) put(field, letter, 'insertText')
  })
/** A browser shows a stored line break in its own way, which happy-dom does not: \r\n reads as \n, and one line has none. Returns the way back. */
export function browserLineBreaks(): () => void {
  const undo = [HTMLTextAreaElement, HTMLInputElement].map((kind) => {
    const own = Object.getOwnPropertyDescriptor(kind.prototype, 'value') as PropertyDescriptor
    const shown = (words: string) => (kind === HTMLInputElement ? words.replace(/[\r\n]/g, '') : words.replace(/\r\n?/g, '\n'))
    Object.defineProperty(kind.prototype, 'value', {
      ...own,
      get: own.get,
      set(words: unknown) {
        own.set?.call(this, shown(String(words ?? '')))
      },
    })
    return () => Object.defineProperty(kind.prototype, 'value', own)
  })
  return () => {
    for (const back of undo) back()
  }
}
/** Writes in a Chinese keyboard: each step replaces the one before, the last is what was picked. Returns what the field showed. */
export async function compose(field: Field, ...steps: string[]): Promise<string[]> {
  const [before, at] = [field.value, field.selectionStart ?? field.value.length]
  const seen: string[] = []
  await act(async () => send(field, 'compositionstart', { data: '' }))
  for (const step of steps) {
    await act(async () => {
      send(field, 'beforeinput', { data: step, inputType: 'insertCompositionText', isComposing: true })
      setValue(field, before.slice(0, at) + step + before.slice(at), at + step.length)
      send(field, 'input', { data: step, inputType: 'insertCompositionText', isComposing: true })
    })
    seen.push(field.value)
  }
  await act(async () => send(field, 'compositionend', { data: steps.at(-1) }))
  await settle()
  return seen
}

/** What the merchant can see of these elements: nothing that is only there for a screen reader */
export const seen = (selector: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLElement>(selector)].filter((one) => !one.closest('.sr-only, [hidden]')).map((one) => (one.textContent ?? '').trim())

/**
 * In a text that is over its limit a letter is not taken. A note says why, in a role="status" beside the field: it names the limit
 * or says that the text is too long, does not say that something was cut, and is not said again at each key.
 */
export async function notTaken(at: {
  key: () => Promise<unknown>
  words: () => string
  within: () => ParentNode[]
  limit: number
  lang?: Lang
}): Promise<void> {
  const before = at.words()
  const notes = () => at.within().flatMap((one) => [...one.querySelectorAll<HTMLElement>('[role="status"]')].filter((note) => note.textContent?.trim()))
  const why = at.lang === 'zh-CN' ? new RegExp(`太长|过长|超出|上限|已满|(?<!\\d)${at.limit}(?!\\d)`) : new RegExp(`too long|limit|full|\\b${at.limit}\\b`, 'i')
  expect(notes()).toHaveLength(0)
  await at.key()
  await settle()
  expect(at.words()).toBe(before)
  expect(notes(), 'one note by the field that says why the letter is not taken').toHaveLength(1)
  const [note] = notes()
  expect(note?.textContent).toMatch(why)
  expect(note?.textContent).not.toMatch(/\b(?:was|were) (?:cut|shortened)\b|截断/)
  const count = at.within().flatMap((one) => [...one.querySelectorAll('[data-text-count]')].map((text) => text.textContent))
  expect(count.join('')).toContain(`${before.length}/${at.limit}`)
  let changes = 0
  const watches = at.within().map((one) => {
    const watch = new MutationObserver((records) => {
      changes += records.filter(({ target }) =>
        (target instanceof Element ? target : target.parentElement)?.closest('[role="status"], [aria-live="polite"]'),
      ).length
    })
    watch.observe(one as Node, { subtree: true, childList: true, characterData: true })
    return watch
  })
  for (let n = 0; n < 3; n++) {
    await at.key()
    await settle()
  }
  for (const watch of watches) watch.disconnect()
  expect(at.words()).toBe(before)
  expect(notes()).toEqual([note])
  expect(changes).toBe(0)
}
