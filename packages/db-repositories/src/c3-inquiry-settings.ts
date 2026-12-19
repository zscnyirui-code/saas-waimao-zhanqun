// C3-INQUIRY-SETTINGS-PG：商户站点询价表单必填与英简双语文案配置 PostgreSQL 持久化仓储。
// 复用已迁移的 site.settings JSONB 列（满足 0400_c1_site.sql site_settings_shape 约束与 app_user 列级授权），
// 严格执行 MEMBER 行级安全、page.edit 读写权限校验、updated_at 乐观并发控制、固定必填字段保护与审计记录。

import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertUuidInput, insertAuditLog, toJsonbParam } from './helpers.ts'
import { readMemberTenantState } from './member-tenant-state.ts'

export const C3_FIXED_INQUIRY_FIELD_KEYS = ['name', 'email', 'message', 'consent'] as const
export const C3_EXTRA_INQUIRY_FIELD_KEYS = ['company', 'phone', 'country', 'quantity', 'attachment'] as const
export const C3_ALL_INQUIRY_FIELD_KEYS = ['name', 'email', 'message', 'consent', 'company', 'phone', 'country', 'quantity', 'attachment'] as const

export type C3InquiryFieldKey = (typeof C3_ALL_INQUIRY_FIELD_KEYS)[number]

export interface C3InquiryFormFieldConfig {
  readonly key: C3InquiryFieldKey
  readonly labelEn: string
  readonly labelZh: string
  readonly required: boolean
}

export interface C3InquiryFormSettings {
  readonly fields: readonly C3InquiryFormFieldConfig[]
  readonly postSubmitMessageEn: string
  readonly postSubmitMessageZh: string
}

export interface C3SiteInquirySettingsSnapshot {
  readonly siteId: string
  readonly tenantId: string
  readonly configured: boolean
  readonly inquiryForm: C3InquiryFormSettings | null
  readonly updatedAt: string
  readonly canEdit: boolean
}

export interface SaveC3SiteInquirySettingsInput {
  readonly siteId?: string
  readonly inquiryForm: C3InquiryFormSettings
  readonly baseUpdatedAt?: string
}

const FIXED_FIELD_KEY_SET = new Set<string>(C3_FIXED_INQUIRY_FIELD_KEYS)
const ALL_FIELD_KEY_SET = new Set<string>(C3_ALL_INQUIRY_FIELD_KEYS)
const THEME_ID_RE = /^[a-z][a-z0-9-]{2,39}$/
const SURROGATE_RE = /[\uD800-\uDFFF]/u
// biome-ignore lint/suspicious/noControlCharactersInRegex: 拦截控制字符、HTML 尖括号与双向覆盖控制符
const UNSAFE_PLAIN_TEXT_RE = /[<>]|[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/u

const SITE_REVISION_SQL = `to_char(s.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
const UPDATE_REVISION_SQL = `to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

const INDUSTRY_DEFAULT_THEME_ID: Readonly<Record<string, string>> = {
  lighting: 'lighting-studio',
  small_appliance: 'appliance-minimal',
  machinery: 'machinery-midnight',
  furniture: 'furniture-warm',
  textiles: 'textiles-ruby',
  auto_parts: 'auto-parts-studio',
  packaging: 'packaging-forest',
  electronics: 'electronics-midnight',
  building_materials: 'building-warm',
  beauty_personal_care: 'beauty-ruby',
}

interface SqlSiteSettingsRow {
  readonly id: string
  readonly tenant_id: string
  readonly default_locale: string
  readonly locales: string[]
  readonly settings: unknown
  readonly revision: string
  readonly industry_pack?: string | null
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateSafePlainText(value: unknown, fieldName: string, maxLength: number): string {
  if (typeof value !== 'string') {
    throw new AppError('invalid_input', `${fieldName} must be a string`)
  }
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    throw new AppError('invalid_input', `${fieldName} must be 1..${maxLength} characters`)
  }
  if (SURROGATE_RE.test(trimmed) || UNSAFE_PLAIN_TEXT_RE.test(trimmed)) {
    throw new AppError('invalid_input', `${fieldName} contains disallowed markup or control characters`)
  }
  return trimmed
}

export function normalizeC3InquiryFormSettings(raw: unknown): C3InquiryFormSettings {
  if (!isPlainRecord(raw)) {
    throw new AppError('invalid_input', 'inquiryForm must be an object')
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'fields' && key !== 'postSubmitMessageEn' && key !== 'postSubmitMessageZh') {
      throw new AppError('invalid_input', `Unexpected inquiryForm key: ${key}`)
    }
  }

  const postSubmitMessageEn = validateSafePlainText(raw.postSubmitMessageEn, 'inquiryForm.postSubmitMessageEn', 200)
  const postSubmitMessageZh = validateSafePlainText(raw.postSubmitMessageZh, 'inquiryForm.postSubmitMessageZh', 200)

  if (!Array.isArray(raw.fields) || raw.fields.length === 0 || raw.fields.length > C3_ALL_INQUIRY_FIELD_KEYS.length) {
    throw new AppError('invalid_input', `inquiryForm.fields must contain 1..${C3_ALL_INQUIRY_FIELD_KEYS.length} items`)
  }

  const seenKeys = new Set<string>()
  const fields: C3InquiryFormFieldConfig[] = []

  for (let i = 0; i < raw.fields.length; i++) {
    const item = raw.fields[i]
    if (!isPlainRecord(item)) {
      throw new AppError('invalid_input', `inquiryForm.fields[${i}] must be an object`)
    }
    for (const k of Object.keys(item)) {
      if (k !== 'key' && k !== 'labelEn' && k !== 'labelZh' && k !== 'required') {
        throw new AppError('invalid_input', `Unexpected key in inquiryForm.fields[${i}]: ${k}`)
      }
    }
    if (typeof item.key !== 'string' || !ALL_FIELD_KEY_SET.has(item.key)) {
      throw new AppError('invalid_input', `Unsupported inquiry field key at index ${i}`)
    }
    if (seenKeys.has(item.key)) {
      throw new AppError('invalid_input', `Duplicate inquiry field key: ${item.key}`)
    }
    if (typeof item.required !== 'boolean') {
      throw new AppError('invalid_input', `inquiryForm.fields[${i}].required must be a boolean`)
    }
    seenKeys.add(item.key)

    const key = item.key as C3InquiryFieldKey
    const labelEn = validateSafePlainText(item.labelEn, `inquiryForm.fields[${i}].labelEn`, 80)
    const labelZh = validateSafePlainText(item.labelZh, `inquiryForm.fields[${i}].labelZh`, 80)
    // 固定必填字段（name / email / message / consent）绝不允许被配置削弱为选填
    const required = FIXED_FIELD_KEY_SET.has(key) ? true : item.required

    fields.push({
      key,
      labelEn,
      labelZh,
      required,
    })
  }

  return {
    fields,
    postSubmitMessageEn,
    postSubmitMessageZh,
  }
}

export function extractPersistedInquiryFormFromSiteSettings(settings: unknown): C3InquiryFormSettings | null {
  if (!isPlainRecord(settings)) return null
  const candidate = settings.inquiryForm
  if (candidate === undefined || candidate === null) return null
  try {
    return normalizeC3InquiryFormSettings(candidate)
  } catch {
    return null
  }
}

function resolveDefaultThemeId(industryPack: string | null | undefined): string {
  if (typeof industryPack === 'string' && INDUSTRY_DEFAULT_THEME_ID[industryPack]) {
    return INDUSTRY_DEFAULT_THEME_ID[industryPack]
  }
  return 'lighting-studio'
}

function buildNextSiteSettingsJson(params: {
  readonly existingSettings: unknown
  readonly defaultLocale: string
  readonly locales: readonly string[]
  readonly industryPack: string | null | undefined
  readonly inquiryForm: C3InquiryFormSettings
}): Record<string, unknown> {
  const base = isPlainRecord(params.existingSettings) ? { ...params.existingSettings } : {}
  const existingTheme = isPlainRecord(base.theme) ? base.theme : null
  const existingThemeId = existingTheme && typeof existingTheme.id === 'string' && THEME_ID_RE.test(existingTheme.id) ? existingTheme.id : null

  const theme = existingTheme && existingThemeId ? { ...existingTheme, id: existingThemeId } : { id: resolveDefaultThemeId(params.industryPack) }

  return {
    ...base,
    schemaVersion: 1,
    theme,
    defaultLocale: params.defaultLocale,
    locales: [...params.locales],
    inquiryForm: params.inquiryForm,
  }
}

export async function readSiteInquirySettingsInTx(tx: Tx, options?: { readonly siteId?: string }): Promise<C3SiteInquirySettingsSnapshot> {
  await readMemberTenantState(tx)
  const siteIdFilter = options?.siteId !== undefined ? assertUuidInput(options.siteId, 'siteId') : null

  const permRes = await tx.query<{ can_read: boolean; can_write: boolean }>(
    `SELECT app_member_can(app_tenant_id(), 'page.edit', 'read') AS can_read,
            app_member_can(app_tenant_id(), 'page.edit', 'write') AS can_write`,
  )
  const perm = permRes.rows[0]
  if (!perm?.can_read) {
    throw new AppError('forbidden', '当前成员没有读取站点询价表单设置的权限')
  }

  const siteRes =
    siteIdFilter !== null
      ? await tx.query<SqlSiteSettingsRow>(
          `SELECT s.id, s.tenant_id, s.default_locale, s.locales, s.settings, ${SITE_REVISION_SQL} AS revision
             FROM site s
            WHERE s.tenant_id = app_tenant_id() AND s.id = $1::uuid`,
          [siteIdFilter],
        )
      : await tx.query<SqlSiteSettingsRow>(
          `SELECT s.id, s.tenant_id, s.default_locale, s.locales, s.settings, ${SITE_REVISION_SQL} AS revision
             FROM site s
            WHERE s.tenant_id = app_tenant_id()
            ORDER BY s.created_at ASC, s.id ASC
            LIMIT 1`,
        )

  const row = siteRes.rows[0]
  if (!row) {
    throw new AppError('not_found', '站点不存在')
  }

  const inquiryForm = extractPersistedInquiryFormFromSiteSettings(row.settings)
  return {
    siteId: row.id,
    tenantId: row.tenant_id,
    configured: inquiryForm !== null,
    inquiryForm,
    updatedAt: row.revision,
    canEdit: perm.can_write === true,
  }
}

export async function saveSiteInquirySettingsInTx(tx: Tx, input: SaveC3SiteInquirySettingsInput): Promise<C3SiteInquirySettingsSnapshot> {
  if (tx.role !== 'app_user' || !tx.tenantId || !tx.userId) {
    throw new AppError('forbidden', '需要已认证的成员事务')
  }
  const siteIdFilter = input.siteId !== undefined ? assertUuidInput(input.siteId, 'siteId') : null
  if (input.baseUpdatedAt !== undefined && (typeof input.baseUpdatedAt !== 'string' || input.baseUpdatedAt.trim().length === 0)) {
    throw new AppError('invalid_input', 'baseUpdatedAt must be a non-empty string')
  }
  const normalizedInquiryForm = normalizeC3InquiryFormSettings(input.inquiryForm)

  const activeMemberRes = await tx.query<{ industry_pack: string | null }>(
    `SELECT t.industry_pack
       FROM membership m
       JOIN tenant t ON t.id = m.tenant_id
      WHERE t.id = app_tenant_id()
        AND m.user_id = app_user_id()
        AND m.status = 'ACTIVE'
        AND t.status IN ('ONBOARDING', 'ACTIVE')
        AND app_initiator() = 'MEMBER'
      FOR SHARE OF t, m`,
  )
  const activeTenant = activeMemberRes.rows[0]
  if (!activeTenant) {
    throw new AppError('forbidden', '当前成员或租户状态不可用')
  }

  const writePermRes = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'page.edit', 'write') AS allowed`)
  if (writePermRes.rows[0]?.allowed !== true) {
    throw new AppError('forbidden', '当前成员没有修改站点询价表单设置的权限')
  }

  const siteRes =
    siteIdFilter !== null
      ? await tx.query<SqlSiteSettingsRow>(
          `SELECT s.id, s.tenant_id, s.default_locale, s.locales, s.settings, ${SITE_REVISION_SQL} AS revision
             FROM site s
            WHERE s.tenant_id = app_tenant_id() AND s.id = $1::uuid
            FOR UPDATE`,
          [siteIdFilter],
        )
      : await tx.query<SqlSiteSettingsRow>(
          `SELECT s.id, s.tenant_id, s.default_locale, s.locales, s.settings, ${SITE_REVISION_SQL} AS revision
             FROM site s
            WHERE s.tenant_id = app_tenant_id()
            ORDER BY s.created_at ASC, s.id ASC
            LIMIT 1
            FOR UPDATE`,
        )

  const row = siteRes.rows[0]
  if (!row) {
    throw new AppError('not_found', '站点不存在')
  }

  if (input.baseUpdatedAt !== undefined && row.revision !== input.baseUpdatedAt) {
    throw new AppError('conflict', '站点设置已被其他会话更新，请刷新后重试')
  }

  const nextSettings = buildNextSiteSettingsJson({
    existingSettings: row.settings,
    defaultLocale: row.default_locale,
    locales: row.locales,
    industryPack: activeTenant.industry_pack,
    inquiryForm: normalizedInquiryForm,
  })

  const updatedRes = await tx.query<{ revision: string }>(
    `UPDATE site
        SET settings = $2::jsonb
      WHERE tenant_id = app_tenant_id() AND id = $1::uuid
      RETURNING ${UPDATE_REVISION_SQL} AS revision`,
    [row.id, toJsonbParam(nextSettings)],
  )
  const updatedRevision = updatedRes.rows[0]?.revision
  if (!updatedRevision) {
    throw new AppError('not_found', '站点不存在')
  }

  await insertAuditLog(tx, {
    tenantId: row.tenant_id,
    actor: { type: 'USER', id: tx.userId },
    action: 'site.inquiry_form_configured',
    targetType: 'site_settings',
    targetId: row.id,
    metadata: {
      siteId: row.id,
      fieldCount: normalizedInquiryForm.fields.length,
      quantityRequired: normalizedInquiryForm.fields.some((f) => f.key === 'quantity' && f.required),
    },
  })

  return {
    siteId: row.id,
    tenantId: row.tenant_id,
    configured: true,
    inquiryForm: normalizedInquiryForm,
    updatedAt: updatedRevision,
    canEdit: true,
  }
}

export async function readSiteInquirySettingsFromDb(
  db: Db,
  session: { readonly tenantId: string; readonly userId: string },
  options?: { readonly siteId?: string },
): Promise<C3SiteInquirySettingsSnapshot> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) => readSiteInquirySettingsInTx(tx, options))
}

export async function saveSiteInquirySettingsInDb(
  db: Db,
  session: { readonly tenantId: string; readonly userId: string },
  input: SaveC3SiteInquirySettingsInput,
): Promise<C3SiteInquirySettingsSnapshot> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, (tx) => saveSiteInquirySettingsInTx(tx, input))
}
