// JSON Patch（RFC 6902）。对话改站时，模型不直接改页面，只输出一组补丁；
// 程序套用补丁、重新校验、确认锁定的区块没被动过，全过了才存成新的草稿版本（C4、C2-11）。

import { AppError } from '@platform/core'
import { z } from 'zod'
import type { BlockRegistry } from './block.ts'
import { type PageData, walkBlocks } from './page.ts'
import { type PageValidation, validatePageData } from './validate.ts'

const pointer = z
  .string()
  .max(600)
  .refine((p) => p === '' || p.startsWith('/'), 'must be a JSON Pointer')

// RFC 6902 §4：操作对象里没有为该操作定义的成员必须忽略——所以用会丢掉多余成员的 z.object，而不是 strictObject。
export const patchOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'), path: pointer, value: z.unknown() }),
  z.object({ op: z.literal('remove'), path: pointer }),
  z.object({ op: z.literal('replace'), path: pointer, value: z.unknown() }),
  z.object({ op: z.literal('move'), from: pointer, path: pointer }),
  z.object({ op: z.literal('copy'), from: pointer, path: pointer }),
  z.object({ op: z.literal('test'), path: pointer, value: z.unknown() }),
])
export type PatchOp = z.infer<typeof patchOpSchema>
// 空补丁合法（RFC 6902 §3 没有至少一条的要求）：模型判断“这条指令不改页面”时给出的就是空补丁（C4-05）
/**
 * 补丁规模上限（C4-03、c3-puck-c-spec 第 3 条）：操作条数、页面区块总数、整份文档的序列化字节数。
 * 补丁来自模型，copy 可以把容器复制进自己，必须在构造出巨大对象之前就拦下。
 * maxDepth：套用过程中文档任何时刻的嵌套层数（对象、数组各算一层）上限，防止 structuredClone 等递归操作栈溢出。
 */
export const SITESPEC_PATCH_LIMITS = { maxOps: 200, maxBlocks: 500, maxSerializedBytes: 1_000_000, maxDepth: 64 } as const
export const patchSchema = z.array(patchOpSchema).max(SITESPEC_PATCH_LIMITS.maxOps)

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

function parsePointer(p: string): string[] {
  if (p === '') return []
  return p
    .slice(1)
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
}

const fail = (index: number, message: string): never => {
  throw new AppError('validation_failed', `patch op ${index}: ${message}`, { opIndex: index })
}

function arrayIndex(token: string, length: number, allowEnd: boolean, index: number): number {
  if (token === '-') {
    if (!allowEnd) fail(index, '"-" is only valid when adding')
    return length
  }
  if (!/^(0|[1-9]\d*)$/.test(token)) fail(index, `invalid array index ${token}`)
  const i = Number(token)
  if (i > (allowEnd ? length : length - 1)) fail(index, `array index ${i} is out of bounds`)
  return i
}

function parentOf(doc: unknown, tokens: string[], index: number): { parent: Record<string, unknown> | unknown[]; key: string } {
  let node: unknown = doc
  for (const token of tokens.slice(0, -1)) {
    if (FORBIDDEN_KEYS.has(token)) fail(index, `forbidden key ${token}`)
    if (Array.isArray(node)) node = node[arrayIndex(token, node.length, false, index)]
    else if (node !== null && typeof node === 'object' && Object.hasOwn(node, token)) node = (node as Record<string, unknown>)[token]
    else fail(index, `path does not exist at ${token}`)
  }
  if (node === null || typeof node !== 'object') fail(index, 'parent is not an object or array')
  const key = tokens[tokens.length - 1] as string
  if (FORBIDDEN_KEYS.has(key)) fail(index, `forbidden key ${key}`)
  return { parent: node as Record<string, unknown> | unknown[], key }
}

function getAt(doc: unknown, tokens: string[], index: number): unknown {
  if (tokens.length === 0) return doc
  const { parent, key } = parentOf(doc, tokens, index)
  if (Array.isArray(parent)) return parent[arrayIndex(key, parent.length, false, index)]
  if (!Object.hasOwn(parent, key)) fail(index, `path does not exist at ${key}`)
  return parent[key]
}

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, val) =>
    val !== null && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : val,
  )

const SIZE_OVER = Number.POSITIVE_INFINITY

/**
 * 与 Buffer.byteLength(JSON.stringify(v), 'utf8') 一致的序列化字节数，但超过 budget 就立即停止并返回 Infinity，
 * 不会为巨大的值分配内存。inArray 为真时，undefined/function 按数组元素的规则序列化成 null。
 * 调用方必须先过深度检查：这里是递归的，深度由 maxDepth 兜住。
 */
function boundedBytes(value: unknown, budget: number, inArray = false): number {
  let total = 0
  const walk = (v: unknown, inArr: boolean): boolean => {
    // 返回 false 表示超预算
    if (v === null) total += 4
    else if (typeof v === 'string') total += Buffer.byteLength(JSON.stringify(v), 'utf8')
    else if (typeof v === 'number') total += Number.isFinite(v) ? String(v).length : 4
    else if (typeof v === 'boolean') total += v ? 4 : 5
    else if (Array.isArray(v)) {
      total += 2
      for (let i = 0; i < v.length; i++) {
        if (i > 0) total += 1
        if (total > budget || !walk(v[i], true)) return false
      }
    } else if (typeof v === 'object') {
      total += 2
      let first = true
      // 不用 Object.entries：每个成员多分配一个二元组，几十万成员的值会慢一倍多
      for (const k of Object.keys(v as object)) {
        const x = (v as Record<string, unknown>)[k]
        if (!emits(x)) continue
        if (!first) total += 1
        first = false
        total += keyBytes(k) + 1
        if (total > budget || !walk(x, false)) return false
      }
    } else total += inArr ? 4 : 0 // undefined/function 在数组里序列化成 null，在对象里整个成员被省略
    return total <= budget
  }
  return walk(value, inArray) ? total : SIZE_OVER
}

/** 对象成员里这个值会不会被 JSON.stringify 写出来（undefined、函数、symbol 会整个省略） */
const emits = (v: unknown): boolean => v !== undefined && typeof v !== 'function' && typeof v !== 'symbol'
/** 这些字符序列化时不转义、各占一字节 */
const PLAIN_KEY = /^[A-Za-z0-9_$-]*$/
/** 键名序列化后的字节数（含两侧引号，不含冒号） */
const keyBytes = (k: string): number => (PLAIN_KEY.test(k) ? k.length + 2 : Buffer.byteLength(JSON.stringify(k), 'utf8'))

/** 对象里除 key 之外还有没有会被写出来的成员：决定增删成员时那个逗号算不算。通常第一个键就返回，不遍历全部。 */
function hasOtherEmitted(obj: Record<string, unknown>, key: string): boolean {
  for (const k in obj) if (k !== key && Object.hasOwn(obj, k) && emits(obj[k])) return true
  return false
}

/** value 的嵌套层数（对象、数组各算一层，标量 0 层）是否超过 limit。递归最多 limit + 1 层，再深或成环都在这里返回 */
function exceedsDepth(value: unknown, limit: number): boolean {
  if (limit < 0) return true
  if (value === null || typeof value !== 'object') return false
  if (limit === 0) return true
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) if (exceedsDepth(value[i], limit - 1)) return true
    return false
  }
  for (const k of Object.keys(value)) if (exceedsDepth((value as Record<string, unknown>)[k], limit - 1)) return true
  return false
}

const NOT_PLAIN = Symbol('not plain JSON')

function copyPlain(v: unknown): unknown {
  if (typeof v !== 'object') {
    if (typeof v === 'function' || typeof v === 'symbol') throw NOT_PLAIN
    return v
  }
  if (v === null) return v
  if (Array.isArray(v)) {
    if (Object.keys(v).length !== v.length) throw NOT_PLAIN
    const list: unknown[] = []
    for (let i = 0; i < v.length; i++) list.push(copyPlain(v[i]))
    return list
  }
  const proto = Object.getPrototypeOf(v)
  if (proto !== Object.prototype && proto !== null) throw NOT_PLAIN
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(v)) {
    if (k === '__proto__') throw NOT_PLAIN
    out[k] = copyPlain((v as Record<string, unknown>)[k])
  }
  return out
}

/** 深拷贝补丁里的值：普通 JSON 数据手工拷（比 structuredClone 快数倍），别的交给 structuredClone。调用前必须先过深度检查 */
function cloneValue(value: unknown): unknown {
  try {
    return copyPlain(value)
  } catch (e) {
    if (e !== NOT_PLAIN) throw e
    return structuredClone(value)
  }
}

const tooLarge = (index: number, limit: 'maxSerializedBytes' | 'maxBlocks', max: number): never => {
  throw new AppError('validation_failed', `patch op ${index}: the document would exceed ${limit} (${max})`, { limit, max, opIndex: index })
}

const tooDeep = (index: number): never => {
  const max = SITESPEC_PATCH_LIMITS.maxDepth
  throw new AppError('validation_failed', `patch op ${index}: the document would be nested deeper than maxDepth (${max})`, {
    limit: 'maxDepth',
    max,
    opIndex: index,
  })
}

type MutationKind = 'add' | 'replace' | 'remove'

interface ApplyOptions {
  /** 给了注册表就同时数区块（含插槽里的），超过 maxBlocks 抛错；不给就不数（applyPatch 直接调用） */
  registry?: BlockRegistry
}

/** 套用补丁，返回新文档；任何一步失败整组不生效（传入的文档不会被改） */
/** ops 是不可信输入（常来自模型）：签名收 unknown，入口先过结构校验 */
export function applyPatch<T>(document: T, ops: unknown): T {
  return applyPatchWith(document, ops, {})
}

/**
 * 规模记账是增量的：开头全量数一次字节与区块，之后每条操作只按它改动的部分加减
 * （新值的有界字节数、被覆盖或移除的旧值字节数、键名与逗号等结构字节，区块数只在改动的那一棵顶层子树上数），
 * 所以耗时与改动部分成正比，而不是“操作数 × 文档大小”。
 */
function applyPatchWith<T>(document: T, ops: unknown, options: ApplyOptions): T {
  const parsed = patchSchema.safeParse(ops)
  if (!parsed.success) throw new AppError('validation_failed', 'invalid patch', { issues: parsed.error.issues })
  const { maxSerializedBytes: maxBytes, maxBlocks, maxDepth } = SITESPEC_PATCH_LIMITS
  const registry = options.registry
  const slotsOf = (type: string): readonly string[] => registry?.get(type)?.slots ?? []
  const countBlocks = (list: unknown): number => {
    if (!registry || !Array.isArray(list)) return 0
    let n = 0
    walkBlocks({ content: list as PageData['content'] }, slotsOf, () => {
      n++
    })
    return n
  }
  const countItem = (item: unknown): number => countBlocks([item])
  const contentOf = (d: unknown): unknown => (d !== null && typeof d === 'object' ? (d as { content?: unknown }).content : undefined)

  let doc: unknown = structuredClone(document)
  let size = boundedBytes(doc, Number.POSITIVE_INFINITY)
  let blocks = countBlocks(contentOf(doc))

  /**
   * 改动 tokens 位置之前调用，返回改动之后调用的收尾函数，把区块数的变化记进 blocks。
   * 只有 /content 下的改动会影响区块数（walkBlocks 只走 content）：整份文档或整个 content 被换掉时重数；
   * content 的元素被增删换时只数那个元素；元素内部被改时数那一棵顶层子树的前后差。
   */
  const trackBlocks = (tokens: string[], kind: MutationKind): ((inserted?: unknown) => void) => {
    const none = (): void => {}
    if (!registry) return none
    if (tokens.length === 0)
      return () => {
        blocks = countBlocks(contentOf(doc))
      }
    if (tokens[0] !== 'content') return none
    const before = contentOf(doc)
    if (tokens.length === 1) {
      const old = countBlocks(before)
      return () => {
        blocks += countBlocks(contentOf(doc)) - old
      }
    }
    if (!Array.isArray(before)) return none
    const idx = /^(0|[1-9]\d*)$/.test(tokens[1] as string) ? Number(tokens[1]) : -1
    if (tokens.length === 2) {
      const old = kind === 'add' || idx < 0 ? 0 : countItem(before[idx])
      return (inserted) => {
        blocks += (kind === 'remove' ? 0 : countItem(inserted)) - old
      }
    }
    const old = idx < 0 ? 0 : countItem(before[idx])
    return () => {
      const now = contentOf(doc)
      blocks += (Array.isArray(now) && idx >= 0 ? countItem(now[idx]) : 0) - old
    }
  }

  /** 在 tokens 位置加入或替换为 value；clone 为假时 value 已经是文档自己的（move），known 是它已算好的字节数 */
  const put = (tokens: string[], value: unknown, i: number, mode: 'add' | 'replace', clone: boolean, known?: number): void => {
    if (exceedsDepth(value, maxDepth - tokens.length)) tooDeep(i)
    const finish = trackBlocks(tokens, mode)
    const bytesOf = (inArray: boolean, budget: number): number => {
      const vb = known !== undefined && emits(value) ? known : boundedBytes(value, budget, inArray)
      if (vb === SIZE_OVER) tooLarge(i, 'maxSerializedBytes', maxBytes)
      return vb
    }
    const fresh = (): unknown => (clone ? cloneValue(value) : value)
    if (tokens.length === 0) {
      const vb = bytesOf(false, maxBytes)
      doc = fresh()
      size = vb
      finish()
      return
    }
    if (mode === 'replace') getAt(doc, tokens, i) // 目标必须已经存在
    const { parent, key } = parentOf(doc, tokens, i)
    let delta: number
    let inserted: unknown
    if (Array.isArray(parent)) {
      const at = arrayIndex(key, parent.length, mode === 'add', i)
      const oldVb = mode === 'replace' ? boundedBytes(parent[at], Number.POSITIVE_INFINITY, true) : 0
      // budget 只用来尽早放弃：容许的新值字节数不会超过 上限 - 当前 + 被换掉的旧值（+1 是逗号）
      const vb = bytesOf(true, maxBytes - size + oldVb + 1)
      delta = mode === 'replace' ? vb - oldVb : vb + (parent.length > 0 ? 1 : 0)
      if (size + delta > maxBytes) tooLarge(i, 'maxSerializedBytes', maxBytes)
      inserted = fresh()
      if (mode === 'replace') parent[at] = inserted
      else parent.splice(at, 0, inserted)
    } else {
      const had = Object.hasOwn(parent, key)
      const old = had ? parent[key] : undefined
      const oldEmitted = had && emits(old)
      const oldEntry = oldEmitted ? keyBytes(key) + 1 + boundedBytes(old, Number.POSITIVE_INFINITY) : 0
      const newEmitted = emits(value)
      const vb = newEmitted ? bytesOf(false, maxBytes - size + oldEntry + 1) : 0
      delta = (newEmitted ? keyBytes(key) + 1 + vb : 0) - oldEntry
      if (oldEmitted !== newEmitted && hasOtherEmitted(parent, key)) delta += newEmitted ? 1 : -1
      if (size + delta > maxBytes) tooLarge(i, 'maxSerializedBytes', maxBytes)
      inserted = fresh()
      parent[key] = inserted
    }
    size += delta
    finish(inserted)
  }

  /** 移除 tokens 位置的值并记账，返回被移除的值和它自己的字节数 */
  const take = (tokens: string[], i: number): { value: unknown; vb: number } => {
    if (tokens.length === 0) fail(i, 'cannot remove the whole document')
    const finish = trackBlocks(tokens, 'remove')
    const { parent, key } = parentOf(doc, tokens, i)
    let value: unknown
    let vb: number
    let delta: number
    if (Array.isArray(parent)) {
      const at = arrayIndex(key, parent.length, false, i)
      value = parent[at]
      vb = boundedBytes(value, Number.POSITIVE_INFINITY, true)
      delta = -(vb + (parent.length > 1 ? 1 : 0))
      parent.splice(at, 1)
    } else {
      if (!Object.hasOwn(parent, key)) fail(i, `path does not exist at ${key}`)
      value = parent[key]
      const had = emits(value)
      vb = had ? boundedBytes(value, Number.POSITIVE_INFINITY) : 0
      delta = had ? -(keyBytes(key) + 1 + vb) - (hasOtherEmitted(parent, key) ? 1 : 0) : 0
      delete parent[key]
    }
    size += delta
    finish()
    return { value, vb }
  }

  parsed.data.forEach((op, i) => {
    const path = parsePointer(op.path)
    switch (op.op) {
      case 'add':
        put(path, op.value, i, 'add', true)
        break
      case 'remove':
        take(path, i)
        break
      case 'replace':
        put(path, op.value, i, 'replace', true)
        break
      case 'move': {
        // RFC 6902 §4.4：from 必须存在，即使它和 path 是同一个位置（这时移动等于不变）
        if (op.path === op.from) {
          getAt(doc, path, i)
          break
        }
        if (op.path.startsWith(`${op.from}/`)) fail(i, 'cannot move a value into itself')
        const { value, vb } = take(parsePointer(op.from), i)
        put(path, value, i, 'add', false, vb)
        break
      }
      case 'copy':
        put(path, getAt(doc, parsePointer(op.from), i), i, 'add', true)
        break
      case 'test':
        if (canonical(getAt(doc, path, i)) !== canonical(op.value)) fail(i, 'test failed')
        return
    }
    if (size > maxBytes) tooLarge(i, 'maxSerializedBytes', maxBytes)
    if (registry && blocks > maxBlocks) tooLarge(i, 'maxBlocks', maxBlocks)
  })
  return doc as T
}

function blocksById(data: Pick<PageData, 'content'>, registry: BlockRegistry): Map<string, string> {
  const map = new Map<string, string>()
  walkBlocks(
    data,
    (type) => registry.get(type)?.slots ?? [],
    ({ block }) => {
      map.set(block.props.id, canonical(block))
    },
  )
  return map
}

/** 模型的补丁只许动区块列表和页面属性：/content、/root/props 本身（整体替换）及其下的位置。/contents、/root/propsX 这种前缀相同的不算。 */
const isEditablePath = (p: string): boolean => p === '/content' || p.startsWith('/content/') || p === '/root/props' || p.startsWith('/root/props/')

export interface GuardedPatchResult {
  data: PageData
  validation: PageValidation
}

/**
 * 给模型出的补丁用：套用 → 校验 → 确认锁定的区块原样还在。任何一项不过都抛 validation_failed，
 * details 里带原因，调用方据此让模型重试或告诉商户改不了。
 */
export function applyGuardedPatch(
  page: PageData,
  ops: unknown,
  registry: BlockRegistry,
  opts: { lockedBlockIds?: readonly string[] } = {},
): GuardedPatchResult {
  // 补丁来自模型，是不可信输入：先过结构校验，结构不对一律按 validation_failed 报（调用方据此重试，C4-08），不能先读 op.path 抛别的异常
  const parsed = patchSchema.safeParse(ops)
  if (!parsed.success) throw new AppError('validation_failed', 'invalid patch', { issues: parsed.error.issues })
  for (const [i, op] of parsed.data.entries()) {
    const touched = op.op === 'move' || op.op === 'copy' ? [op.path, op.from] : [op.path]
    for (const p of touched) if (!isEditablePath(p)) fail(i, 'a patch may only touch /content and /root/props')
  }
  const next = applyPatchWith(page, parsed.data, { registry })
  const validation = validatePageData(next, registry)
  if (!validation.ok || !validation.data)
    throw new AppError('validation_failed', 'patched page is not valid', { issues: validation.issues.filter((x) => x.level === 'error') })
  const locked = opts.lockedBlockIds ?? []
  if (locked.length > 0) {
    const before = blocksById(page, registry)
    const after = blocksById(validation.data, registry)
    const changed = locked.filter((id) => before.has(id) && before.get(id) !== after.get(id))
    if (changed.length > 0) throw new AppError('validation_failed', 'patch changes locked blocks', { lockedBlockIds: changed })
  }
  return { data: validation.data, validation }
}
