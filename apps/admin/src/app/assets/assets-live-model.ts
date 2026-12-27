import type { Attributes, ReactElement, ReactNode } from 'react'

declare module 'react' {
  function createElement<P extends { children: ReactNode }>(
    type: (props: P) => ReactNode | Promise<ReactNode>,
    props: (Attributes & Omit<P, 'children'>) | null,
    ...children: [ReactNode, ...ReactNode[]]
  ): ReactElement<P>
}

import type { CatalogLocale } from '@/components/desktop/catalog-data'
import { formatStorageBytes } from '@/components/desktop/catalog-data'

export const LIVE_ASSET_GROUP_KEYS = ['all', 'product', 'factory', 'certificate', 'video'] as const
export type LiveAssetGroupFilterKey = (typeof LIVE_ASSET_GROUP_KEYS)[number]
export type LiveAssetGroup = Exclude<LiveAssetGroupFilterKey, 'all'>

export const LIVE_ASSET_SORT_FIELDS = ['default', 'name', 'size', 'updatedAt'] as const
export type LiveAssetSortField = (typeof LIVE_ASSET_SORT_FIELDS)[number]

export type LiveAssetOrigin = 'UPLOADED' | 'AI_GENERATED' | 'LICENSED_STOCK'

export interface AssetSafety {
  state: 'waiting' | 'unchecked' | 'passed' | 'virus' | 'disguised' | 'refused'
  signature?: string
}

const SAFETY_TEXT: Record<CatalogLocale, Record<AssetSafety['state'], string> & { label: string }> = {
  en: {
    label: 'Safety check',
    waiting: 'Waiting for the safety check',
    unchecked: 'Could not be checked',
    passed: 'Passed the safety check',
    virus: 'Refused: a virus was found ({signature})',
    disguised: 'Refused: the content does not match the file type',
    refused: 'Refused by the safety check',
  },
  'zh-CN': {
    label: '安全检查',
    waiting: '等待安全检查',
    unchecked: '无法完成安全检查',
    passed: '已通过安全检查',
    virus: '已拒绝：发现病毒（{signature}）',
    disguised: '已拒绝：文件内容与类型不符',
    refused: '已拒绝：未通过安全检查',
  },
}

export const safetyLabel = (locale: CatalogLocale) => SAFETY_TEXT[locale].label
export const safetyText = (safety: AssetSafety, locale: CatalogLocale) => SAFETY_TEXT[locale][safety.state].replace('{signature}', () => safety.signature ?? '')
export const safetyTone = ({ state }: AssetSafety) => (state === 'waiting' || state === 'passed' ? 'text-ink-muted' : 'text-danger')

export interface LiveWorkbenchAssetItem {
  safety?: AssetSafety | null
  id: string
  name: string
  group: LiveAssetGroup
  mimeType: string
  sizeBytes: number
  updatedAt: string
  origin?: LiveAssetOrigin
  usedCount?: number
  fingerprint?: string
  folderName?: string | null
  persistedToCloud?: boolean
  thumbnailUrl?: string | null
}

export interface AssetsUploadResult {
  ok: boolean
  reason?: string
  storageUnconnected?: boolean
  persistedId?: string
}

export type UploadQueueStatus = 'uploading' | 'uploaded' | 'staged_local' | 'duplicate' | 'failed' | 'rejected'

export interface UploadQueueItem {
  queueId: string
  file: File
  fileName: string
  sizeBytes: number
  mimeType: string
  group: LiveAssetGroup
  // 首次上传时选中的文件夹；重试沿用它
  folderName?: string
  fingerprint: string
  status: UploadQueueStatus
  progress: number
  message: string
  matchedAssetId?: string
}

export interface ParsedStorageUsage {
  assetBytes: string
  renditionBytes: string
  totalBytes: string
  assetCount: number | null
}

export type LiveStorageViewState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: ParsedStorageUsage }
  | { kind: 'error'; reason: 'login' | 'forbidden' | 'unavailable' }

export const DEFAULT_ASSET_MAX_FILE_BYTES = 50 * 1024 * 1024

const DECIMAL_UINT_RE = /^(0|[1-9][0-9]*)$/

const ALLOWED_EXTENSION_TO_MIME: Readonly<Record<string, readonly string[]>> = {
  '.jpg': ['image/jpeg'],
  '.jpeg': ['image/jpeg'],
  '.png': ['image/png'],
  '.webp': ['image/webp'],
  '.pdf': ['application/pdf'],
  '.mp4': ['video/mp4'],
}

const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'video/mp4'])

export interface LiveAssetsCopy {
  subtitleLoading: string
  subtitleUnavailable: string
  storageSectionTitle: string
  storageLoading: string
  storageTotalLabel: string
  storageOriginalLabel: string
  storageRenditionLabel: string
  storageCountLabel: string
  storageCountSuffix: string
  refreshStorage: string
  retryStorage: string
  signInAgain: string
  errorLogin: string
  errorForbidden: string
  errorUnavailable: string
  targetGroupLabel: string
  sortFieldLabel: string
  sortFields: Record<LiveAssetSortField, string>
  sortAsc: string
  sortDesc: string
  groups: Record<LiveAssetGroupFilterKey, string>
  origins: Record<LiveAssetOrigin, string>
  cloudPersistedBadge: string
  localStagedBadge: string
  highlightedBadge: string
  viewDetailAction: string
  queueTitle: string
  retryFailedOnly: string
  clearFinishedQueue: string
  locateOriginal: string
  duplicateNotice: string
  storageUnconnectedNotice: string
  uploadSuccessNotice: string
  uploadInProgressNotice: string
  uploadFailedDefault: string
  invalidFormatReason: string
  emptyFileReason: string
  oversizeReasonPrefix: string
  statusLabels: Record<UploadQueueStatus, string>
  liveEmptyTitle: string
  liveEmptyBody: string
  listColumns: {
    name: string
    group: string
    origin: string
    size: string
    updatedAt: string
    actions: string
  }
  detailFields: {
    fileName: string
    group: string
    origin: string
    size: string
    updatedAt: string
    folder: string
    noFolder: string
    persistence: string
  }
  foldersLabel: string
}

export const LIVE_ASSETS_COPY: Record<CatalogLocale, LiveAssetsCopy> = {
  'zh-CN': {
    subtitleLoading: '正在读取实时存储用量… 上传时自动去除照片 GPS 等隐私信息；AI 生成素材强制保留来源标签。',
    subtitleUnavailable: '实时存储用量暂不可读取。上传时自动去除照片 GPS 等隐私信息；AI 生成素材强制保留来源标签。',
    storageSectionTitle: '实时存储用量概览',
    storageLoading: '正在读取实时存储用量与素材统计…',
    storageTotalLabel: '已用总存储',
    storageOriginalLabel: '原始素材字节',
    storageRenditionLabel: '派生规格字节',
    storageCountLabel: '当前素材数量',
    storageCountSuffix: '项',
    refreshStorage: '刷新用量',
    retryStorage: '重试读取',
    signInAgain: '重新登录',
    errorLogin: '登录会话已失效，请重新登录后读取实时存储用量。',
    errorForbidden: '当前账号无权读取商户素材存储用量。',
    errorUnavailable: '存储用量服务暂时不可用，请点击重试读取；系统不会伪造零字节结果。',
    targetGroupLabel: '上传归入分组',
    sortFieldLabel: '排序方式',
    sortFields: {
      default: '默认顺序',
      name: '文件名',
      size: '大小',
      updatedAt: '时间',
    },
    sortAsc: '升序',
    sortDesc: '降序',
    groups: {
      all: '全部',
      product: '产品图',
      factory: '工厂实景',
      certificate: '认证文档',
      video: '视频',
    },
    origins: {
      UPLOADED: '实拍上传',
      AI_GENERATED: 'AI 生成',
      LICENSED_STOCK: '授权图库',
    },
    cloudPersistedBadge: '已写入云端目录',
    localStagedBadge: '仅本地预检（未写入云端）',
    highlightedBadge: '已定位原素材',
    viewDetailAction: '查看详情',
    queueTitle: '上传预检与传输队列',
    retryFailedOnly: '仅重试失败项',
    clearFinishedQueue: '清空已完成记录',
    locateOriginal: '定位原素材',
    duplicateNotice: '已存在相同素材，无需重复上传',
    storageUnconnectedNotice: '对象存储未接入，当前仅完成本地预检，尚未写入云端',
    uploadSuccessNotice: '素材预检通过并已完成入库',
    uploadInProgressNotice: '正在执行预检与传输…',
    uploadFailedDefault: '素材上传失败，请点击“仅重试失败项”重新尝试。',
    invalidFormatReason: '不支持的文件格式，仅支持 JPG / PNG / WebP / PDF（MP4 暂时无法入库）。',
    emptyFileReason: '文件内容为空，无法入库。',
    oversizeReasonPrefix: '单文件超出大小上限：最大允许 ',
    statusLabels: {
      uploading: '传输中',
      uploaded: '已完成',
      staged_local: '本地预检',
      duplicate: '重复拦截',
      failed: '传输失败',
      rejected: '预检未通过',
    },
    liveEmptyTitle: '当前筛选下暂无匹配素材',
    liveEmptyBody: '可切换其他素材分组，或拖入 JPG / PNG / WebP / PDF 文件上传。',
    listColumns: {
      name: '文件名',
      group: '素材分组',
      origin: '来源标注',
      size: '大小',
      updatedAt: '更新时间',
      actions: '操作',
    },
    detailFields: {
      fileName: '文件名称',
      group: '所属分组',
      origin: '来源标记',
      size: '文件大小',
      updatedAt: '更新时间',
      folder: '所属文件夹',
      noFolder: '默认根目录',
      persistence: '存储状态',
    },
    foldersLabel: '已建文件夹：',
  },
  en: {
    subtitleLoading: 'Reading live storage usage… GPS and private photo metadata are stripped on upload; AI visuals keep mandatory provenance labels.',
    subtitleUnavailable: 'Live storage usage is currently unavailable. GPS and private metadata are stripped on upload; AI visuals keep provenance labels.',
    storageSectionTitle: 'Live storage usage overview',
    storageLoading: 'Loading live storage usage and asset totals…',
    storageTotalLabel: 'Total storage used',
    storageOriginalLabel: 'Original asset bytes',
    storageRenditionLabel: 'Rendition bytes',
    storageCountLabel: 'Asset count',
    storageCountSuffix: 'items',
    refreshStorage: 'Refresh usage',
    retryStorage: 'Retry',
    signInAgain: 'Sign in again',
    errorLogin: 'Your session has expired. Sign in again to read live storage usage.',
    errorForbidden: 'Your account does not have permission to read merchant asset storage usage.',
    errorUnavailable: 'Storage usage is temporarily unavailable. Retry shortly; zero bytes are never fabricated.',
    targetGroupLabel: 'Upload group',
    sortFieldLabel: 'Sort by',
    sortFields: {
      default: 'Default order',
      name: 'File name',
      size: 'Size',
      updatedAt: 'Updated time',
    },
    sortAsc: 'Ascending',
    sortDesc: 'Descending',
    groups: {
      all: 'All',
      product: 'Product photos',
      factory: 'Factory scenes',
      certificate: 'Certification docs',
      video: 'Videos',
    },
    origins: {
      UPLOADED: 'Uploaded original',
      AI_GENERATED: 'AI generated',
      LICENSED_STOCK: 'Licensed stock',
    },
    cloudPersistedBadge: 'Stored in cloud catalog',
    localStagedBadge: 'Local preflight only (not in cloud)',
    highlightedBadge: 'Located match',
    viewDetailAction: 'View details',
    queueTitle: 'Upload preflight & transfer queue',
    retryFailedOnly: 'Retry failed only',
    clearFinishedQueue: 'Clear finished',
    locateOriginal: 'Locate existing asset',
    duplicateNotice: 'Identical asset already exists — no duplicate upload needed',
    storageUnconnectedNotice: 'Object storage is not connected. Local preflight completed only; not written to cloud storage.',
    uploadSuccessNotice: 'Preflight passed and asset stored',
    uploadInProgressNotice: 'Running preflight and transfer…',
    uploadFailedDefault: 'Asset upload failed. Use Retry failed only to try again.',
    invalidFormatReason: 'Unsupported file format. Only JPG / PNG / WebP / PDF are stored (MP4 cannot be stored yet).',
    emptyFileReason: 'Empty files cannot be uploaded.',
    oversizeReasonPrefix: 'File exceeds single-file size limit: maximum ',
    statusLabels: {
      uploading: 'Uploading',
      uploaded: 'Completed',
      staged_local: 'Local preflight',
      duplicate: 'Duplicate skipped',
      failed: 'Upload failed',
      rejected: 'Preflight rejected',
    },
    liveEmptyTitle: 'No matching assets in this group',
    liveEmptyBody: 'Switch to another asset group or drop JPG / PNG / WebP / PDF files to upload.',
    listColumns: {
      name: 'File name',
      group: 'Group',
      origin: 'Origin label',
      size: 'Size',
      updatedAt: 'Updated time',
      actions: 'Actions',
    },
    detailFields: {
      fileName: 'File name',
      group: 'Asset group',
      origin: 'Origin badge',
      size: 'File size',
      updatedAt: 'Updated at',
      folder: 'Folder',
      noFolder: 'Root directory',
      persistence: 'Storage state',
    },
    foldersLabel: 'Created folders: ',
  },
}

export function parseStorageUsagePayload(raw: unknown): ParsedStorageUsage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const { assetBytes, renditionBytes, totalBytes, assetCount } = record
  if (typeof assetBytes !== 'string' || !DECIMAL_UINT_RE.test(assetBytes)) return null
  if (typeof renditionBytes !== 'string' || !DECIMAL_UINT_RE.test(renditionBytes)) return null
  if (typeof totalBytes !== 'string' || !DECIMAL_UINT_RE.test(totalBytes)) return null

  let parsedCount: number | null = null
  if (typeof assetCount === 'number' && Number.isInteger(assetCount) && assetCount >= 0) {
    parsedCount = assetCount
  } else if (typeof assetCount === 'string' && DECIMAL_UINT_RE.test(assetCount)) {
    const asNum = Number(assetCount)
    if (Number.isSafeInteger(asNum)) parsedCount = asNum
  }

  return {
    assetBytes,
    renditionBytes,
    totalBytes,
    assetCount: parsedCount,
  }
}

export function formatDecimalBytes(decimalBytes: string): string {
  if (!DECIMAL_UINT_RE.test(decimalBytes)) return '0 B'
  const raw = BigInt(decimalBytes)
  if (raw <= 0n) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'] as const
  let unitIdx = 0
  let divisor = 1n
  while (unitIdx < units.length - 1 && raw >= divisor * 1024n) {
    divisor *= 1024n
    unitIdx += 1
  }
  if (unitIdx === 0) return `${raw.toString()} B`
  const tenths = (raw * 10n + divisor / 2n) / divisor
  const whole = tenths / 10n
  const frac = tenths % 10n
  return `${whole.toString()}.${frac.toString()} ${units[unitIdx]}`
}

function getFileExtension(fileName: string): string {
  const trimmed = fileName.trim().toLowerCase()
  const dot = trimmed.lastIndexOf('.')
  return dot >= 0 ? trimmed.slice(dot) : ''
}

export function inferAssetGroupFromFile(fileName: string, mimeType: string, preferredImageGroup: LiveAssetGroup): LiveAssetGroup {
  const ext = getFileExtension(fileName)
  const mime = mimeType.trim().toLowerCase()
  if (mime === 'application/pdf' || ext === '.pdf') return 'certificate'
  if (mime === 'video/mp4' || ext === '.mp4') return 'video'
  if (preferredImageGroup === 'factory') return 'factory'
  return 'product'
}

export function validateAssetFilePreflight(
  file: Pick<File, 'name' | 'size' | 'type'>,
  maxFileSizeBytes: number,
  copy: LiveAssetsCopy,
): { ok: true; normalizedMime: string } | { ok: false; reason: string } {
  const ext = getFileExtension(file.name)
  const mime = (file.type || '').trim().toLowerCase()
  const allowedMimesForExt = ext ? ALLOWED_EXTENSION_TO_MIME[ext] : undefined

  if (ext && !allowedMimesForExt) {
    return { ok: false, reason: copy.invalidFormatReason }
  }
  if (mime && !ALLOWED_MIMES.has(mime)) {
    return { ok: false, reason: copy.invalidFormatReason }
  }
  if (allowedMimesForExt && mime && !allowedMimesForExt.includes(mime)) {
    return { ok: false, reason: copy.invalidFormatReason }
  }
  if (!allowedMimesForExt && !mime) {
    return { ok: false, reason: copy.invalidFormatReason }
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, reason: copy.emptyFileReason }
  }
  if (file.size > maxFileSizeBytes) {
    return { ok: false, reason: `${copy.oversizeReasonPrefix}${formatStorageBytes(maxFileSizeBytes)}` }
  }

  const normalizedMime = mime || allowedMimesForExt?.[0] || 'application/octet-stream'
  return { ok: true, normalizedMime }
}

function fallbackDigestHex(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] ?? 0
    h1 ^= b
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 ^= b + (i & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0
  }
  return `fnv-${bytes.length.toString(16)}-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}

export async function computeFileFingerprint(file: File): Promise<string> {
  let buffer: ArrayBuffer | null = null
  try {
    if (typeof file.arrayBuffer === 'function') {
      buffer = await file.arrayBuffer()
    } else {
      buffer = await new Response(file).arrayBuffer()
    }
  } catch {
    buffer = null
  }
  if (!buffer) return ''

  const bytes = new Uint8Array(buffer)
  try {
    if (globalThis.crypto?.subtle?.digest) {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
    }
  } catch {
    // WebCrypto unavailable in constrained test environment; fall back to deterministic byte hash.
  }
  return fallbackDigestHex(bytes)
}

export function findDuplicateAsset(
  candidate: { name: string; sizeBytes: number; fingerprint: string },
  existingAssets: readonly LiveWorkbenchAssetItem[],
): LiveWorkbenchAssetItem | undefined {
  const normalizedName = candidate.name.trim().toLowerCase()
  return existingAssets.find((asset) => {
    if (candidate.fingerprint && asset.fingerprint && asset.fingerprint === candidate.fingerprint) {
      return true
    }
    return asset.name.trim().toLowerCase() === normalizedName && asset.sizeBytes === candidate.sizeBytes
  })
}

export function filterAndSortLiveAssets(
  items: readonly LiveWorkbenchAssetItem[],
  groupFilter: LiveAssetGroupFilterKey,
  sortField: LiveAssetSortField,
  sortDirection: 'asc' | 'desc',
): LiveWorkbenchAssetItem[] {
  const filtered = groupFilter === 'all' ? [...items] : items.filter((item) => item.group === groupFilter)
  if (sortField === 'default') return filtered

  const factor = sortDirection === 'asc' ? 1 : -1
  filtered.sort((a, b) => {
    if (sortField === 'name') {
      return a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }) * factor
    }
    if (sortField === 'size') {
      return (a.sizeBytes - b.sizeBytes) * factor
    }
    const ta = Date.parse(a.updatedAt) || 0
    const tb = Date.parse(b.updatedAt) || 0
    return (ta - tb) * factor
  })
  return filtered
}
