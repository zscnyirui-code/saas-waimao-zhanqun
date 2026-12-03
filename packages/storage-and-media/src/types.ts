// ARCHITECTURE.md §5.7 租户隔离对象存储、短期签名上传/下载链接、R-061 10GB 配额门禁、图像 EXIF/GPS 隐私剥离、C2PA 溯源清单与缓存/队列租户键命名空间契约。

import type { ObjectStorageAdapter, PdfActiveContentScanner } from '@platform/adapters'
import type { AuditSink } from '@platform/core'

/** R-061 默认免费存储配额：10 GB */
export const DEFAULT_TENANT_STORAGE_QUOTA_BYTES = 10 * 1024 * 1024 * 1024

export type StorageCategory = 'intake' | 'assets' | 'releases' | 'exports' | 'kyb_private'

export interface PresignedUploadGrant {
  readonly url: string
  readonly objectKey: string
  readonly tenantId: string
  readonly contentType: string
  readonly maxBytes: number
  readonly expiresAtIso: string
}

export interface PresignedDownloadGrant {
  readonly url: string
  readonly objectKey: string
  readonly tenantId: string
  readonly expiresAtIso: string
}

export interface StoredMediaArtifact {
  readonly objectKey: string
  readonly tenantId: string
  readonly category: StorageCategory
  readonly contentType: string
  readonly sizeBytes: number
  readonly sha256: string
  readonly exifScrubbed: boolean
  readonly removedMetadataSegments: number
}

export interface C2paProvenanceManifest {
  readonly manifestId: string
  readonly tenantId: string
  readonly objectKey: string
  readonly contentSha256: string
  readonly generatorName: string
  readonly digitalSourceType: 'trainedAlgorithmicMedia' | 'compositeWithTrainedAlgorithmicMedia' | 'digitalCapture'
  readonly aiGeneratedDisclosureRequired: boolean
  readonly issuedAtIso: string
  readonly hmacSignature: string
}

export interface TenantStorageQuotaSnapshot {
  readonly tenantId: string
  readonly usedBytes: number
  readonly quotaBytes: number
  readonly objectCount: number
}

export interface TenantStorageGatewayDeps {
  readonly storage: ObjectStorageAdapter
  readonly audit: AuditSink
  readonly signingKeyMaterial?: string
  readonly defaultQuotaBytes?: number
  readonly now?: () => Date
  /** PDF 主动内容语义扫描器；缺省使用 createPdfjsActiveContentScanner()（FU-M-I6-PDF-NORMALIZE） */
  readonly pdfScanner?: PdfActiveContentScanner
}

export interface TenantStorageAndMediaGateway {
  /** 构造并强校验租户前缀路径 `tenants/<tenantId>/<category>/<safeName>`，拦截 `..`、空字节与跨租户路径越界 */
  buildSafeTenantObjectKey(tenantId: string, category: StorageCategory, fileName: string): string
  assertObjectKeyBelongsToTenant(tenantId: string, objectKey: string): void

  /** 签发与校验绑定方法、MIME、最大字节数及租户身份的短期预签名上传/下载 URL */
  createPresignedUpload(input: {
    readonly tenantId: string
    readonly category: StorageCategory
    readonly fileName: string
    readonly contentType: string
    readonly maxBytes: number
    readonly ttlSec?: number
  }): PresignedUploadGrant

  executePresignedUpload(input: { readonly url: string; readonly contentType: string; readonly body: Uint8Array }): Promise<StoredMediaArtifact>

  createPresignedDownload(input: {
    readonly tenantId: string
    readonly objectKey: string
    readonly actorUserId: string
    readonly ttlSec?: number
  }): Promise<PresignedDownloadGrant>

  verifyAndReadByPresignedDownload(
    url: string,
  ): Promise<{ readonly body: Uint8Array; readonly contentType: string; readonly headers: Readonly<Record<string, string>> }>

  /** 图像二进制 EXIF/GPS/文本隐私元数据无损剥离（JPEG APP1/APP13/COM 与 PNG eXIf/tEXt/iTXt/zTXt） */
  scrubImagePrivacyMetadata(
    bytes: Uint8Array,
    contentType: string,
  ): { readonly cleanedBytes: Uint8Array; readonly exifScrubbed: boolean; readonly removedSegments: number }

  /** R-061 10 GB 存储配额统计、自定义配额调整与删除释放配额 */
  setTenantQuotaBytes(tenantId: string, quotaBytes: number): void
  getTenantQuotaSnapshot(tenantId: string): TenantStorageQuotaSnapshot
  deleteTenantObject(tenantId: string, objectKey: string): Promise<{ readonly freedBytes: number }>

  /** F4 / C10 AI 媒体 C2PA 风格来源清单签发与防篡改验签 */
  issueC2paProvenanceManifest(input: {
    readonly tenantId: string
    readonly objectKey: string
    readonly contentBytes: Uint8Array
    readonly digitalSourceType: C2paProvenanceManifest['digitalSourceType']
  }): C2paProvenanceManifest
  verifyC2paProvenanceManifest(manifest: C2paProvenanceManifest, contentBytes: Uint8Array): boolean

  /** ARCHITECTURE.md §5.7 缓存键与异步队列任务键强制租户命名空间守卫 */
  formatTenantScopedKey(kind: 'cache' | 'queue' | 'vector', tenantId: string, logicalKey: string): string
  assertKeyMatchesTenant(kind: 'cache' | 'queue' | 'vector', expectedTenantId: string, fullScopedKey: string): string
}
