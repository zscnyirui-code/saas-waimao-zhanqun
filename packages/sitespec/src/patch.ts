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
export const patchSchema = z.array(patchOpSchema).max(200)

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

function addAt(doc: unknown, tokens: string[], value: unknown, index: number): unknown {
  if (tokens.length === 0) return value
  const { parent, key } = parentOf(doc, tokens, index)
  if (Array.isArray(parent)) parent.splice(arrayIndex(key, parent.length, true, index), 0, value)
  else parent[key] = value
  return doc
}

function removeAt(doc: unknown, tokens: string[], index: number): unknown {
  if (tokens.length === 0) fail(index, 'cannot remove the whole document')
  const { parent, key } = parentOf(doc, tokens, index)
  if (Array.isArray(parent)) return parent.splice(arrayIndex(key, parent.length, false, index), 1)[0]
  if (!Object.hasOwn(parent, key)) fail(index, `path does not exist at ${key}`)
  const removed = parent[key]
  delete parent[key]
  return removed
}

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, val) => (val !== null && typeof val === 'object' && !Array.isArray(val) ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : val))

/** 套用补丁，返回新文档；任何一步失败整组不生效（传入的文档不会被改） */
/** ops 是不可信输入（常来自模型）：签名收 unknown，入口先过结构校验 */
export function applyPatch<T>(document: T, ops: unknown): T {
  const parsed = patchSchema.safeParse(ops)
  if (!parsed.success) throw new AppError('validation_failed', 'invalid patch', { issues: parsed.error.issues })
  let doc: unknown = structuredClone(document)
  parsed.data.forEach((op, i) => {
    const path = parsePointer(op.path)
    switch (op.op) {
      case 'add':
        doc = addAt(doc, path, structuredClone(op.value), i)
        break
      case 'remove':
        removeAt(doc, path, i)
        break
      case 'replace':
        if (path.length === 0) doc = structuredClone(op.value)
        else {
          getAt(doc, path, i) // 目标必须已经存在
          const { parent, key } = parentOf(doc, path, i)
          if (Array.isArray(parent)) parent[arrayIndex(key, parent.length, false, i)] = structuredClone(op.value)
          else parent[key] = structuredClone(op.value)
        }
        break
      case 'move': {
        // RFC 6902 §4.4：from 必须存在，即使它和 path 是同一个位置（这时移动等于不变）
        if (op.path === op.from) {
          getAt(doc, path, i)
          break
        }
        if (op.path.startsWith(`${op.from}/`)) fail(i, 'cannot move a value into itself')
        const value = removeAt(doc, parsePointer(op.from), i)
        doc = addAt(doc, path, value, i)
        break
      }
      case 'copy':
        doc = addAt(doc, path, structuredClone(getAt(doc, parsePointer(op.from), i)), i)
        break
      case 'test':
        if (canonical(getAt(doc, path, i)) !== canonical(op.value)) fail(i, 'test failed')
        break
    }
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
export function applyGuardedPatch(page: PageData, ops: unknown, registry: BlockRegistry, opts: { lockedBlockIds?: readonly string[] } = {}): GuardedPatchResult {
  // 补丁来自模型，是不可信输入：先过结构校验，结构不对一律按 validation_failed 报（调用方据此重试，C4-08），不能先读 op.path 抛别的异常
  const parsed = patchSchema.safeParse(ops)
  if (!parsed.success) throw new AppError('validation_failed', 'invalid patch', { issues: parsed.error.issues })
  for (const [i, op] of parsed.data.entries()) {
    const touched = op.op === 'move' || op.op === 'copy' ? [op.path, op.from] : [op.path]
    for (const p of touched) if (!isEditablePath(p)) fail(i, 'a patch may only touch /content and /root/props')
  }
  const next = applyPatch(page, parsed.data)
  const validation = validatePageData(next, registry)
  if (!validation.ok || !validation.data) throw new AppError('validation_failed', 'patched page is not valid', { issues: validation.issues.filter((x) => x.level === 'error') })
  const locked = opts.lockedBlockIds ?? []
  if (locked.length > 0) {
    const before = blocksById(page, registry)
    const after = blocksById(validation.data, registry)
    const changed = locked.filter((id) => before.has(id) && before.get(id) !== after.get(id))
    if (changed.length > 0) throw new AppError('validation_failed', 'patch changes locked blocks', { lockedBlockIds: changed })
  }
  return { data: validation.data, validation }
}
