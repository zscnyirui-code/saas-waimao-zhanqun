// B6-07：商户创建本租户自定义属性定义（custom_attribute_def），仅写本租户定义并留审计，不修改行业包或提交声明。

import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Tx } from '@platform/db'
import { assertNonEmptyText, assertUuidInput, insertAuditLog, toIsoTimestamp, toJsonbParam } from './helpers.ts'

export const CUSTOM_ATTRIBUTE_SUBJECT_TYPES = ['COMPANY', 'BRAND', 'PRODUCT', 'VARIANT', 'CERTIFICATE', 'CASE', 'FACTORY'] as const
export type CustomAttributeSubjectType = (typeof CUSTOM_ATTRIBUTE_SUBJECT_TYPES)[number]

export const CUSTOM_ATTRIBUTE_VALUE_TYPES = ['text', 'number', 'range', 'enum', 'date', 'boolean', 'list'] as const
export type CustomAttributeValueType = (typeof CUSTOM_ATTRIBUTE_VALUE_TYPES)[number]

export const CUSTOM_ATTRIBUTE_RISK_LEVELS = ['MEDIUM', 'HIGH'] as const
export type CustomAttributeRiskLevel = (typeof CUSTOM_ATTRIBUTE_RISK_LEVELS)[number]

export interface CustomAttributeEnumOption {
  readonly code: string
  readonly names: Readonly<Record<string, string>>
}

export interface CreateCustomAttributeInput {
  readonly key: string
  readonly names: Readonly<Record<string, string>>
  readonly subjectTypes?: readonly CustomAttributeSubjectType[]
  readonly valueType: CustomAttributeValueType
  readonly unit?: string | null
  readonly enumOptions?: readonly CustomAttributeEnumOption[] | null
  readonly riskLevel?: CustomAttributeRiskLevel
}

export interface CustomAttributeDefRecord {
  readonly id: string
  readonly tenantId: string
  readonly key: string
  readonly names: Readonly<Record<string, string>>
  readonly subjectTypes: readonly CustomAttributeSubjectType[]
  readonly valueType: CustomAttributeValueType
  readonly unit: string | null
  readonly enumOptions: readonly CustomAttributeEnumOption[] | null
  readonly riskLevel: CustomAttributeRiskLevel
  readonly createdBy: string | null
  readonly createdAtIso: string
}

interface SqlCustomAttributeRow {
  readonly id: string
  readonly tenant_id: string
  readonly key: string
  readonly names: Record<string, string>
  readonly subject_types: CustomAttributeSubjectType[]
  readonly value_type: CustomAttributeValueType
  readonly unit: string | null
  readonly enum_options: CustomAttributeEnumOption[] | null
  readonly risk_level: CustomAttributeRiskLevel
  readonly created_by: string | null
  readonly created_at: Date | string
}

const CUSTOM_KEY_RE = /^x_[a-z0-9_]{1,61}$/
const ENUM_CODE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const SITE_LOCALE_SET = new Set<string>(['en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko'])
const SUBJECT_TYPE_SET = new Set<string>(CUSTOM_ATTRIBUTE_SUBJECT_TYPES)
const VALUE_TYPE_SET = new Set<string>(CUSTOM_ATTRIBUTE_VALUE_TYPES)
const RISK_LEVEL_SET = new Set<string>(CUSTOM_ATTRIBUTE_RISK_LEVELS)

function assertMemberTx(tx: Tx): { tenantId: string; userId: string } {
  if (tx.role !== 'app_user' || !tx.tenantId || !tx.userId) {
    throw new AppError('forbidden', 'Creating a custom attribute requires an authenticated member transaction')
  }
  return {
    tenantId: assertUuidInput(tx.tenantId, 'tx.tenantId'),
    userId: assertUuidInput(tx.userId, 'tx.userId'),
  }
}

function normalizeLocaleMap(value: unknown, fieldName: string): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError('invalid_input', `${fieldName} must be a non-empty locale map`)
  }
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length === 0) {
    throw new AppError('invalid_input', `${fieldName} must contain at least one locale entry`)
  }
  const out: Record<string, string> = {}
  for (const [locale, rawLabel] of entries) {
    if (!SITE_LOCALE_SET.has(locale)) {
      throw new AppError('invalid_input', `Unsupported locale in ${fieldName}: ${locale}`)
    }
    const label = assertNonEmptyText(rawLabel, `${fieldName}.${locale}`).trim()
    if (label.length > 200) {
      throw new AppError('invalid_input', `${fieldName}.${locale} exceeds maximum length of 200`)
    }
    out[locale] = label
  }
  return out
}

function normalizeSubjectTypes(value: readonly CustomAttributeSubjectType[] | undefined): CustomAttributeSubjectType[] {
  const list = value === undefined ? (['PRODUCT', 'VARIANT'] as const) : value
  if (!Array.isArray(list) || list.length === 0) {
    throw new AppError('invalid_input', 'subjectTypes must be a non-empty array')
  }
  const deduped: CustomAttributeSubjectType[] = []
  for (const item of list) {
    if (typeof item !== 'string' || !SUBJECT_TYPE_SET.has(item)) {
      throw new AppError('invalid_input', `Unsupported subjectType: ${String(item)}`)
    }
    if (!deduped.includes(item as CustomAttributeSubjectType)) {
      deduped.push(item as CustomAttributeSubjectType)
    }
  }
  return deduped
}

function normalizeEnumOptions(
  value: readonly CustomAttributeEnumOption[] | null | undefined,
  valueType: CustomAttributeValueType,
): CustomAttributeEnumOption[] | null {
  if (valueType !== 'enum') {
    if (value !== undefined && value !== null) {
      throw new AppError('invalid_input', 'enumOptions is only allowed when valueType is enum')
    }
    return null
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new AppError('invalid_input', 'enumOptions must be a non-empty array when valueType is enum')
  }
  const seenCodes = new Set<string>()
  const normalized: CustomAttributeEnumOption[] = []
  for (let i = 0; i < value.length; i++) {
    const opt = value[i]
    if (!opt || typeof opt !== 'object') {
      throw new AppError('invalid_input', `enumOptions[${i}] must be an object`)
    }
    const code = assertNonEmptyText(opt.code, `enumOptions[${i}].code`).trim()
    if (!ENUM_CODE_RE.test(code)) {
      throw new AppError('invalid_input', `Invalid enum option code: ${code}`)
    }
    if (seenCodes.has(code)) {
      throw new AppError('invalid_input', `Duplicate enum option code: ${code}`)
    }
    seenCodes.add(code)
    normalized.push({
      code,
      names: normalizeLocaleMap(opt.names, `enumOptions[${i}].names`),
    })
  }
  return normalized
}

function normalizeUnit(value: string | null | undefined, valueType: CustomAttributeValueType): string | null {
  if (value === undefined || value === null) return null
  if (valueType !== 'number' && valueType !== 'range') {
    throw new AppError('invalid_input', 'unit is only allowed when valueType is number or range')
  }
  const trimmed = assertNonEmptyText(value, 'unit').trim()
  if (trimmed.length > 32) {
    throw new AppError('invalid_input', 'unit exceeds maximum length of 32')
  }
  return trimmed
}

function mapRow(row: SqlCustomAttributeRow): CustomAttributeDefRecord {
  return Object.freeze({
    id: row.id,
    tenantId: row.tenant_id,
    key: row.key,
    names: Object.freeze({ ...row.names }),
    subjectTypes: Object.freeze([...row.subject_types]),
    valueType: row.value_type,
    unit: row.unit,
    enumOptions: row.enum_options ? Object.freeze([...row.enum_options]) : null,
    riskLevel: row.risk_level,
    createdBy: row.created_by,
    createdAtIso: toIsoTimestamp(row.created_at) ?? '',
  })
}

export async function createCustomAttributeDefInTx(tx: Tx, input: CreateCustomAttributeInput): Promise<CustomAttributeDefRecord> {
  const { tenantId, userId } = assertMemberTx(tx)

  const authCheck = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1::uuid, 'fact.manage', 'write') AS allowed", [tenantId])
  if (!authCheck.rows[0]?.allowed) {
    throw new AppError('forbidden', 'Creating custom attributes requires fact.manage write permission')
  }

  const key = assertNonEmptyText(input.key, 'key').trim()
  if (!CUSTOM_KEY_RE.test(key)) {
    throw new AppError('invalid_input', 'Custom attribute key must start with x_ followed by 1-61 lowercase alphanumeric or underscore characters')
  }

  if (typeof input.valueType !== 'string' || !VALUE_TYPE_SET.has(input.valueType)) {
    throw new AppError('invalid_input', `Unsupported valueType: ${String(input.valueType)}`)
  }
  const valueType = input.valueType as CustomAttributeValueType
  const names = normalizeLocaleMap(input.names, 'names')
  const subjectTypes = normalizeSubjectTypes(input.subjectTypes)
  const unit = normalizeUnit(input.unit, valueType)
  const enumOptions = normalizeEnumOptions(input.enumOptions, valueType)
  const riskLevel = input.riskLevel ?? 'MEDIUM'
  if (typeof riskLevel !== 'string' || !RISK_LEVEL_SET.has(riskLevel)) {
    throw new AppError('invalid_input', `Unsupported riskLevel: ${String(riskLevel)}`)
  }

  const dupRes = await tx.query<{ id: string }>('SELECT id FROM custom_attribute_def WHERE tenant_id = $1::uuid AND key = $2 LIMIT 1', [tenantId, key])
  if (dupRes.rows.length > 0) {
    throw new AppError('conflict', `Custom attribute ${key} already exists for tenant`)
  }

  const id = randomUUID()
  let row: SqlCustomAttributeRow | undefined
  try {
    const res = await tx.query<SqlCustomAttributeRow>(
      `INSERT INTO custom_attribute_def (id, tenant_id, key, names, subject_types, value_type, unit, enum_options, risk_level, created_by)
       VALUES ($1::uuid, $2::uuid, $3, $4::jsonb, $5::text[], $6, $7, $8::jsonb, $9, $10::uuid)
       RETURNING id, tenant_id, key, names, subject_types, value_type, unit, enum_options, risk_level, created_by, created_at`,
      [id, tenantId, key, toJsonbParam(names), subjectTypes, valueType, unit, enumOptions ? toJsonbParam(enumOptions) : null, riskLevel, userId],
    )
    row = res.rows[0]
  } catch (err) {
    const pgCode = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : ''
    if (pgCode === '23505') {
      throw new AppError('conflict', `Custom attribute ${key} already exists for tenant`)
    }
    throw err
  }

  if (!row) {
    throw new AppError('internal', 'Failed to create custom attribute definition')
  }

  await insertAuditLog(tx, {
    tenantId,
    actor: { type: 'USER', id: userId },
    action: 'custom_attribute.create',
    targetType: 'CUSTOM_ATTRIBUTE_DEF',
    targetId: row.id,
    metadata: {
      key: row.key,
      valueType: row.value_type,
      riskLevel: row.risk_level,
      subjectTypes: row.subject_types,
    },
  })

  return mapRow(row)
}
