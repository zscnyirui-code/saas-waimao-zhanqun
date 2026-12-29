import type { StorageFull } from '@/lib/storage-full'
import { makeShortCode } from '../../settings/verification/verification-model'
import type zhMessages from './messages.zh-CN.json'

export type AssetUploadMessages = typeof zhMessages

export const MERCHANT_ASSETS_ENDPOINT = '/api/merchant/assets' as const
export const ASSET_UPLOAD_MAX_FILE_BYTES = 50 * 1024 * 1024
export const ASSET_FOLDER_NAME_MAX_LENGTH = 40

export const FOLDER_FILTER_ALL = '__ALL__' as const
export const FOLDER_FILTER_UNCATEGORIZED = '__UNCATEGORIZED__' as const

export const ASSET_PROVENANCE_TAGS = ['FACTORY_SHOOT', 'CERT_SCAN', 'RENDER_3D', 'AI_COMPOSITE', 'UNVERIFIED'] as const
export type AssetProvenanceTag = (typeof ASSET_PROVENANCE_TAGS)[number]

export const ASSET_MEDIA_KINDS = ['IMAGE', 'DOCUMENT', 'VIDEO'] as const
export type AssetMediaKind = (typeof ASSET_MEDIA_KINDS)[number]

export const UPLOAD_QUEUE_STATUSES = ['queued', 'uploading', 'uploaded', 'pending_storage', 'duplicate', 'reused', 'failed', 'rejected'] as const
export type UploadQueueStatus = (typeof UPLOAD_QUEUE_STATUSES)[number]

export type UploadQueueErrorCode = 'INVALID_FORMAT' | 'EMPTY_FILE' | 'OVERSIZE' | 'TRANSFER_FAILED' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'VIRUS_FOUND'

export interface AssetUploadWorkspaceContext {
  readonly workspaceRef: string
  readonly actorRef: string
}

export interface AssetFolderRecord {
  readonly folderRef: string
  readonly name: string
  readonly createdAt: string
}

export interface CatalogAssetRecord {
  readonly assetRef: string
  readonly fileName: string
  readonly mimeType: string
  readonly mediaKind: AssetMediaKind
  readonly sizeBytes: number
  readonly fingerprint: string
  readonly folderName: string | null
  readonly provenanceTag: AssetProvenanceTag
  readonly widthPx: number | null
  readonly heightPx: number | null
  readonly updatedAt: string
  readonly persistedToCloud: boolean
}

export interface UploadQueueEntry {
  readonly queueId: string
  readonly file: File
  readonly fileName: string
  readonly mimeType: string
  readonly mediaKind: AssetMediaKind
  readonly sizeBytes: number
  readonly fingerprint: string
  readonly folderName: string | null
  readonly provenanceTag: AssetProvenanceTag
  readonly status: UploadQueueStatus
  readonly progress: number
  readonly errorCode?: UploadQueueErrorCode
  readonly errorDetail?: string | null
  readonly storageFull?: StorageFull | null
  readonly matchedAsset?: CatalogAssetRecord | null
  readonly uploadedAssetRef?: string | null
}

export type ParsedCatalogListOutcome =
  | { readonly kind: 'connected'; readonly assets: readonly CatalogAssetRecord[]; readonly folders: readonly AssetFolderRecord[] }
  | { readonly kind: 'storage_unconnected'; readonly assets: readonly CatalogAssetRecord[]; readonly folders: readonly AssetFolderRecord[] }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'error' }

export type PresignUploadClassification =
  | {
      readonly kind: 'ready'
      readonly uploadUrl: string | null
      readonly uploadMethod: string
      readonly uploadHeaders: Readonly<Record<string, string>>
      readonly asset: CatalogAssetRecord
    }
  | { readonly kind: 'storage_unconnected' }
  | { readonly kind: 'duplicate'; readonly matchedAsset: CatalogAssetRecord | null }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'failed'; readonly errorDetail: string | null }

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SHORT_REF_ALPHABET = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const ILLEGAL_FOLDER_CHARS_RE = /[/\\:*?"<>|]/

const ALLOWED_EXTENSION_TO_MIMES: Readonly<Record<string, readonly string[]>> = {
  '.jpg': ['image/jpeg'],
  '.jpeg': ['image/jpeg'],
  '.png': ['image/png'],
  '.webp': ['image/webp'],
  '.pdf': ['application/pdf'],
  '.mp4': ['video/mp4'],
}

const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'video/mp4'])

const STORAGE_UNCONNECTED_CODES = new Set(['STORAGE_UNCONNECTED', 'OBJECT_STORAGE_NOT_CONFIGURED', 'STORAGE_NOT_CONNECTED', 'R2_NOT_CONFIGURED'])

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74,
  0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d,
  0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e,
  0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
  0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotr32(value: number, bits: number): number {
  return ((value >>> bits) | (value << (32 - bits))) >>> 0
}

function sha256HexSync(bytes: Uint8Array): string {
  const bitLenHi = Math.floor((bytes.length * 8) / 0x100000000) >>> 0
  const bitLenLo = ((bytes.length * 8) >>> 0) >>> 0
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLength)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLength - 8, bitLenHi, false)
  view.setUint32(paddedLength - 4, bitLenLo, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0
      const w2 = w[i - 2] ?? 0
      const s0 = (rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3)) >>> 0
      const s1 = (rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10)) >>> 0
      w[i] = (((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i += 1) {
      const s1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0
      const ch = ((e & f) ^ (~e & g)) >>> 0
      const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0
      const s0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0
      const temp2 = (s0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((word) => word.toString(16).padStart(8, '0')).join('')
}

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 32 || code === 127) return true
  }
  return false
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hashToSixChars(seed: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  const normalized = seed.trim().toLowerCase() || 'anonymous'
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 ^= code + (i & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0
  }
  const combined = (BigInt(h1) << 32n) | BigInt(h2)
  const base = BigInt(SHORT_REF_ALPHABET.length)
  let cursor = combined
  let out = ''
  for (let idx = 0; idx < 6; idx += 1) {
    const rem = Number(cursor % base)
    out = `${SHORT_REF_ALPHABET[rem] ?? '0'}${out}`
    cursor /= base
  }
  return out
}

function normalizeRefPrefix(prefix?: string): string {
  const cleaned = (prefix ?? 'AST')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6)
  return cleaned || 'AST'
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function redactRawUuid(value: string, prefix = 'AST'): string {
  if (!value) return ''
  const tag = normalizeRefPrefix(prefix)
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${tag}-${hashToSixChars(matched)}`)
}

export function toSafeEntityRef(raw: unknown, prefix = 'AST'): string {
  const tag = normalizeRefPrefix(prefix)
  const text = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : ''
  if (!text) return `${tag}-${hashToSixChars(`${tag}:default`)}`
  if (!containsRawUuid(text) && /^[A-Z]{2,6}-[A-Z0-9]{4,10}$/.test(text)) {
    return text
  }
  return `${tag}-${hashToSixChars(text)}`
}

export function buildAssetUploadWorkspaceContext(input?: { rawTenantId?: string; rawUserId?: string }): AssetUploadWorkspaceContext {
  return {
    // the workspace code is the same on every page and is what Ops searches
    workspaceRef: makeShortCode((input?.rawTenantId ?? 'workspace').toLowerCase(), 'WSP'),
    actorRef: toSafeEntityRef(input?.rawUserId ?? 'actor', 'ACT'),
  }
}

export function normalizeProvenanceTag(raw: unknown): AssetProvenanceTag {
  if (typeof raw !== 'string') return 'UNVERIFIED'
  const upper = raw.trim().toUpperCase()
  switch (upper) {
    case 'FACTORY_SHOOT':
    case 'UPLOADED':
    case 'REAL_SHOOT':
      return 'FACTORY_SHOOT'
    case 'CERT_SCAN':
    case 'CERTIFICATE_SCAN':
      return 'CERT_SCAN'
    case 'RENDER_3D':
    case 'RENDERED':
      return 'RENDER_3D'
    case 'AI_COMPOSITE':
    case 'AI_GENERATED':
    case 'AI_EDITED':
      return 'AI_COMPOSITE'
    case 'UNVERIFIED':
      return 'UNVERIFIED'
    default:
      return 'UNVERIFIED'
  }
}

export function isRealProductEligibleProvenance(tag: AssetProvenanceTag): boolean {
  return tag === 'FACTORY_SHOOT' || tag === 'CERT_SCAN'
}

export function inferMediaKindFromMime(mimeType: string, fileName = ''): AssetMediaKind {
  const mime = mimeType.trim().toLowerCase()
  const ext = extractFileExtension(fileName)
  if (mime === 'application/pdf' || ext === '.pdf') return 'DOCUMENT'
  if (mime.startsWith('video/') || ext === '.mp4') return 'VIDEO'
  return 'IMAGE'
}

function extractFileExtension(fileName: string): string {
  const clean = fileName.trim().toLowerCase()
  const idx = clean.lastIndexOf('.')
  return idx >= 0 ? clean.slice(idx) : ''
}

export function formatAssetByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB'] as const
  let value = bytes
  let unitIndex = 0
  while (unitIndex < units.length - 1 && value >= 1024) {
    value /= 1024
    unitIndex += 1
  }
  if (unitIndex === 0) return `${Math.round(value)} B`
  return `${value.toFixed(1)} ${units[unitIndex]}`
}

export function formatAssetDimensions(widthPx: number | null | undefined, heightPx: number | null | undefined): string | null {
  if (typeof widthPx !== 'number' || typeof heightPx !== 'number') return null
  if (!Number.isInteger(widthPx) || !Number.isInteger(heightPx) || widthPx <= 0 || heightPx <= 0) return null
  return `${widthPx} × ${heightPx} px`
}

export function formatFingerprintPreview(fingerprint: string): string | null {
  const clean = fingerprint.trim()
  if (!clean) return null
  const safe = redactRawUuid(clean, 'DGT')
  if (safe.length <= 24) return safe
  return `${safe.slice(0, 14)}…${safe.slice(-8)}`
}

export function validateUploadCandidateFile(
  file: Pick<File, 'name' | 'size' | 'type'>,
  maxBytes = ASSET_UPLOAD_MAX_FILE_BYTES,
): { ok: true; normalizedMime: string; mediaKind: AssetMediaKind } | { ok: false; errorCode: 'INVALID_FORMAT' | 'EMPTY_FILE' | 'OVERSIZE' } {
  const ext = extractFileExtension(file.name)
  const mime = (file.type || '').trim().toLowerCase()
  const allowedMimesForExt = ext ? ALLOWED_EXTENSION_TO_MIMES[ext] : undefined

  if (ext && !allowedMimesForExt) {
    return { ok: false, errorCode: 'INVALID_FORMAT' }
  }
  if (mime && !ALLOWED_MIMES.has(mime)) {
    return { ok: false, errorCode: 'INVALID_FORMAT' }
  }
  if (allowedMimesForExt && mime && !allowedMimesForExt.includes(mime)) {
    return { ok: false, errorCode: 'INVALID_FORMAT' }
  }
  if (!allowedMimesForExt && !mime) {
    return { ok: false, errorCode: 'INVALID_FORMAT' }
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, errorCode: 'EMPTY_FILE' }
  }
  if (file.size > maxBytes) {
    return { ok: false, errorCode: 'OVERSIZE' }
  }

  const normalizedMime = mime || allowedMimesForExt?.[0] || 'image/jpeg'
  return {
    ok: true,
    normalizedMime,
    mediaKind: inferMediaKindFromMime(normalizedMime, file.name),
  }
}

export function buildNameSizeSummaryDigest(fileName: string, sizeBytes: number): string {
  const normalizedName = fileName.trim().toLowerCase()
  const normalizedBytes = Number.isFinite(sizeBytes) && sizeBytes > 0 ? Math.trunc(sizeBytes) : 0
  return `ns:${normalizedName}:${normalizedBytes}`
}

export async function computeContentFingerprint(file: File): Promise<string> {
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

  if (!buffer) {
    return buildNameSizeSummaryDigest(file.name, file.size)
  }

  const bytes = new Uint8Array(buffer)
  return `sha256-${sha256HexSync(bytes)}`
}

export function findDuplicateCatalogAsset(
  candidate: { fileName: string; sizeBytes: number; fingerprint: string },
  existingAssets: readonly CatalogAssetRecord[],
): CatalogAssetRecord | null {
  const candidateFingerprint = candidate.fingerprint.trim()
  const candidateSummary = buildNameSizeSummaryDigest(candidate.fileName, candidate.sizeBytes)

  for (const existing of existingAssets) {
    const existingFp = existing.fingerprint.trim()
    if (candidateFingerprint && existingFp && candidateFingerprint === existingFp) {
      return existing
    }
    if (buildNameSizeSummaryDigest(existing.fileName, existing.sizeBytes) === candidateSummary) {
      return existing
    }
  }
  return null
}

export function validateFolderName(
  rawName: string,
  existingFolders: readonly string[],
): { ok: true; normalizedName: string } | { ok: false; errorCode: 'EMPTY' | 'TOO_LONG' | 'INVALID_CHARS' | 'DUPLICATE' } {
  const normalizedName = rawName.trim().replace(/\s+/g, ' ')
  if (!normalizedName) {
    return { ok: false, errorCode: 'EMPTY' }
  }
  if (normalizedName.length > ASSET_FOLDER_NAME_MAX_LENGTH) {
    return { ok: false, errorCode: 'TOO_LONG' }
  }
  if (
    ILLEGAL_FOLDER_CHARS_RE.test(normalizedName) ||
    hasControlCharacters(normalizedName) ||
    normalizedName.includes('..') ||
    normalizedName === '.' ||
    normalizedName === FOLDER_FILTER_ALL ||
    normalizedName === FOLDER_FILTER_UNCATEGORIZED
  ) {
    return { ok: false, errorCode: 'INVALID_CHARS' }
  }

  const lower = normalizedName.toLowerCase()
  if (existingFolders.some((name) => name.trim().replace(/\s+/g, ' ').toLowerCase() === lower)) {
    return { ok: false, errorCode: 'DUPLICATE' }
  }
  return { ok: true, normalizedName }
}

export function filterAssetsByFolder(assets: readonly CatalogAssetRecord[], folderFilter: string): CatalogAssetRecord[] {
  if (!folderFilter || folderFilter === FOLDER_FILTER_ALL) {
    return [...assets]
  }
  if (folderFilter === FOLDER_FILTER_UNCATEGORIZED) {
    return assets.filter((item) => !item.folderName)
  }
  return assets.filter((item) => item.folderName === folderFilter)
}

function parsePositiveIntOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value
  if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value.trim())) {
    const parsed = Number(value.trim())
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed
  }
  return null
}

function parseNonNegativeBytes(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.trunc(value)
  if (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value.trim())) {
    const parsed = Number(value.trim())
    if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed
  }
  return 0
}

function normalizeFolderNameValue(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const clean = redactRawUuid(raw.trim().replace(/\s+/g, ' '), 'FLD')
  if (!clean || ILLEGAL_FOLDER_CHARS_RE.test(clean) || hasControlCharacters(clean) || clean.includes('..')) return null
  return clean.slice(0, ASSET_FOLDER_NAME_MAX_LENGTH)
}

function parseSingleCatalogAssetRecord(raw: unknown, indexHint = 0): CatalogAssetRecord | null {
  if (!isPlainObject(raw)) return null
  const rawName = typeof raw.fileName === 'string' ? raw.fileName : typeof raw.name === 'string' ? raw.name : ''
  const fileName = redactRawUuid(rawName.trim(), 'FILE')
  if (!fileName) return null

  const mimeType = typeof raw.mimeType === 'string' && raw.mimeType.trim() ? raw.mimeType.trim().toLowerCase() : 'image/jpeg'
  const mediaKind =
    raw.mediaKind === 'IMAGE' || raw.mediaKind === 'DOCUMENT' || raw.mediaKind === 'VIDEO' ? raw.mediaKind : inferMediaKindFromMime(mimeType, fileName)
  const sizeBytes = parseNonNegativeBytes(raw.sizeBytes ?? raw.size)
  const rawFp = typeof raw.fingerprint === 'string' ? raw.fingerprint.trim() : typeof raw.sha256 === 'string' ? raw.sha256.trim() : ''
  const fingerprint = rawFp ? redactRawUuid(rawFp, 'DGT') : ''
  const folderName = normalizeFolderNameValue(raw.folderName ?? raw.folder)
  const provenanceTag = normalizeProvenanceTag(raw.provenanceTag ?? raw.origin ?? raw.provenance)
  const widthPx = parsePositiveIntOrNull(raw.widthPx ?? raw.width)
  const heightPx = parsePositiveIntOrNull(raw.heightPx ?? raw.height)
  const updatedAt = typeof raw.updatedAt === 'string' && raw.updatedAt.trim() ? redactRawUuid(raw.updatedAt.trim(), 'TS') : ''
  const rawId = raw.assetRef ?? raw.id ?? `${fileName}:${sizeBytes}:${indexHint}`

  return {
    assetRef: toSafeEntityRef(rawId, 'AST'),
    fileName,
    mimeType,
    mediaKind,
    sizeBytes,
    fingerprint,
    folderName,
    provenanceTag,
    widthPx,
    heightPx,
    updatedAt,
    persistedToCloud: raw.persistedToCloud !== false,
  }
}

function extractFoldersFromPayload(rawFolders: unknown, assets: readonly CatalogAssetRecord[]): AssetFolderRecord[] {
  const seenLower = new Set<string>()
  const records: AssetFolderRecord[] = []

  const pushFolder = (nameCandidate: string | null, rawId: unknown, rawCreatedAt: unknown) => {
    if (!nameCandidate) return
    const key = nameCandidate.toLowerCase()
    if (seenLower.has(key)) return
    seenLower.add(key)
    records.push({
      folderRef: toSafeEntityRef(rawId ?? nameCandidate, 'FLD'),
      name: nameCandidate,
      createdAt: typeof rawCreatedAt === 'string' && rawCreatedAt.trim() ? redactRawUuid(rawCreatedAt.trim(), 'TS') : '',
    })
  }

  if (Array.isArray(rawFolders)) {
    for (const entry of rawFolders) {
      if (typeof entry === 'string') {
        pushFolder(normalizeFolderNameValue(entry), entry, '')
      } else if (isPlainObject(entry)) {
        pushFolder(normalizeFolderNameValue(entry.name ?? entry.folderName), entry.id ?? entry.folderRef ?? entry.name, entry.createdAt)
      }
    }
  }

  for (const asset of assets) {
    if (asset.folderName) {
      pushFolder(asset.folderName, asset.folderName, asset.updatedAt)
    }
  }

  return records
}

function isStorageUnconnectedSignal(status: number, payload: unknown): boolean {
  if (status === 404 || status === 501 || status === 503) return true
  if (isPlainObject(payload)) {
    if (payload.storageConnected === false) return true
    if (typeof payload.code === 'string' && STORAGE_UNCONNECTED_CODES.has(payload.code.trim().toUpperCase())) {
      return true
    }
  }
  return false
}

export function parseCatalogAssetsResponse(status: number, payload: unknown): ParsedCatalogListOutcome {
  if (status === 401) return { kind: 'unauthorized' }
  if (status === 403) return { kind: 'forbidden' }

  const rawList = Array.isArray(payload)
    ? payload
    : isPlainObject(payload) && Array.isArray(payload.assets)
      ? payload.assets
      : isPlainObject(payload) && Array.isArray(payload.items)
        ? payload.items
        : []

  const assets: CatalogAssetRecord[] = []
  rawList.forEach((item, idx) => {
    const parsed = parseSingleCatalogAssetRecord(item, idx)
    if (parsed) assets.push(parsed)
  })
  const folders = extractFoldersFromPayload(isPlainObject(payload) ? payload.folders : undefined, assets)

  if (isStorageUnconnectedSignal(status, payload)) {
    return { kind: 'storage_unconnected', assets, folders }
  }

  if (status >= 200 && status < 300 && (Array.isArray(payload) || isPlainObject(payload))) {
    return { kind: 'connected', assets, folders }
  }

  return { kind: 'error' }
}

function sanitizeUploadHeaders(raw: unknown): Readonly<Record<string, string>> {
  if (!isPlainObject(raw)) return {}
  const headers: Record<string, string> = {}
  for (const [key, val] of Object.entries(raw)) {
    if (typeof val === 'string' && /^[A-Za-z0-9-]+$/.test(key.trim())) {
      headers[key.trim()] = val
    }
  }
  return headers
}

export function classifyPresignUploadResponse(
  status: number,
  payload: unknown,
  fallbackMeta: {
    fileName: string
    mimeType: string
    mediaKind: AssetMediaKind
    sizeBytes: number
    fingerprint: string
    folderName: string | null
    provenanceTag: AssetProvenanceTag
    nowIso: string
  },
): PresignUploadClassification {
  if (status === 401) return { kind: 'unauthorized' }
  if (status === 403) return { kind: 'forbidden' }
  if (isStorageUnconnectedSignal(status, payload)) {
    return { kind: 'storage_unconnected' }
  }

  if (status === 409 || (isPlainObject(payload) && payload.duplicate === true)) {
    const matchedRaw = isPlainObject(payload) ? (payload.existingAsset ?? payload.asset) : null
    return {
      kind: 'duplicate',
      matchedAsset: parseSingleCatalogAssetRecord(matchedRaw),
    }
  }

  if (status >= 200 && status < 300) {
    const recordObj = isPlainObject(payload) ? payload : {}
    const rawUploadUrl = typeof recordObj.uploadUrl === 'string' ? recordObj.uploadUrl.trim() : ''
    const uploadUrl =
      rawUploadUrl && (rawUploadUrl.startsWith('https://') || rawUploadUrl.startsWith('http://') || rawUploadUrl.startsWith('/')) ? rawUploadUrl : null
    const uploadMethod =
      typeof recordObj.uploadMethod === 'string' && /^(PUT|POST)$/i.test(recordObj.uploadMethod.trim()) ? recordObj.uploadMethod.trim().toUpperCase() : 'PUT'
    const uploadHeaders = sanitizeUploadHeaders(recordObj.uploadHeaders)

    const parsedAsset = parseSingleCatalogAssetRecord(recordObj.asset) ?? {
      assetRef: toSafeEntityRef(recordObj.assetId ?? recordObj.id ?? `${fallbackMeta.fileName}:${fallbackMeta.fingerprint}:${fallbackMeta.nowIso}`, 'AST'),
      fileName: redactRawUuid(fallbackMeta.fileName, 'FILE'),
      mimeType: fallbackMeta.mimeType,
      mediaKind: fallbackMeta.mediaKind,
      sizeBytes: fallbackMeta.sizeBytes,
      fingerprint: redactRawUuid(fallbackMeta.fingerprint, 'DGT'),
      folderName: fallbackMeta.folderName,
      provenanceTag: fallbackMeta.provenanceTag,
      widthPx: null,
      heightPx: null,
      updatedAt: fallbackMeta.nowIso,
      persistedToCloud: true,
    }

    return {
      kind: 'ready',
      uploadUrl,
      uploadMethod,
      uploadHeaders,
      asset: {
        ...parsedAsset,
        folderName: parsedAsset.folderName ?? fallbackMeta.folderName,
        provenanceTag: recordObj.asset ? parsedAsset.provenanceTag : fallbackMeta.provenanceTag,
        persistedToCloud: true,
      },
    }
  }

  let errorDetail: string | null = null
  if (isPlainObject(payload)) {
    const rawMsg = typeof payload.message === 'string' ? payload.message : typeof payload.error === 'string' ? payload.error : ''
    if (rawMsg.trim()) {
      errorDetail = redactRawUuid(rawMsg.trim(), 'ERR').slice(0, 160)
    }
  }
  return { kind: 'failed', errorDetail }
}
