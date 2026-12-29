// 资料进件解析预览、列映射校验、行级修正分流与唯一证据影响纯同构模型（零客户端指令依赖）。

export type IntakeParseLocale = 'zh-CN' | 'en'

export type ParseJobBackendStatus = 'PENDING' | 'PROCESSING' | 'DONE' | 'PARTIAL' | 'FAILED'

export type ParseJobDisplayStatus = 'queued' | 'processing' | 'completed' | 'partial' | 'failed'

export type ParseFileScanStatus = 'CLEAN' | 'PENDING' | 'REJECTED'

export type IntakeSourceKind = 'spreadsheet' | 'pdf'

export type StandardFactFieldKey = 'unmapped' | 'attributeKey' | 'valueDisplay' | 'evidenceSource' | 'subjectType' | 'validUntil'

export const REQUIRED_MAPPING_FIELDS = ['attributeKey', 'valueDisplay', 'evidenceSource'] as const

export type RequiredMappingFieldKey = (typeof REQUIRED_MAPPING_FIELDS)[number]

export const ALL_STANDARD_FACT_FIELDS: readonly StandardFactFieldKey[] = [
  'unmapped',
  'attributeKey',
  'valueDisplay',
  'evidenceSource',
  'subjectType',
  'validUntil',
]

export const DNT_ROUTE = '/facts/dnt' as const
export const FACTS_LEDGER_ROUTE = '/facts' as const
export const INCOTERMS_ROUTE = '/facts/incoterms' as const
export const MAX_PARSE_JOB_ATTEMPTS = 20

export interface IntakeParseJobRecord {
  readonly jobId: string
  readonly fileName: string
  readonly mimeType: string
  readonly status: ParseJobBackendStatus
  readonly attempt: number
  readonly scanStatus: ParseFileScanStatus
  readonly errorCode: string | null
  readonly errorDetail?: string | null
  readonly factsProposed: number
  readonly factsNotStored?: number | null
  readonly rowsLeftOut?: number | null
  readonly updatedAt?: string | null
}

export interface SheetColumnDescriptor {
  readonly columnId: string
  readonly headerLabel: string
  readonly sampleValues: readonly string[]
}

export interface SheetPreviewRow {
  readonly rowId: string
  readonly rowNumber: number
  readonly cells: Readonly<Record<string, string>>
}

export interface SheetParsePreview {
  readonly jobId: string
  readonly fileName: string
  readonly columns: readonly SheetColumnDescriptor[]
  readonly rows: readonly SheetPreviewRow[]
}

export type ColumnMappingState = Readonly<Record<string, StandardFactFieldKey>>

export interface MappingValidationResult {
  readonly canProceed: boolean
  readonly missingRequiredFields: readonly RequiredMappingFieldKey[]
  readonly duplicateFields: readonly Exclude<StandardFactFieldKey, 'unmapped'>[]
}

export type RowValidationErrorCode = 'invalid_attribute_key' | 'empty_value' | 'missing_evidence_source' | 'invalid_valid_until'

export type SupportedFactSubjectType = 'COMPANY' | 'PRODUCT' | 'BRAND' | 'FACTORY'

export interface FailedIntakeRowDraft {
  readonly rowId: string
  readonly rowNumber: number
  readonly sourceFileName: string
  readonly subjectType: SupportedFactSubjectType
  readonly attributeKey: string
  readonly valueDisplay: string
  readonly evidenceSource: string
  readonly validUntil: string
  readonly errorCodes: readonly RowValidationErrorCode[]
}

export type CandidateFactStatus = 'pending' | 'confirmed' | 'rejected' | 'unverified'

export interface IntakeCandidateFact {
  readonly id: string
  readonly subjectType: SupportedFactSubjectType
  readonly subjectId: string | null
  readonly subjectLabel: string | null
  readonly attributeKey: string
  readonly valueDisplay: string
  readonly sourceKey: string
  readonly sourceLabel: string
  readonly status: CandidateFactStatus
  readonly validUntil: string | null
  readonly evidenceCount: number
  readonly evidenceMissing: boolean
  readonly evidenceDocumentRef: string | null
  readonly rejectionReason?: string | null
  readonly updatedAtIso: string
}

export interface DownstreamPageImpact {
  readonly pageRef: string
  readonly route: string
  readonly titleLabel: string
  readonly versionLabel: string
}

export interface DownstreamQuoteImpact {
  readonly quoteRef: string
  readonly quoteNumber: string
  readonly buyerLabel: string
  readonly statusLabel: string
}

export interface SoleEvidenceImpactReport {
  readonly factId: string
  readonly pages: readonly DownstreamPageImpact[]
  readonly quotes: readonly DownstreamQuoteImpact[]
}

const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_CONTAINS_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const ATTRIBUTE_KEY_RE = /^[a-z][a-z0-9_]{1,63}$/
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const CJK_RE = /[\u4e00-\u9fff]/

export function scrubUuidText(input: string | null | undefined, fallback = '—'): string {
  if (input == null) return fallback
  const scrubbed = input
    .replace(UUID_GLOBAL_RE, (matched) => {
      const compact = matched.replace(/-/g, '').toUpperCase()
      return `REF-${compact.slice(-6)}`
    })
    .trim()
  return scrubbed.length > 0 ? scrubbed : fallback
}

export function formatReferenceBadge(prefix: 'JOB' | 'FCT' | 'EVD' | 'PAG' | 'QTE', rawId: string): string {
  const compact = rawId.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  const suffix = compact.slice(-6).padStart(6, '0')
  return `${prefix}-${suffix}`
}

export function buildSafeScopeKey(tenantId: string, userId: string, locale: string): string {
  const tRef = formatReferenceBadge('JOB', tenantId)
  const uRef = formatReferenceBadge('FCT', userId)
  return `intake-${tRef}-${uRef}-${locale}`
}

export function formatLocalizedColumnHeader(col: Pick<SheetColumnDescriptor, 'columnId' | 'headerLabel'>, locale: IntakeParseLocale): string {
  const cleanHeader = scrubUuidText(col.headerLabel, col.columnId)
  if (locale !== 'en' || !CJK_RE.test(cleanHeader)) {
    return cleanHeader
  }
  const cleanColId = scrubUuidText(col.columnId, 'col')
  if (/(?:键|指标|属性|代码)/.test(cleanHeader)) return `Fact Key (${cleanColId})`
  if (/(?:值|参数)/.test(cleanHeader)) return `Fact Value (${cleanColId})`
  if (/(?:证据|单证|出处|来源)/.test(cleanHeader)) return `Evidence Source (${cleanColId})`
  if (/(?:有效|截止|到期)/.test(cleanHeader)) return `Valid Until (${cleanColId})`
  if (/(?:主体|适用)/.test(cleanHeader)) return `Subject Scope (${cleanColId})`
  return `Column (${cleanColId})`
}

export function detectIntakeSourceKind(fileName: string, mimeType?: string | null): IntakeSourceKind {
  const lowerMime = (mimeType ?? '').trim().toLowerCase()
  const lowerName = fileName.trim().toLowerCase()
  if (lowerMime.includes('pdf') || lowerName.endsWith('.pdf')) {
    return 'pdf'
  }
  return 'spreadsheet'
}

export function resolveDocumentParserAvailability(documentParserConfigured: boolean): {
  readonly spreadsheetEnabled: true
  readonly pdfStatus: 'enabled' | 'pending_activation'
} {
  return {
    spreadsheetEnabled: true,
    pdfStatus: documentParserConfigured ? 'enabled' : 'pending_activation',
  }
}

export function mapParseJobDisplayStatus(status: ParseJobBackendStatus): ParseJobDisplayStatus {
  if (status === 'PENDING') return 'queued'
  if (status === 'PROCESSING') return 'processing'
  if (status === 'FAILED') return 'failed'
  if (status === 'PARTIAL') return 'partial'
  return 'completed'
}

export function evaluateParseJobRetryEligibility(
  job: Pick<IntakeParseJobRecord, 'status' | 'attempt' | 'scanStatus'>,
  isInFlight: boolean,
  readOnly: boolean,
): {
  readonly canRetry: boolean
  readonly blockReason: 'none' | 'readonly' | 'in_flight' | 'not_failed' | 'attempt_cap' | 'scan_blocked'
} {
  if (readOnly) return { canRetry: false, blockReason: 'readonly' }
  if (isInFlight) return { canRetry: false, blockReason: 'in_flight' }
  if (job.status !== 'FAILED' && job.status !== 'PARTIAL') {
    return { canRetry: false, blockReason: 'not_failed' }
  }
  if (job.scanStatus !== 'CLEAN') {
    return { canRetry: false, blockReason: 'scan_blocked' }
  }
  if (job.attempt >= MAX_PARSE_JOB_ATTEMPTS) {
    return { canRetry: false, blockReason: 'attempt_cap' }
  }
  return { canRetry: true, blockReason: 'none' }
}

export function buildParseJobRetryEndpoint(jobId: string): string | null {
  const trimmed = jobId.trim()
  if (!UUID_EXACT_RE.test(trimmed)) return null
  return `/api/parse-jobs/${trimmed}/retry`
}

export function applyParseJobRetryResult(
  jobs: readonly IntakeParseJobRecord[],
  failedJobId: string,
  nextJob: { readonly id: string; readonly attempt: number; readonly status: ParseJobBackendStatus },
): IntakeParseJobRecord[] {
  return jobs.map((item) => {
    if (item.jobId !== failedJobId) return item
    return {
      ...item,
      jobId: nextJob.id,
      attempt: nextJob.attempt,
      status: nextJob.status,
      errorCode: null,
      errorDetail: null,
    }
  })
}

export function inferDefaultColumnMapping(columns: readonly SheetColumnDescriptor[]): ColumnMappingState {
  const result: Record<string, StandardFactFieldKey> = {}
  const assigned = new Set<StandardFactFieldKey>()
  for (const col of columns) {
    const header = col.headerLabel.trim().toLowerCase()
    let candidate: StandardFactFieldKey = 'unmapped'
    if (/(?:key|code|键|指标|属性)/.test(header)) candidate = 'attributeKey'
    else if (/(?:value|值|参数)/.test(header)) candidate = 'valueDisplay'
    else if (/(?:evidence|source|证据|单证|出处|来源)/.test(header)) candidate = 'evidenceSource'
    else if (/(?:valid|expir|有效|截止|到期)/.test(header)) candidate = 'validUntil'
    else if (/(?:subject|scope|主体|适用)/.test(header)) candidate = 'subjectType'

    if (candidate !== 'unmapped' && !assigned.has(candidate)) {
      assigned.add(candidate)
      result[col.columnId] = candidate
    } else {
      result[col.columnId] = 'unmapped'
    }
  }
  return result
}

export function validateColumnMapping(mapping: ColumnMappingState): MappingValidationResult {
  const counts = new Map<Exclude<StandardFactFieldKey, 'unmapped'>, number>()
  for (const field of Object.values(mapping)) {
    if (field === 'unmapped') continue
    counts.set(field, (counts.get(field) ?? 0) + 1)
  }

  const missingRequiredFields: RequiredMappingFieldKey[] = []
  for (const req of REQUIRED_MAPPING_FIELDS) {
    if ((counts.get(req) ?? 0) === 0) {
      missingRequiredFields.push(req)
    }
  }

  const duplicateFields: Exclude<StandardFactFieldKey, 'unmapped'>[] = []
  for (const [field, count] of counts.entries()) {
    if (count > 1) duplicateFields.push(field)
  }

  return {
    canProceed: missingRequiredFields.length === 0 && duplicateFields.length === 0,
    missingRequiredFields,
    duplicateFields,
  }
}

function isRealIsoCalendarDate(raw: string): boolean {
  if (!ISO_DATE_RE.test(raw)) return false
  const parsed = new Date(`${raw}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === raw
}

export function validateIntakeRowDraft(
  draft: Pick<FailedIntakeRowDraft, 'attributeKey' | 'valueDisplay' | 'evidenceSource' | 'validUntil'>,
): readonly RowValidationErrorCode[] {
  const errors: RowValidationErrorCode[] = []
  const key = draft.attributeKey.trim()
  const val = draft.valueDisplay.trim()
  const evd = draft.evidenceSource.trim()
  const until = draft.validUntil.trim()

  if (!ATTRIBUTE_KEY_RE.test(key)) {
    errors.push('invalid_attribute_key')
  }
  if (val.length === 0 || val.length > 4000) {
    errors.push('empty_value')
  }
  if (evd.length < 2) {
    errors.push('missing_evidence_source')
  }
  if (until.length > 0 && !isRealIsoCalendarDate(until)) {
    errors.push('invalid_valid_until')
  }
  return errors
}

function normalizeSubjectType(raw: string | undefined): SupportedFactSubjectType {
  const upper = (raw ?? '').trim().toUpperCase()
  if (upper === 'PRODUCT' || upper === 'BRAND' || upper === 'FACTORY') return upper
  return 'COMPANY'
}

export function partitionMappedPreviewRows(
  preview: SheetParsePreview,
  mapping: ColumnMappingState,
  alreadyImportedRowIds: ReadonlySet<string>,
): { readonly readyRows: FailedIntakeRowDraft[]; readonly failedRows: FailedIntakeRowDraft[] } {
  const fieldToColumn: Partial<Record<Exclude<StandardFactFieldKey, 'unmapped'>, string>> = {}
  for (const [colId, target] of Object.entries(mapping)) {
    if (target !== 'unmapped') {
      fieldToColumn[target] = colId
    }
  }

  const readyRows: FailedIntakeRowDraft[] = []
  const failedRows: FailedIntakeRowDraft[] = []

  for (const row of preview.rows) {
    if (alreadyImportedRowIds.has(row.rowId)) continue

    const keyCol = fieldToColumn.attributeKey
    const valCol = fieldToColumn.valueDisplay
    const evdCol = fieldToColumn.evidenceSource
    const subjCol = fieldToColumn.subjectType
    const untilCol = fieldToColumn.validUntil

    const attributeKey = (keyCol ? row.cells[keyCol] : '') ?? ''
    const valueDisplay = (valCol ? row.cells[valCol] : '') ?? ''
    const evidenceSource = (evdCol ? row.cells[evdCol] : '') ?? ''
    const validUntil = (untilCol ? row.cells[untilCol] : '') ?? ''
    const subjectType = normalizeSubjectType(subjCol ? row.cells[subjCol] : undefined)

    const errorCodes = validateIntakeRowDraft({
      attributeKey,
      valueDisplay,
      evidenceSource,
      validUntil,
    })

    const draft: FailedIntakeRowDraft = {
      rowId: scrubUuidText(row.rowId, `row-${row.rowNumber}`),
      rowNumber: row.rowNumber,
      sourceFileName: scrubUuidText(preview.fileName, 'spreadsheet'),
      subjectType,
      attributeKey: attributeKey.trim(),
      valueDisplay: valueDisplay.trim(),
      evidenceSource: evidenceSource.trim(),
      validUntil: validUntil.trim(),
      errorCodes,
    }

    if (errorCodes.length === 0) {
      readyRows.push(draft)
    } else {
      failedRows.push(draft)
    }
  }

  return { readyRows, failedRows }
}

export function buildCreateFactPayload(row: Pick<FailedIntakeRowDraft, 'attributeKey' | 'valueDisplay' | 'validUntil'>): {
  readonly subjectType: 'COMPANY'
  readonly subjectId: null
  readonly attributeKey: string
  readonly value: { readonly t: 'text'; readonly text: string }
  readonly validUntil: string | null
} {
  const cleanVal = scrubUuidText(row.valueDisplay.trim(), row.valueDisplay.trim())
  const trimmedUntil = row.validUntil.trim()
  return {
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: row.attributeKey.trim(),
    value: { t: 'text', text: cleanVal },
    validUntil: trimmedUntil.length > 0 ? trimmedUntil : null,
  }
}

export function mapSnapshotItemsToCandidates(rawPayload: unknown): IntakeCandidateFact[] {
  if (!rawPayload || typeof rawPayload !== 'object') return []
  const items = (rawPayload as { items?: unknown }).items
  if (!Array.isArray(items)) return []

  const out: IntakeCandidateFact[] = []
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue
    const rec = raw as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id : null
    const attributeKey = typeof rec.attributeKey === 'string' ? rec.attributeKey : null
    const valueDisplay = typeof rec.valueDisplay === 'string' ? rec.valueDisplay : null
    if (!id || !attributeKey || valueDisplay === null) continue
    // 已被替换或已过期的记录不是待复核候选
    if (rec.effectiveStatus === 'superseded' || rec.effectiveStatus === 'expired') continue

    const rawStatus = typeof rec.effectiveStatus === 'string' ? rec.effectiveStatus : typeof rec.status === 'string' ? rec.status.toLowerCase() : 'pending'
    let status: CandidateFactStatus = 'pending'
    if (rawStatus === 'confirmed') status = 'confirmed'
    else if (rawStatus === 'rejected') status = 'rejected'
    else if (rawStatus === 'unverified') status = 'unverified'

    const rawSource =
      typeof rec.sourceFileName === 'string' && rec.sourceFileName.trim()
        ? rec.sourceFileName.trim()
        : typeof rec.evidenceDocumentRef === 'string' && rec.evidenceDocumentRef.trim()
          ? rec.evidenceDocumentRef.trim()
          : 'ledger-intake'

    const cleanSource = scrubUuidText(rawSource, 'ledger-intake')
    const evidenceCount = typeof rec.evidenceCount === 'number' && Number.isFinite(rec.evidenceCount) ? Math.max(0, Math.trunc(rec.evidenceCount)) : 1
    const evidenceDoc = typeof rec.evidenceDocumentRef === 'string' && rec.evidenceDocumentRef.trim() ? scrubUuidText(rec.evidenceDocumentRef.trim()) : null
    const evidenceMissing = rec.evidenceMissing === true || (rec.hasVerifiedEvidence === false && evidenceCount <= 1 && !evidenceDoc)

    out.push({
      id,
      subjectType: normalizeSubjectType(typeof rec.subjectType === 'string' ? rec.subjectType : undefined),
      subjectId: typeof rec.subjectId === 'string' ? rec.subjectId : null,
      subjectLabel: typeof rec.subjectLabel === 'string' ? scrubUuidText(rec.subjectLabel) : null,
      attributeKey: scrubUuidText(attributeKey, 'attribute'),
      valueDisplay: scrubUuidText(valueDisplay, ''),
      sourceKey: cleanSource,
      sourceLabel: cleanSource,
      status,
      validUntil: typeof rec.validUntil === 'string' ? rec.validUntil : null,
      evidenceCount,
      evidenceMissing,
      evidenceDocumentRef: evidenceDoc,
      rejectionReason: typeof rec.rejectionReason === 'string' ? rec.rejectionReason : null,
      updatedAtIso: typeof rec.updatedAtIso === 'string' ? rec.updatedAtIso : '',
    })
  }
  return out
}

export function selectCandidateIdsBySource(candidates: readonly IntakeCandidateFact[], sourceKey: string): string[] {
  const cleanTarget = scrubUuidText(sourceKey, sourceKey)
  return candidates.filter((item) => item.status === 'pending' && scrubUuidText(item.sourceKey, item.sourceKey) === cleanTarget).map((item) => item.id)
}

export function validateRejectionReason(rawReason: string): boolean {
  return rawReason.trim().length >= 3
}

export function validateNewEvidenceCode(rawCode: string): boolean {
  const trimmed = rawCode.trim()
  if (trimmed.length < 4 || trimmed.length > 120) return false
  if (UUID_CONTAINS_RE.test(trimmed)) return false
  return /[A-Za-z0-9]/.test(trimmed)
}

export function isSoleEvidenceFact(candidate: Pick<IntakeCandidateFact, 'evidenceCount'>): boolean {
  return candidate.evidenceCount === 1
}

export function normalizeSoleEvidenceImpactResponse(factId: string, pagesPayload: unknown, quotesPayload: unknown): SoleEvidenceImpactReport {
  const pages: DownstreamPageImpact[] = []
  const quotes: DownstreamQuoteImpact[] = []

  const rawPages = pagesPayload && typeof pagesPayload === 'object' ? (pagesPayload as { pages?: unknown }).pages : null
  if (Array.isArray(rawPages)) {
    for (const item of rawPages) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      if (Array.isArray(rec.referencedFactIds) && !rec.referencedFactIds.includes(factId)) continue
      const rawRef = typeof rec.pageId === 'string' ? rec.pageId : typeof rec.pageRef === 'string' ? rec.pageRef : 'page'
      const route = typeof rec.route === 'string' ? scrubUuidText(rec.route, '/') : '/'
      const titleLabel = typeof rec.titleLabel === 'string' ? scrubUuidText(rec.titleLabel, route) : route
      const ver = typeof rec.draftVersion === 'number' ? `v${rec.draftVersion}` : typeof rec.versionLabel === 'string' ? scrubUuidText(rec.versionLabel) : 'v1'
      pages.push({
        pageRef: formatReferenceBadge('PAG', rawRef),
        route,
        titleLabel,
        versionLabel: ver,
      })
    }
  }

  const rawQuotes = quotesPayload && typeof quotesPayload === 'object' ? (quotesPayload as { quotes?: unknown }).quotes : null
  if (Array.isArray(rawQuotes)) {
    for (const item of rawQuotes) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      if (Array.isArray(rec.referencedFactIds) && !rec.referencedFactIds.includes(factId)) continue
      const rawRef = typeof rec.id === 'string' ? rec.id : typeof rec.quoteRef === 'string' ? rec.quoteRef : 'quote'
      const number =
        typeof rec.number === 'string' && rec.number.trim()
          ? scrubUuidText(rec.number.trim())
          : typeof rec.quoteNumber === 'string' && rec.quoteNumber.trim()
            ? scrubUuidText(rec.quoteNumber.trim())
            : formatReferenceBadge('QTE', rawRef)
      const buyer =
        typeof rec.buyerLabel === 'string' && rec.buyerLabel.trim()
          ? scrubUuidText(rec.buyerLabel.trim())
          : typeof rec.incoterm === 'string' && rec.incoterm.trim()
            ? scrubUuidText(rec.incoterm.trim())
            : '—'
      const status =
        typeof rec.status === 'string' && rec.status.trim()
          ? scrubUuidText(rec.status.trim())
          : typeof rec.statusLabel === 'string' && rec.statusLabel.trim()
            ? scrubUuidText(rec.statusLabel.trim())
            : 'DRAFT'
      quotes.push({
        quoteRef: formatReferenceBadge('QTE', rawRef),
        quoteNumber: number,
        buyerLabel: buyer,
        statusLabel: status,
      })
    }
  }

  return { factId, pages, quotes }
}
