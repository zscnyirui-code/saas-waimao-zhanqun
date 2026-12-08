// 页面树的通用遍历：不依赖注册表，把任何“属性值是区块数组”的属性当作插槽。
import type { PageData } from '@platform/sitespec'

export type AnyBlock = { type: string; props: Record<string, unknown> }

export const isBlockLike = (v: unknown): v is AnyBlock =>
  v !== null && typeof v === 'object' && typeof (v as AnyBlock).type === 'string' && (v as AnyBlock).props !== null && typeof (v as AnyBlock).props === 'object'

/** 按文档顺序走遍全页区块（含插槽里的） */
export function walkAll(content: readonly unknown[], visit: (block: AnyBlock) => void): void {
  for (const item of content) {
    if (!isBlockLike(item)) continue
    visit(item)
    for (const value of Object.values(item.props)) if (Array.isArray(value)) walkAll(value, visit)
  }
}

export function findBlockById(page: Pick<PageData, 'content'>, id: string): AnyBlock | undefined {
  let found: AnyBlock | undefined
  walkAll(page.content as unknown[], (b) => {
    if (found === undefined && b.props.id === id) found = b
  })
  return found
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  return ka.every((k) => Object.hasOwn(b, k) && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}
