// B1 资料进件与解析（docs/ARCHITECTURE.md §3 进程内解析器：覆盖有文本层的 PDF、表格、Word、网页及五类导入来源）。

import type { DataLevel, FactSubjectType, FactValue } from '@platform/core'
import type { IndustryPackRegistry } from '@platform/industry-packs'

export const SUPPORTED_UPLOAD_FORMATS = ['pdf', 'docx', 'xlsx', 'csv', 'pptx', 'jpg', 'png', 'heic', 'webp', 'mp4', 'mov', 'zip'] as const
export type SupportedUploadFormat = (typeof SUPPORTED_UPLOAD_FORMATS)[number]

export const MAX_DOC_BYTES = 50 * 1024 * 1024
export const MAX_VIDEO_BYTES = 500 * 1024 * 1024
export const MAX_ARCHIVE_UNCOMPRESSED_BYTES = 100 * 1024 * 1024
export const MAX_ARCHIVE_DEPTH = 3

export type SourceFileCategory =
  | 'PRODUCT_CATALOG'
  | 'SPEC_SHEET'
  | 'CERTIFICATE'
  | 'TEST_REPORT'
  | 'COMPANY_PROFILE'
  | 'PRICE_LIST'
  | 'CUSTOMER_LIST'
  | 'REGISTRATION_DOC'
  | 'PRODUCT_WHITE_BG_IMAGE'
  | 'SCENE_IMAGE'
  | 'FACTORY_IMAGE'
  | 'EXHIBITION_IMAGE'
  | 'CERT_PHOTO'

export type ImportSourceKind = 'UPLOADED_FILE' | 'LEGACY_WEBSITE' | 'SPREADSHEET_EXPORT' | 'ALIBABA_STORE' | 'AMAZON_STORE' | 'SOCIAL_PROFILE'

export type ParseJobStatus = 'QUEUED' | 'PARSING' | 'COMPLETED' | 'PARTIAL_FAILED' | 'FAILED'

export interface ArchiveEntrySummary {
  readonly path: string
  readonly compressedBytes: number
  readonly uncompressedBytes: number
  readonly depth: number
  readonly hasVbaMacro?: boolean
}

export interface UploadInspectionInput {
  readonly tenantId: string
  readonly fileName: string
  readonly declaredMime: string
  readonly sizeBytes: number
  /** 文件头前若干字节，用于与扩展名做双重真实类型校验（B1-02） */
  readonly headerBytes: Uint8Array
  readonly bodyTextOrBytes: string | Uint8Array
  readonly hasVirusSignature?: boolean
  readonly hasOfficeMacro?: boolean
  readonly gpsExifPresent?: boolean
  readonly archiveEntries?: readonly ArchiveEntrySummary[]
  readonly alreadyPubliclyPublished?: boolean
  readonly categoryHint?: SourceFileCategory
}

export interface SourceFileRecord {
  readonly id: string
  readonly tenantId: string
  readonly fileName: string
  readonly detectedFormat: SupportedUploadFormat
  readonly sha256: string
  readonly deduplicatedOfFileId: string | null
  readonly category: SourceFileCategory
  readonly dataLevel: DataLevel
  readonly gpsStripped: boolean
  readonly suspiciousInjectionDetected: boolean
  readonly status: ParseJobStatus
}

export interface ParsedBlock {
  readonly blockId: string
  readonly fileId: string
  readonly kind: 'HEADING' | 'PARAGRAPH' | 'TABLE' | 'IMAGE_REF'
  readonly pageNumber: number
  readonly sectionTitle?: string
  readonly text: string
  readonly tableRows?: readonly (readonly string[])[]
}

export interface CandidateFactProvenance {
  readonly sourceKind: ImportSourceKind
  readonly sourceFileId?: string
  readonly sourceUrl?: string
  readonly pageNumber?: number
  readonly rowOrRegion?: string
}

export interface ExtractedCandidateFact {
  readonly id: string
  readonly tenantId: string
  readonly subjectType: FactSubjectType
  readonly subjectRef: string
  readonly attributeKey: string
  readonly value: FactValue
  readonly confidence: number
  readonly provenance: CandidateFactProvenance
}

export interface ColumnMappingSuggestion {
  readonly headerName: string
  readonly suggestedAttributeKey: string | null
  readonly detectedUnit: string | null
  readonly targetStandardUnit: string | null
  readonly confidence: number
}

export interface ProductSheetImportResult {
  readonly modelGroups: readonly {
    readonly modelCode: string
    readonly variantCount: number
    readonly facts: readonly ExtractedCandidateFact[]
  }[]
  readonly discardedWithoutProvenance: number
}

interface ProductCategory {
  registry: IndustryPackRegistry
  packCode: string
  subcategoryCode: string
}

export type ProductColumnMappingInput = ProductCategory & ({ headers: readonly string[]; csvText?: never } | { csvText: string; headers?: never })

export type ProductTableImportInput = ProductCategory & {
  tenantId: string
  fileId: string
  confirmedMapping: Readonly<Record<string, string>>
  modelColumn: string
} & ({ rows: readonly Record<string, string>[]; csvText?: never } | { csvText: string; rows?: never })

export interface IntakeParserEngine {
  inspectAndRegisterUpload(input: UploadInspectionInput): SourceFileRecord
  reclassifyToPublic(input: { tenantId: string; fileId: string; merchantDoubleConfirmed: boolean }): SourceFileRecord
  parseInProcessDocument(input: { tenantId: string; fileId: string; rawContent: string }): readonly ParsedBlock[]
  suggestTableColumnMappings(input: ProductColumnMappingInput): readonly ColumnMappingSuggestion[]
  importProductTable(input: ProductTableImportInput): ProductSheetImportResult
  filterValidCandidateFacts(candidates: readonly Partial<ExtractedCandidateFact>[]): {
    readonly accepted: readonly ExtractedCandidateFact[]
    readonly discardedCount: number
  }
  importExternalSource(input: {
    tenantId: string
    sourceKind: Exclude<ImportSourceKind, 'UPLOADED_FILE'>
    sourceUrlOrName: string
    rawHtmlOrText: string
  }): readonly ExtractedCandidateFact[]
  deleteSourceFile(input: {
    tenantId: string
    fileId: string
    factSources: ReadonlyMap<string, readonly string[]>
    factPageUsages: ReadonlyMap<string, readonly string[]>
  }): {
    readonly orphanedFactIds: readonly string[]
    readonly affectedPageIds: readonly string[]
  }
}
