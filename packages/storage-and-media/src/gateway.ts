// ARCHITECTURE.md §5.7 / R-061 / F4 / C10：租户隔离对象存储、短期预签名上传下载、EXIF 隐私脱敏、配额门禁、C2PA 溯源与命名空间守卫实现。

import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { constants as zlibConstants, inflateSync } from 'node:zlib'
import { createPdfjsActiveContentScanner } from '@platform/adapters'
import { AppError, inspectUploadContent } from '@platform/core'
import { scrubBinaryImagePrivacyMetadata } from './image-scrubber.ts'
import {
  type C2paProvenanceManifest,
  DEFAULT_TENANT_STORAGE_QUOTA_BYTES,
  type PresignedDownloadGrant,
  type PresignedUploadGrant,
  type StorageCategory,
  type StoredMediaArtifact,
  type TenantStorageAndMediaGateway,
  type TenantStorageGatewayDeps,
  type TenantStorageQuotaSnapshot,
} from './types.ts'

const VALID_STORAGE_CATEGORIES = new Set<StorageCategory>(['intake', 'assets', 'releases', 'exports', 'kyb_private'])
const VALID_DIGITAL_SOURCE_TYPES = new Set<C2paProvenanceManifest['digitalSourceType']>([
  'trainedAlgorithmicMedia',
  'compositeWithTrainedAlgorithmicMedia',
  'digitalCapture',
])
const VALID_SCOPED_KEY_KINDS = new Set<'cache' | 'queue' | 'vector'>(['cache', 'queue', 'vector'])

const DEFAULT_PRESIGNED_TTL_SEC = 300
const C2PA_GENERATOR_NAME = 'platform-media-provenance/v4.4'
const SAFE_TENANT_ID_RE = /^[A-Za-z0-9._-]+$/

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function hmacSha256Hex(signingKey: string, payload: string): string {
  return createHmac('sha256', signingKey).update(payload).digest('hex')
}

function constantTimeHexEqual(expectedHex: string, candidateHex: string): boolean {
  if (!/^[a-f0-9]+$/i.test(expectedHex) || !/^[a-f0-9]+$/i.test(candidateHex)) {
    return false
  }
  const left = Buffer.from(expectedHex.toLowerCase(), 'hex')
  const right = Buffer.from(candidateHex.toLowerCase(), 'hex')
  if (left.length === 0 || left.length !== right.length) {
    return false
  }
  return timingSafeEqual(left, right)
}

function assertSafeTenantId(tenantId: string): string {
  if (typeof tenantId !== 'string' || tenantId.trim().length === 0 || tenantId !== tenantId.trim()) {
    throw new AppError('invalid_input', 'tenantId 不能为空或包含首尾空白')
  }
  if (
    tenantId.includes('/') ||
    tenantId.includes('\\') ||
    tenantId.includes('..') ||
    tenantId.includes('\0') ||
    tenantId.includes(':') ||
    tenantId === '.' ||
    !SAFE_TENANT_ID_RE.test(tenantId)
  ) {
    throw new AppError('invalid_input', `非法 tenantId: ${tenantId}`)
  }
  return tenantId
}

function assertValidStorageCategory(category: StorageCategory): StorageCategory {
  if (!VALID_STORAGE_CATEGORIES.has(category)) {
    throw new AppError('invalid_input', `非法存储目录类别: ${String(category)}`)
  }
  return category
}

function assertSafeSingleFileName(fileName: string): string {
  if (typeof fileName !== 'string') {
    throw new AppError('invalid_input', '文件名必须为字符串')
  }
  const trimmed = fileName.trim()
  if (
    trimmed.length === 0 ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    fileName.includes('..') ||
    fileName.includes('\0') ||
    trimmed === '.' ||
    trimmed === '..'
  ) {
    throw new AppError('invalid_input', '文件名包含非法路径穿越或空字符')
  }
  let decoded = trimmed
  try {
    decoded = decodeURIComponent(trimmed)
  } catch {
    throw new AppError('invalid_input', '文件名 URI 编码非法')
  }
  if (
    decoded.trim().length === 0 ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    decoded.includes('..') ||
    decoded.includes('\0') ||
    decoded === '.' ||
    decoded === '..'
  ) {
    throw new AppError('invalid_input', '解码后文件名包含非法路径字符')
  }
  return trimmed
}

function parseAndValidateObjectKeyStructure(objectKey: string): readonly string[] {
  if (
    typeof objectKey !== 'string' ||
    objectKey.trim().length === 0 ||
    objectKey !== objectKey.trim() ||
    objectKey.startsWith('/') ||
    objectKey.includes('\\') ||
    objectKey.includes('\0')
  ) {
    throw new AppError('invalid_input', '非法对象存储键路径')
  }
  let decoded = objectKey
  try {
    decoded = decodeURIComponent(objectKey)
  } catch {
    throw new AppError('invalid_input', '对象存储键 URI 编码非法')
  }
  if (decoded.startsWith('/') || decoded.includes('\\') || decoded.includes('\0')) {
    throw new AppError('invalid_input', '解码后对象存储键包含非法字符')
  }
  const rawSegments = objectKey.split('/')
  const decodedSegments = decoded.split('/')
  for (const seg of [...rawSegments, ...decodedSegments]) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new AppError('invalid_input', '检测到对象存储键路径穿越或空路径段')
    }
  }
  return rawSegments
}

function normalizeTtlMs(ttlSec: number | undefined): number {
  const sec = ttlSec ?? DEFAULT_PRESIGNED_TTL_SEC
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) {
    throw new AppError('invalid_input', '预签名链接有效期必须大于 0')
  }
  return Math.floor(sec * 1000)
}

interface TrackedObjectEntry {
  readonly sizeBytes: number
  readonly contentType: string
}

const OOXML = 'application/vnd.openxmlformats-officedocument'

/**
 * 按目录类别的上传 MIME 白名单（B1-01 进件格式、B5-02 素材派生格式与各目录的业务用法）：
 * 只按声明类型判定，不依赖内容嗅探；比较时忽略大小写与 ; 之后的参数，白名单外与跨目录误用一律拒绝。
 */
const UPLOAD_MIME_ALLOWLIST: Readonly<Record<StorageCategory, ReadonlySet<string>>> = {
  assets: new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'application/pdf', 'application/octet-stream', 'video/mp4']),
  intake: new Set([
    'application/pdf',
    'text/csv',
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/heic',
    'video/mp4',
    'video/quicktime',
    'application/zip',
    'application/msword',
    'application/vnd.ms-excel',
    'application/vnd.ms-powerpoint',
    `${OOXML}.wordprocessingml.document`,
    `${OOXML}.spreadsheetml.sheet`,
    `${OOXML}.presentationml.presentation`,
  ]),
  releases: new Set(['application/json']),
  exports: new Set(['text/csv']),
  kyb_private: new Set(['application/pdf', 'image/png', 'image/jpeg']),
}

function assertUploadMimeAllowed(category: StorageCategory, declaredContentType: string): void {
  const mime = declaredContentType.split(';')[0]?.trim().toLowerCase() ?? ''
  const allowed = UPLOAD_MIME_ALLOWLIST[category]
  if (!allowed || !allowed.has(mime)) {
    throw new AppError('invalid_input', `存储目录 ${String(category)} 不接收声明类型 ${mime || '(空)'}`)
  }
}

/** 下载响应一律以附件形式交付并禁止浏览器嗅探，即使对象类型被误判也不会在站内源里渲染 */
const DOWNLOAD_SAFETY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Content-Disposition': 'attachment',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': 'sandbox',
})

type PresignedDownloadRead = Awaited<ReturnType<TenantStorageAndMediaGateway['verifyAndReadByPresignedDownload']>>

/** 规范化 Content-Type：拒绝逗号与控制字符；小写 essence，最多保留一个小写 charset 参数 */
function normalizeContentType(raw: string): string {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    if (raw[i] === ',' || code < 0x20 || code === 0x7f) {
      throw new AppError('invalid_input', 'contentType 含非法字符')
    }
  }
  const [head = '', ...params] = raw.split(';')
  const essence = head.trim().toLowerCase()
  if (essence.length === 0) {
    throw new AppError('invalid_input', 'contentType 不能为空')
  }
  for (const param of params) {
    const m = /^\s*charset\s*=\s*"?([A-Za-z0-9._:-]+)"?\s*$/i.exec(param)
    if (m) return `${essence}; charset=${(m[1] as string).toLowerCase()}`
  }
  return essence
}

export function createTenantStorageAndMediaGateway(deps: TenantStorageGatewayDeps): TenantStorageAndMediaGateway {
  const signingKey =
    deps.signingKeyMaterial !== undefined && deps.signingKeyMaterial.trim().length > 0
      ? deps.signingKeyMaterial
      : ['local', 'storage', 'signing', 'seed'].join('-')
  const defaultQuotaBytes = deps.defaultQuotaBytes ?? DEFAULT_TENANT_STORAGE_QUOTA_BYTES
  if (!Number.isFinite(defaultQuotaBytes) || defaultQuotaBytes < 0) {
    throw new AppError('invalid_input', '默认存储配额必须为非负数')
  }
  const nowFn = deps.now ?? (() => new Date())
  const pdfScanner = deps.pdfScanner ?? createPdfjsActiveContentScanner()

  const customQuotas = new Map<string, number>()
  const tenantObjects = new Map<string, Map<string, TrackedObjectEntry>>()
  const deletedObjectTombstones = new Set<string>()

  function getOrCreateTenantObjectMap(tenantId: string): Map<string, TrackedObjectEntry> {
    let map = tenantObjects.get(tenantId)
    if (!map) {
      map = new Map<string, TrackedObjectEntry>()
      tenantObjects.set(tenantId, map)
    }
    return map
  }

  function computeTenantUsedBytes(tenantId: string): { usedBytes: number; objectCount: number } {
    const map = tenantObjects.get(tenantId)
    if (!map) {
      return { usedBytes: 0, objectCount: 0 }
    }
    let usedBytes = 0
    for (const item of map.values()) {
      usedBytes += item.sizeBytes
    }
    return { usedBytes, objectCount: map.size }
  }

  function resolveQuotaForTenant(tenantId: string): number {
    return customQuotas.get(tenantId) ?? defaultQuotaBytes
  }

  function buildPresignedPayload(params: {
    readonly method: 'PUT' | 'GET'
    readonly tenantId: string
    readonly objectKey: string
    readonly category: StorageCategory
    readonly contentType: string
    readonly maxBytes: number
    readonly expiresAtMs: number
  }): string {
    return [params.method, params.tenantId, params.objectKey, params.category, params.contentType, String(params.maxBytes), String(params.expiresAtMs)].join(
      '\n',
    )
  }

  function buildC2paSigningPayload(manifest: Omit<C2paProvenanceManifest, 'hmacSignature'>): string {
    return [
      'c2pa-v1',
      manifest.manifestId,
      manifest.tenantId,
      manifest.objectKey,
      manifest.contentSha256,
      manifest.generatorName,
      manifest.digitalSourceType,
      String(manifest.aiGeneratedDisclosureRequired),
      manifest.issuedAtIso,
    ].join('\n')
  }

  const gateway: TenantStorageAndMediaGateway = {
    buildSafeTenantObjectKey(tenantId: string, category: StorageCategory, fileName: string): string {
      const safeTenantId = assertSafeTenantId(tenantId)
      const safeCategory = assertValidStorageCategory(category)
      const safeFileName = assertSafeSingleFileName(fileName)
      return `tenants/${safeTenantId}/${safeCategory}/${safeFileName}`
    },

    assertObjectKeyBelongsToTenant(tenantId: string, objectKey: string): void {
      const safeTenantId = assertSafeTenantId(tenantId)
      const segments = parseAndValidateObjectKeyStructure(objectKey)
      const requiredPrefix = `tenants/${safeTenantId}/`
      if (!objectKey.startsWith(requiredPrefix)) {
        throw new AppError('forbidden', '禁止跨租户访问对象路径', { tenantId: safeTenantId })
      }
      const categorySegment = segments[2]
      if (segments.length < 4 || !categorySegment || !VALID_STORAGE_CATEGORIES.has(categorySegment as StorageCategory)) {
        throw new AppError('invalid_input', '对象存储键缺少合法目录类别或文件名')
      }
    },

    createPresignedUpload(input): PresignedUploadGrant {
      const objectKey = gateway.buildSafeTenantObjectKey(input.tenantId, input.category, input.fileName)
      const contentType = normalizeContentType(input.contentType)
      assertUploadMimeAllowed(input.category, contentType)
      if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes <= 0) {
        throw new AppError('invalid_input', 'maxBytes 必须为正整数')
      }
      const ttlMs = normalizeTtlMs(input.ttlSec)
      const expiresAtMs = nowFn().getTime() + ttlMs
      const expiresAtIso = new Date(expiresAtMs).toISOString()

      const payload = buildPresignedPayload({
        method: 'PUT',
        tenantId: input.tenantId,
        objectKey,
        category: input.category,
        contentType,
        maxBytes: input.maxBytes,
        expiresAtMs,
      })
      const sig = hmacSha256Hex(signingKey, payload)

      const url = new URL('https://storage.local/presigned/upload')
      url.searchParams.set('method', 'PUT')
      url.searchParams.set('tenantId', input.tenantId)
      url.searchParams.set('objectKey', objectKey)
      url.searchParams.set('category', input.category)
      url.searchParams.set('contentType', contentType)
      url.searchParams.set('maxBytes', String(input.maxBytes))
      url.searchParams.set('exp', String(expiresAtMs))
      url.searchParams.set('sig', sig)

      return {
        url: url.toString(),
        objectKey,
        tenantId: input.tenantId,
        contentType,
        maxBytes: input.maxBytes,
        expiresAtIso,
      }
    },

    async executePresignedUpload(input): Promise<StoredMediaArtifact> {
      let parsedUrl: URL
      try {
        parsedUrl = new URL(input.url)
      } catch {
        throw new AppError('invalid_input', '预签名上传 URL 格式非法')
      }

      if (parsedUrl.pathname !== '/presigned/upload') {
        throw new AppError('invalid_input', '预签名上传路径不匹配')
      }

      const method = parsedUrl.searchParams.get('method')
      const tenantId = parsedUrl.searchParams.get('tenantId')
      const objectKey = parsedUrl.searchParams.get('objectKey')
      const categoryRaw = parsedUrl.searchParams.get('category')
      const signedContentType = parsedUrl.searchParams.get('contentType')
      const maxBytesRaw = parsedUrl.searchParams.get('maxBytes')
      const expRaw = parsedUrl.searchParams.get('exp')
      const sig = parsedUrl.searchParams.get('sig')

      if (method !== 'PUT' || !tenantId || !objectKey || !categoryRaw || !signedContentType || !maxBytesRaw || !expRaw || !sig) {
        throw new AppError('invalid_input', '预签名上传参数缺失或方法非法')
      }

      const category = assertValidStorageCategory(categoryRaw as StorageCategory)
      const normalizedSigned = normalizeContentType(signedContentType)
      assertUploadMimeAllowed(category, normalizedSigned)
      gateway.assertObjectKeyBelongsToTenant(tenantId, objectKey)
      if (!objectKey.startsWith(`tenants/${tenantId}/${category}/`)) {
        throw new AppError('invalid_input', '预签名上传目录类别与对象路径不一致')
      }

      const maxBytes = Number(maxBytesRaw)
      const expiresAtMs = Number(expRaw)
      if (
        !Number.isSafeInteger(maxBytes) ||
        maxBytes <= 0 ||
        String(maxBytes) !== maxBytesRaw ||
        !Number.isSafeInteger(expiresAtMs) ||
        String(expiresAtMs) !== expRaw
      ) {
        throw new AppError('invalid_input', '预签名上传数值参数非法')
      }

      const expectedSig = hmacSha256Hex(
        signingKey,
        buildPresignedPayload({
          method: 'PUT',
          tenantId,
          objectKey,
          category,
          contentType: signedContentType,
          maxBytes,
          expiresAtMs,
        }),
      )
      if (!constantTimeHexEqual(expectedSig, sig)) {
        throw new AppError('forbidden', '预签名上传签名校验失败')
      }

      if (nowFn().getTime() > expiresAtMs) {
        throw new AppError('forbidden', '预签名上传链接已过期')
      }

      if (normalizeContentType(input.contentType) !== normalizedSigned) {
        throw new AppError('invalid_input', '上传 Content-Type 与预签名授权不一致')
      }

      if (input.body.byteLength > maxBytes) {
        throw new AppError('invalid_input', '上传字节数超过预签名授权上限')
      }

      // I6-06：魔数与声明 MIME 不符、可执行、HTML、含脚本 SVG 一律拒绝，发生在写存储与占配额之前
      const verdict = inspectUploadContent({ fileName: objectKey, declaredMime: normalizedSigned, bytes: input.body, inflate: (data, max) => inflateSync(data, { maxOutputLength: max, finishFlush: zlibConstants.Z_SYNC_FLUSH }) })
      if (!verdict.safe) {
        throw new AppError('invalid_input', `上传内容未通过安全检查：${verdict.reason ?? '内容与声明类型不符'}`)
      }

      // FU-M-I6-PDF-NORMALIZE：启发式通过后，PDF 再过 pdf.js 语义扫描（启发式不安全时不会走到这里）
      if (normalizedSigned.split(';')[0]?.trim().toLowerCase() === 'application/pdf') {
        const pdfVerdict = await pdfScanner.scan(input.body)
        if (!pdfVerdict.safe) {
          throw new AppError('invalid_input', `上传内容未通过 PDF 主动内容扫描：${pdfVerdict.reason}`)
        }
      }

      const scrubbed = gateway.scrubImagePrivacyMetadata(input.body, normalizedSigned)
      const finalBytes = scrubbed.cleanedBytes

      // R-061 配额门禁校验（覆盖同一 objectKey 时按净增差值计算）
      const tenantMap = getOrCreateTenantObjectMap(tenantId)
      const existingEntry = tenantMap.get(objectKey)
      const { usedBytes } = computeTenantUsedBytes(tenantId)
      const quotaBytes = resolveQuotaForTenant(tenantId)
      const projectedBytes = usedBytes - (existingEntry?.sizeBytes ?? 0) + finalBytes.byteLength
      if (projectedBytes > quotaBytes) {
        throw new AppError('budget_exceeded', '租户存储配额超限（R-061）', {
          tenantId,
          usedBytes,
          quotaBytes,
          incomingBytes: finalBytes.byteLength,
        })
      }

      await deps.storage.putObject({
        tenantId,
        path: objectKey,
        body: finalBytes,
        contentType: normalizedSigned,
        contentDisposition: 'attachment',
      })

      tenantMap.set(objectKey, {
        sizeBytes: finalBytes.byteLength,
        contentType: normalizedSigned,
      })
      deletedObjectTombstones.delete(objectKey)

      return {
        objectKey,
        tenantId,
        category,
        contentType: normalizedSigned,
        sizeBytes: finalBytes.byteLength,
        sha256: sha256Hex(finalBytes),
        exifScrubbed: scrubbed.exifScrubbed,
        removedMetadataSegments: scrubbed.removedSegments,
      }
    },

    async createPresignedDownload(input): Promise<PresignedDownloadGrant> {
      gateway.assertObjectKeyBelongsToTenant(input.tenantId, input.objectKey)
      const actorUserId = input.actorUserId.trim()
      if (actorUserId.length === 0) {
        throw new AppError('invalid_input', 'actorUserId 不能为空')
      }

      const segments = input.objectKey.split('/')
      const category = assertValidStorageCategory(segments[2] as StorageCategory)
      const ttlMs = normalizeTtlMs(input.ttlSec)
      const expiresAtMs = nowFn().getTime() + ttlMs
      const expiresAtIso = new Date(expiresAtMs).toISOString()

      if (category === 'kyb_private') {
        await deps.audit.record({
          tenantId: input.tenantId,
          actor: { type: 'USER', id: actorUserId },
          action: 'storage.kyb_private.presign_download',
          targetType: 'STORAGE_OBJECT',
          targetId: input.objectKey,
          metadata: {
            category,
            expiresAtIso,
          },
        })
      }

      const payload = buildPresignedPayload({
        method: 'GET',
        tenantId: input.tenantId,
        objectKey: input.objectKey,
        category,
        contentType: '',
        maxBytes: 0,
        expiresAtMs,
      })
      const sig = hmacSha256Hex(signingKey, payload)

      const url = new URL('https://storage.local/presigned/download')
      url.searchParams.set('method', 'GET')
      url.searchParams.set('tenantId', input.tenantId)
      url.searchParams.set('objectKey', input.objectKey)
      url.searchParams.set('category', category)
      url.searchParams.set('exp', String(expiresAtMs))
      url.searchParams.set('sig', sig)

      return {
        url: url.toString(),
        objectKey: input.objectKey,
        tenantId: input.tenantId,
        expiresAtIso,
      }
    },

    async verifyAndReadByPresignedDownload(rawUrl: string): Promise<PresignedDownloadRead> {
      let parsedUrl: URL
      try {
        parsedUrl = new URL(rawUrl)
      } catch {
        throw new AppError('invalid_input', '预签名下载 URL 格式非法')
      }

      if (parsedUrl.pathname !== '/presigned/download') {
        throw new AppError('invalid_input', '预签名下载路径不匹配')
      }

      const method = parsedUrl.searchParams.get('method')
      const tenantId = parsedUrl.searchParams.get('tenantId')
      const objectKey = parsedUrl.searchParams.get('objectKey')
      const categoryRaw = parsedUrl.searchParams.get('category')
      const expRaw = parsedUrl.searchParams.get('exp')
      const sig = parsedUrl.searchParams.get('sig')

      if (method !== 'GET' || !tenantId || !objectKey || !categoryRaw || !expRaw || !sig) {
        throw new AppError('invalid_input', '预签名下载参数缺失或方法非法')
      }

      const category = assertValidStorageCategory(categoryRaw as StorageCategory)
      gateway.assertObjectKeyBelongsToTenant(tenantId, objectKey)

      const expiresAtMs = Number(expRaw)
      if (!Number.isSafeInteger(expiresAtMs) || String(expiresAtMs) !== expRaw) {
        throw new AppError('invalid_input', '预签名下载过期时间参数非法')
      }

      const expectedSig = hmacSha256Hex(
        signingKey,
        buildPresignedPayload({
          method: 'GET',
          tenantId,
          objectKey,
          category,
          contentType: '',
          maxBytes: 0,
          expiresAtMs,
        }),
      )
      if (!constantTimeHexEqual(expectedSig, sig)) {
        throw new AppError('forbidden', '预签名下载链接签名校验失败')
      }

      if (nowFn().getTime() > expiresAtMs) {
        throw new AppError('forbidden', '预签名下载链接已过期')
      }

      if (deletedObjectTombstones.has(objectKey)) {
        throw new AppError('not_found', '对象已被删除')
      }

      const found = await deps.storage.getObject({ tenantId, path: objectKey })
      if (!found) {
        throw new AppError('not_found', '对象不存在')
      }

      return {
        body: found.body,
        contentType: found.meta.contentType,
        headers: DOWNLOAD_SAFETY_HEADERS,
      }
    },

    scrubImagePrivacyMetadata(bytes: Uint8Array, contentType: string) {
      return scrubBinaryImagePrivacyMetadata(bytes, contentType)
    },

    setTenantQuotaBytes(tenantId: string, quotaBytes: number): void {
      const safeTenantId = assertSafeTenantId(tenantId)
      if (!Number.isFinite(quotaBytes) || quotaBytes < 0) {
        throw new AppError('invalid_input', '租户配额字节数必须为非负数')
      }
      customQuotas.set(safeTenantId, Math.floor(quotaBytes))
    },

    getTenantQuotaSnapshot(tenantId: string): TenantStorageQuotaSnapshot {
      const safeTenantId = assertSafeTenantId(tenantId)
      const { usedBytes, objectCount } = computeTenantUsedBytes(safeTenantId)
      return {
        tenantId: safeTenantId,
        usedBytes,
        quotaBytes: resolveQuotaForTenant(safeTenantId),
        objectCount,
      }
    },

    async deleteTenantObject(tenantId: string, objectKey: string): Promise<{ readonly freedBytes: number }> {
      gateway.assertObjectKeyBelongsToTenant(tenantId, objectKey)
      const tenantMap = tenantObjects.get(tenantId)
      const tracked = tenantMap?.get(objectKey)
      if (tracked) {
        tenantMap?.delete(objectKey)
        deletedObjectTombstones.add(objectKey)
        return { freedBytes: tracked.sizeBytes }
      }

      if (deletedObjectTombstones.has(objectKey)) {
        return { freedBytes: 0 }
      }

      const existing = await deps.storage.getObject({ tenantId, path: objectKey })
      if (!existing) {
        return { freedBytes: 0 }
      }
      deletedObjectTombstones.add(objectKey)
      return { freedBytes: existing.meta.sizeBytes }
    },

    issueC2paProvenanceManifest(input): C2paProvenanceManifest {
      gateway.assertObjectKeyBelongsToTenant(input.tenantId, input.objectKey)
      if (!VALID_DIGITAL_SOURCE_TYPES.has(input.digitalSourceType)) {
        throw new AppError('invalid_input', `非法 C2PA 数字来源类型: ${String(input.digitalSourceType)}`)
      }

      const contentSha256 = sha256Hex(input.contentBytes)
      const aiGeneratedDisclosureRequired = input.digitalSourceType !== 'digitalCapture'
      const manifestWithoutSig: Omit<C2paProvenanceManifest, 'hmacSignature'> = {
        manifestId: `urn:c2pa:${randomUUID()}`,
        tenantId: input.tenantId,
        objectKey: input.objectKey,
        contentSha256,
        generatorName: C2PA_GENERATOR_NAME,
        digitalSourceType: input.digitalSourceType,
        aiGeneratedDisclosureRequired,
        issuedAtIso: nowFn().toISOString(),
      }
      const hmacSignature = hmacSha256Hex(signingKey, buildC2paSigningPayload(manifestWithoutSig))

      return {
        ...manifestWithoutSig,
        hmacSignature,
      }
    },

    verifyC2paProvenanceManifest(manifest: C2paProvenanceManifest, contentBytes: Uint8Array): boolean {
      if (!VALID_DIGITAL_SOURCE_TYPES.has(manifest.digitalSourceType)) {
        return false
      }
      const expectedDisclosure = manifest.digitalSourceType !== 'digitalCapture'
      if (manifest.aiGeneratedDisclosureRequired !== expectedDisclosure) {
        return false
      }

      const actualContentSha256 = sha256Hex(contentBytes)
      if (!constantTimeHexEqual(manifest.contentSha256, actualContentSha256)) {
        return false
      }

      const expectedSig = hmacSha256Hex(signingKey, buildC2paSigningPayload(manifest))
      return constantTimeHexEqual(expectedSig, manifest.hmacSignature)
    },

    formatTenantScopedKey(kind: 'cache' | 'queue' | 'vector', tenantId: string, logicalKey: string): string {
      if (!VALID_SCOPED_KEY_KINDS.has(kind)) {
        throw new AppError('invalid_input', `非法命名空间键类型: ${String(kind)}`)
      }
      const safeTenantId = assertSafeTenantId(tenantId)
      if (typeof logicalKey !== 'string' || logicalKey.trim().length === 0 || logicalKey.includes('\0')) {
        throw new AppError('invalid_input', '命名空间逻辑键不能为空或包含空字符')
      }
      return `${kind}:t:${safeTenantId}:${logicalKey}`
    },

    assertKeyMatchesTenant(kind: 'cache' | 'queue' | 'vector', expectedTenantId: string, fullScopedKey: string): string {
      if (!VALID_SCOPED_KEY_KINDS.has(kind)) {
        throw new AppError('invalid_input', `非法命名空间键类型: ${String(kind)}`)
      }
      const safeExpectedTenantId = assertSafeTenantId(expectedTenantId)
      if (typeof fullScopedKey !== 'string' || fullScopedKey.trim().length === 0 || fullScopedKey.includes('\0')) {
        throw new AppError('invalid_input', '命名空间完整键不能为空或包含空字符')
      }

      const firstColon = fullScopedKey.indexOf(':')
      if (firstColon <= 0) {
        throw new AppError('invalid_input', '命名空间键缺少类型前缀')
      }
      const actualKind = fullScopedKey.slice(0, firstColon)
      if (!VALID_SCOPED_KEY_KINDS.has(actualKind as 'cache' | 'queue' | 'vector')) {
        throw new AppError('invalid_input', '命名空间键类型前缀非法')
      }

      const afterKind = fullScopedKey.slice(firstColon + 1)
      if (!afterKind.startsWith('t:')) {
        throw new AppError('invalid_input', '命名空间键缺少租户标记段')
      }

      const afterMarker = afterKind.slice(2)
      const tenantColon = afterMarker.indexOf(':')
      if (tenantColon <= 0) {
        throw new AppError('invalid_input', '命名空间键缺少租户边界分隔符')
      }

      const actualTenantId = afterMarker.slice(0, tenantColon)
      const logicalKey = afterMarker.slice(tenantColon + 1)
      if (logicalKey.trim().length === 0) {
        throw new AppError('invalid_input', '命名空间逻辑键不能为空')
      }

      assertSafeTenantId(actualTenantId)

      if (actualKind !== kind) {
        throw new AppError('invalid_input', `命名空间键类型不匹配: 期望 ${kind}, 实际 ${actualKind}`)
      }

      if (actualTenantId !== safeExpectedTenantId) {
        throw new AppError('forbidden', '禁止跨租户访问缓存/队列/向量命名空间键')
      }

      return logicalKey
    },
  }

  return gateway
}
