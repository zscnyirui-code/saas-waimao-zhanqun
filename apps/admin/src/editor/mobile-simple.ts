// 手机简易模式（C3-02）：只对 content 顶层区块做上移、下移、隐藏，纯函数。
import { AppError } from '@platform/core'
import type { BlockRegistry, PageData } from '@platform/sitespec'
import { type EditorMediaAsset, evaluateFactualPhotoSelection, isFactualPhotoSlot } from './factual-photo-guard.ts'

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
  if (nowHidden) {
    delete block.props.hidden
  } else {
    block.props.hidden = true
  }
  return next
}

/** 识别区块在手机简易模式下可更换主图的实拍位字段名（如 Hero.media、Image.image） */
export function factualPhotoFieldOf(block: { type: string; props: Record<string, unknown> }): string | null {
  for (const key of Object.keys(block.props)) {
    if (key === 'id' || key === '_v' || key === 'hidden') continue
    if (isFactualPhotoSlot({ blockType: block.type, fieldName: key })) return key
  }
  return null
}

/** 手机简易模式更换主图：先经实拍位守卫校验来源，AI 合成图将被拦截 */
export function applyBlockImageEdit(page: PageData, blockId: string, fieldName: string, asset: EditorMediaAsset, locale: 'zh-CN' | 'en' = 'zh-CN'): PageData {
  const i = indexOf(page, blockId)
  const next = structuredClone(page)
  const block = tops(next)[i] as Top
  const factualPhotoSlot = isFactualPhotoSlot({ blockType: block.type, fieldName })
  const decision = evaluateFactualPhotoSelection({ factualPhotoSlot, asset, locale, surface: 'mobile' })
  if (!decision.allowed) {
    throw new AppError('validation_failed', decision.detail)
  }
  const cur = block.props[fieldName]
  // never the label: it is the file name, and the description is public
  const ownAlt = asset.alt ?? ''
  if (fieldName === 'media') {
    const existing = cur && typeof cur === 'object' && !Array.isArray(cur) ? (cur as Record<string, unknown>) : {}
    const existingImg = existing.image && typeof existing.image === 'object' ? (existing.image as { alt?: string }) : undefined
    block.props[fieldName] = { kind: 'image', image: { assetId: asset.assetId, alt: ownAlt || existingImg?.alt || '' } }
  } else {
    const existingImg = cur && typeof cur === 'object' && !Array.isArray(cur) ? (cur as { alt?: string }) : undefined
    block.props[fieldName] = { assetId: asset.assetId, alt: ownAlt || existingImg?.alt || '' }
  }
  return next
}

export type MobileSaveStatus =
  | { kind: 'idle' }
  | { kind: 'saving'; summary?: string }
  | { kind: 'saved'; version?: number; savedAt?: string; summary?: string }
  | { kind: 'conflict'; version: number }
  | { kind: 'error'; message: string }

export interface MobileSaveDescriptor {
  kind: MobileSaveStatus['kind']
  badge: string
  title: string
  hint: string
  role: 'status' | 'alert'
  live: 'off' | 'polite' | 'assertive'
}

/** 手机端保存状态反馈（对齐 Figma 2279:154135 保存中 / 237:52170 已保存，及 mwg accessibility live-region 规则） */
export function describeMobileSaveState(status: MobileSaveStatus, locale: 'zh-CN' | 'en'): MobileSaveDescriptor {
  const zh = locale !== 'en'
  switch (status.kind) {
    case 'saving':
      return {
        kind: 'saving',
        badge: zh ? '保存中' : 'Saving',
        title: zh ? '正在保存…' : 'Saving…',
        hint: zh
          ? '停止输入 2 秒后自动保存；继续修改会重新计时，只保存最后一次内容。'
          : 'Auto-saves 2 seconds after you stop typing; further edits reset the timer so only the latest version is saved.',
        role: 'status',
        live: 'off',
      }
    case 'saved': {
      const hint = status.savedAt
        ? zh
          ? `已自动保存到草稿（${status.savedAt}）。重新打开编辑器会回到这里。`
          : `Auto-saved to draft (${status.savedAt}). Reopening the editor returns here.`
        : status.version !== undefined
          ? zh
            ? `已保存到草稿（第 ${status.version} 版）。重新打开编辑器会回到这里。`
            : `Saved to draft (version ${status.version}). Reopening the editor returns here.`
          : zh
            ? '已自动保存到草稿。重新打开编辑器会回到这里。'
            : 'Auto-saved to draft. Reopening the editor returns here.'
      return {
        kind: 'saved',
        badge: zh ? '已保存' : 'Saved',
        title: zh ? '草稿已保存' : 'Draft saved',
        hint,
        role: 'status',
        live: 'polite',
      }
    }
    case 'conflict':
      return {
        kind: 'conflict',
        badge: zh ? '版本冲突' : 'Conflict',
        title: zh ? '保存遇到冲突' : 'Save conflict',
        hint: zh
          ? `别人刚保存了新版本（第 ${status.version} 版），请刷新后再改。`
          : `Someone just saved a newer version (version ${status.version}). Please refresh before editing.`,
        role: 'alert',
        live: 'assertive',
      }
    case 'error':
      return {
        kind: 'error',
        badge: zh ? '保存失败' : 'Save failed',
        title: zh ? '未能保存草稿' : 'Could not save draft',
        hint: status.message,
        role: 'alert',
        live: 'assertive',
      }
    default:
      return {
        kind: 'idle',
        badge: '',
        title: '',
        hint: '',
        role: 'status',
        live: 'off',
      }
  }
}
