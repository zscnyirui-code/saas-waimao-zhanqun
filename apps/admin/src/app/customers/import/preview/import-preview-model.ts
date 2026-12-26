import { z } from 'zod'
import { storableCountry, storablePhone } from '@/server/buyer-contact-csv'
import type zhCN from './messages.zh-CN.json'

export type ImportPreviewMessages = typeof zhCN

export const MAX_CSV_BYTES = 65_536
export const MAX_IMPORT_ROWS = 100
export const PREVIEW_ROW_LIMIT = 20

export const IMPORT_TARGET_FIELDS = ['ignore', 'email', 'name', 'company', 'country', 'phone', 'sourceNote'] as const
export type ImportTargetField = (typeof IMPORT_TARGET_FIELDS)[number]
export type ActiveTargetField = Exclude<ImportTargetField, 'ignore'>

export const REQUIRED_TARGET_FIELDS: readonly ActiveTargetField[] = ['email'] as const
export const EDITABLE_CONTACT_FIELDS: readonly ActiveTargetField[] = ['email', 'name', 'company', 'country', 'phone', 'sourceNote'] as const

export interface MappedContactFields {
  readonly email: string
  readonly name: string
  readonly company: string
  readonly country: string
  readonly phone: string
  readonly sourceNote: string
}

export type RowFieldErrorCode =
  | 'REQUIRED_EMAIL'
  | 'INVALID_EMAIL'
  | 'NAME_TOO_LONG'
  | 'COMPANY_TOO_LONG'
  | 'COUNTRY_TOO_LONG'
  | 'INVALID_PHONE'
  | 'SOURCE_NOTE_TOO_LONG'
  | 'UNSAFE_CONTROL_CHARS'
  | 'DUPLICATE_EMAIL_IN_BATCH'

export type CsvParseErrorCode =
  | 'EMPTY_CSV'
  | 'BYTE_LIMIT_EXCEEDED'
  | 'MALFORMED_CSV'
  | 'NO_DATA_ROWS'
  | 'TOO_MANY_ROWS'
  | 'COLUMN_COUNT_MISMATCH'
  | 'UNSAFE_CONTROL_CHARS'

export interface EvaluatedImportRow {
  readonly rowNumber: number
  readonly csvLineNumber: number
  readonly fields: MappedContactFields
  readonly status: 'valid' | 'skipped_duplicate' | 'validation_failed'
  readonly duplicateOfRowNumber: number | null
  readonly fieldErrors: Readonly<Partial<Record<ActiveTargetField, RowFieldErrorCode>>>
  readonly serverReason: string | null
}

export interface ImportResultRow {
  readonly rowNumber: number
  readonly csvLineNumber: number
  readonly fields: MappedContactFields
  readonly status: 'imported' | 'skipped_duplicate' | 'validation_failed'
  readonly duplicateOfRowNumber: number | null
  readonly fieldErrors: Readonly<Partial<Record<ActiveTargetField, RowFieldErrorCode>>>
  readonly reasonCode: string | null
  readonly serverReason: string | null
}

export interface ServerRowOutcome {
  readonly rowNumber: number | null
  readonly email: string | null
  readonly status: 'imported' | 'skipped_duplicate' | 'validation_failed'
  readonly reasonCode: string | null
  readonly reason: string | null
}

export type ImportApiOutcome =
  | {
      readonly kind: 'ok'
      readonly batchRef: string | null
      readonly imported: number
      readonly skipped: number
      readonly failed: number
      readonly rows: readonly ServerRowOutcome[] | null
    }
  | { readonly kind: 'unauthenticated' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'degraded'; readonly httpStatus: 404 | 501 | 503 }
  | { readonly kind: 'payload_too_large' }
  | { readonly kind: 'invalid_input'; readonly rows: readonly ServerRowOutcome[] | null }

const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UNSAFE_TEXT_RE = /[\p{Cc}\uD800-\uDFFF\u202a-\u202e\u2066-\u2069]/u
const PHONE_FORMAT_RE = /^\+?[0-9][0-9 ()-]{4,38}$/
const EMAIL_SCHEMA = z.email().max(320)

export function containsRawUuid(value: string): boolean {
  return UUID_TEST_RE.test(value)
}

export function scrubUuidText(value: string, prefix = 'REF'): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  return value.replace(UUID_GLOBAL_RE, (match) => `${cleanPrefix}-${match.slice(0, 8).toUpperCase()}`)
}

export function formatWorkspaceRef(rawTenantId: string | null | undefined): string {
  if (!rawTenantId) return 'WSP-LOCAL'
  const alnum = rawTenantId.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  return `WSP-${(alnum.slice(0, 8) || 'LOCAL').padEnd(5, '0')}`
}

export function formatImportBatchRef(rawImportId: string | null | undefined): string | null {
  if (!rawImportId || typeof rawImportId !== 'string') return null
  const trimmed = rawImportId.trim()
  if (!trimmed) return null
  const uuidMatch = trimmed.match(UUID_TEST_RE)
  if (uuidMatch) {
    return `IMP-${uuidMatch[0].slice(0, 8).toUpperCase()}`
  }
  const alnum = trimmed.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  return alnum ? `IMP-${alnum.slice(0, 8)}` : null
}

export function formatTemplate(template: string, vars: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key: string) => (Object.hasOwn(vars, key) ? String(vars[key]) : `{${key}}`))
}

export function isSafeCellText(value: string): boolean {
  return !UNSAFE_TEXT_RE.test(value)
}

export function validateDataSource(raw: string): { ok: true; value: string } | { ok: false; errorCode: 'EMPTY' | 'UNSAFE_CHARS' | 'TOO_LONG' } {
  if (!isSafeCellText(raw)) {
    return { ok: false, errorCode: 'UNSAFE_CHARS' }
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: false, errorCode: 'EMPTY' }
  }
  if (trimmed.length > 600 || Array.from(trimmed).length > 300) {
    return { ok: false, errorCode: 'TOO_LONG' }
  }
  return { ok: true, value: trimmed }
}

export function parseCsvText(
  rawCsv: string,
): { ok: true; headers: readonly string[]; rows: readonly (readonly string[])[]; byteLength: number } | { ok: false; errorCode: CsvParseErrorCode } {
  const byteLength = new TextEncoder().encode(rawCsv).byteLength
  if (byteLength > MAX_CSV_BYTES) {
    return { ok: false, errorCode: 'BYTE_LIMIT_EXCEEDED' }
  }
  const content = rawCsv.startsWith('\uFEFF') ? rawCsv.slice(1) : rawCsv
  if (!content.trim()) {
    return { ok: false, errorCode: 'EMPTY_CSV' }
  }

  const parsedRows: string[][] = []
  let pos = 0

  while (pos < content.length) {
    if (content[pos] === '\r' && content[pos + 1] === '\n' && pos + 2 === content.length) {
      break
    }
    if (content[pos] === '\n' && pos + 1 === content.length) {
      break
    }

    const fields: string[] = []
    for (;;) {
      let field = ''
      if (content[pos] === '"') {
        pos++
        for (;;) {
          if (pos >= content.length) {
            return { ok: false, errorCode: 'MALFORMED_CSV' }
          }
          const ch = content[pos++]
          if (ch !== '"') {
            field += ch
          } else if (content[pos] === '"') {
            pos++
            field += '"'
          } else {
            break
          }
        }
        if (pos < content.length && content[pos] !== ',' && content[pos] !== '\r' && content[pos] !== '\n') {
          return { ok: false, errorCode: 'MALFORMED_CSV' }
        }
      } else {
        const start = pos
        while (pos < content.length && content[pos] !== ',' && content[pos] !== '\r' && content[pos] !== '\n') {
          if (content[pos] === '"') {
            return { ok: false, errorCode: 'MALFORMED_CSV' }
          }
          pos++
        }
        field = content.slice(start, pos)
      }

      if (!isSafeCellText(field)) {
        return { ok: false, errorCode: 'UNSAFE_CONTROL_CHARS' }
      }
      fields.push(field)
      if (content[pos] !== ',') {
        break
      }
      pos++
    }

    if (content[pos] === '\r') {
      pos++
      if (content[pos] !== '\n') {
        return { ok: false, errorCode: 'MALFORMED_CSV' }
      }
      pos++
    } else if (content[pos] === '\n') {
      pos++
    } else if (pos !== content.length) {
      return { ok: false, errorCode: 'MALFORMED_CSV' }
    }

    parsedRows.push(fields)
    if (parsedRows.length > MAX_IMPORT_ROWS + 1) {
      return { ok: false, errorCode: 'TOO_MANY_ROWS' }
    }
  }

  // Drop trailing completely empty line if present
  while (parsedRows.length > 1) {
    const last = parsedRows[parsedRows.length - 1]
    if (last && last.length === 1 && last[0] === '') {
      parsedRows.pop()
    } else {
      break
    }
  }

  const headers = parsedRows[0]
  if (!headers || headers.length === 0 || headers.every((h) => !h.trim())) {
    return { ok: false, errorCode: 'EMPTY_CSV' }
  }

  const dataRows = parsedRows.slice(1)
  if (dataRows.length === 0) {
    return { ok: false, errorCode: 'NO_DATA_ROWS' }
  }
  if (dataRows.length > MAX_IMPORT_ROWS) {
    return { ok: false, errorCode: 'TOO_MANY_ROWS' }
  }
  for (const row of dataRows) {
    if (row.length !== headers.length) {
      return { ok: false, errorCode: 'COLUMN_COUNT_MISMATCH' }
    }
  }

  return {
    ok: true,
    headers: headers.map((h) => scrubUuidText(h.trim())),
    rows: dataRows,
    byteLength,
  }
}

const HEADER_ALIASES: Readonly<Record<ActiveTargetField, readonly string[]>> = {
  email: ['email', 'emailaddress', 'workemail', 'buyeremail', 'contactemail', 'mail', '邮箱', '电子邮箱', '联系邮箱'],
  name: ['name', 'fullname', 'contactname', 'buyername', 'person', 'contact', '姓名', '联系人', '客户姓名'],
  company: ['company', 'companyname', 'organization', 'org', 'enterprise', 'firm', '公司', '企业', '公司名称'],
  country: ['country', 'countryregion', 'countrycode', 'region', 'market', 'nation', '国家', '地区', '国家地区'],
  phone: ['phone', 'phonenumber', 'tel', 'telephone', 'mobile', 'whatsapp', 'cell', '电话', '手机', '联系电话'],
  sourceNote: ['sourcenote', 'note', 'notes', 'remark', 'remarks', 'leadnote', 'comment', 'source', '来源备注', '备注', '说明'],
}

function normalizeHeaderSlug(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[\s_./()-]+/g, '')
}

export function inferInitialColumnMapping(headers: readonly string[]): ImportTargetField[] {
  const claimed = new Set<ActiveTargetField>()
  return headers.map((rawHeader) => {
    const slug = normalizeHeaderSlug(rawHeader)
    if (!slug) return 'ignore'
    for (const field of EDITABLE_CONTACT_FIELDS) {
      if (claimed.has(field)) continue
      const aliases = HEADER_ALIASES[field]
      if (aliases.includes(slug)) {
        claimed.add(field)
        return field
      }
    }
    return 'ignore'
  })
}

export function validateColumnMapping(
  mapping: readonly ImportTargetField[],
  headerCount: number,
): {
  readonly ok: boolean
  readonly missingRequired: readonly ActiveTargetField[]
  readonly duplicateTargets: readonly ActiveTargetField[]
  readonly conflictingColumnIndices: readonly number[]
} {
  const normalized = Array.from({ length: headerCount }, (_, idx) => mapping[idx] ?? 'ignore')
  const indicesByField = new Map<ActiveTargetField, number[]>()

  normalized.forEach((target, idx) => {
    if (target === 'ignore') return
    const list = indicesByField.get(target) ?? []
    list.push(idx)
    indicesByField.set(target, list)
  })

  const missingRequired: ActiveTargetField[] = []
  for (const req of REQUIRED_TARGET_FIELDS) {
    if (!indicesByField.has(req)) {
      missingRequired.push(req)
    }
  }

  const duplicateTargets: ActiveTargetField[] = []
  const conflictingSet = new Set<number>()
  for (const [target, indices] of indicesByField.entries()) {
    if (indices.length > 1) {
      duplicateTargets.push(target)
      for (const idx of indices) {
        conflictingSet.add(idx)
      }
    }
  }

  const conflictingColumnIndices = Array.from(conflictingSet).sort((a, b) => a - b)
  return {
    ok: missingRequired.length === 0 && duplicateTargets.length === 0,
    missingRequired,
    duplicateTargets,
    conflictingColumnIndices,
  }
}

export function sanitizeMappedFields(raw: MappedContactFields): MappedContactFields {
  return {
    email: scrubUuidText(raw.email.trim().toLowerCase()),
    name: scrubUuidText(raw.name.trim()),
    company: scrubUuidText(raw.company.trim()),
    country: scrubUuidText(raw.country.trim()),
    phone: scrubUuidText(raw.phone.trim()),
    sourceNote: scrubUuidText(raw.sourceNote.trim()),
  }
}

export function validateMappedFields(raw: MappedContactFields): {
  readonly normalized: MappedContactFields
  readonly fieldErrors: Partial<Record<ActiveTargetField, RowFieldErrorCode>>
  readonly isValid: boolean
} {
  const fieldErrors: Partial<Record<ActiveTargetField, RowFieldErrorCode>> = {}

  for (const key of EDITABLE_CONTACT_FIELDS) {
    if (!isSafeCellText(raw[key])) {
      fieldErrors[key] = 'UNSAFE_CONTROL_CHARS'
    }
  }

  const normalized = sanitizeMappedFields(raw)

  if (!fieldErrors.email) {
    if (!normalized.email) {
      fieldErrors.email = 'REQUIRED_EMAIL'
    } else if (!EMAIL_SCHEMA.safeParse(normalized.email).success) {
      fieldErrors.email = 'INVALID_EMAIL'
    }
  }

  if (!fieldErrors.name && normalized.name && Array.from(normalized.name).length > 200) {
    fieldErrors.name = 'NAME_TOO_LONG'
  }
  if (!fieldErrors.company && normalized.company && Array.from(normalized.company).length > 200) {
    fieldErrors.company = 'COMPANY_TOO_LONG'
  }
  if (!fieldErrors.country && normalized.country && Array.from(normalized.country).length > 80) {
    fieldErrors.country = 'COUNTRY_TOO_LONG'
  }
  if (!fieldErrors.phone && normalized.phone) {
    const digitCount = normalized.phone.replace(/\D/g, '').length
    if (!PHONE_FORMAT_RE.test(normalized.phone) || digitCount < 5 || normalized.phone.length > 40) {
      fieldErrors.phone = 'INVALID_PHONE'
    }
  }
  if (!fieldErrors.sourceNote && normalized.sourceNote && Array.from(normalized.sourceNote).length > 300) {
    fieldErrors.sourceNote = 'SOURCE_NOTE_TOO_LONG'
  }

  return {
    normalized,
    fieldErrors,
    isValid: Object.keys(fieldErrors).length === 0,
  }
}

function extractMappedRowFields(cells: readonly string[], mapping: readonly ImportTargetField[]): MappedContactFields {
  let email = ''
  let name = ''
  let company = ''
  let country = ''
  let phone = ''
  let sourceNote = ''

  cells.forEach((cell, colIdx) => {
    const target = mapping[colIdx] ?? 'ignore'
    const val = cell ?? ''
    switch (target) {
      case 'email':
        if (!email) email = val
        break
      case 'name':
        if (!name) name = val
        break
      case 'company':
        if (!company) company = val
        break
      case 'country':
        if (!country) country = val
        break
      case 'phone':
        if (!phone) phone = val
        break
      case 'sourceNote':
        if (!sourceNote) sourceNote = val
        break
      case 'ignore':
        break
    }
  })

  return { email, name, company, country, phone, sourceNote }
}

export function evaluateMappedCsvRows(
  rows: readonly (readonly string[])[],
  mapping: readonly ImportTargetField[],
): {
  readonly allRows: readonly EvaluatedImportRow[]
  readonly previewRows: readonly EvaluatedImportRow[]
  readonly totalRowCount: number
  readonly previewRowCount: number
  readonly previewTruncated: boolean
  readonly validRowCount: number
  readonly duplicateRowCount: number
  readonly invalidRowCount: number
} {
  const seenEmails = new Map<string, number>()
  let validRowCount = 0
  let duplicateRowCount = 0
  let invalidRowCount = 0

  const allRows: EvaluatedImportRow[] = rows.map((cells, idx) => {
    const rowNumber = idx + 1
    const csvLineNumber = idx + 2
    const rawFields = extractMappedRowFields(cells, mapping)
    const { normalized, fieldErrors, isValid } = validateMappedFields(rawFields)

    if (!isValid) {
      invalidRowCount++
      return {
        rowNumber,
        csvLineNumber,
        fields: normalized,
        status: 'validation_failed',
        duplicateOfRowNumber: null,
        fieldErrors,
        serverReason: null,
      }
    }

    const existingRow = seenEmails.get(normalized.email)
    if (existingRow !== undefined) {
      duplicateRowCount++
      return {
        rowNumber,
        csvLineNumber,
        fields: normalized,
        status: 'skipped_duplicate',
        duplicateOfRowNumber: existingRow,
        fieldErrors: {},
        serverReason: null,
      }
    }

    seenEmails.set(normalized.email, rowNumber)
    validRowCount++
    return {
      rowNumber,
      csvLineNumber,
      fields: normalized,
      status: 'valid',
      duplicateOfRowNumber: null,
      fieldErrors: {},
      serverReason: null,
    }
  })

  const previewRows = allRows.slice(0, PREVIEW_ROW_LIMIT)
  return {
    allRows,
    previewRows,
    totalRowCount: allRows.length,
    previewRowCount: previewRows.length,
    previewTruncated: allRows.length > PREVIEW_ROW_LIMIT,
    validRowCount,
    duplicateRowCount,
    invalidRowCount,
  }
}

function escapeCsvCell(value: string): string {
  if (!value) return ''
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

/** True when a mapped value will not be saved: source notes have no contact field, and the record holds only 2-letter countries and +digits phones. */
export function isNotImported(field: ActiveTargetField, value: string): boolean {
  if (!value) return false
  if (field === 'country') return !storableCountry(value)
  if (field === 'phone') return !storablePhone(value)
  return field === 'sourceNote'
}

/** The country code that will be saved, when it differs from what the file says. */
export function savedCountryCode(value: string): string | null {
  const code = storableCountry(value)
  return code && code !== value.trim() ? code : null
}

export function buildCanonicalImportCsv(
  rows: readonly { readonly fields: Pick<MappedContactFields, 'email' | 'name'> & Partial<Pick<MappedContactFields, 'company' | 'country' | 'phone'>> }[],
): string {
  const extras = rows.map(({ fields }) => [fields.company?.trim() ?? '', storableCountry(fields.country ?? '') ?? '', storablePhone(fields.phone ?? '') ?? ''])
  // The two extra-free columns stay as they were when there is nothing else to save
  const wide = extras.some((cells) => cells.some(Boolean))
  const lines = [wide ? 'email,name,company,country,phone' : 'email,name']
  rows.forEach((row, i) => {
    const cells = [row.fields.email.trim().toLowerCase(), row.fields.name.trim(), ...(wide ? (extras[i] ?? []) : [])]
    lines.push(cells.map(escapeCsvCell).join(','))
  })
  return lines.join('\n')
}

export function buildDryRunRequestPayload(
  evaluatedRows: readonly EvaluatedImportRow[],
  dataSourceRaw: string,
):
  | {
      readonly ok: true
      readonly url: '/api/crm/contacts/import?dryRun=1'
      readonly body: string
      readonly byteLength: number
      readonly candidateCount: number
    }
  | { readonly ok: false; readonly errorCode: 'INVALID_SOURCE' | 'NO_VALID_ROWS' | 'BYTE_LIMIT_EXCEEDED' } {
  const sourceCheck = validateDataSource(dataSourceRaw)
  if (!sourceCheck.ok) {
    return { ok: false, errorCode: 'INVALID_SOURCE' }
  }
  const candidates = evaluatedRows.filter((r) => r.status === 'valid')
  if (candidates.length === 0) {
    return { ok: false, errorCode: 'NO_VALID_ROWS' }
  }
  const csv = buildCanonicalImportCsv(candidates)
  const body = JSON.stringify({ csv, dataSource: sourceCheck.value })
  const byteLength = new TextEncoder().encode(body).byteLength
  if (byteLength > MAX_CSV_BYTES) {
    return { ok: false, errorCode: 'BYTE_LIMIT_EXCEEDED' }
  }
  return {
    ok: true,
    url: '/api/crm/contacts/import?dryRun=1',
    body,
    byteLength,
    candidateCount: candidates.length,
  }
}

export function buildInitialImportRequestPayload(
  evaluatedRows: readonly EvaluatedImportRow[],
  dataSourceRaw: string,
):
  | {
      readonly ok: true
      readonly url: '/api/crm/contacts/import'
      readonly body: string
      readonly byteLength: number
      readonly submittedRows: readonly EvaluatedImportRow[]
    }
  | {
      readonly ok: false
      readonly errorCode: 'INVALID_SOURCE' | 'BYTE_LIMIT_EXCEEDED'
    } {
  const sourceCheck = validateDataSource(dataSourceRaw)
  if (!sourceCheck.ok) {
    return { ok: false, errorCode: 'INVALID_SOURCE' }
  }
  const submittedRows = evaluatedRows.filter((r) => r.status === 'valid')
  if (submittedRows.length === 0) {
    return {
      ok: true,
      url: '/api/crm/contacts/import',
      body: '',
      byteLength: 0,
      submittedRows: [],
    }
  }
  const csv = buildCanonicalImportCsv(submittedRows)
  const body = JSON.stringify({ csv, dataSource: sourceCheck.value })
  const byteLength = new TextEncoder().encode(body).byteLength
  if (byteLength > MAX_CSV_BYTES) {
    return { ok: false, errorCode: 'BYTE_LIMIT_EXCEEDED' }
  }
  return {
    ok: true,
    url: '/api/crm/contacts/import',
    body,
    byteLength,
    submittedRows,
  }
}

export function buildFailedRowsRetryPayload(params: {
  readonly resultRows: readonly ImportResultRow[]
  readonly draftEdits: Readonly<Record<number, Partial<MappedContactFields>>>
  readonly dataSourceRaw: string
  readonly targetRowNumber?: number
}):
  | {
      readonly ok: true
      readonly url: '/api/crm/contacts/import'
      readonly body: string
      readonly byteLength: number
      readonly retryRows: readonly ImportResultRow[]
      readonly updatedRows: readonly ImportResultRow[]
    }
  | {
      readonly ok: false
      readonly errorCode: 'INVALID_SOURCE' | 'NO_FAILED_ROWS' | 'STILL_INVALID_ROWS' | 'BYTE_LIMIT_EXCEEDED'
      readonly updatedRows: readonly ImportResultRow[]
      readonly firstInvalidRowNumber: number | null
    } {
  const sourceCheck = validateDataSource(params.dataSourceRaw)
  if (!sourceCheck.ok) {
    return {
      ok: false,
      errorCode: 'INVALID_SOURCE',
      updatedRows: params.resultRows,
      firstInvalidRowNumber: null,
    }
  }

  // 已成功（imported）与已跳过重复（skipped_duplicate）的行邮箱锁定，绝不允许重试或撞号
  const lockedEmails = new Set<string>()
  for (const row of params.resultRows) {
    if (row.status !== 'validation_failed' && row.fields.email) {
      lockedEmails.add(row.fields.email.trim().toLowerCase())
    }
  }

  const targetFailedRows = params.resultRows.filter(
    (row) => row.status === 'validation_failed' && (params.targetRowNumber === undefined || row.rowNumber === params.targetRowNumber),
  )

  if (targetFailedRows.length === 0) {
    return {
      ok: false,
      errorCode: 'NO_FAILED_ROWS',
      updatedRows: params.resultRows,
      firstInvalidRowNumber: null,
    }
  }

  const seenRetryEmails = new Set<string>()
  const validatedTargets = new Map<number, ImportResultRow>()
  let firstInvalidRowNumber: number | null = null

  for (const row of targetFailedRows) {
    const patch = params.draftEdits[row.rowNumber]
    const mergedRaw: MappedContactFields = {
      email: patch?.email ?? row.fields.email,
      name: patch?.name ?? row.fields.name,
      company: patch?.company ?? row.fields.company,
      country: patch?.country ?? row.fields.country,
      phone: patch?.phone ?? row.fields.phone,
      sourceNote: patch?.sourceNote ?? row.fields.sourceNote,
    }

    const { normalized, fieldErrors } = validateMappedFields(mergedRaw)
    if (!fieldErrors.email && (lockedEmails.has(normalized.email) || seenRetryEmails.has(normalized.email))) {
      fieldErrors.email = 'DUPLICATE_EMAIL_IN_BATCH'
    } else if (!fieldErrors.email && normalized.email) {
      seenRetryEmails.add(normalized.email)
    }

    const hasError = Object.keys(fieldErrors).length > 0
    if (hasError && firstInvalidRowNumber === null) {
      firstInvalidRowNumber = row.rowNumber
    }

    validatedTargets.set(row.rowNumber, {
      ...row,
      fields: normalized,
      fieldErrors,
      serverReason: hasError ? null : row.serverReason,
    })
  }

  const updatedRows = params.resultRows.map((row) => validatedTargets.get(row.rowNumber) ?? row)

  if (firstInvalidRowNumber !== null) {
    return {
      ok: false,
      errorCode: 'STILL_INVALID_ROWS',
      updatedRows,
      firstInvalidRowNumber,
    }
  }

  const retryRows = targetFailedRows
    .map((row) => validatedTargets.get(row.rowNumber))
    .filter((row): row is ImportResultRow => Boolean(row && row.status === 'validation_failed'))

  const csv = buildCanonicalImportCsv(retryRows)
  const body = JSON.stringify({ csv, dataSource: sourceCheck.value })
  const byteLength = new TextEncoder().encode(body).byteLength
  if (byteLength > MAX_CSV_BYTES) {
    return {
      ok: false,
      errorCode: 'BYTE_LIMIT_EXCEEDED',
      updatedRows,
      firstInvalidRowNumber: null,
    }
  }

  return {
    ok: true,
    url: '/api/crm/contacts/import',
    body,
    byteLength,
    retryRows,
    updatedRows,
  }
}

function normalizeServerRowStatus(rawStatus: unknown): 'imported' | 'skipped_duplicate' | 'validation_failed' | null {
  if (typeof rawStatus !== 'string') return null
  const normalizedStatus = rawStatus.trim().toLowerCase()
  if (normalizedStatus === 'imported' || normalizedStatus === 'valid' || normalizedStatus === 'ok' || normalizedStatus === 'created') return 'imported'
  if (normalizedStatus === 'skipped_duplicate' || normalizedStatus === 'skipped' || normalizedStatus === 'duplicate') return 'skipped_duplicate'
  if (normalizedStatus === 'validation_failed' || normalizedStatus === 'failed' || normalizedStatus === 'invalid' || normalizedStatus === 'error')
    return 'validation_failed'
  return null
}

function parseServerRowArray(rawRows: unknown): readonly ServerRowOutcome[] | null {
  if (!Array.isArray(rawRows)) return null
  const parsed: ServerRowOutcome[] = []
  for (const item of rawRows) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const status = normalizeServerRowStatus(rec.status)
    if (!status) continue
    const rowNumber = typeof rec.rowNumber === 'number' && Number.isInteger(rec.rowNumber) && rec.rowNumber >= 1 ? rec.rowNumber : null
    const email = typeof rec.email === 'string' && rec.email.trim() ? scrubUuidText(rec.email.trim().toLowerCase()) : null
    const reasonCode = typeof rec.reasonCode === 'string' && rec.reasonCode.trim() ? scrubUuidText(rec.reasonCode.trim()) : null
    const rawReason = typeof rec.reason === 'string' ? rec.reason : typeof rec.message === 'string' ? rec.message : null
    const reason = rawReason?.trim() ? scrubUuidText(rawReason.trim()) : null
    parsed.push({ rowNumber, email, status, reasonCode, reason })
  }
  return parsed.length > 0 ? parsed : null
}

export function parseImportApiResponse(status: number, payload: unknown): ImportApiOutcome {
  if (status === 401) return { kind: 'unauthenticated' }
  if (status === 403) return { kind: 'forbidden' }
  if (status === 404 || status === 501 || status === 503) {
    return { kind: 'degraded', httpStatus: status }
  }
  if (status === 413) return { kind: 'payload_too_large' }

  const obj = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null

  if (status === 400 || status === 415) {
    return {
      kind: 'invalid_input',
      rows: obj ? parseServerRowArray(obj.rows) : null,
    }
  }

  if (status !== 200 || !obj) {
    return { kind: 'degraded', httpStatus: 503 }
  }

  const rows = parseServerRowArray(obj.rows)
  const rawImported = typeof obj.imported === 'number' ? obj.imported : typeof obj.validCount === 'number' ? obj.validCount : null
  const rawSkipped = typeof obj.skipped === 'number' ? obj.skipped : typeof obj.duplicateCount === 'number' ? obj.duplicateCount : null
  const rawFailed = typeof obj.failed === 'number' ? obj.failed : typeof obj.invalidCount === 'number' ? obj.invalidCount : 0

  if (
    rawImported === null ||
    rawSkipped === null ||
    !Number.isInteger(rawImported) ||
    !Number.isInteger(rawSkipped) ||
    !Number.isInteger(rawFailed) ||
    rawImported < 0 ||
    rawSkipped < 0 ||
    rawFailed < 0
  ) {
    return { kind: 'degraded', httpStatus: 503 }
  }

  const batchRef = formatImportBatchRef(typeof obj.importId === 'string' ? obj.importId : null)
  return {
    kind: 'ok',
    batchRef,
    imported: rawImported,
    skipped: rawSkipped,
    failed: rawFailed,
    rows,
  }
}

export function applyDryRunOverlayToPreview(
  previewRows: readonly EvaluatedImportRow[],
  serverRows: readonly ServerRowOutcome[] | null,
): readonly EvaluatedImportRow[] {
  if (!serverRows || serverRows.length === 0) return previewRows
  const byEmail = new Map<string, ServerRowOutcome>()
  const byRowNum = new Map<number, ServerRowOutcome>()

  for (const sr of serverRows) {
    if (sr.email) byEmail.set(sr.email, sr)
    if (sr.rowNumber !== null) byRowNum.set(sr.rowNumber, sr)
  }

  return previewRows.map((row) => {
    if (row.status !== 'valid') return row
    const matched = byEmail.get(row.fields.email) ?? byRowNum.get(row.rowNumber)
    if (!matched) return row
    if (matched.status === 'skipped_duplicate') {
      return {
        ...row,
        status: 'skipped_duplicate',
        serverReason: matched.reason,
      }
    }
    if (matched.status === 'validation_failed') {
      return {
        ...row,
        status: 'validation_failed',
        serverReason: matched.reason,
      }
    }
    return row
  })
}

function matchServerOutcomeForSubmittedRow(
  row: { readonly rowNumber: number; readonly fields: MappedContactFields },
  submittedIndex: number,
  serverRows: readonly ServerRowOutcome[] | null,
): ServerRowOutcome | null {
  if (!serverRows) return null
  const byEmail = serverRows.find((sr) => sr.email && sr.email === row.fields.email)
  if (byEmail) return byEmail
  const byOriginalRow = serverRows.find((sr) => sr.rowNumber === row.rowNumber)
  if (byOriginalRow) return byOriginalRow
  const byBatchOrder = serverRows.find((sr) => sr.rowNumber === submittedIndex + 1)
  return byBatchOrder ?? null
}

export function reconcileInitialImportResults(
  evaluatedRows: readonly EvaluatedImportRow[],
  submittedRows: readonly EvaluatedImportRow[],
  apiSuccess: Extract<ImportApiOutcome, { kind: 'ok' }> | null,
): {
  readonly rows: readonly ImportResultRow[]
  readonly batchRef: string | null
  readonly importedCount: number
  readonly skippedCount: number
  readonly failedCount: number
} {
  const submittedIndexByRowNum = new Map<number, number>()
  submittedRows.forEach((r, idx) => {
    submittedIndexByRowNum.set(r.rowNumber, idx)
  })

  let remainingAggregateImports = apiSuccess ? apiSuccess.imported : 0

  const rows: ImportResultRow[] = evaluatedRows.map((row) => {
    if (row.status === 'validation_failed') {
      return {
        rowNumber: row.rowNumber,
        csvLineNumber: row.csvLineNumber,
        fields: row.fields,
        status: 'validation_failed',
        duplicateOfRowNumber: null,
        fieldErrors: row.fieldErrors,
        reasonCode: 'local_validation',
        serverReason: row.serverReason,
      }
    }

    if (row.status === 'skipped_duplicate') {
      return {
        rowNumber: row.rowNumber,
        csvLineNumber: row.csvLineNumber,
        fields: row.fields,
        status: 'skipped_duplicate',
        duplicateOfRowNumber: row.duplicateOfRowNumber,
        fieldErrors: {},
        reasonCode: 'duplicate_in_file',
        serverReason: row.serverReason,
      }
    }

    const subIdx = submittedIndexByRowNum.get(row.rowNumber)
    if (subIdx === undefined || !apiSuccess) {
      return {
        rowNumber: row.rowNumber,
        csvLineNumber: row.csvLineNumber,
        fields: row.fields,
        status: 'validation_failed',
        duplicateOfRowNumber: null,
        fieldErrors: row.fieldErrors,
        reasonCode: 'not_submitted',
        serverReason: null,
      }
    }

    const matched = matchServerOutcomeForSubmittedRow(row, subIdx, apiSuccess.rows)
    if (matched) {
      return {
        rowNumber: row.rowNumber,
        csvLineNumber: row.csvLineNumber,
        fields: row.fields,
        status: matched.status,
        duplicateOfRowNumber: null,
        fieldErrors: matched.status === 'validation_failed' ? { email: 'INVALID_EMAIL' } : {},
        reasonCode: matched.reasonCode,
        serverReason: matched.reason,
      }
    }

    // Aggregate fallback when server returns { imported, skipped } without per-row breakdown
    if (apiSuccess.imported === 0 && apiSuccess.skipped > 0) {
      return {
        rowNumber: row.rowNumber,
        csvLineNumber: row.csvLineNumber,
        fields: row.fields,
        status: 'skipped_duplicate',
        duplicateOfRowNumber: null,
        fieldErrors: {},
        reasonCode: 'existing_contact',
        serverReason: null,
      }
    }

    if (remainingAggregateImports > 0) {
      remainingAggregateImports--
      return {
        rowNumber: row.rowNumber,
        csvLineNumber: row.csvLineNumber,
        fields: row.fields,
        status: 'imported',
        duplicateOfRowNumber: null,
        fieldErrors: {},
        reasonCode: null,
        serverReason: null,
      }
    }

    return {
      rowNumber: row.rowNumber,
      csvLineNumber: row.csvLineNumber,
      fields: row.fields,
      status: 'skipped_duplicate',
      duplicateOfRowNumber: null,
      fieldErrors: {},
      reasonCode: 'existing_contact',
      serverReason: null,
    }
  })

  const importedCount = rows.filter((r) => r.status === 'imported').length
  const skippedCount = rows.filter((r) => r.status === 'skipped_duplicate').length
  const failedCount = rows.filter((r) => r.status === 'validation_failed').length

  return {
    rows,
    batchRef: apiSuccess?.batchRef ?? null,
    importedCount,
    skippedCount,
    failedCount,
  }
}

export function reconcileRetryImportResults(
  currentRows: readonly ImportResultRow[],
  retriedRows: readonly ImportResultRow[],
  apiSuccess: Extract<ImportApiOutcome, { kind: 'ok' }>,
): {
  readonly rows: readonly ImportResultRow[]
  readonly batchRef: string | null
  readonly newlyImportedCount: number
  readonly newlySkippedCount: number
  readonly totalImportedCount: number
  readonly totalSkippedCount: number
  readonly remainingFailedCount: number
} {
  const retryIndexByRowNum = new Map<number, number>()
  const retriedRowByNum = new Map<number, ImportResultRow>()
  retriedRows.forEach((r, idx) => {
    retryIndexByRowNum.set(r.rowNumber, idx)
    retriedRowByNum.set(r.rowNumber, r)
  })

  let remainingAggregateImports = apiSuccess.imported
  let newlyImportedCount = 0
  let newlySkippedCount = 0

  const rows: ImportResultRow[] = currentRows.map((row) => {
    const subIdx = retryIndexByRowNum.get(row.rowNumber)
    const retried = retriedRowByNum.get(row.rowNumber)
    if (subIdx === undefined || !retried) {
      return row
    }

    const matched = matchServerOutcomeForSubmittedRow(retried, subIdx, apiSuccess.rows)
    if (matched) {
      if (matched.status === 'imported') newlyImportedCount++
      if (matched.status === 'skipped_duplicate') newlySkippedCount++
      return {
        ...retried,
        status: matched.status,
        fieldErrors: matched.status === 'validation_failed' ? { email: 'INVALID_EMAIL' } : {},
        reasonCode: matched.reasonCode,
        serverReason: matched.reason,
      }
    }

    if (apiSuccess.imported === 0 && apiSuccess.skipped > 0) {
      newlySkippedCount++
      return {
        ...retried,
        status: 'skipped_duplicate',
        fieldErrors: {},
        reasonCode: 'existing_contact',
        serverReason: null,
      }
    }

    if (remainingAggregateImports > 0) {
      remainingAggregateImports--
      newlyImportedCount++
      return {
        ...retried,
        status: 'imported',
        fieldErrors: {},
        reasonCode: null,
        serverReason: null,
      }
    }

    newlySkippedCount++
    return {
      ...retried,
      status: 'skipped_duplicate',
      fieldErrors: {},
      reasonCode: 'existing_contact',
      serverReason: null,
    }
  })

  return {
    rows,
    batchRef: apiSuccess.batchRef,
    newlyImportedCount,
    newlySkippedCount,
    totalImportedCount: rows.filter((r) => r.status === 'imported').length,
    totalSkippedCount: rows.filter((r) => r.status === 'skipped_duplicate').length,
    remainingFailedCount: rows.filter((r) => r.status === 'validation_failed').length,
  }
}
