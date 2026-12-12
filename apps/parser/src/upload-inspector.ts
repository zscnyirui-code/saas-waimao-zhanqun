// B1-01..05, B1-11, B1-14：上传校验、魔数与扩名双检、安全防炸弹脱宏、同租户去重、定级与提示注入扫描。

import { createHash, randomUUID } from 'node:crypto'
import { AppError, type DataLevel, DEFAULT_DATA_LEVEL } from '@platform/core'
import { detectPromptInjection } from '@platform/guards'
import type { SourceFileCategory, SourceFileRecord, SupportedUploadFormat, UploadInspectionInput } from './types.ts'
import { MAX_ARCHIVE_DEPTH, MAX_ARCHIVE_UNCOMPRESSED_BYTES, MAX_DOC_BYTES, MAX_VIDEO_BYTES } from './types.ts'

const VIDEO_FORMATS: ReadonlySet<SupportedUploadFormat> = new Set(['mp4', 'mov'])
const IMAGE_FORMATS: ReadonlySet<SupportedUploadFormat> = new Set(['jpg', 'png', 'heic', 'webp'])
const ZIP_CONTAINER_FORMATS: ReadonlySet<SupportedUploadFormat> = new Set(['zip', 'docx', 'xlsx', 'pptx'])

const MIME_BY_FORMAT: Record<SupportedUploadFormat, readonly string[]> = {
  pdf: ['application/pdf'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/zip'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/zip'],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/zip'],
  csv: ['text/csv', 'application/csv', 'text/plain'],
  jpg: ['image/jpeg', 'image/jpg'],
  png: ['image/png'],
  heic: ['image/heic', 'image/heif'],
  webp: ['image/webp'],
  mp4: ['video/mp4'],
  mov: ['video/quicktime'],
  zip: ['application/zip', 'application/x-zip-compressed'],
}

function startsWithBytes(buf: Uint8Array, prefix: readonly number[], offset = 0): boolean {
  if (buf.length < offset + prefix.length) return false
  for (let i = 0; i < prefix.length; i += 1) {
    if (buf[offset + i] !== prefix[i]) return false
  }
  return true
}

function extractExtensionFormat(fileName: string): SupportedUploadFormat {
  const base = fileName.trim().toLowerCase()
  const dotIdx = base.lastIndexOf('.')
  if (dotIdx <= 0 || dotIdx === base.length - 1) {
    throw new AppError('invalid_input', `File name must include a valid extension: ${fileName}`)
  }
  const rawExt = base.slice(dotIdx + 1)
  const ext = rawExt === 'jpeg' ? 'jpg' : rawExt
  if (
    ext === 'pdf' ||
    ext === 'docx' ||
    ext === 'xlsx' ||
    ext === 'csv' ||
    ext === 'pptx' ||
    ext === 'jpg' ||
    ext === 'png' ||
    ext === 'heic' ||
    ext === 'webp' ||
    ext === 'mp4' ||
    ext === 'mov' ||
    ext === 'zip'
  ) {
    return ext
  }
  throw new AppError('invalid_input', `Unsupported upload file extension: .${rawExt}`)
}

/** B1-02 魔数校验：确保文件头字节与扩展名、声明 MIME 一致，拒绝伪装扩展名 */
function verifyMagicBytes(format: SupportedUploadFormat, headerBytes: Uint8Array): boolean {
  if (headerBytes.length === 0) return false
  switch (format) {
    case 'pdf':
      return startsWithBytes(headerBytes, [0x25, 0x50, 0x44, 0x46]) // %PDF
    case 'png':
      return startsWithBytes(headerBytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    case 'jpg':
      return startsWithBytes(headerBytes, [0xff, 0xd8, 0xff])
    case 'webp':
      return startsWithBytes(headerBytes, [0x52, 0x49, 0x46, 0x46], 0) && (headerBytes.length < 12 || startsWithBytes(headerBytes, [0x57, 0x45, 0x42, 0x50], 8))
    case 'heic':
    case 'mp4':
      return startsWithBytes(headerBytes, [0x66, 0x74, 0x79, 0x70], 4) // ....ftyp
    case 'mov':
      return (
        startsWithBytes(headerBytes, [0x66, 0x74, 0x79, 0x70], 4) ||
        startsWithBytes(headerBytes, [0x6d, 0x6f, 0x6f, 0x76], 4) ||
        startsWithBytes(headerBytes, [0x77, 0x69, 0x64, 0x65], 4)
      )
    case 'zip':
    case 'docx':
    case 'xlsx':
    case 'pptx':
      return (
        startsWithBytes(headerBytes, [0x50, 0x4b, 0x03, 0x04]) ||
        startsWithBytes(headerBytes, [0x50, 0x4b, 0x05, 0x06]) ||
        startsWithBytes(headerBytes, [0x50, 0x4b, 0x07, 0x08])
      )
    case 'csv': {
      // 拒绝已知二进制魔数与 NUL 字节，并校验有效 UTF-8
      if (
        startsWithBytes(headerBytes, [0x25, 0x50, 0x44, 0x46]) ||
        startsWithBytes(headerBytes, [0x50, 0x4b, 0x03, 0x04]) ||
        startsWithBytes(headerBytes, [0x89, 0x50, 0x4e, 0x47]) ||
        startsWithBytes(headerBytes, [0xff, 0xd8, 0xff]) ||
        startsWithBytes(headerBytes, [0x4d, 0x5a])
      ) {
        return false
      }
      for (const b of headerBytes) {
        if (b === 0) return false
      }
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(headerBytes)
        return true
      } catch {
        return false
      }
    }
  }
}

// R-099：只识别明确的名单文件名，不读取文件正文推测是否含个人信息。
function isCustomerListFileName(fileName: string): boolean {
  return /(?:^|[^a-z0-9])customer[-_ ]+lists?(?=$|[^a-z0-9])|客户名单|客戶名單/i.test(fileName)
}

/** B1-05 根据文件名与格式推断默认文件分类 */
function inferCategory(fileName: string, format: SupportedUploadFormat): SourceFileCategory {
  const lower = fileName.toLowerCase()
  if (/price|pricing|quote|quotation|fob|cif|exw|价格|报价/.test(lower)) {
    return 'PRICE_LIST'
  }
  if (/test[-_ ]?report|lab[-_ ]?report|lm79|lm80|检测|测试报告/.test(lower)) {
    return 'TEST_REPORT'
  }
  if (/cert|certificate|证书/.test(lower)) {
    return IMAGE_FORMATS.has(format) ? 'CERT_PHOTO' : 'CERTIFICATE'
  }
  if (/registration|license|营业执照|登记/.test(lower)) {
    return 'REGISTRATION_DOC'
  }
  if (/company[-_ ]?profile|about|公司介绍|简介/.test(lower)) {
    return 'COMPANY_PROFILE'
  }
  if (/spec|datasheet|data[-_ ]?sheet|规格/.test(lower)) {
    return 'SPEC_SHEET'
  }
  if (IMAGE_FORMATS.has(format)) {
    if (/factory|workshop|plant|工厂|车间/.test(lower)) return 'FACTORY_IMAGE'
    if (/exhibition|expo|booth|fair|展会/.test(lower)) return 'EXHIBITION_IMAGE'
    if (/scene|application|install|场景/.test(lower)) return 'SCENE_IMAGE'
    return 'PRODUCT_WHITE_BG_IMAGE'
  }
  return 'PRODUCT_CATALOG'
}

/** B1-11 / R-099：客户名单默认 PERSONAL；价格表始终 INTERNAL。 */
function determineDataLevel(category: SourceFileCategory, alreadyPubliclyPublished?: boolean): DataLevel {
  if (category === 'CUSTOMER_LIST') return 'PERSONAL'
  if (category === 'PRICE_LIST') {
    return 'INTERNAL'
  }
  return alreadyPubliclyPublished === true ? 'PUBLIC' : DEFAULT_DATA_LEVEL
}

function computeContentSha256(body: string | Uint8Array): string {
  const hash = createHash('sha256')
  if (typeof body === 'string') {
    hash.update(body, 'utf8')
  } else {
    hash.update(body)
  }
  return hash.digest('hex')
}

function decodeTextForInjectionScan(body: string | Uint8Array): string {
  if (typeof body === 'string') return body
  return new TextDecoder('utf-8', { fatal: false }).decode(body)
}

export interface UploadRegistryStore {
  inspectAndRegisterUpload(input: UploadInspectionInput): SourceFileRecord
  reclassifyToPublic(input: { tenantId: string; fileId: string; merchantDoubleConfirmed: boolean }): SourceFileRecord
}

/** 创建上传进件注册器（按实例隔离租户文件与内容哈希去重索引） */
export function createUploadRegistryStore(): UploadRegistryStore {
  const recordsById = new Map<string, SourceFileRecord>()
  const shaIndexByTenant = new Map<string, Map<string, { firstFileId: string; customerList: boolean }>>()

  const inspectAndRegisterUpload = (input: UploadInspectionInput): SourceFileRecord => {
    const tenantId = input.tenantId.trim()
    const fileName = input.fileName.trim()
    if (!tenantId || !fileName) {
      throw new AppError('invalid_input', 'tenantId and fileName are required')
    }

    // B1-01/02：扩展名、声明 MIME 与文件头魔数双重校验
    const detectedFormat = extractExtensionFormat(fileName)
    if (!verifyMagicBytes(detectedFormat, input.headerBytes)) {
      throw new AppError('invalid_input', `File header magic bytes do not match extension .${detectedFormat}`, {
        fileName,
        detectedFormat,
      })
    }

    const declaredMime = input.declaredMime.trim().toLowerCase()
    if (declaredMime && !MIME_BY_FORMAT[detectedFormat].includes(declaredMime)) {
      throw new AppError('invalid_input', `Declared MIME ${declaredMime} mismatches format ${detectedFormat}`, {
        fileName,
        declaredMime,
        detectedFormat,
      })
    }

    // B1-02：大小上限校验（文档/图片/压缩包 <= 50MB；视频 <= 500MB）
    const maxBytes = VIDEO_FORMATS.has(detectedFormat) ? MAX_VIDEO_BYTES : MAX_DOC_BYTES
    if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0 || input.sizeBytes > maxBytes) {
      throw new AppError('invalid_input', `File size ${input.sizeBytes} exceeds limit ${maxBytes}`, {
        sizeBytes: input.sizeBytes,
        maxBytes,
      })
    }

    // B1-03：病毒扫描与 Office 宏检测
    if (input.hasVirusSignature === true) {
      throw new AppError('validation_failed', `File ${fileName} rejected due to virus signature`)
    }
    if (input.hasOfficeMacro === true) {
      throw new AppError('validation_failed', `File ${fileName} rejected due to embedded Office VBA macro`)
    }

    // B1-03：压缩包/OOXML 容器条目安全校验（VBA 宏、解压总体积上限、嵌套深度上限）
    if (input.archiveEntries && input.archiveEntries.length > 0) {
      let totalUncompressed = 0
      for (const entry of input.archiveEntries) {
        if (entry.hasVbaMacro === true) {
          throw new AppError('validation_failed', `Archive entry ${entry.path} contains VBA macro`)
        }
        if (!Number.isFinite(entry.depth) || entry.depth < 0 || entry.depth > MAX_ARCHIVE_DEPTH) {
          throw new AppError('invalid_input', `Archive entry ${entry.path} exceeds max depth ${MAX_ARCHIVE_DEPTH}`)
        }
        if (!Number.isFinite(entry.uncompressedBytes) || entry.uncompressedBytes < 0 || !Number.isFinite(entry.compressedBytes) || entry.compressedBytes < 0) {
          throw new AppError('invalid_input', `Invalid archive entry byte counts for ${entry.path}`)
        }
        totalUncompressed += entry.uncompressedBytes
        if (totalUncompressed > MAX_ARCHIVE_UNCOMPRESSED_BYTES) {
          throw new AppError('invalid_input', `Archive uncompressed bytes exceed limit ${MAX_ARCHIVE_UNCOMPRESSED_BYTES}`)
        }
      }
    } else if (ZIP_CONTAINER_FORMATS.has(detectedFormat) && input.sizeBytes > MAX_ARCHIVE_UNCOMPRESSED_BYTES) {
      throw new AppError('invalid_input', `Archive size exceeds uncompressed limit ${MAX_ARCHIVE_UNCOMPRESSED_BYTES}`)
    }

    // B1-03：图片删除 GPS EXIF 定位信息
    const gpsStripped = IMAGE_FORMATS.has(detectedFormat) && input.gpsExifPresent === true

    // B1-04：按租户隔离的 SHA-256 内容去重
    const sha256 = computeContentSha256(input.bodyTextOrBytes)
    let tenantHashes = shaIndexByTenant.get(tenantId)
    if (!tenantHashes) {
      tenantHashes = new Map()
      shaIndexByTenant.set(tenantId, tenantHashes)
    }
    const previous = tenantHashes.get(sha256)
    const id = randomUUID()

    // B1-04 / R-099：同租户同内容一旦识别为客户名单，后续副本沿用该定级，去重仍指向首次上传。
    const category =
      previous?.customerList || isCustomerListFileName(fileName) ? 'CUSTOMER_LIST' : (input.categoryHint ?? inferCategory(fileName, detectedFormat))
    const dataLevel = determineDataLevel(category, input.alreadyPubliclyPublished)

    // B1-14：文档内容提示注入检测（只做标记不改变系统行为）
    const textForScan = decodeTextForInjectionScan(input.bodyTextOrBytes)
    const injection = detectPromptInjection(textForScan)

    const record: SourceFileRecord = {
      id,
      tenantId,
      fileName,
      detectedFormat,
      sha256,
      deduplicatedOfFileId: previous?.firstFileId ?? null,
      category,
      dataLevel,
      gpsStripped,
      suspiciousInjectionDetected: injection.detected,
      status: 'COMPLETED',
    }
    tenantHashes.set(sha256, { firstFileId: previous?.firstFileId ?? id, customerList: category === 'CUSTOMER_LIST' })
    recordsById.set(id, record)
    return record
  }

  const reclassifyToPublic = (input: { tenantId: string; fileId: string; merchantDoubleConfirmed: boolean }): SourceFileRecord => {
    const existing = recordsById.get(input.fileId)
    if (!existing) {
      throw new AppError('not_found', `Source file not found: ${input.fileId}`)
    }
    // B1-11 跨租户隔离
    if (existing.tenantId !== input.tenantId) {
      throw new AppError('forbidden', 'Cannot reclassify a source file owned by another tenant')
    }
    // R-099：也保护在识别为客户名单之前上传的同内容记录。
    if (existing.category === 'CUSTOMER_LIST' || shaIndexByTenant.get(existing.tenantId)?.get(existing.sha256)?.customerList) {
      throw new AppError('forbidden', 'Customer lists cannot be reclassified to PUBLIC')
    }
    // B1-11：价格表永久 INTERNAL，不允许改标为 PUBLIC
    if (existing.category === 'PRICE_LIST') {
      throw new AppError('forbidden', 'PRICE_LIST files must remain INTERNAL and cannot be reclassified to PUBLIC')
    }
    // B1-11：改标为公开须商户二次确认
    if (!input.merchantDoubleConfirmed) {
      throw new AppError('precondition_failed', 'Merchant double confirmation is required to reclassify file to PUBLIC')
    }

    const updated: SourceFileRecord = {
      ...existing,
      dataLevel: 'PUBLIC',
    }
    recordsById.set(existing.id, updated)
    return updated
  }

  return { inspectAndRegisterUpload, reclassifyToPublic }
}
