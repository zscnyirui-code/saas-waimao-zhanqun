// For the tests of the entries of a list (`w2-entries-*.test.ts`): blocks with content in every entry, read from the schemas, and
// a hand that uses every control of an entry and says what that did to the page. Nothing here knows how the panel is built.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { BlockDefinition } from '@platform/sitespec'
import { act } from 'react'
import { sampleProps } from '@/editor/section-catalog'
import { content, ROOT_ZONE, settle, store } from './c3-pr2299-window.ts'
import { ADDRESS, cursor, examplesOf, type Field, fieldsIn, insert, type Json, jsonOf, type Lang, offers, type Props, panel } from './w2-limits-kit.ts'

export type Path = (string | number)[]
type Box = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
type Data = Record<string, unknown>

export const FACT = '11111111-1111-4111-8111-111111111111'
export const FACT_WORDS = 'Confirmed 42'
export const UUID = '66666666-6666-4666-8666-666666666666'

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const isData = (value: unknown): value is Data => value !== null && typeof value === 'object'
export const branches = (schema: Json): Json[] => (schema.oneOf ?? schema.anyOf)?.flatMap(branches) ?? [schema]
export const at = (value: unknown, path: Path) => path.reduce<unknown>((inner, key) => (isData(inner) ? inner[key] : undefined), value)
export const put = <T>(value: T, path: Path, next: unknown): T => {
  const copy = structuredClone(value)
  const last = path.at(-1) as string
  const place = at(copy, path.slice(0, -1)) as Data
  if (next === undefined) delete place[last]
  else place[last] = next
  return copy
}
export const words = (path: Path) => path.map((key) => (typeof key === 'number' || /^\d+$/.test(key) ? '*' : key)).join('.')

// ---------------------------------------------------------------- the schemas

export interface EntryField {
  /** the list, `*` for an entry of another list */
  list: string
  key: string
  schema: Json
  required: boolean
}
/** Every field of every entry of every list of a block, at any depth; formatted text is one field, not a list */
export function entryFields(def: BlockDefinition): EntryField[] {
  const out: EntryField[] = []
  const walk = (schema: Json, path: string[]): void => {
    for (const one of branches(schema)) {
      if (one.properties?.blocks || one.properties?.$fact) continue
      for (const entry of one.items ? branches(one.items) : []) {
        if (!entry.properties?.$fact)
          for (const [key, inner] of Object.entries(entry.properties ?? {}))
            out.push({ list: path.join('.'), key, schema: inner, required: entry.required?.includes(key) === true })
        walk(entry, [...path, '*'])
      }
      for (const [key, inner] of Object.entries(one.properties ?? {})) if (path.length > 0 || !(def.slots ?? []).includes(key)) walk(inner, [...path, key])
    }
  }
  walk(jsonOf(def.props), [])
  return out
}
export const WITH_ENTRIES = FULL_BLOCK_REGISTRY.list().filter((def) => entryFields(def).length > 0)
export const isLink = (schema: Json) => branches(schema).some((one) => one.properties?.href) && branches(schema).some((one) => one.properties?.pageId)
export const isWordList = (schema: Json) =>
  branches(schema).some((one) => one.items && branches(one.items).some((item) => item.type === 'string' && !item.enum))
/** The fields of an entry that are themselves a list of texts, and those that are a link */
export const INNER_LISTS = WITH_ENTRIES.flatMap((def) =>
  entryFields(def)
    .filter((field) => isWordList(field.schema) && !field.list.startsWith('plan'))
    .map((field) => ({ def, ...field })),
)
export const INNER_LINKS = WITH_ENTRIES.flatMap((def) =>
  entryFields(def)
    .filter((field) => isLink(field.schema))
    .map((field) => ({ def, ...field })),
)

/** The same with a second, different entry in every list that may hold two */
function doubled(value: unknown, mark = ''): unknown {
  if (typeof value === 'string') return /(^|\/)qz\d+$/.test(value) ? value + mark : value
  if (typeof value === 'number') return mark ? value + 1 : value
  if (Array.isArray(value)) {
    const plain = value.every((item) => typeof item === 'string' && !item.startsWith('qz'))
    const list = value.map((item) => doubled(item, mark))
    return plain || list.length !== 1 ? list : [...list, doubled(value[0], `${mark}b`)]
  }
  if (!isData(value) || value.blocks || value.$fact) return value
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, doubled(inner, mark)]))
}
/** Blocks with something in every entry: built from the schema with two entries each, the sample, and the default content */
export function filled(def: BlockDefinition): Props[] {
  const built = examplesOf(def).map((props) => {
    const twice = doubled(props) as Props
    return def.props.safeParse(twice).success ? twice : props
  })
  const more = [sampleProps(def, 'en'), structuredClone(def.defaults) as Props]
  const own = (props: Props) => Object.fromEntries(Object.entries(props).filter(([key]) => key !== 'id' && !key.startsWith('_')))
  return [...built, ...more.map(own)].filter((props, n, all) => all.findIndex((one) => same(one, props)) === n)
}
/** The first example, and another one for the settings it does not offer: between them every one of these settings is there */
export function examplesFor(def: BlockDefinition, keys: readonly string[]): { props: Props; keys: string[] }[] {
  const out: { props: Props; keys: string[] }[] = []
  let left = [...keys]
  for (const props of filled(def)) {
    const here = left.filter((key) => offers(props, key) && (key !== 'examplePictures' || props[key] !== undefined))
    if (here.length > 0) out.push({ props, keys: here })
    left = left.filter((key) => !here.includes(key))
  }
  if (left.length > 0) throw new Error(`no example of ${def.type} offers ${left.join(', ')}`)
  return out
}
/** What a value looks like apart from the words made up for it: two with the same shape are drawn and edited by the same controls */
export const shapeOf = (value: unknown): string => JSON.stringify(value)?.replace(/qz\d+/g, 'qz') ?? ''
/** One good example of a block whose entries hold this field */
export function exampleWith(def: BlockDefinition, list: string, key: string): { props: Props; entry: Path } {
  for (const props of filled(def)) {
    const entry = list.split('.').map((part) => (part === '*' ? 0 : part))
    if (at(props, [...entry, 0, key]) !== undefined) return { props, entry: [...entry, 0] }
  }
  throw new Error(`no example of ${def.type}.${list}.*.${key}`)
}
/** What the schema says against a block, as places; empty when it can be saved */
export const refused = (def: BlockDefinition, props: Props): string[] => {
  const { id: _id, ...rest } = props
  const found = def.props.safeParse(Object.fromEntries(Object.entries(rest).filter(([key]) => !key.startsWith('_') && key !== 'hidden')))
  return [...new Set((found.error?.issues ?? []).map((issue) => `${words(issue.path as Path)}: ${issue.code}`))]
}

/** The places where two values differ: as deep as both have the same shape */
export function changes(before: unknown, after: unknown, path: Path = []): Path[] {
  if (same(before, after)) return []
  if (!isData(before) || !isData(after) || Array.isArray(before) !== Array.isArray(after)) return [path]
  if (Array.isArray(before) && before.length !== (after as unknown as unknown[]).length) return [path]
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  return [...keys].flatMap((key) => changes(before[key], after[key], [...path, key]))
}

// ---------------------------------------------------------------- the page in the editor

export const pageOf = (def: BlockDefinition, ...all: Props[]) => ({
  root: { props: { title: 'Home' } },
  content: all.map((props, n) => ({ type: def.type, props: { ...structuredClone(props), id: `s${n}` } })),
})
export const stored = (n = 0): Props => structuredClone(content()[n]?.props ?? {})
/** Leaves the field, as pressing a button does: Puck keeps showing what was typed while a field has the focus */
export const leave = () => act(async () => (document.activeElement as HTMLElement | null)?.blur())
/** Puts a block back as it was, as an undo does, and waits until its settings show it */
export async function restore(props: Props, n = 0) {
  await leave()
  if (same(stored(n), props)) return
  const type = content()[n]?.type
  await act(async () => store().dispatch({ type: 'replace', destinationIndex: n, destinationZone: ROOT_ZONE, data: { type, props: structuredClone(props) } }))
  await settle(5)
}
/** The part of the settings that belongs to one setting of the block */
export const setting = (key: string): HTMLElement => {
  const found = panel().querySelectorAll<HTMLElement>(`[data-field="${key}"]`)
  if (found.length === 0) throw new Error(`no settings for ${key}`)
  return found[0] as HTMLElement
}

// ---------------------------------------------------------------- the controls

const CONTROLS = 'input, textarea, select'
const ROWS = '[data-dnd-container] > div'
const inside = (within: Element, selector: string) => [...within.querySelectorAll<HTMLElement>(selector)]
const usable = (box: Element) => !(box as Box).disabled && (box as HTMLInputElement).type !== 'hidden' && !(box as HTMLInputElement).readOnly
/** The folded entries of Puck's own lists that stand directly in this part, not in another entry */
const rowsIn = (within: Element) =>
  inside(within, ROWS).filter((row) => (row.parentElement?.closest(ROWS) ?? null) === (within.matches(ROWS) ? within : within.closest(ROWS)))
const isOpen = (row: Element) => (row.children[1]?.childElementCount ?? 0) > 0
export const openRow = async (row: Element) => {
  if (!isOpen(row)) await act(async () => (row.firstElementChild as HTMLElement).click())
}
export const choose = (box: HTMLSelectElement | undefined, value: string) =>
  act(async () => {
    if (!box) throw new Error(`no select to choose ${value || 'nothing'} in`)
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(box, value)
    box.dispatchEvent(new Event('change', { bubbles: true }))
  })

/** Every control below, each opened first where its entry is folded. `use` gets a way to find the control again. */
async function eachControl(find: () => HTMLElement, use: (find: () => Box | undefined) => Promise<void>): Promise<void> {
  const own = (): Box[] => {
    const within = find()
    const row = within.matches(ROWS) ? within : within.closest(ROWS)
    return inside(within, CONTROLS).filter((box) => usable(box) && box.closest(ROWS) === row) as unknown as Box[]
  }
  const count = own().length
  for (let n = 0; n < count; n++) await use(() => own()[n])
  const rows = rowsIn(find()).length
  for (let n = 0; n < rows; n++) {
    const row = () => rowsIn(find())[n] as HTMLElement
    if (!row()) continue
    await openRow(row())
    await eachControl(row, use)
  }
}

/** A number box has no cursor to place */
export const typeNumber = (box: HTMLInputElement, next: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, next)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
/** Another value of the same kind, set the way a person sets it. Returns what should now be stored, if it is a text. */
async function change(box: Box): Promise<string | number | undefined> {
  if (box instanceof HTMLSelectElement) {
    const other = [...box.options].find((option) => option.value !== box.value && option.value !== '' && !option.disabled)
    if (other) await choose(box, other.value)
    return undefined
  }
  if (box.type === 'checkbox' || box.type === 'radio') {
    await act(async () => box.click())
    return undefined
  }
  const next =
    box.type === 'number'
      ? String(Number(box.value) === 2 ? 3 : 2)
      : /^[0-9a-f]{8}-/.test(box.value)
        ? UUID
        : box.value === 'dQw4w9WgXcQ'
          ? 'aaaaaaaaaaa'
          : box.type === 'url' || box.value.startsWith('https:')
            ? `${ADDRESS}zz7`
            : 'zz7'
  if (box.type === 'number') {
    await typeNumber(box as HTMLInputElement, next)
    return Number(next)
  }
  await cursor(box as Field, 'all')
  await insert(box as Field, next)
  return next
}

export interface Walk {
  faults: string[]
  /** the fields of entries, `items.*.link`, that a control wrote to */
  reached: Set<string>
}
/**
 * Uses every control of one setting, one at a time, each on the block as it was. A control may change one field of one entry;
 * the block must still pass its schema, and a text box must not write over anything but a text.
 */
export async function tryEveryControl(def: BlockDefinition, key: string, n = 0): Promise<Walk> {
  const before = stored(n)
  const all = entryFields(def)
  const lists = new Set(all.map((field) => field.list))
  /** an entry that is a picture is one field: another picture brings its own words */
  const pictures = new Set(all.filter((field) => field.key === 'assetId').map((field) => field.list))
  /** list, entry and field of a place, or null outside of the entries */
  const fieldOf = (path: Path): Path | null => {
    for (let end = path.length - 2; end > 0; end--)
      if (lists.has(words(path.slice(0, end)))) return path.slice(0, end + (pictures.has(words(path.slice(0, end))) ? 1 : 2))
    return null
  }
  const walk: Walk = { faults: [], reached: new Set() }
  await eachControl(
    () => setting(key),
    async (find) => {
      await restore(before, n)
      const box = find()
      if (!box) return
      const shown = box.value
      const text = box instanceof HTMLTextAreaElement || (box instanceof HTMLInputElement && ['text', 'url'].includes(box.type))
      let written = await change(box)
      // an address that is not there yet looks like any other text
      if (text && shown === '' && refused(def, stored(n)).length > 0) {
        await restore(before, n)
        written = `${ADDRESS}zz7`
        await insert(find() as Field, written)
      }
      const now = stored(n)
      const places = changes(before, now)
      // a box that waits for the rest, such as an unfinished video address, writes nothing yet
      if (places.length === 0) return
      const field = fieldOf(places[0] as Path)
      if (!field) return
      const name = words(field)
      const fault = (what: string) => walk.faults.push(`${name}: ${what}`)
      walk.reached.add(name)
      const was = at(before, field)
      if (text && shown === '' && was !== undefined && was !== '' && at(now, field) === written)
        fault(`an empty text box stands for ${Array.isArray(was) ? 'a list' : typeof was === 'object' ? 'an object' : `the ${typeof was} ${was}`}`)
      for (const issue of refused(def, now)) fault(`cannot be saved (${issue})`)
      if (!same(put(before, field, null), put(now, field, null))) fault('something else changed too')
      if (written !== undefined && !JSON.stringify(at(now, field)).includes(String(written))) fault('what was typed is not there')
    },
  )
  await restore(before, n)
  walk.faults = [...new Set(walk.faults)]
  return walk
}

/** All a merchant can read in a part of the settings: its words and what its text boxes hold, each folded entry opened */
export async function readable(key: string): Promise<string> {
  const out: string[] = []
  const read = () => {
    const within = setting(key)
    out.push(within.textContent ?? '', ...inside(within, CONTROLS).map((box) => (box as unknown as Box).value))
  }
  read()
  const visit = async (find: () => Element): Promise<void> => {
    for (let n = 0; n < rowsIn(find()).length; n++) {
      const row = () => rowsIn(find())[n] as Element
      await openRow(row())
      read()
      await visit(row)
    }
  }
  await visit(() => setting(key))
  return out.join('\n')
}

// ---------------------------------------------------------------- lists inside an entry

/** What a control is called for somebody who cannot see it */
export function nameOf(element: Element): string {
  const by = element.getAttribute('aria-labelledby')
  const text = (one: Element | null | undefined) => {
    const copy = one?.cloneNode(true) as Element | undefined
    for (const box of copy?.querySelectorAll(CONTROLS) ?? []) box.remove()
    return (copy?.textContent ?? '').trim()
  }
  if (by) {
    const named = by
      .split(/\s+/)
      .map((id) => text(document.getElementById(id)))
      .join(' ')
      .trim()
    if (named) return named
  }
  const own = element.getAttribute('aria-label')?.trim()
  if (own) return own
  if (element.matches('fieldset')) return text(element.querySelector(':scope > legend'))
  if (element.matches('button')) return text(element) || (element.getAttribute('title') ?? '').trim()
  const label = element.id ? [...document.querySelectorAll('label')].find((one) => one.htmlFor === element.id) : undefined
  return text(label) || text(element.closest('label'))
}
/** The named groups around an element, the nearest first */
export const groupsAround = (element: Element): HTMLElement[] => {
  const out: HTMLElement[] = []
  for (let one = element.parentElement; one; one = one.parentElement) if (one.matches('[role="group"], fieldset') && nameOf(one)) out.push(one)
  return out
}
const buttonsIn = (within: Element, kind: 'add' | 'remove'): HTMLButtonElement[] =>
  inside(within, 'button').filter((one) =>
    kind === 'add'
      ? one.dataset.listAction === 'add' || /addButton/.test(one.className)
      : one.dataset.listAction === 'remove' ||
        /^(delete|remove|删除|移除)/i.test(nameOf(one)) ||
        (/IconButton/.test(one.className) && /delete|trash/i.test(one.innerHTML)),
  ) as HTMLButtonElement[]
/** Add and remove of one list, only those that can be pressed */
export const offered = (list: Element, kind: 'add' | 'remove') =>
  buttonsIn(list, kind).filter((one) => !one.disabled && one.getAttribute('aria-disabled') !== 'true')

/** The list inside an entry, by the words of one of its lines: the nearest named group that shows all of them */
export async function innerList(key: string, lines: readonly string[]): Promise<HTMLElement> {
  const found = inside(setting(key), '[role="group"], fieldset').filter((group) => {
    const shown = [group.textContent ?? '', ...fieldsIn(group).map((box) => box.value)].join('\n')
    return nameOf(group) !== '' && lines.every((line) => shown.includes(line))
  })
  const inner = found.at(-1)
  if (!inner) throw new Error(`no named group shows the list ${lines.join(', ')}`)
  return inner
}
/** The text box of one line of a list */
export async function lineBox(list: Element, line: number): Promise<Field> {
  const row = rowsIn(list)[line]
  if (row) await openRow(row)
  const found = row ? fieldsIn(row)[0] : fieldsIn(list)[line]
  if (!found) throw new Error(`line ${line} has no text box`)
  return found
}
type Fiber = { memoizedProps?: Data; return?: Fiber | null; alternate?: Fiber | null }
const fibersAbove = (element: Element | null | undefined): Fiber[] => {
  const key = Object.keys(element ?? {}).find((one) => one.startsWith('__reactFiber$')) ?? ''
  const out: Fiber[] = []
  for (let fiber = (element as unknown as Record<string, Fiber | null> | undefined)?.[key]; fiber; fiber = fiber.return) out.push(fiber)
  return out
}
/** Moves a line, with a button where there is one, otherwise the way Puck's list takes a drop (happy-dom has no layout to drag in) */
export async function moveLine(list: HTMLElement, from: number, to: number): Promise<void> {
  const button = inside(list, '[data-list-action="move-down"]')[from]
  if (button) {
    await act(async () => button.click())
    return
  }
  /** What the list does on a drop; React may keep an older copy beside the one on the screen */
  const handlers = (name: string) => {
    const fiber = fibersAbove(list.querySelector('[data-dnd-container]')).find((one) => typeof one.memoizedProps?.onMove === 'function')
    if (!fiber) throw new Error('the list cannot be put in another order')
    return [fiber, fiber.alternate].flatMap((one) => (one?.memoizedProps ? [one.memoizedProps[name] as (value?: unknown) => void] : []))
  }
  const picked = fibersAbove(rowsIn(list)[from]).find((one) => typeof one.memoizedProps?.arrayId === 'string')?.memoizedProps?.id
  const order = () => store().state.ui.arrayState
  await act(async () => handlers('onDragStart')[0]?.(picked))
  const before = order()
  for (const move of handlers('onMove')) if (order() === before) await act(async () => move({ source: from, target: to }))
  await act(async () => handlers('onDragEnd')[0]?.())
  await settle()
}

/** The select of a link, found by what it offers; `n` counts the links of the setting from the top */
export const linkKinds = (key: string): HTMLSelectElement[] =>
  (inside(setting(key), 'select') as HTMLSelectElement[]).filter((box) => {
    const offers = [...box.options].map((option) => option.value)
    return ['inquiry', 'url', 'page', 'product', 'category'].every((kind) => offers.includes(kind))
  })
export const LANGS: readonly Lang[] = ['en', 'zh-CN']
