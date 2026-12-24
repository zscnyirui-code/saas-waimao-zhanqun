// 素材签名直传预检、队列重试筛选、持久化目录归一化、开放语种替代文本校验与实拍位硬拦截纯同构模型（零客户端指令、零副作用）。
import type { EnabledAdminLocale } from '@platform/i18n'
import { type AssetOriginKind, evaluateFactualPhotoSelection, isFactualPhotoSlot } from '@/editor/factual-photo-guard'

export const DEFAULT_DIRECT_UPLOAD_MAX_BYTES = 20 * 1024 * 1024
export const ALT_TEXT_MAX_LENGTH = 240

export const OPEN_ALT_LOCALES = ['en', 'zh-CN', 'zh-TW'] as const
export type OpenAltLocale = (typeof OPEN_ALT_LOCALES)[number]

export const DIRECT_UPLOAD_ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/svg+xml', 'application/pdf'] as const
export type DirectAllowedMimeType = (typeof DIRECT_UPLOAD_ALLOWED_MIME_TYPES)[number]

export const DIRECT_ASSET_ORIGIN_KINDS = ['uploaded', 'ai_generated', 'licensed_stock'] as const
export type DirectAssetOriginKind = (typeof DIRECT_ASSET_ORIGIN_KINDS)[number]

export const DIRECT_ASSET_GROUPS = ['product', 'factory', 'certificate', 'general'] as const
export type DirectAssetGroup = (typeof DIRECT_ASSET_GROUPS)[number]

export const DIRECT_UPLOAD_QUEUE_STATES = ['queued', 'uploading', 'ingested', 'failed', 'rejected'] as const
export type DirectUploadQueueState = (typeof DIRECT_UPLOAD_QUEUE_STATES)[number]

export const TARGET_BINDING_SLOTS = ['product_main_photo', 'factory_workshop_photo', 'ambient_banner_scene'] as const
export type TargetBindingSlot = (typeof TARGET_BINDING_SLOTS)[number]

export type AssetShortRefPrefix = 'AST' | 'UPL' | 'TEN' | 'USR' | 'REF'
export type DirectFilePreflightErrorCode = 'EMPTY_FILE' | 'DISALLOWED_FILE_TYPE' | 'MIME_EXTENSION_MISMATCH' | 'FILE_TOO_LARGE'
export type AltTextValidationErrorCode = 'ALT_REQUIRED' | 'ALT_TOO_LONG'

export const DIRECT_ASSET_UPLOAD_ENDPOINTS = {
  assetsList: '/api/merchant/assets',
  createUpload: '/api/merchant/assets/uploads',
  assetAltByLocale: (assetId: string, locale: OpenAltLocale): string => `/api/merchant/assets/${encodeURIComponent(assetId)}/alt/${encodeURIComponent(locale)}`,
  storageUsageHref: '/assets/usage',
  assetsHomeHref: '/assets',
} as const

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

const ALLOWED_EXTENSION_TO_MIMES: Readonly<Record<string, readonly DirectAllowedMimeType[]>> = {
  '.jpg': ['image/jpeg'],
  '.jpeg': ['image/jpeg'],
  '.png': ['image/png'],
  '.webp': ['image/webp'],
  '.svg': ['image/svg+xml'],
  '.pdf': ['application/pdf'],
}

const ALLOWED_MIME_SET = new Set<string>(DIRECT_UPLOAD_ALLOWED_MIME_TYPES)
const OPEN_ALT_LOCALE_SET = new Set<string>(OPEN_ALT_LOCALES)

const UNCONNECTED_ERROR_CODES = new Set([
  'CATALOG_UNCONNECTED',
  'STORAGE_UNCONNECTED',
  'OBJECT_STORAGE_NOT_CONFIGURED',
  'STORAGE_NOT_CONNECTED',
  'NOT_IMPLEMENTED',
  'not_implemented',
])

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).toUpperCase().padStart(8, '0')
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function toShortAssetRef(rawId: string, prefix: AssetShortRefPrefix = 'AST'): string {
  const cleaned = String(rawId ?? '').trim()
  if (!cleaned) return `${prefix}-00000000`
  return `${prefix}-${fnv1aHex(cleaned.toLowerCase())}`
}

export function redactRawUuids(value: string, prefix: AssetShortRefPrefix = 'AST'): string {
  if (!value) return ''
  return String(value).replace(RAW_UUID_GLOBAL_RE, (matched) => toShortAssetRef(matched, prefix))
}

export function buildDirectUploadScopeKey(tenantId: string, userId: string, locale: string): string {
  return `direct-upload-scope-${fnv1aHex(`${tenantId}:${userId}:${locale}`)}`
}

export function formatAssetBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB'] as const
  let val = bytes
  let idx = 0
  while (idx < units.length - 1 && val >= 1024) {
    val /= 1024
    idx += 1
  }
  if (idx === 0) return `${Math.round(val)} B`
  return `${val.toFixed(1)} ${units[idx]}`
}

export function formatUtcTimestamp(iso: string | null | undefined): string | null {
  if (!iso || typeof iso !== 'string') return null
  const parsed = new Date(iso.trim())
  if (Number.isNaN(parsed.getTime())) return null
  const yyyy = String(parsed.getUTCFullYear()).padStart(4, '0')
  const mm = String(parsed.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(parsed.getUTCDate()).padStart(2, '0')
  const hh = String(parsed.getUTCHours()).padStart(2, '0')
  const min = String(parsed.getUTCMinutes()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`
}

export interface ActorAssetUploadAccess {
  readonly actorRole: 'owner' | 'admin' | 'member' | 'viewer'
  readonly isReadOnly: boolean
  readonly canUploadAssets: boolean
  readonly canEditAlt: boolean
  readonly canBindSlots: boolean
}

export function evaluateAssetActorAccess(params: {
  readonly actorRole?: string | null
  readonly canWriteAssets?: boolean | null
  readonly forbidden403?: boolean
}): ActorAssetUploadAccess {
  const rawRole = String(params.actorRole ?? 'owner')
    .trim()
    .toLowerCase()
  const actorRole: ActorAssetUploadAccess['actorRole'] =
    rawRole === 'owner'
      ? 'owner'
      : rawRole === 'admin'
        ? 'admin'
        : rawRole === 'viewer' || rawRole === 'readonly' || rawRole === 'read_only'
          ? 'viewer'
          : 'member'

  if (params.forbidden403 || params.canWriteAssets === false || actorRole === 'viewer') {
    return {
      actorRole,
      isReadOnly: true,
      canUploadAssets: false,
      canEditAlt: false,
      canBindSlots: false,
    }
  }

  return {
    actorRole,
    isReadOnly: false,
    canUploadAssets: true,
    canEditAlt: true,
    canBindSlots: true,
  }
}

function getFileExtension(fileName: string): string {
  const trimmed = String(fileName ?? '')
    .trim()
    .toLowerCase()
  const dotIdx = trimmed.lastIndexOf('.')
  return dotIdx >= 0 ? trimmed.slice(dotIdx) : ''
}

export type DirectFilePreflightResult =
  | {
      readonly ok: true
      readonly normalizedMime: DirectAllowedMimeType
      readonly isImage: boolean
    }
  | {
      readonly ok: false
      readonly errorCode: DirectFilePreflightErrorCode
      readonly maxBytes: number
    }

export function validateDirectUploadFile(
  file: { readonly name: string; readonly size: number; readonly type?: string },
  maxBytes: number = DEFAULT_DIRECT_UPLOAD_MAX_BYTES,
): DirectFilePreflightResult {
  const safeMax = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_DIRECT_UPLOAD_MAX_BYTES
  const ext = getFileExtension(file.name)
  const rawMime = String(file.type ?? '')
    .trim()
    .toLowerCase()
  const extAllowedMimes = ext ? ALLOWED_EXTENSION_TO_MIMES[ext] : undefined

  if (ext && !extAllowedMimes) {
    return { ok: false, errorCode: 'DISALLOWED_FILE_TYPE', maxBytes: safeMax }
  }
  if (rawMime && !ALLOWED_MIME_SET.has(rawMime)) {
    return { ok: false, errorCode: 'DISALLOWED_FILE_TYPE', maxBytes: safeMax }
  }
  if (!extAllowedMimes && !rawMime) {
    return { ok: false, errorCode: 'DISALLOWED_FILE_TYPE', maxBytes: safeMax }
  }
  if (extAllowedMimes && rawMime && !extAllowedMimes.includes(rawMime as DirectAllowedMimeType)) {
    return { ok: false, errorCode: 'MIME_EXTENSION_MISMATCH', maxBytes: safeMax }
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, errorCode: 'EMPTY_FILE', maxBytes: safeMax }
  }
  if (file.size > safeMax) {
    return { ok: false, errorCode: 'FILE_TOO_LARGE', maxBytes: safeMax }
  }

  const normalizedMime: DirectAllowedMimeType = (rawMime as DirectAllowedMimeType) || extAllowedMimes?.[0] || 'image/jpeg'
  return {
    ok: true,
    normalizedMime,
    isImage: normalizedMime.startsWith('image/'),
  }
}

export function selectRetryableQueueIds(
  queue: readonly { readonly queueId: string; readonly status: DirectUploadQueueState }[],
  targetQueueId?: string,
): readonly string[] {
  if (typeof targetQueueId === 'string') {
    const matched = queue.find((item) => item.queueId === targetQueueId && item.status === 'failed')
    return matched ? [matched.queueId] : []
  }
  return queue.filter((item) => item.status === 'failed').map((item) => item.queueId)
}

export function normalizeAssetOriginKind(rawOrigin: unknown, isSyntheticFlag?: unknown): DirectAssetOriginKind {
  if (isSyntheticFlag === true) return 'ai_generated'
  const normalized = String(rawOrigin ?? '')
    .trim()
    .toLowerCase()
  if (
    normalized === 'ai_generated' ||
    normalized === 'ai-generated' ||
    normalized === 'ai_edited' ||
    normalized === 'ai_composite' ||
    normalized === 'synthetic'
  ) {
    return 'ai_generated'
  }
  if (normalized === 'licensed_stock' || normalized === 'stock_licensed' || normalized === 'stock') {
    return 'licensed_stock'
  }
  return 'uploaded'
}

export function normalizeDirectAssetGroup(rawGroup: unknown, mimeType: string): DirectAssetGroup {
  const normalized = String(rawGroup ?? '')
    .trim()
    .toLowerCase()
  if (normalized === 'product' || normalized === 'factory' || normalized === 'certificate' || normalized === 'general') {
    return normalized
  }
  if (mimeType === 'application/pdf') return 'certificate'
  return 'product'
}

export function sanitizeThumbnailUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('blob:') ||
    (trimmed.startsWith('/') && !trimmed.startsWith('//'))
  ) {
    return redactRawUuids(trimmed, 'AST')
  }
  return null
}

function normalizeFilledAltLocales(rawLocales: unknown): readonly OpenAltLocale[] {
  if (!Array.isArray(rawLocales)) return []
  const seen = new Set<OpenAltLocale>()
  for (const item of rawLocales) {
    const code = String(item ?? '').trim()
    if (OPEN_ALT_LOCALE_SET.has(code)) {
      seen.add(code as OpenAltLocale)
    }
  }
  return Array.from(seen)
}

export interface NormalizedDirectCatalogAsset {
  readonly id: string
  readonly shortRef: string
  readonly fileName: string
  readonly mimeType: string
  readonly isImage: boolean
  readonly sizeBytes: number
  readonly group: DirectAssetGroup
  readonly originKind: DirectAssetOriginKind
  readonly isAiGenerated: boolean
  readonly thumbnailUrl: string | null
  readonly widthPx: number | null
  readonly heightPx: number | null
  readonly usedCount: number | null
  readonly updatedAtUtc: string | null
  readonly altLocalesFilled: readonly OpenAltLocale[]
}

export function normalizeDirectCatalogAsset(
  raw: unknown,
  fallback?: {
    readonly fileName?: string
    readonly mimeType?: string
    readonly sizeBytes?: number
    readonly group?: DirectAssetGroup
    readonly originKind?: DirectAssetOriginKind
  },
): NormalizedDirectCatalogAsset | null {
  const rec = isRecord(raw) ? raw : {}
  const rawId = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : typeof rec.assetId === 'string' && rec.assetId.trim() ? rec.assetId.trim() : ''
  const rawName =
    typeof rec.fileName === 'string' && rec.fileName.trim()
      ? rec.fileName.trim()
      : typeof rec.name === 'string' && rec.name.trim()
        ? rec.name.trim()
        : (fallback?.fileName ?? '')

  if (!rawId && !rawName) return null

  const effectiveId = rawId || `local-${rawName}`
  const safeFileName = redactRawUuids(rawName || 'asset-file', 'AST')
  const mimeType =
    typeof rec.mimeType === 'string' && rec.mimeType.trim() ? rec.mimeType.trim().toLowerCase() : (fallback?.mimeType ?? 'application/octet-stream')
  const sizeBytes =
    typeof rec.sizeBytes === 'number' && Number.isFinite(rec.sizeBytes) && rec.sizeBytes >= 0
      ? rec.sizeBytes
      : typeof rec.size === 'number' && Number.isFinite(rec.size) && rec.size >= 0
        ? rec.size
        : (fallback?.sizeBytes ?? 0)

  const originKind =
    rec.originKind !== undefined || rec.origin !== undefined || rec.isAiGenerated !== undefined
      ? normalizeAssetOriginKind(rec.originKind ?? rec.origin, rec.isAiGenerated)
      : (fallback?.originKind ?? 'uploaded')

  const group = rec.group !== undefined ? normalizeDirectAssetGroup(rec.group, mimeType) : (fallback?.group ?? normalizeDirectAssetGroup(undefined, mimeType))
  const isImage = mimeType.startsWith('image/')
  // 列表没给地址时按素材 id 取内容；id 去掉横线，避免被换成短码
  const ownContent = typeof rec.id === 'string' && /^[0-9a-f-]{36}$/i.test(rec.id) ? `/api/merchant/assets/${rec.id.replaceAll('-', '')}/content` : null
  const thumbnailUrl = isImage ? sanitizeThumbnailUrl(rec.thumbnailUrl ?? rec.previewUrl ?? rec.url ?? ownContent) : null

  const widthPx = typeof rec.widthPx === 'number' && Number.isFinite(rec.widthPx) && rec.widthPx > 0 ? Math.round(rec.widthPx) : null
  const heightPx = typeof rec.heightPx === 'number' && Number.isFinite(rec.heightPx) && rec.heightPx > 0 ? Math.round(rec.heightPx) : null
  const usedCount = typeof rec.usedCount === 'number' && Number.isInteger(rec.usedCount) && rec.usedCount >= 0 ? rec.usedCount : null
  const updatedAtUtc = formatUtcTimestamp(typeof rec.updatedAt === 'string' ? rec.updatedAt : typeof rec.createdAt === 'string' ? rec.createdAt : null)
  const altLocalesFilled = normalizeFilledAltLocales(rec.altLocalesFilled ?? rec.altLocales)

  return {
    id: effectiveId,
    shortRef: toShortAssetRef(effectiveId, 'AST'),
    fileName: safeFileName,
    mimeType,
    isImage,
    sizeBytes,
    group,
    originKind,
    isAiGenerated: originKind === 'ai_generated',
    thumbnailUrl,
    widthPx,
    heightPx,
    usedCount,
    updatedAtUtc,
    altLocalesFilled,
  }
}

export function normalizePresignedUploadResponse(
  payload: unknown,
  fallbackFile: {
    readonly fileName: string
    readonly mimeType: string
    readonly sizeBytes: number
    readonly group: DirectAssetGroup
    readonly originKind: DirectAssetOriginKind
  },
): {
  readonly uploadUrl: string | null
  readonly uploadMethod: 'PUT' | 'POST'
  readonly uploadHeaders: Readonly<Record<string, string>>
  readonly completeUrl: string | null
  readonly asset: NormalizedDirectCatalogAsset
} {
  const rec = isRecord(payload) ? payload : {}
  const uploadUrl = typeof rec.uploadUrl === 'string' && rec.uploadUrl.trim() ? rec.uploadUrl.trim() : null
  const rawMethod = String(rec.uploadMethod ?? 'PUT')
    .trim()
    .toUpperCase()
  const uploadMethod: 'PUT' | 'POST' = rawMethod === 'POST' ? 'POST' : 'PUT'

  const uploadHeaders: Record<string, string> = {}
  if (isRecord(rec.uploadHeaders)) {
    for (const [k, v] of Object.entries(rec.uploadHeaders)) {
      if (typeof v === 'string' && k.trim()) {
        uploadHeaders[k.trim()] = v
      }
    }
  }

  const completeUrl = typeof rec.completeUrl === 'string' && rec.completeUrl.trim() ? rec.completeUrl.trim() : null
  const rawAsset = isRecord(rec.asset) ? rec.asset : rec
  const normalizedAsset =
    normalizeDirectCatalogAsset(rawAsset, fallbackFile) ??
    ({
      id: `ingested-${fallbackFile.fileName}`,
      shortRef: toShortAssetRef(`ingested-${fallbackFile.fileName}`, 'AST'),
      fileName: redactRawUuids(fallbackFile.fileName, 'AST'),
      mimeType: fallbackFile.mimeType,
      isImage: fallbackFile.mimeType.startsWith('image/'),
      sizeBytes: fallbackFile.sizeBytes,
      group: fallbackFile.group,
      originKind: fallbackFile.originKind,
      isAiGenerated: fallbackFile.originKind === 'ai_generated',
      thumbnailUrl: null,
      widthPx: null,
      heightPx: null,
      usedCount: null,
      updatedAtUtc: null,
      altLocalesFilled: [],
    } satisfies NormalizedDirectCatalogAsset)

  return {
    uploadUrl,
    uploadMethod,
    uploadHeaders,
    completeUrl,
    asset: normalizedAsset,
  }
}

export type NormalizedAssetsCatalogOutcome =
  | { readonly kind: 'unconnected' }
  | {
      readonly kind: 'ready'
      readonly access: ActorAssetUploadAccess
      readonly assets: readonly NormalizedDirectCatalogAsset[]
    }

export function normalizeAssetsCatalogPayload(payload: unknown, httpStatus = 200): NormalizedAssetsCatalogOutcome {
  if (httpStatus === 404 || httpStatus === 501) {
    return { kind: 'unconnected' }
  }

  const rec = isRecord(payload) ? payload : null
  if (rec) {
    if (rec.unconnected === true || rec.catalogUnconnected === true) {
      return { kind: 'unconnected' }
    }
    const errCode = typeof rec.code === 'string' ? rec.code.trim() : typeof rec.error === 'string' ? rec.error.trim() : ''
    if (errCode && UNCONNECTED_ERROR_CODES.has(errCode)) {
      return { kind: 'unconnected' }
    }
  }

  const rawList = Array.isArray(payload) ? payload : Array.isArray(rec?.assets) ? rec.assets : Array.isArray(rec?.items) ? rec.items : []

  const assets: NormalizedDirectCatalogAsset[] = []
  for (const item of rawList) {
    const parsed = normalizeDirectCatalogAsset(item)
    if (parsed) assets.push(parsed)
  }

  const access = evaluateAssetActorAccess({
    actorRole: typeof rec?.actorRole === 'string' ? rec.actorRole : null,
    canWriteAssets: typeof rec?.canWriteAssets === 'boolean' ? rec.canWriteAssets : null,
    forbidden403: httpStatus === 403,
  })

  return {
    kind: 'ready',
    access,
    assets,
  }
}

export function filterDirectCatalogAssets(
  assets: readonly NormalizedDirectCatalogAsset[],
  filter: { readonly group?: 'all' | DirectAssetGroup; readonly query?: string },
): readonly NormalizedDirectCatalogAsset[] {
  const group = filter.group ?? 'all'
  const query = String(filter.query ?? '')
    .trim()
    .toLowerCase()

  return assets.filter((asset) => {
    if (group !== 'all' && asset.group !== group) return false
    if (!query) return true
    return asset.fileName.toLowerCase().includes(query) || asset.shortRef.toLowerCase().includes(query)
  })
}

export function normalizeAssetAltPayload(
  payload: unknown,
  locale: OpenAltLocale,
): {
  readonly locale: OpenAltLocale
  readonly alt: string | null
  readonly hasSavedAlt: boolean
  readonly version: number | null
  readonly updatedAtUtc: string | null
} {
  const rec = isRecord(payload) ? payload : {}
  const rawAlt = typeof rec.alt === 'string' ? redactRawUuids(rec.alt, 'AST') : null
  const version = typeof rec.version === 'number' && Number.isInteger(rec.version) && rec.version >= 0 ? rec.version : null
  const updatedAtUtc = formatUtcTimestamp(typeof rec.updatedAt === 'string' ? rec.updatedAt : null)

  return {
    locale,
    alt: rawAlt,
    hasSavedAlt: rawAlt !== null && rawAlt.trim().length > 0,
    version,
    updatedAtUtc,
  }
}

export function validateAssetAltDraft(
  rawAlt: string,
): { readonly ok: true; readonly cleanedAlt: string } | { readonly ok: false; readonly errorCode: AltTextValidationErrorCode } {
  const cleaned = redactRawUuids(String(rawAlt ?? '').trim(), 'AST')
  if (!cleaned) {
    return { ok: false, errorCode: 'ALT_REQUIRED' }
  }
  if (cleaned.length > ALT_TEXT_MAX_LENGTH) {
    return { ok: false, errorCode: 'ALT_TOO_LONG' }
  }
  return { ok: true, cleanedAlt: cleaned }
}

export type SlotBindingDecision =
  | {
      readonly allowed: true
      readonly targetSlot: TargetBindingSlot
      readonly factualPhotoSlot: boolean
      readonly assetShortRef: string
    }
  | {
      readonly allowed: false
      readonly targetSlot: TargetBindingSlot
      readonly factualPhotoSlot: true
      readonly assetShortRef: string
      readonly blockReason: 'ai_generated_forbidden' | 'non_factual_forbidden'
    }

const SLOT_GUARD_DESCRIPTOR: Readonly<Record<TargetBindingSlot, { readonly blockType: string; readonly fieldName: string }>> = {
  product_main_photo: { blockType: 'Product', fieldName: 'product.mainImage' },
  factory_workshop_photo: { blockType: 'Factory', fieldName: 'factory.workshopPhoto' },
  ambient_banner_scene: { blockType: 'Hero', fieldName: 'ambientBackground' },
}

function toEditorOriginKind(originKind: DirectAssetOriginKind): AssetOriginKind {
  if (originKind === 'ai_generated') return 'AI_GENERATED'
  if (originKind === 'licensed_stock') return 'LICENSED_STOCK'
  return 'UPLOADED'
}

export function evaluateDirectAssetSlotBinding(params: {
  readonly asset: Pick<NormalizedDirectCatalogAsset, 'id' | 'shortRef' | 'originKind'>
  readonly targetSlot: TargetBindingSlot
  readonly locale?: EnabledAdminLocale
}): SlotBindingDecision {
  const descriptor = SLOT_GUARD_DESCRIPTOR[params.targetSlot]
  const factualSlot = isFactualPhotoSlot(descriptor)
  const safeShortRef = params.asset.shortRef || toShortAssetRef(params.asset.id, 'AST')

  const guardDecision = evaluateFactualPhotoSelection({
    factualPhotoSlot: factualSlot,
    asset: {
      assetId: safeShortRef,
      origin: toEditorOriginKind(params.asset.originKind),
      isFactualDepiction: params.asset.originKind === 'uploaded',
    },
    locale: params.locale === 'en' ? 'en' : 'zh-CN',
    surface: 'desktop',
  })

  if (!guardDecision.allowed) {
    return {
      allowed: false,
      targetSlot: params.targetSlot,
      factualPhotoSlot: true,
      assetShortRef: safeShortRef,
      blockReason: guardDecision.reason === 'ai_asset_forbidden' ? 'ai_generated_forbidden' : 'non_factual_forbidden',
    }
  }

  return {
    allowed: true,
    targetSlot: params.targetSlot,
    factualPhotoSlot: factualSlot,
    assetShortRef: safeShortRef,
  }
}
