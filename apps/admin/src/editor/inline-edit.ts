// 行内改字（C3-09）：只能改字符串属性；id、hidden、以 _ 开头的键（_v、_variant）不许经这里改，样式只经样式网格。
import { AppError } from '@platform/core'
import type { BlockDefinition, PageData } from '@platform/sitespec'
import { findBlockById } from './tree.ts'

const isReserved = (propKey: string): boolean => propKey === 'id' || propKey === 'hidden' || propKey.startsWith('_')

export function applyInlineTextEdit(page: PageData, blockId: string, propKey: string, value: string): PageData {
  if (isReserved(propKey)) throw new AppError('validation_failed', `property ${propKey} cannot be edited inline`)
  const next = structuredClone(page)
  const block = findBlockById(next, blockId)
  if (!block) throw new AppError('not_found', `block ${blockId} not found`)
  if (typeof block.props[propKey] !== 'string') throw new AppError('validation_failed', `property ${propKey} of block ${blockId} is not plain text`)
  block.props[propKey] = value
  return next
}

// ---------------------------------------------------------------- A click on the canvas can land deeper than a block's own
// properties: a card in a list, a paragraph of an article, a slide. These work on a path into the block's properties.

type Props = Record<string, unknown>
export type PropPath = readonly (string | number)[]

/** Something a click on the canvas can change, or a confirmed fact that it cannot */
export type EditableValue =
  | { readonly kind: 'text'; readonly path: PropPath; readonly value: string }
  | { readonly kind: 'picture'; readonly path: PropPath; readonly value: string }
  | { readonly kind: 'fact'; readonly path: PropPath; readonly value: string }

export function valueAt(props: unknown, path: PropPath): unknown {
  return path.reduce<unknown>((node, key) => (node !== null && typeof node === 'object' ? (node as Props)[key] : undefined), props)
}

/** A copy of `node` with one value replaced; `undefined` takes the key out. Everything beside the path is the same object. */
export function withValueAt<T>(node: T, path: PropPath, value: unknown): T {
  const [key, ...rest] = path
  if (key === undefined) return value as T
  const copy = (Array.isArray(node) ? [...node] : { ...node }) as Props
  const next = withValueAt(copy[key], rest, value)
  if (next === undefined && !Array.isArray(node)) delete copy[key]
  else copy[key] = next
  return copy as T
}

const holdsFact = (value: unknown): boolean =>
  value !== null && typeof value === 'object' && (Object.hasOwn(value, '$fact') || Object.values(value).some(holdsFact))

const parse = (def: BlockDefinition, props: Props) => def.props.safeParse(Object.fromEntries(Object.entries(props).filter(([key]) => !isReserved(key))))
const accepts = (def: BlockDefinition, props: Props): boolean => parse(def, props).success

/** Free text takes any words; an address, an id, a color or one of a fixed set of choices does not */
const isFreeText = (def: BlockDefinition, props: Props, path: PropPath, value: string): boolean =>
  accepts(def, withValueAt(props, path, value.length > 2 ? `Q ${value}`.slice(0, value.length) : 'Q'))

/**
 * The words and pictures of a block, as stored. Saving refuses any change to a property that holds a confirmed fact
 * (assertFactBindingsUnchanged), so everything inside such a property counts as a fact.
 */
export function editableValues(def: BlockDefinition, props: Props): EditableValue[] {
  const out: EditableValue[] = []
  const visit = (value: unknown, path: PropPath, locked: boolean): void => {
    if (typeof value === 'string') {
      if (value !== '' && (locked || isFreeText(def, props, path, value))) out.push({ kind: locked ? 'fact' : 'text', path, value })
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => {
        visit(item, [...path, index], locked)
      })
    } else if (value !== null && typeof value === 'object') {
      const { assetId, $fact } = value as Props
      if (typeof $fact === 'string') out.push({ kind: 'fact', path, value: $fact })
      else if (typeof assetId === 'string' && !locked) out.push({ kind: 'picture', path, value: assetId })
      else for (const [key, item] of Object.entries(value)) visit(item, [...path, key], locked)
    }
  }
  for (const [key, value] of Object.entries(props)) if (!isReserved(key) && !(def.slots ?? []).includes(key)) visit(value, [key], holdsFact(value))
  return out
}

/** How many characters the text at this path may have, as the block's own schema says when given far too many */
export function textLimit(def: BlockDefinition, props: Props, path: PropPath): number | undefined {
  const maximumIn = (issues: unknown): number | undefined => {
    for (const issue of Array.isArray(issues) ? issues.flat() : []) {
      if (issue.code === 'too_big' && typeof issue.maximum === 'number') return issue.maximum
      const nested = maximumIn(issue.errors)
      if (nested !== undefined) return nested
    }
    return undefined
  }
  return maximumIn(parse(def, withValueAt(props, path, 'x'.repeat(100_000))).error?.issues)
}

export type PropEditResult = { ok: true; props: Props } | { ok: false; reason: 'empty' | 'fact' | 'refused' }

/** One change to a block's properties, taken only when the block accepts it */
export function applyPropEdit(def: BlockDefinition, props: Props, path: PropPath, value: unknown): PropEditResult {
  const top = String(path[0] ?? 'id')
  if (isReserved(top)) return { ok: false, reason: 'refused' }
  if (holdsFact(props[top])) return { ok: false, reason: 'fact' }
  const next = withValueAt(props, path, value)
  if (accepts(def, next)) return { ok: true, props: next }
  if (value !== '') return { ok: false, reason: 'refused' }
  // emptied: words the block can do without go away altogether
  const without = withValueAt(props, path, undefined)
  return accepts(def, without) ? { ok: true, props: without } : { ok: false, reason: 'empty' }
}
