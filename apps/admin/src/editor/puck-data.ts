// 编辑器数据进出（C3-01）：PageData 与 Puck 的 Data 同构；进出都经校验，不信任编辑器给的任何东西。
import { AppError } from '@platform/core'
import { type BlockRegistry, componentSchema, type PageData, pageDataSchema } from '@platform/sitespec'
import type { Data } from '@puckeditor/core'
import { type AnyBlock, deepEqual, findBlockById, walkAll } from './tree.ts'

export function toPuckData(page: PageData): Data {
  const { zones: _zones, ...rest } = structuredClone(page) as PageData & { zones?: unknown }
  return rest as unknown as Data
}

const RESERVED = new Set(['id', '_v', '_variant', 'hidden'])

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

export function fromPuckData(data: unknown, registry: BlockRegistry): FromPuckResult {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return { ok: false, issues: ['data must be an object'] }
  const copy = structuredClone(data) as Record<string, unknown>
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

export function assertFactBindingsUnchanged(before: PageData, after: PageData, bindings: readonly FactBinding[]): void {
  for (const b of bindings) {
    const was = findBlockById(before, b.blockId)
    const now = findBlockById(after, b.blockId)
    if (!was || !now) continue
    if (!deepEqual(was.props[b.propKey], now.props[b.propKey])) {
      throw new AppError('validation_failed', `fact binding changed: block ${b.blockId} property ${b.propKey} must stay bound to fact ${b.factId}`)
    }
  }
}

export function assertRequiredBlocksKept(_before: PageData, after: PageData, requiredBlockIds: readonly string[]): void {
  const present = new Set<string>()
  walkAll(after.content as unknown[], (b) => {
    if (typeof b.props.id === 'string') present.add(b.props.id)
  })
  const missing = requiredBlockIds.filter((id) => !present.has(id))
  if (missing.length > 0) throw new AppError('validation_failed', `required blocks missing: ${missing.join(', ')}`)
}
