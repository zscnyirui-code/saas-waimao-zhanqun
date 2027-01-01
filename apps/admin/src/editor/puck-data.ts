// 编辑器数据进出（C3-01）：PageData 与 Puck 的 Data 同构；进出都经校验，不信任编辑器给的任何东西。
import { AppError } from '@platform/core'
import { blockDevices } from '@platform/renderer/block-devices'
import {
  applyPatch,
  type BlockRegistry,
  componentSchema,
  coreRegistry,
  MAX_BLOCKS_PER_PAGE,
  type PageData,
  type PatchOp,
  pageDataSchema,
} from '@platform/sitespec'
import type { Data } from '@puckeditor/core'
import { type AnyBlock, deepEqual, findBlockById, isBlockLike, walkAll } from './tree.ts'

export function toPuckData(page: PageData): Data {
  const { zones: _zones, ...rest } = structuredClone(page) as PageData & { zones?: unknown }
  return rest as unknown as Data
}

const RESERVED = new Set(['id', '_v', '_variant', '_style', '_devices', '_place', '_motion', 'hidden'])

export type FromPuckResult = { ok: true; page: PageData } | { ok: false; issues: string[] }

function checkBlock(b: AnyBlock, pointer: string, registry: BlockRegistry, issues: string[], seen: Set<string>): void {
  const parsed = componentSchema.safeParse(b)
  const id = typeof b.props.id === 'string' ? b.props.id : pointer
  if (!parsed.success) {
    for (const i of parsed.error.issues) issues.push(`block ${id} (${pointer}): ${i.path.join('.')} ${i.message}`)
    return
  }
  if (seen.has(id)) issues.push(`block ${id} (${pointer}): duplicate block id`)
  seen.add(id)
  const def = registry.get(b.type)
  if (!def) {
    issues.push(`block ${id} (${pointer}): unknown block type ${b.type}`)
    return
  }
  if (Object.hasOwn(b.props, 'hidden') && typeof b.props.hidden !== 'boolean') issues.push(`block ${id} (${pointer}): hidden must be a boolean`)
  if (b.props._variant !== undefined && !(def.variants ?? []).includes(b.props._variant as string)) {
    issues.push(`block ${id} (${pointer}): variant ${String(b.props._variant)} is not declared for ${b.type}`)
  }
  const rest = Object.fromEntries(Object.entries(b.props).filter(([k]) => !RESERVED.has(k)))
  const r = def.props.safeParse(rest)
  if (!r.success) for (const i of r.error.issues) issues.push(`block ${id} (${pointer}): props.${i.path.join('.')} ${i.message}`)
  for (const slotKey of def.slots ?? []) {
    const children = b.props[slotKey]
    if (!Array.isArray(children)) continue
    children.forEach((child, n) => {
      const childPointer = `${pointer}/props/${slotKey}/${n}`
      if (child === null || typeof child !== 'object') issues.push(`${childPointer}: not a block`)
      else checkBlock(child as AnyBlock, childPointer, registry, issues, seen)
    })
  }
}

const MAX_BLOCK_DEPTH = 4
/** What a merchant reads when a page is over the limit: a sentence in their language, no path into the data */
const TOO_MANY_BLOCKS = {
  en: (max: number) => `A page can hold at most ${max} blocks, and this one has more. Remove some and try again.`,
  'zh-CN': (max: number) => `单个页面最多 ${max} 个区块，本页超出了。请删掉一些后再试。`,
}
type UiLocale = keyof typeof TOO_MANY_BLOCKS
const MAX_RAW_DEPTH = 100
const MAX_OBJECT_VISITS = 200_000
const FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype'] as const

/** 迭代式（显式栈）结构上限检查：块深度、总数、危险键、原始嵌套深度与真实环引用；允许 Puck 复制产生的非环共享子树（随后由 structuredClone 深拷贝解耦） */
function structuralIssues(data: object, ui: UiLocale): string[] {
  type Frame = { v: unknown; blockDepth: number; rawDepth: number; path: string } | { leave: object }
  const stack: Frame[] = [{ v: data, blockDepth: 0, rawDepth: 0, path: '' }]
  const onPath = new Set<object>()
  let count = 0
  let visits = 0
  while (stack.length > 0) {
    const frame = stack.pop() as Frame
    if ('leave' in frame) {
      onPath.delete(frame.leave)
      continue
    }
    const { v, blockDepth, rawDepth, path } = frame
    if (v === null || typeof v !== 'object') continue
    if (onPath.has(v)) return [`${path || '/'}: circular reference`]
    visits += 1
    if (visits > MAX_OBJECT_VISITS) return [`${path || '/'}: object graph is too large`]
    if (rawDepth > MAX_RAW_DEPTH) return [`${path || '/'}: nesting is too deep`]
    let bd = blockDepth
    if (!Array.isArray(v)) {
      for (const k of FORBIDDEN_KEYS) if (Object.hasOwn(v, k)) return [`${path || '/'}: forbidden key ${k}`]
      if (isBlockLike(v)) {
        bd += 1
        count += 1
        if (bd > MAX_BLOCK_DEPTH) return [`${path || '/'}: blocks are nested deeper than ${MAX_BLOCK_DEPTH} levels`]
        if (count > MAX_BLOCKS_PER_PAGE) return [TOO_MANY_BLOCKS[ui](MAX_BLOCKS_PER_PAGE)]
      }
    }
    onPath.add(v)
    stack.push({ leave: v })
    for (const [k, child] of Object.entries(v)) {
      if (child !== null && typeof child === 'object') stack.push({ v: child, blockDepth: bd, rawDepth: rawDepth + 1, path: `${path}/${k}` })
    }
  }
  return []
}

function cloneAsTree(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(cloneAsTree)
  const out: Record<string, unknown> = {}
  for (const [k, child] of Object.entries(value)) out[k] = cloneAsTree(child)
  return out
}

export function fromPuckData(data: unknown, registry: BlockRegistry, ui: UiLocale = 'en'): FromPuckResult {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return { ok: false, issues: ['data must be an object'] }
  const structural = structuralIssues(data, ui)
  if (structural.length > 0) return { ok: false, issues: structural }
  const copy = cloneAsTree(data) as Record<string, unknown>
  const issues: string[] = []
  if (Object.hasOwn(copy, 'zones')) {
    const z = copy.zones
    if (z !== undefined && (z === null || typeof z !== 'object' || Object.keys(z).length > 0)) issues.push('zones are not supported: use slots')
    delete copy.zones
  }
  const parsed = pageDataSchema.safeParse(copy)
  if (!parsed.success) for (const i of parsed.error.issues) issues.push(`/${i.path.join('/')}: ${i.message}`)
  if (issues.length > 0) return { ok: false, issues }
  const page = parsed.data as PageData
  const seen = new Set<string>()
  for (const [i, b] of (page.content as unknown as AnyBlock[]).entries()) checkBlock(b, `/content/${i}`, registry, issues, seen)
  return issues.length > 0 ? { ok: false, issues } : { ok: true, page }
}

export interface FactBinding {
  blockId: string
  propKey: string
  factId: string
}

// A list of entries (`items`, `rows`, …) may be edited around its confirmed facts. Entry = an item of the list; field = a key of
// the entry. A field with a fact anywhere inside belongs to the fact as a whole. Entries have no id, so the rule asks nothing
// about which entry became which, and no order matters:
//  1. An entry's facts (which fields, with which content) are its signature. No signature with a fact may stand on the new list
//     more often than on the stored one: no fact may change, appear or be copied. The AI may not lose one either. The merchant
//     may, and may bring back what an earlier stored version of this list held, as often as it stood in one of them.
//  2. Free texts (words, not a picture, link, id, year or choice) are counted per signature, "no fact" included. None may become
//     rarer beside one signature and at the same time more frequent beside another: a fact that became words or was handed on.
//  3. When a fact is gone, no entry without facts may have new words in a field of that fact together with its picture, link or
//     product. One pass over the entries for each of the three.
type Entry = Record<string, unknown>
const isEntryList = (value: unknown): value is Entry[] =>
  Array.isArray(value) && value.every((one) => one !== null && typeof one === 'object' && !Array.isArray(one) && !Object.hasOwn(one, '$fact'))
const factIdsIn = (value: unknown): string[] => {
  if (value === null || typeof value !== 'object') return []
  const id = (value as Entry).$fact
  return typeof id === 'string' ? [id] : Object.values(value).flatMap(factIdsIn)
}
const holdsFact = (value: unknown): boolean =>
  value !== null && typeof value === 'object' && (Object.hasOwn(value, '$fact') || Object.values(value).some(holdsFact))
/** The same text whatever the order of the keys, which the database does not keep */
const canonical = (value: unknown): string =>
  value !== null && typeof value === 'object'
    ? Array.isArray(value)
      ? `[${value.map(canonical).join(',')}]`
      : `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${canonical((value as Entry)[key])}`)
          .join(',')}}`
    : JSON.stringify(value ?? null)

/** Keys whose value is a choice or a year, not the merchant's words about this entry */
const CHOICES = new Set(['$fact', 'icon', 'kind', 'type', 'year'])
const THING = /^(?:https?:|mailto:|tel:)|^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
/** Spaces, capitals, punctuation and invisible characters do not make a text another one */
const normal = (text: string): string =>
  text
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{Default_Ignorable_Code_Point}|[^\p{L}\p{M}\p{N}]/gu, '')

interface Read {
  /** free texts, normalised */
  words: Set<string>
  /** the same texts as they are written */
  exact: string[]
  /** what points at something: a picture, a link, an address, a product */
  things: Set<string>
}
const nothingRead = (): Read => ({ words: new Set(), exact: [], things: new Set() })
/** A picture and a link are things as a whole, the alt text with them */
function read(value: unknown, out: Read, thing = false): Read {
  if (typeof value === 'string') {
    if (thing || THING.test(value)) out.things.add(value)
    else if (normal(value) !== '') {
      out.words.add(normal(value))
      out.exact.push(value)
    }
  } else if (value !== null && typeof value === 'object') {
    const picture = Object.hasOwn(value, 'assetId')
    const link = Object.hasOwn(value, 'href')
    for (const [key, inner] of Object.entries(value)) {
      if (CHOICES.has(key)) continue
      // of a picture or link only what points somewhere identifies it
      if (picture || link) {
        if (key === 'assetId' || key === 'href') read(inner, out, true)
      } else read(inner, out, thing)
    }
  }
  return out
}

interface Seen {
  entry: Entry
  factFields: string[]
  signature: string
  read: Read
}
const factFieldsOf = (entry: Entry): string[] => Object.keys(entry).filter((key) => holdsFact(entry[key]))
const signatureOf = (entry: Entry, factFields = factFieldsOf(entry)): string =>
  factFields.length === 0 ? '' : canonical(Object.fromEntries(factFields.map((key) => [key, entry[key]])))
const see = (list: readonly Entry[]): Seen[] =>
  list.map((entry) => {
    const factFields = factFieldsOf(entry)
    return { entry, factFields, signature: signatureOf(entry, factFields), read: read(entry, nothingRead()) }
  })
type Counts = Map<string, number>
const add = (counts: Counts, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1)
const signatureCounts = (list: readonly { signature: string }[]): Counts => {
  const out: Counts = new Map()
  for (const one of list) add(out, one.signature)
  return out
}
function wordCounts(list: readonly Seen[]): Map<string, Counts> {
  const out = new Map<string, Counts>()
  for (const one of list)
    for (const word of one.read.words) {
      const counts: Counts = out.get(word) ?? new Map()
      add(counts, one.signature)
      out.set(word, counts)
    }
  return out
}

interface Broken {
  /** the field of a fact that the new list does not keep as it was */
  field: string | null
  /** a fact stands there more often than before: only then can an earlier version help */
  extra?: boolean
}

/** What is wrong with the new list, or null when every fact is where it belongs */
function brokenList(before: readonly Entry[], after: readonly Entry[], earlier: readonly Entry[][], ai: boolean): Broken | null {
  const [was, now] = [see(before), see(after)]
  const [had, has] = [signatureCounts(was), signatureCounts(now)]
  const gone = was.filter((one) => one.signature !== '' && (has.get(one.signature) ?? 0) < (had.get(one.signature) ?? 0))
  // name the field of a fact that is missing now, which is what the merchant has to put back
  const named = (other?: Seen) => gone[0]?.factFields[0] ?? other?.factFields[0] ?? null
  if (ai && gone.length > 0) return { field: named() }
  const allowed: Counts = new Map(had)
  for (const version of earlier)
    for (const [signature, count] of signatureCounts(see(version))) allowed.set(signature, Math.max(count, allowed.get(signature) ?? 0))
  const extra = now.find((one) => one.signature !== '' && (has.get(one.signature) ?? 0) > (allowed.get(one.signature) ?? 0))
  if (extra) return { field: named(extra), extra: true }

  const fieldOf = new Map([...was, ...now].map((one) => [one.signature, one.factFields[0]]))
  const old = wordCounts(was)
  for (const [word, counts] of wordCounts(now)) {
    const held: Counts = old.get(word) ?? new Map()
    const rarer = [...held].filter(([signature, count]) => (counts.get(signature) ?? 0) < count).map(([signature]) => signature)
    const grown = [...counts].filter(([signature, count]) => (held.get(signature) ?? 0) < count).map(([signature]) => signature)
    if (rarer.length === 0 || grown.length === 0) continue
    const field = [...rarer, ...grown].map((signature) => fieldOf.get(signature)).find(Boolean)
    if (field) return { field }
  }

  // new words, where a fact that is gone stood, beside its picture, link or product
  const fields = new Set(gone.flatMap((one) => one.factFields))
  for (const field of fields) {
    const lost = gone.filter((one) => one.factFields.includes(field))
    const things = new Set(lost.flatMap((one) => [...one.read.things]))
    const there = new Set(was.filter((one) => one.signature === '').map((one) => canonical(one.entry[field])))
    const claim = now.some(
      (one) =>
        one.signature === '' &&
        read(one.entry[field], nothingRead()).words.size > 0 &&
        !there.has(canonical(one.entry[field])) &&
        [...one.read.things].some((thing) => things.has(thing)),
    )
    if (claim) return { field }
  }
  return null
}

const REFUSAL = /^fact binding changed: block (.+?) property (\S+) must stay bound to fact \S+(?: \(field (\S+)\))?$/

/** Which section and which field a refusal of `assertFactBindingsUnchanged` is about; null for any other issue */
export function readFactRefusal(issue: string): { blockId: string; field: string } | null {
  const found = REFUSAL.exec(issue)
  return found ? { blockId: found[1] as string, field: found[3] ?? (found[2] as string) } : null
}

/** A list whose refusal an earlier stored version of it could lift */
export interface ListPlace {
  blockId: string
  propKey: string
  type: string
}

const refusal = (blockId: string, propKey: string, factId: string, field: string | null, restorable?: ListPlace) =>
  new AppError(
    'validation_failed',
    `fact binding changed: block ${blockId} property ${propKey} must stay bound to fact ${factId}${field ? ` (field ${field})` : ''}`,
    restorable ? { restorable } : undefined,
  )

export const restorableListOf = (error: unknown): ListPlace | null =>
  (error instanceof AppError ? (error.details as { restorable?: ListPlace } | undefined)?.restorable : undefined) ?? null

/**
 * Takes the stored versions of one list, newest first, and says when no older one is needed: the list is as it stood then, or
 * the versions taken so far let it pass. `needed` holds those that matter.
 */
export function earlierLists(before: PageData, after: PageData, { blockId, propKey }: ListPlace) {
  const old = findBlockById(before, blockId)?.props[propKey] as Entry[]
  const next = findBlockById(after, blockId)?.props[propKey] as Entry[]
  const target = canonical(next)
  const has = signatureCounts(see(next))
  const allowed = signatureCounts(see(old))
  const needed: Entry[][] = []
  const take = (list: unknown): boolean => {
    if (!isEntryList(list)) return false
    if (canonical(list) === target) {
      needed.push(list)
      return true
    }
    let raised = false
    for (const [signature, count] of signatureCounts(list.map((entry) => ({ signature: signatureOf(entry) })))) {
      if (signature === '' || count <= (allowed.get(signature) ?? 0) || !has.has(signature)) continue
      allowed.set(signature, count)
      raised = true
    }
    if (raised) needed.push(list)
    const covered = [...has].every(([signature, count]) => signature === '' || count <= (allowed.get(signature) ?? 0))
    return raised && covered && brokenList(old, next, needed, false) === null
  }
  return { needed, take }
}

/** The AI may not add a fact anywhere, also where the page had none before */
function assertNoFactAdded(before: PageData, after: PageData): void {
  const left: Counts = new Map()
  const facts = (page: PageData, each: (blockId: string, propKey: string, factId: string) => void) =>
    walkAll(page.content as unknown[], (block) => {
      for (const [key, value] of Object.entries(block.props)) {
        // the sections inside a section are walked on their own
        if (Array.isArray(value) && value.some(isBlockLike)) continue
        for (const id of factIdsIn(value)) each(String(block.props.id), key, id)
      }
    })
  facts(before, (_blockId, _key, id) => add(left, id))
  facts(after, (blockId, key, id) => {
    const count = left.get(id) ?? 0
    if (count === 0) throw refusal(blockId, key, id, null)
    left.set(id, count - 1)
  })
}

/**
 * A list written anew as a whole cannot be followed, and nothing is guessed from how alike texts are: the entries with facts
 * stand in the order they had, or each one that does not has its free texts exactly as before.
 */
function rewrittenInPlace(before: readonly Entry[], after: readonly Entry[]): Seen | undefined {
  const [was, now] = [before, after].map((list) => see(list).filter((one) => one.signature !== '')) as [Seen[], Seen[]]
  const full = (one: Seen) => canonical([one.signature, [...one.read.exact].sort()])
  const left: Counts = new Map()
  for (const one of was) add(left, full(one))
  return now.find((one, n) => {
    if (one.signature === was[n]?.signature) return false
    const count = left.get(full(one)) ?? 0
    left.set(full(one), count - 1)
    return count <= 0
  })
}

/**
 * The AI's changes are operations, so each entry with a fact can be followed through them: it is marked on a copy of the page,
 * the operations are applied to that copy, and wherever it ends up it must hold the facts it had. A list that was written
 * anew as a whole has no marks left and is held by `rewrittenInPlace`.
 */
export function followFactEntries(page: PageData, bindings: readonly FactBinding[]) {
  // a name nothing in a proposal can know
  const mark = `entry ${globalThis.crypto.randomUUID()}`
  let copy = structuredClone(page)
  const lists = [...new Map(bindings.map((b) => [JSON.stringify([b.blockId, b.propKey]), b])).values()].flatMap((b) => {
    const list = findBlockById(copy, b.blockId)?.props[b.propKey]
    if (!isEntryList(list)) return []
    Object.assign(list, { [mark]: true })
    // a short mark, so that the copy stays within the size a patched page may have
    const held = list.filter(holdsFact).map((entry, n) => {
      ;(entry as Entry)[mark] = n
      return { signature: signatureOf(entry as Entry), field: factFieldsOf(entry as Entry)[0] as string }
    })
    return [{ ...b, held, original: findBlockById(page, b.blockId)?.props[b.propKey] as Entry[] }]
  })
  const at = (path: string): unknown =>
    path
      .slice(1)
      .split('/')
      .reduce<unknown>((node, key) => (node as Entry | undefined)?.[key.replace(/~1/g, '/').replace(/~0/g, '~')], copy)
  return {
    step(op: PatchOp): void {
      if (lists.length === 0 || op.op === 'test') return
      // an entry written over in its place is still that entry
      const had = op.op === 'replace' ? (at(op.path) as Entry | undefined)?.[mark] : undefined
      copy = applyPatch(copy, [op])
      const now = at(op.path)
      if (typeof had === 'number' && now !== null && typeof now === 'object') (now as Entry)[mark] = had
    },
    check(): void {
      for (const { blockId, propKey, factId, held, original } of lists) {
        const list = findBlockById(copy, blockId)?.props[propKey] as (Entry[] & Entry) | undefined
        if (!list) continue
        if (!list[mark]) {
          const moved = rewrittenInPlace(original, list)
          if (moved) throw refusal(blockId, propKey, factId, moved.factFields[0] as string)
          continue
        }
        // every entry that had facts is still there, and holds the same
        const kept = new Set(list.flatMap(({ [mark]: n, ...entry }) => (typeof n === 'number' && signatureOf(entry) === held[n]?.signature ? [n] : [])))
        const broken = held.find((_one, n) => !kept.has(n))
        if (broken) throw refusal(blockId, propKey, factId, broken.field)
      }
    },
  }
}

export interface FactCheck {
  /** a proposal of the AI, which may not lose a fact either */
  ai?: boolean
  /** what earlier stored versions of a list held (same page and language, block and setting), which the server has read itself */
  history?: (blockId: string, propKey: string) => readonly unknown[]
}

export function assertFactBindingsUnchanged(before: PageData, after: PageData, bindings: readonly FactBinding[], check: FactCheck = {}): void {
  // once for each list, however many facts it holds
  const lists = new Map(bindings.map((b) => [JSON.stringify([b.blockId, b.propKey]), b]))
  for (const { blockId, propKey, factId } of lists.values()) {
    const was = findBlockById(before, blockId)
    const now = findBlockById(after, blockId)
    if (!was || !now) continue
    const [old, next] = [was.props[propKey], now.props[propKey]]
    if (was.type !== now.type) throw refusal(blockId, propKey, factId, null)
    if (deepEqual(old, next)) continue
    if (!isEntryList(old) || !isEntryList(next)) throw refusal(blockId, propKey, factId, null)
    const earlier = (check.history?.(blockId, propKey) ?? []).filter(isEntryList)
    // the list as it stood once: plain restoring
    if (earlier.length > 0 && earlier.some((list) => canonical(list) === canonical(next))) continue
    const broken = brokenList(old, next, earlier, check.ai === true)
    if (broken) throw refusal(blockId, propKey, factId, broken.field, broken.extra && !check.ai ? { blockId, propKey, type: was.type } : undefined)
  }
  if (check.ai) assertNoFactAdded(before, after)
}

const hiddenOnSomeDevice = (devices: unknown): boolean => Object.values(blockDevices(devices)).some((d) => d?.hide)

const shown = (block: AnyBlock): boolean => block.props.hidden !== true && !hiddenOnSomeDevice(block.props._devices)

/** The sections a visitor sees on every device: nothing inside a hidden section counts. */
export function shownBlocks(blocks: readonly unknown[]): AnyBlock[] {
  return blocks.flatMap((block) => {
    if (!isBlockLike(block) || !shown(block)) return []
    return [block, ...Object.values(block.props).flatMap((value) => (Array.isArray(value) ? shownBlocks(value) : []))]
  })
}

/** Another way to ask that is on the page: one of the same kind, or an inquiry form, which does what any of them does. */
const hasStandIn = (block: AnyBlock, others: readonly AnyBlock[]): boolean =>
  Boolean(coreRegistry.get(block.type)?.inquiryEntry) &&
  others.some((other) => other.props.id !== block.props.id && (other.type === block.type || other.type === 'InquiryForm'))

/** 必需区块：询盘入口（询盘表单）——C3-05 不许删、不许隐藏；递归遍历含插槽内的全部区块 */
export function requiredBlockIdsOf(page: PageData): string[] {
  const ids = new Set<string>()
  walkAll(page.content as unknown[], (block) => {
    if (coreRegistry.get(block.type)?.inquiryEntry && typeof block.props.id === 'string') ids.add(block.props.id)
  })
  return [...ids]
}

/** The ones of `ids` the page cannot do without, because nothing else on it would stand in for them */
export function irreplaceableIds(page: PageData, ids: readonly string[]): string[] {
  const others = shownBlocks(page.content as unknown[])
  return ids.filter((id) => {
    const block = findBlockById(page, id)
    return !block || !hasStandIn(block, others)
  })
}

/** The types of these blocks of the page; undefined when one of them is not on it */
export function typesOfBlocks(page: PageData, ids: readonly string[]): ReadonlySet<string> | undefined {
  const types = ids.map((id) => findBlockById(page, id)?.type)
  return types.every((type) => type !== undefined) ? new Set(types) : undefined
}

/**
 * A page keeps its way to ask. One of several may go or be hidden, as when the owner takes back a form they just added.
 * The last one may not, it may not be swapped for a new one either, and none may turn into another kind of section.
 */
export function assertRequiredBlocksKept(before: PageData, after: PageData, requiredBlockIds: readonly string[]): void {
  const afterById = new Map<string, AnyBlock>()
  walkAll(after.content as unknown[], (b) => {
    if (typeof b.props.id === 'string' && !afterById.has(b.props.id)) afterById.set(b.props.id, b)
  })
  const stayed = shownBlocks(after.content as unknown[]).filter((b) => findBlockById(before, String(b.props.id))?.type === b.type)
  const missing: string[] = []
  const hidden: string[] = []
  for (const id of requiredBlockIds) {
    const now = afterById.get(id)
    const was = findBlockById(before, id)
    if (now && was && was.type !== now.type) missing.push(id)
    else if (was && hasStandIn(was, stayed)) continue
    else if (!now) missing.push(id)
    else if (!shown(now)) hidden.push(id)
  }
  if (missing.length > 0) throw new AppError('validation_failed', `required blocks missing or changed type: ${missing.join(', ')}`)
  if (hidden.length > 0) throw new AppError('validation_failed', `required blocks cannot be hidden: ${hidden.join(', ')}`)
}
