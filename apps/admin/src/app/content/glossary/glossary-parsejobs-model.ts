import { isSiteLocale, SITE_LOCALES } from '@platform/core/locale'

export type GlossaryWorkbenchLocale = 'zh-CN' | 'en'
export type GlossaryTermCategoryHint = 'brand' | 'sku' | 'certification'

export interface GlossaryTermItem {
  readonly id: string
  readonly sourceTerm: string
}

export interface GlossaryBatchResponse {
  readonly items: readonly GlossaryTermItem[]
  readonly nextCursor: string | null
}

export const GLOSSARY_MAX_PAYLOAD_BYTES = 4096
export const GLOSSARY_PAGE_SIZE = 50
export const MAX_PARSE_JOB_ATTEMPTS = 20

export type GlossaryHttpErrorKind = 'unauthenticated' | 'forbidden' | 'invalid_input' | 'conflict' | 'rate_limited' | 'not_found' | 'external_unavailable'

export type GlossaryValidationErrorCode =
  | 'invalid_locale_pair'
  | 'same_locale_pair'
  | 'empty_source_term'
  | 'invalid_characters'
  | 'duplicate_exact'
  | 'duplicate_normalized'
  | 'empty_replacement_target'
  | 'payload_too_large'

export type ParseJobBackendStatus = 'PENDING' | 'PROCESSING' | 'DONE' | 'PARTIAL' | 'FAILED'
export type ParseJobDisplayStatus = 'queued' | 'processing' | 'completed' | 'failed'
export type ParseFileScanStatus = 'CLEAN' | 'PENDING' | 'REJECTED'

export type ParseDiagnosticCategory =
  | 'ocr_timeout'
  | 'table_layout'
  | 'low_contrast'
  | 'corrupted_file'
  | 'scan_hold'
  | 'parser_unavailable'
  | 'generic_failure'

export interface ParseJobRecord {
  readonly jobId: string
  readonly fileName: string
  readonly mimeType?: string
  readonly status: ParseJobBackendStatus
  readonly attempt: number
  readonly pagesTotal: number | null
  readonly pagesDone: number
  readonly factsProposed: number
  readonly scanStatus: ParseFileScanStatus
  readonly errorCode: string | null
  readonly updatedAt?: string | null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LONE_SURROGATE_RE = /[\uD800-\uDFFF]/u

const CERTIFICATION_HINT_RE = /\b(?:ISO|IEC|CE|UL|RoHS|REACH|FCC|FDA|TÜV|TUV|SGS|ASTM|EN|GB\/T|CCC|ETL|CSA|JIS|DIN|VDE)\b/i
const SKU_HINT_RE = /(?:[A-Z0-9]{1,12}-[A-Z0-9-]{1,16}|\b[A-Z]{1,6}\d{2,}[A-Z0-9-]*\b)/i

const PARSE_BACKEND_STATUSES: ReadonlySet<string> = new Set<ParseJobBackendStatus>(['PENDING', 'PROCESSING', 'DONE', 'PARTIAL', 'FAILED'])

export function getSupportedGlossaryLocales(): readonly string[] {
  return SITE_LOCALES
}

export function hasUnrepresentableCharacters(value: string): boolean {
  return value.includes('\0') || LONE_SURROGATE_RE.test(value)
}

/**
 * Normalizes user-entered glossary terms with NFC + outer trim while preserving
 * internal spacing and exact brand/SKU casing.
 */
export function normalizeGlossaryTermInput(raw: string): string {
  return raw.normalize('NFC').trim()
}

/**
 * Produces a canonical deduplication key (NFC + outer trim + collapsed internal spaces + lowercase)
 * to catch accidental duplicate brand names or SKU case/whitespace variants before network submission.
 */
export function toGlossaryDedupKey(term: string): string {
  return term.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
}

export function findDuplicateGlossaryTerm(
  candidateRaw: string,
  existingItems: readonly GlossaryTermItem[],
): { readonly kind: 'exact' | 'normalized'; readonly matchedTerm: string } | null {
  const candidate = normalizeGlossaryTermInput(candidateRaw)
  if (!candidate) return null

  for (const item of existingItems) {
    if (item.sourceTerm === candidate) {
      return { kind: 'exact', matchedTerm: item.sourceTerm }
    }
  }

  const candidateKey = toGlossaryDedupKey(candidate)
  for (const item of existingItems) {
    if (toGlossaryDedupKey(item.sourceTerm) === candidateKey) {
      return { kind: 'normalized', matchedTerm: item.sourceTerm }
    }
  }

  return null
}

/**
 * Pure UI helper classifying protected terms into Industry Certification, Model SKU, or Brand Name
 * for visual scanning and filtering (never sent as extra keys to the strict API payload).
 */
export function inferGlossaryTermCategory(term: string): GlossaryTermCategoryHint {
  const normalized = normalizeGlossaryTermInput(term)
  if (CERTIFICATION_HINT_RE.test(normalized)) return 'certification'
  if (SKU_HINT_RE.test(normalized) && /\d/.test(normalized)) return 'sku'
  return 'brand'
}

export function validateAndBuildGlossaryLockPayload(input: {
  sourceLocale: string
  targetLocale: string
  rawSourceTerm: string
  existingItems: readonly GlossaryTermItem[]
}):
  | {
      readonly ok: true
      readonly payload: {
        readonly sourceLocale: string
        readonly targetLocale: string
        readonly sourceTerm: string
        readonly locked: true
      }
    }
  | { readonly ok: false; readonly errorCode: GlossaryValidationErrorCode; readonly matchedTerm?: string } {
  const { sourceLocale, targetLocale, rawSourceTerm, existingItems } = input
  if (!isSiteLocale(sourceLocale) || !isSiteLocale(targetLocale)) {
    return { ok: false, errorCode: 'invalid_locale_pair' }
  }
  if (sourceLocale === targetLocale) {
    return { ok: false, errorCode: 'same_locale_pair' }
  }
  if (hasUnrepresentableCharacters(rawSourceTerm)) {
    return { ok: false, errorCode: 'invalid_characters' }
  }
  const sourceTerm = normalizeGlossaryTermInput(rawSourceTerm)
  if (sourceTerm.length === 0) {
    return { ok: false, errorCode: 'empty_source_term' }
  }

  const duplicate = findDuplicateGlossaryTerm(sourceTerm, existingItems)
  if (duplicate) {
    return {
      ok: false,
      errorCode: duplicate.kind === 'exact' ? 'duplicate_exact' : 'duplicate_normalized',
      matchedTerm: duplicate.matchedTerm,
    }
  }

  const payload = {
    sourceLocale,
    targetLocale,
    sourceTerm,
    locked: true as const,
  }
  const byteLength = new TextEncoder().encode(JSON.stringify(payload)).byteLength
  if (byteLength > GLOSSARY_MAX_PAYLOAD_BYTES) {
    return { ok: false, errorCode: 'payload_too_large' }
  }

  return { ok: true, payload }
}

/**
 * Builds the strict 5-key unlock payload for POST /api/glossary/do-not-translate.
 * Preserves exactStoredSourceTerm verbatim (including any historical leading/trailing spaces)
 * so the repository WHERE source_term = $3 predicate matches the persisted row.
 */
export function validateAndBuildGlossaryUnlockPayload(input: {
  sourceLocale: string
  targetLocale: string
  exactStoredSourceTerm: string
  rawReplacementTarget: string
}):
  | {
      readonly ok: true
      readonly payload: {
        readonly sourceLocale: string
        readonly targetLocale: string
        readonly sourceTerm: string
        readonly locked: false
        readonly target: string
      }
    }
  | { readonly ok: false; readonly errorCode: GlossaryValidationErrorCode } {
  const { sourceLocale, targetLocale, exactStoredSourceTerm, rawReplacementTarget } = input
  if (!isSiteLocale(sourceLocale) || !isSiteLocale(targetLocale)) {
    return { ok: false, errorCode: 'invalid_locale_pair' }
  }
  if (sourceLocale === targetLocale) {
    return { ok: false, errorCode: 'same_locale_pair' }
  }
  if (hasUnrepresentableCharacters(exactStoredSourceTerm) || exactStoredSourceTerm.trim().length === 0) {
    return { ok: false, errorCode: 'empty_source_term' }
  }
  if (hasUnrepresentableCharacters(rawReplacementTarget)) {
    return { ok: false, errorCode: 'invalid_characters' }
  }
  const target = normalizeGlossaryTermInput(rawReplacementTarget)
  if (target.length === 0) {
    return { ok: false, errorCode: 'empty_replacement_target' }
  }

  const payload = {
    sourceLocale,
    targetLocale,
    sourceTerm: exactStoredSourceTerm,
    locked: false as const,
    target,
  }
  const byteLength = new TextEncoder().encode(JSON.stringify(payload)).byteLength
  if (byteLength > GLOSSARY_MAX_PAYLOAD_BYTES) {
    return { ok: false, errorCode: 'payload_too_large' }
  }

  return { ok: true, payload }
}

export function parseGlossaryBatchResponse(raw: unknown, afterCursor: string | null): GlossaryBatchResponse | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (!Array.isArray(record.items) || record.items.length > GLOSSARY_PAGE_SIZE) return null

  const nextCursorRaw = record.nextCursor
  if (nextCursorRaw !== null && (typeof nextCursorRaw !== 'string' || !UUID_RE.test(nextCursorRaw))) {
    return null
  }

  const floorId = afterCursor ? afterCursor.toLowerCase() : ''
  const seenIds = new Set<string>()
  const parsedItems: GlossaryTermItem[] = []
  let previousId = floorId

  for (const entry of record.items) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
    const item = entry as Record<string, unknown>
    if (typeof item.id !== 'string' || !UUID_RE.test(item.id)) return null
    if (typeof item.sourceTerm !== 'string' || item.sourceTerm.trim().length === 0 || hasUnrepresentableCharacters(item.sourceTerm)) {
      return null
    }
    const lowerId = item.id.toLowerCase()
    if (floorId && lowerId <= floorId) return null
    if (seenIds.has(lowerId)) continue
    if (lowerId < previousId) return null
    seenIds.add(lowerId)
    previousId = lowerId
    parsedItems.push({ id: item.id, sourceTerm: item.sourceTerm })
  }

  if (nextCursorRaw !== null) {
    const lastId = parsedItems.at(-1)?.id
    if (record.items.length !== GLOSSARY_PAGE_SIZE || !lastId || nextCursorRaw.toLowerCase() !== lastId.toLowerCase()) {
      return null
    }
  }

  return { items: parsedItems, nextCursor: nextCursorRaw }
}

export function parseGlossaryWriteResponse(raw: unknown): { readonly changed: boolean } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const changed = (raw as Record<string, unknown>).changed
  if (typeof changed !== 'boolean') return null
  return { changed }
}

export function mapParseJobDisplayStatus(status: ParseJobBackendStatus): ParseJobDisplayStatus {
  switch (status) {
    case 'PENDING':
      return 'queued'
    case 'PROCESSING':
      return 'processing'
    case 'DONE':
      return 'completed'
    case 'PARTIAL':
    case 'FAILED':
      return 'failed'
  }
}

export function classifyParseDiagnosticCode(errorCode: string | null | undefined, scanStatus: ParseFileScanStatus): ParseDiagnosticCategory {
  if (scanStatus !== 'CLEAN') return 'scan_hold'
  const normalized = (errorCode ?? '').trim().toUpperCase()
  if (!normalized) return 'generic_failure'
  if (normalized.includes('TIMEOUT')) return 'ocr_timeout'
  if (normalized.includes('TABLE') || normalized.includes('LAYOUT') || normalized.includes('ROTATED')) return 'table_layout'
  if (normalized.includes('CONTRAST') || normalized.includes('BLUR') || normalized.includes('SCAN_QUALITY')) return 'low_contrast'
  if (normalized.includes('CORRUPT') || normalized.includes('UNREADABLE') || normalized.includes('FORMAT')) return 'corrupted_file'
  if (normalized.includes('UNAVAILABLE') || normalized.includes('UNCONFIGURED') || normalized.includes('PARSER')) {
    return 'parser_unavailable'
  }
  return 'generic_failure'
}

export function evaluateParseJobRetryEligibility(
  job: Pick<ParseJobRecord, 'status' | 'attempt' | 'scanStatus'>,
  isInFlight: boolean,
  isRateLimited: boolean,
): {
  readonly canRetry: boolean
  readonly blockReason: 'none' | 'in_flight' | 'rate_limited' | 'status_not_failed' | 'attempt_cap_reached' | 'scan_not_clean'
} {
  if (isInFlight) return { canRetry: false, blockReason: 'in_flight' }
  if (isRateLimited) return { canRetry: false, blockReason: 'rate_limited' }
  if (job.status !== 'FAILED' && job.status !== 'PARTIAL') {
    return { canRetry: false, blockReason: 'status_not_failed' }
  }
  if (job.scanStatus !== 'CLEAN') {
    return { canRetry: false, blockReason: 'scan_not_clean' }
  }
  if (job.attempt >= MAX_PARSE_JOB_ATTEMPTS) {
    return { canRetry: false, blockReason: 'attempt_cap_reached' }
  }
  return { canRetry: true, blockReason: 'none' }
}

export function buildParseJobRetryEndpoint(jobId: string): string | null {
  if (!UUID_RE.test(jobId)) return null
  return `/api/parse-jobs/${jobId}/retry`
}

export function parseParseJobRetryResponse(raw: unknown): { readonly id: string; readonly attempt: number; readonly status: ParseJobBackendStatus } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const jobObj = (raw as Record<string, unknown>).job
  if (!jobObj || typeof jobObj !== 'object' || Array.isArray(jobObj)) return null
  const job = jobObj as Record<string, unknown>
  if (typeof job.id !== 'string' || !UUID_RE.test(job.id)) return null
  if (typeof job.attempt !== 'number' || !Number.isInteger(job.attempt) || job.attempt < 1 || job.attempt > MAX_PARSE_JOB_ATTEMPTS) {
    return null
  }
  if (typeof job.status !== 'string' || !PARSE_BACKEND_STATUSES.has(job.status)) return null
  return {
    id: job.id,
    attempt: job.attempt,
    status: job.status as ParseJobBackendStatus,
  }
}

export function applyParseJobRetrySuccess(
  jobs: readonly ParseJobRecord[],
  targetJobId: string,
  nextJob: { readonly id: string; readonly attempt: number; readonly status: ParseJobBackendStatus },
): readonly ParseJobRecord[] {
  return jobs.map((job) => {
    if (job.jobId !== targetJobId) return job
    const isFreshPending = nextJob.status === 'PENDING'
    return {
      ...job,
      jobId: nextJob.id,
      attempt: nextJob.attempt,
      status: nextJob.status,
      pagesDone: isFreshPending ? 0 : job.pagesDone,
      pagesTotal: isFreshPending ? null : job.pagesTotal,
      errorCode: isFreshPending ? null : job.errorCode,
    }
  })
}

export function classifyGlossaryHttpError(status: number): GlossaryHttpErrorKind {
  if (status === 401) return 'unauthenticated'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 409) return 'conflict'
  if (status === 429) return 'rate_limited'
  if (status === 400 || status === 413 || status === 415) return 'invalid_input'
  return 'external_unavailable'
}

export function parseRetryAfterSeconds(headerValue: string | null): number | null {
  if (!headerValue) return null
  const parsed = Number.parseInt(headerValue.trim(), 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return null
  return Math.min(Math.max(parsed, 1), 300)
}
