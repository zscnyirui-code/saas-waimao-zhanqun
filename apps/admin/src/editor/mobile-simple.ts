// 手机简易模式（C3-02）：只对 content 顶层区块做上移、下移、隐藏，纯函数。
import { AppError } from '@platform/core'
import type { BlockRegistry, PageData } from '@platform/sitespec'

export interface SimpleBlockRow {
  id: string
  type: string
  label: string
  hidden: boolean
  required: boolean
}

type Top = { type: string; props: Record<string, unknown> }
const tops = (page: PageData): Top[] => page.content as unknown as Top[]

export function listBlocks(page: PageData, registry: BlockRegistry, locale: 'zh-CN' | 'en', requiredBlockIds: readonly string[] = []): SimpleBlockRow[] {
  return tops(page).map((b) => ({
    id: String(b.props.id),
    type: b.type,
    label: registry.get(b.type)?.label[locale] ?? b.type,
    hidden: b.props.hidden === true,
    required: requiredBlockIds.includes(String(b.props.id)),
  }))
}

const indexOf = (page: PageData, id: string): number => {
  const i = tops(page).findIndex((b) => b.props.id === id)
  if (i < 0) throw new AppError('not_found', `block ${id} not found`)
  return i
}

export function moveBlock(page: PageData, blockId: string, direction: 'up' | 'down'): PageData {
  const i = indexOf(page, blockId)
  const next = structuredClone(page)
  const j = direction === 'up' ? i - 1 : i + 1
  const list = tops(next)
  if (j < 0 || j >= list.length) return next
  const a = list[i] as Top
  list[i] = list[j] as Top
  list[j] = a
  return next
}

export function toggleHidden(page: PageData, blockId: string, requiredBlockIds: readonly string[]): PageData {
  const i = indexOf(page, blockId)
  const next = structuredClone(page)
  const block = tops(next)[i] as Top
  const nowHidden = block.props.hidden === true
  if (!nowHidden && requiredBlockIds.includes(blockId)) throw new AppError('validation_failed', `block ${blockId} is required and cannot be hidden`)
  block.props.hidden = !nowHidden
  return next
}
