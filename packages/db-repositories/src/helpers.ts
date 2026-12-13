// @platform/db-repositories 内部通用校验、行映射与审计入库辅助函数（严格对应 0001..0006 基线表结构）。

import {
  type Actor,
  AppError,
  type AuditEntry,
  type FactRiskLevel,
  type FactStatus,
  type FactSubjectType,
  type FactValue,
  isoDateSchema,
  parseFactValue,
} from '@platform/core'
import type { Tx } from '@platform/db'
import type { PgPersistedFactRow, PgPersistedInquiryRow } from './types.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HIGH_RISK_ATTRIBUTE_RE =
  /(?:^|_)(?:country_of_origin|origin_country|place_of_origin|origin|made_in|manufacturing_claim|certif\w*|ul_listing|ce_cert\w*|patent\w*|capacity|monthly_capacity|annual_capacity|production_capacity|founded_year|established_year|client_case\w*|case_study\w*)(?:$|_)/i

export type SourceFileKind = 'PDF' | 'IMAGE' | 'SPREADSHEET' | 'DOCUMENT' | 'WEBPAGE' | 'VIDEO' | 'OTHER'
type DbAuditActorType = 'USER' | 'STAFF' | 'AI' | 'SYSTEM'

export interface SqlFactRow {
  readonly id: string
  readonly tenant_id: string
  readonly subject_type: FactSubjectType
  readonly subject_id: string | null
  readonly attribute_key: string
  readonly value: unknown
  readonly unit: string | null
  readonly origin: 'EXTRACTED' | 'OWNER_INPUT' | 'CONSULTANT_INPUT'
  readonly source_file_id: string | null
  readonly status: FactStatus
  readonly confirmed_by: string | null
  readonly confirmed_at: Date | string | null
  readonly valid_until: Date | string | null
  readonly stored_risk_level?: FactRiskLevel | null
}

export interface SqlInquiryRow {
  readonly id: string
  readonly tenant_id: string
  readonly channel: PgPersistedInquiryRow['channel']
  readonly external_ref: string | null
  readonly buyer_name: string | null
  readonly buyer_email: string | null
  readonly buyer_country: string | null
  readonly message: string
  readonly status: PgPersistedInquiryRow['status']
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

export function assertUuidInput(value: unknown, fieldName: string): string {
  if (!isValidUuid(value)) {
    throw new AppError('invalid_input', `${fieldName} must be a valid UUID`)
  }
  return value.toLowerCase()
}

export function assertNonEmptyText(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('invalid_input', `${fieldName} must be a non-empty string`)
  }
  return value
}

export function assertOptionalDateString(value: string | null | undefined, fieldName: string): string | null {
  if (value === undefined || value === null) return null
  const parsed = isoDateSchema.safeParse(value)
  if (!parsed.success) {
    throw new AppError('validation_failed', `${fieldName} must be a valid YYYY-MM-DD date`)
  }
  return parsed.data
}

export function toJsonbParam(value: unknown): string {
  return JSON.stringify(value)
}

export function toDateString(value: Date | string | null): string | null {
  if (value === null) return null
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value)
}

export function toIsoTimestamp(value: Date | string | null): string | null {
  if (value === null) return null
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString()
}

export function inferSourceFileKind(mimeType: string, fileName: string): SourceFileKind {
  const mime = mimeType.trim().toLowerCase()
  const lowerName = fileName.trim().toLowerCase()
  const dotIdx = lowerName.lastIndexOf('.')
  const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : ''

  if (mime === 'application/pdf' || ext === '.pdf') return 'PDF'
  if (mime.startsWith('image/')) return 'IMAGE'
  if (mime.startsWith('video/')) return 'VIDEO'
  if (mime.includes('spreadsheet') || mime.includes('excel') || mime === 'text/csv' || ext === '.xlsx' || ext === '.xls' || ext === '.csv' || ext === '.ods') {
    return 'SPREADSHEET'
  }
  if (mime === 'text/html' || mime === 'application/xhtml+xml' || ext === '.html' || ext === '.htm') {
    return 'WEBPAGE'
  }
  if (
    mime.includes('wordprocessing') ||
    mime === 'application/msword' ||
    mime === 'text/plain' ||
    mime === 'application/rtf' ||
    ext === '.doc' ||
    ext === '.docx' ||
    ext === '.txt' ||
    ext === '.rtf' ||
    ext === '.odt'
  ) {
    return 'DOCUMENT'
  }
  return 'OTHER'
}

export function deriveFactRiskLevel(subjectType: FactSubjectType, attributeKey: string, value: FactValue): FactRiskLevel {
  if (subjectType === 'CERTIFICATE' || subjectType === 'CASE' || HIGH_RISK_ATTRIBUTE_RE.test(attributeKey)) {
    return 'HIGH'
  }
  if (value.t === 'text' && /(?:made\s+in|origin|certif|patented)/i.test(value.text)) {
    return 'HIGH'
  }
  return 'MEDIUM'
}

function hydrateFactValue(rawValue: unknown, unitColumn: string | null): FactValue {
  const parsedRaw = typeof rawValue === 'string' ? (JSON.parse(rawValue) as unknown) : rawValue
  if (
    parsedRaw !== null &&
    typeof parsedRaw === 'object' &&
    !Array.isArray(parsedRaw) &&
    unitColumn !== null &&
    't' in parsedRaw &&
    (parsedRaw.t === 'number' || parsedRaw.t === 'range') &&
    !('unit' in parsedRaw && parsedRaw.unit !== undefined)
  ) {
    return parseFactValue({ ...parsedRaw, unit: unitColumn })
  }
  return parseFactValue(parsedRaw)
}

export function mapFactRow(row: SqlFactRow): PgPersistedFactRow {
  const value = hydrateFactValue(row.value, row.unit)
  return {
    id: row.id,
    tenantId: row.tenant_id,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    attributeKey: row.attribute_key,
    value,
    status: row.status,
    riskLevel: row.stored_risk_level ?? deriveFactRiskLevel(row.subject_type, row.attribute_key, value),
    validUntil: toDateString(row.valid_until),
    origin: row.origin,
    sourceFileId: row.source_file_id,
    confirmedBy: row.confirmed_by,
    confirmedAtIso: toIsoTimestamp(row.confirmed_at),
  }
}

export function mapInquiryRow(row: SqlInquiryRow): PgPersistedInquiryRow {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    channel: row.channel,
    externalRef: row.external_ref,
    buyerName: row.buyer_name,
    buyerEmail: row.buyer_email,
    buyerCountry: row.buyer_country,
    message: row.message,
    status: row.status,
  }
}

function normalizeAuditActorType(actorType: Actor['type']): DbAuditActorType {
  if (actorType === 'USER' || actorType === 'STAFF' || actorType === 'AI' || actorType === 'SYSTEM') {
    return actorType
  }
  return 'SYSTEM'
}

export async function insertAuditLog(tx: Tx, entry: AuditEntry): Promise<void> {
  const tenantId = entry.tenantId === null ? null : assertUuidInput(entry.tenantId, 'tenantId')
  const action = assertNonEmptyText(entry.action, 'action')
  const targetType = assertNonEmptyText(entry.targetType, 'targetType')

  const dbActorType = normalizeAuditActorType(entry.actor.type)
  const actorIdCol = isValidUuid(entry.actor.id) ? entry.actor.id.toLowerCase() : null
  const targetIdCol = isValidUuid(entry.targetId) ? entry.targetId.toLowerCase() : null

  const metadataOut: Record<string, unknown> = entry.metadata ? { ...entry.metadata } : {}
  if (dbActorType !== entry.actor.type) {
    metadataOut.rawActorType = entry.actor.type
  }
  if (entry.actor.id !== null && actorIdCol === null) {
    metadataOut.rawActorId = entry.actor.id
  }
  if (entry.targetId !== null && targetIdCol === null) {
    metadataOut.rawTargetId = entry.targetId
  }

  const metadataParam = entry.metadata !== undefined || Object.keys(metadataOut).length > 0 ? toJsonbParam(metadataOut) : null
  const ipParam = typeof entry.ip === 'string' && entry.ip.trim().length > 0 ? entry.ip.trim() : null

  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, ip, metadata)
     VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6::uuid, $7::inet, $8::jsonb)`,
    [tenantId, dbActorType, actorIdCol, action, targetType, targetIdCol, ipParam, metadataParam],
  )
}
