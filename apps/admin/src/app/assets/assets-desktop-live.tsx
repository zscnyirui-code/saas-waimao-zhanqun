'use client'

// 素材库桌面端接上真实数据：页面读已存素材，上传走两步直传。
import { type ComponentProps, useState } from 'react'
import { AssetsDesktopWorkbench } from '@/components/desktop/catalog-assets'
import type { LiveAssetGroup, LiveWorkbenchAssetItem } from './assets-live-model'
import uploadEn from './direct-upload/messages.en.json'
import uploadZhCN from './direct-upload/messages.zh-CN.json'

type Props = ComponentProps<typeof AssetsDesktopWorkbench>

export interface StoredAsset {
  id: string
  fileName: string
  group: string | null
  folderName?: string | null
  mimeType: string
  sizeBytes: number
  createdAtIso: string
  origin: string
  usedCount: number
  sha256: string
  thumbnailUrl: string | null
  scanRefused?: boolean
}

function toLive(row: StoredAsset): LiveWorkbenchAssetItem {
  const group: LiveAssetGroup = row.mimeType.startsWith('video/')
    ? 'video'
    : row.group === 'factory' || row.group === 'certificate'
      ? row.group
      : row.mimeType === 'application/pdf'
        ? 'certificate'
        : 'product'
  return {
    id: row.id,
    name: row.fileName,
    group,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    updatedAt: row.createdAtIso,
    origin: row.origin.startsWith('AI_') ? 'AI_GENERATED' : row.origin === 'LICENSED_STOCK' ? 'LICENSED_STOCK' : 'UPLOADED',
    usedCount: row.usedCount,
    fingerprint: row.sha256,
    thumbnailUrl: row.thumbnailUrl,
    persistedToCloud: true,
    scanRefused: row.scanRefused,
    folderName: row.folderName ?? null,
  }
}

const upload = async (file: File, group: LiveAssetGroup, locale: string, folderName?: string) => {
  if (file.type === 'video/mp4') return { ok: false, reason: locale === 'en' ? 'MP4 cannot be stored yet.' : 'MP4 暂时无法入库。' }
  const first = await fetch('/api/merchant/assets/uploads', {
    method: 'POST',
    mode: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      group: group === 'video' ? 'general' : group,
      originKind: 'uploaded',
      ...(folderName ? { folderName } : {}),
    }),
  })
  const virus = async (res: Response) =>
    res.status === 422 && ((await res.json().catch(() => null)) as { reason?: unknown } | null)?.reason === 'virus_found'
      ? { ok: false, refused: true, reason: (locale === 'en' ? uploadEn : uploadZhCN).queue.virusFound }
      : null
  if (first.status === 404 || first.status === 501) return { ok: false, storageUnconnected: true }
  if (!first.ok) return (await virus(first)) ?? { ok: false }
  const target = (await first.json()) as { uploadUrl: string; uploadHeaders: Record<string, string> }
  const second = await fetch(target.uploadUrl, { method: 'PUT', mode: 'same-origin', headers: target.uploadHeaders, body: file })
  // 415：文件字节与声明的类型不符（改了扩展名等），说清原因而不是让人反复重试
  if (second.status === 415)
    return {
      ok: false,
      reason:
        locale === 'en'
          ? 'The file content does not match its type, so nothing was stored. Choose a real JPG / PNG / WebP / PDF file.'
          : '文件内容与类型不符，未保存任何内容。请选择真正的 JPG / PNG / WebP / PDF 文件。',
    }
  return (await virus(second)) ?? { ok: second.ok }
}

export function AssetsDesktopLive({ stored, ...props }: Props & { stored: readonly StoredAsset[] }) {
  const [items] = useState(() => (stored.length > 0 ? stored.map(toLive) : undefined))
  return (
    <AssetsDesktopWorkbench
      {...props}
      initialAssets={items}
      onUploadFile={props.liveStorage ? (file, { group, folderName }) => upload(file, group, props.locale, folderName) : undefined}
    />
  )
}
