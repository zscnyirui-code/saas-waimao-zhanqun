// 行内改字（C3-09）：只能改字符串属性；id、hidden、以 _ 开头的键（_v、_variant）不许经这里改，样式只经样式网格。
import { AppError } from '@platform/core'
import type { PageData } from '@platform/sitespec'
import { findBlockById } from './tree.ts'

export function applyInlineTextEdit(page: PageData, blockId: string, propKey: string, value: string): PageData {
  if (propKey === 'id' || propKey === 'hidden' || propKey.startsWith('_')) {
    throw new AppError('validation_failed', `property ${propKey} cannot be edited inline`)
  }
  const next = structuredClone(page)
  const block = findBlockById(next, blockId)
  if (!block) throw new AppError('not_found', `block ${blockId} not found`)
  if (typeof block.props[propKey] !== 'string') throw new AppError('validation_failed', `property ${propKey} of block ${blockId} is not plain text`)
  block.props[propKey] = value
  return next
}
