// 编辑器数据进出（C3-01）：PageData 与 Puck 的 Data 同构；进出都经校验，不信任编辑器给的任何东西。
import { AppError } from '@platform/core'
import { blockDevices } from '@platform/renderer/block-devices'
import { type BlockRegistry, componentSchema, coreRegistry, type PageData, pageDataSchema } from '@platform/sitespec'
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
const MAX_BLOCK_COUNT = 500
const MAX_RAW_DEPTH = 100
const MAX_OBJECT_VISITS = 200_000
const FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype'] as const

/** 迭代式（显式栈）结构上限检查：块深度、总数、危险键、原始嵌套深度与真实环引用；允许 Puck 复制产生的非环共享子树（随后由 structuredClone 深拷贝解耦） */
function structuralIssues(data: object): string[] {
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
        if (count > MAX_BLOCK_COUNT) return [`${path || '/'}: page has more than ${MAX_BLOCK_COUNT} blocks`]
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

export function fromPuckData(data: unknown, registry: BlockRegistry): FromPuckResult {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return { ok: false, issues: ['data must be an object'] }
  const structural = structuralIssues(data)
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
//  1. An entry's facts (which fields, with which content) are its signature. Every signature with a fact on the new list must
//     have been on the old one, at least as often: entries may only go, no fact may change, move, appear or be copied.
//  2. Every other distinctive text (words, ids, addresses; not choices such as the icon) is counted per signature, "no fact"
//     included. No text may become rarer beside one signature and at the same time more frequent beside another: that is an
//     entry that lost its fact but kept its words, or a fact handed to other words. Both checks are one pass over the entries.
type Entry = Record<string, unknown>
const isEntryList = (value: unknown): value is Entry[] =>
  Array.isArray(value) && value.every((one) => one !== null && typeof one === 'object' && !Array.isArray(one) && !Object.hasOwn(one, '$fact'))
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
const factFieldsOf = (entry: Entry): string[] => Object.keys(entry).filter((key) => holdsFact(entry[key]))
const signatureOf = (entry: Entry): string => {
  const fields = factFieldsOf(entry)
  return fields.length === 0 ? '' : canonical(Object.fromEntries(fields.map((key) => [key, entry[key]])))
}
/** Keys whose value is a choice that many entries share, not something of this entry */
const CHOICES = new Set(['$fact', 'icon', 'kind', 'type'])
/** Spaces, capitals and punctuation do not make a text another one */
function marksOf(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof value === 'string') {
    const mark = value
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, '')
    if (mark !== '') out.add(mark)
  } else if (value !== null && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) if (!CHOICES.has(key)) marksOf(inner, out)
  }
  return out
}
type Counts = Map<string, number>
const add = (counts: Counts, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1)
function marksBySignature(list: readonly Entry[]): Map<string, Counts> {
  const out = new Map<string, Counts>()
  for (const entry of list) {
    const signature = signatureOf(entry)
    for (const mark of marksOf(entry)) {
      const counts: Counts = out.get(mark) ?? new Map()
      add(counts, signature)
      out.set(mark, counts)
    }
  }
  return out
}

/** The field of a fact that the new list does not keep as it was, or null when every fact is where it belongs */
function brokenFactField(was: readonly Entry[], now: readonly Entry[]): string | null {
  const left: Counts = new Map()
  for (const entry of was) add(left, signatureOf(entry))
  const fieldOfSignature = new Map([...was, ...now].map((entry) => [signatureOf(entry), factFieldsOf(entry)[0]]))
  for (const entry of now) {
    const signature = signatureOf(entry)
    if (signature === '') continue
    const count = left.get(signature) ?? 0
    // name the field of a fact that is missing now, which is what the merchant has to put back
    if (count === 0) {
      const kept = new Set(now.map(signatureOf))
      const gone = was.find((one) => signatureOf(one) !== '' && !kept.has(signatureOf(one)))
      return (gone ? factFieldsOf(gone)[0] : factFieldsOf(entry)[0]) as string
    }
    left.set(signature, count - 1)
  }
  const before = marksBySignature(was)
  for (const [mark, after] of marksBySignature(now)) {
    const old: Counts = before.get(mark) ?? new Map()
    const rarer = [...old].filter(([signature, count]) => (after.get(signature) ?? 0) < count).map(([signature]) => signature)
    const grown = [...after].filter(([signature, count]) => (old.get(signature) ?? 0) < count).map(([signature]) => signature)
    if (rarer.length === 0 || grown.length === 0) continue
    const field = [...rarer, ...grown].map((signature) => fieldOfSignature.get(signature)).find(Boolean)
    if (field) return field
  }
  return null
}

const REFUSAL = /^fact binding changed: block (.+?) property (\S+) must stay bound to fact \S+(?: \(field (\S+)\))?$/

/** Which section and which field a refusal of `assertFactBindingsUnchanged` is about; null for any other issue */
export function readFactRefusal(issue: string): { blockId: string; field: string } | null {
  const found = REFUSAL.exec(issue)
  return found ? { blockId: found[1] as string, field: found[3] ?? (found[2] as string) } : null
}

export function assertFactBindingsUnchanged(before: PageData, after: PageData, bindings: readonly FactBinding[]): void {
  for (const b of bindings) {
    const was = findBlockById(before, b.blockId)
    const now = findBlockById(after, b.blockId)
    if (!was || !now) continue
    const [old, next] = [was.props[b.propKey], now.props[b.propKey]]
    if (deepEqual(old, next)) continue
    const entries = isEntryList(old) && isEntryList(next)
    const field = entries ? brokenFactField(old, next) : null
    if (entries && field === null) continue
    throw new AppError(
      'validation_failed',
      `fact binding changed: block ${b.blockId} property ${b.propKey} must stay bound to fact ${b.factId}${field ? ` (field ${field})` : ''}`,
    )
  }
}

const hiddenOnSomeDevice = (devices: unknown): boolean => Object.values(blockDevices(devices)).some((d) => d?.hide)

const shown = (block: AnyBlock): boolean => block.props.hidden !== true && !hiddenOnSomeDevice(block.props._devices)

/** The sections a visitor sees on every device: nothing inside a hidden section counts. */
function shownBlocks(blocks: readonly unknown[]): AnyBlock[] {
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
