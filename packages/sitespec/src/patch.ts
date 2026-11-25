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

export const patchOpSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('add'), path: pointer, value: z.unknown() }),
  z.strictObject({ op: z.literal('remove'), path: pointer }),
  z.strictObject({ op: z.literal('replace'), path: pointer, value: z.unknown() }),
  z.strictObject({ op: z.literal('move'), from: pointer, path: pointer }),
  z.strictObject({ op: z.literal('copy'), from: pointer, path: pointer }),
  z.strictObject({ op: z.literal('test'), path: pointer, value: z.unknown() }),
])
export type PatchOp = z.infer<typeof patchOpSchema>
export const patchSchema = z.array(patchOpSchema).min(1).max(200)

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
export function applyPatch<T>(document: T, ops: readonly PatchOp[]): T {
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
        if (op.path === op.from) break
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

export interface GuardedPatchResult {
  data: PageData
  validation: PageValidation
}

/**
 * 给模型出的补丁用：套用 → 校验 → 确认锁定的区块原样还在。任何一项不过都抛 validation_failed，
 * details 里带原因，调用方据此让模型重试或告诉商户改不了。
 */
export function applyGuardedPatch(page: PageData, ops: readonly PatchOp[], registry: BlockRegistry, opts: { lockedBlockIds?: readonly string[] } = {}): GuardedPatchResult {
  for (const [i, op] of ops.entries()) {
    const touched = [op.path, 'from' in op ? op.from : null].filter((p): p is string => p !== null)
    for (const p of touched) if (!(p.startsWith('/content') || p.startsWith('/root/props/'))) fail(i, 'a patch may only touch /content and /root/props')
  }
  const next = applyPatch(page, ops)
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
