'use client'

// 素材库桌面端接上真实数据：页面读已存素材，上传走两步直传。
import { type ComponentProps, useState } from 'react'
import { AssetsDesktopWorkbench } from '@/components/desktop/catalog-assets'
import type { AssetSafety, LiveAssetGroup, LiveWorkbenchAssetItem } from './assets-live-model'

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
  safety?: AssetSafety | null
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
    safety: row.safety ?? null,
    persistedToCloud: true,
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
  if (first.status === 404 || first.status === 501) return { ok: false, storageUnconnected: true }
  if (!first.ok) return { ok: false }
  const target = (await first.json()) as { uploadUrl: string; uploadHeaders: Record<string, string> }
  const second = await fetch(target.uploadUrl, { method: 'PUT', mode: 'same-origin', headers: target.uploadHeaders, body: file })
  return { ok: second.ok }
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
