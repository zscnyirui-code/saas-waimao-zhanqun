// Ops /notices: live PostgreSQL platform announcement listing & publishing (I1-07 / 0920_i1_ops_console.sql).
import { createHash, randomBytes } from 'node:crypto'
import type { StaffRole } from '@platform/core'
import { requireOpsApiStaff } from '@/server/ops-api-http'

export const OPS_ANNOUNCEMENT_WRITE_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS']

const RAW_UUID_SINGLE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const INDUSTRY_CODE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const COUNTRY_CODE_RE = /^[A-Z]{2}$/
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{16,128}$/

export type OpsAnnouncementAudience = 'ALL' | 'SEGMENT' | 'TENANTS'
export type OpsAnnouncementStatus = 'DRAFT' | 'PUBLISHED' | 'WITHDRAWN'

export interface OpsAnnouncementItem {
  readonly noticeRef: string
  readonly titleEn: string
  readonly titleZh: string
  readonly bodyEn: string
  readonly bodyZh: string
  readonly audience: OpsAnnouncementAudience
  readonly targetIndustries: readonly string[]
  readonly targetCountries: readonly string[]
  readonly status: OpsAnnouncementStatus
  readonly publishedAtIso: string | null
  readonly createdAtIso: string
}

export interface OpsAnnouncementsSnapshot {
  readonly announcements: readonly OpsAnnouncementItem[] | null
  readonly canPublish: boolean
}

export function toOpsNoticeShortCode(rawId: string, prefix: 'ANN' | 'ACT' | 'REF' = 'ANN'): string {
  const digest = createHash('sha256').update(`${prefix}:${rawId.trim().toLowerCase()}`, 'utf8').digest('hex').slice(0, 8).toUpperCase()
  return `${prefix}-${digest}`
}

export function scrubOpsNoticeUuids(text: string | null | undefined, prefix: 'ANN' | 'REF' = 'REF'): string {
  if (!text) return ''
  return text.replace(RAW_UUID_GLOBAL_RE, (matched) => toOpsNoticeShortCode(matched, prefix))
}

export function canStaffPublishAnnouncements(staffRole: StaffRole, qaTenantIds?: readonly string[]): boolean {
  if (qaTenantIds !== undefined) return false
  return OPS_ANNOUNCEMENT_WRITE_ROLES.includes(staffRole)
}

interface DbAnnouncementRow {
  id: string
  title: Record<string, unknown> | string
  body: Record<string, unknown> | string
  audience: OpsAnnouncementAudience
  target_industries: string[] | null
  target_countries: string[] | null
  status: OpsAnnouncementStatus
  published_at: Date | string | null
  created_at: Date | string
}

function parseLocaleJson(raw: Record<string, unknown> | string): { readonly en: string; readonly zh: string } {
  const obj = typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : raw
  const rawEn = typeof obj?.en === 'string' ? obj.en.trim() : ''
  const rawZh = typeof obj?.['zh-CN'] === 'string' ? obj['zh-CN'].trim() : ''
  const fallback = rawEn || rawZh || (typeof obj?.vi === 'string' ? obj.vi.trim() : '')
  return {
    en: scrubOpsNoticeUuids(rawEn || fallback),
    zh: scrubOpsNoticeUuids(rawZh || fallback),
  }
}

function mapAnnouncementRow(row: DbAnnouncementRow): OpsAnnouncementItem {
  const title = parseLocaleJson(row.title)
  const body = parseLocaleJson(row.body)
  return {
    noticeRef: toOpsNoticeShortCode(row.id, 'ANN'),
    titleEn: title.en,
    titleZh: title.zh,
    bodyEn: body.en,
    bodyZh: body.zh,
    audience: row.audience,
    targetIndustries: Array.isArray(row.target_industries) ? row.target_industries : [],
    targetCountries: Array.isArray(row.target_countries) ? row.target_countries : [],
    status: row.status,
    publishedAtIso: row.published_at ? new Date(row.published_at).toISOString() : null,
    createdAtIso: new Date(row.created_at).toISOString(),
  }
}

export async function loadOpsAnnouncementsSnapshot(): Promise<OpsAnnouncementsSnapshot> {
  try {
    const auth = await requireOpsApiStaff('Ops read platform announcements')
    if (auth instanceof Response) {
      return { announcements: null, canPublish: false }
    }
    const canPublish = canStaffPublishAnnouncements(auth.staff.staffRole, auth.qaTenantIds)
    const isQa = Array.isArray(auth.qaTenantIds)

    const items = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: 'Ops read platform announcements' }, async (tx) => {
      const res = await tx.query<DbAnnouncementRow>(
        isQa
          ? `SELECT id::text AS id, title, body, audience, target_industries, target_countries, status, published_at, created_at
               FROM announcement
              WHERE audience <> 'TENANTS'
              ORDER BY coalesce(published_at, created_at) DESC
              LIMIT 100`
          : `SELECT id::text AS id, title, body, audience, target_industries, target_countries, status, published_at, created_at
               FROM announcement
              ORDER BY coalesce(published_at, created_at) DESC
              LIMIT 100`,
      )
      return res.rows.map(mapAnnouncementRow)
    })

    return { announcements: items, canPublish }
  } catch {
    return { announcements: null, canPublish: false }
  }
}

export type PublishOpsAnnouncementResult =
  | {
      readonly ok: true
      readonly announcement: OpsAnnouncementItem
      readonly actionRef: string
    }
  | {
      readonly ok: false
      readonly status: 400 | 403 | 409
      readonly code: 'invalid_input' | 'forbidden' | 'conflict'
      readonly detail?: string
    }

export async function publishOpsAnnouncementInDb(input: {
  readonly db: Awaited<ReturnType<typeof import('@/server/db').getOpsDb>>
  readonly staffId: string
  readonly staffRole: StaffRole
  readonly qaTenantIds?: readonly string[]
  readonly titleEn?: string
  readonly titleZh?: string
  readonly bodyEn?: string
  readonly bodyZh?: string
  readonly audience?: string
  readonly targetIndustries?: readonly string[]
  readonly targetCountries?: readonly string[]
  readonly reason?: string
  readonly idempotencyKey?: string
}): Promise<PublishOpsAnnouncementResult> {
  if (!canStaffPublishAnnouncements(input.staffRole, input.qaTenantIds)) {
    return { ok: false, status: 403, code: 'forbidden', detail: 'insufficient_role' }
  }

  const titleEn = (input.titleEn ?? '').trim()
  const titleZh = (input.titleZh ?? '').trim()
  const bodyEn = (input.bodyEn ?? '').trim()
  const bodyZh = (input.bodyZh ?? '').trim()

  if ((!titleEn && !titleZh) || titleEn.length > 200 || titleZh.length > 200) {
    return { ok: false, status: 400, code: 'invalid_input', detail: 'invalid_title' }
  }
  if ((!bodyEn && !bodyZh) || bodyEn.length > 5000 || bodyZh.length > 5000) {
    return { ok: false, status: 400, code: 'invalid_input', detail: 'invalid_body' }
  }
  if (RAW_UUID_SINGLE_RE.test(titleEn) || RAW_UUID_SINGLE_RE.test(titleZh) || RAW_UUID_SINGLE_RE.test(bodyEn) || RAW_UUID_SINGLE_RE.test(bodyZh)) {
    return { ok: false, status: 400, code: 'invalid_input', detail: 'raw_uuid_not_allowed' }
  }

  const audienceRaw = (input.audience ?? 'ALL').trim().toUpperCase()
  if (audienceRaw !== 'ALL' && audienceRaw !== 'SEGMENT') {
    return { ok: false, status: 400, code: 'invalid_input', detail: 'invalid_audience' }
  }

  const targetIndustries =
    audienceRaw === 'SEGMENT' ? Array.from(new Set((input.targetIndustries ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean))) : []
  const targetCountries = audienceRaw === 'SEGMENT' ? Array.from(new Set((input.targetCountries ?? []).map((s) => s.trim().toUpperCase()).filter(Boolean))) : []

  if (audienceRaw === 'SEGMENT') {
    if (targetIndustries.length === 0 && targetCountries.length === 0) {
      return { ok: false, status: 400, code: 'invalid_input', detail: 'segment_targets_required' }
    }
    if (
      targetIndustries.length > 50 ||
      !targetIndustries.every((code) => INDUSTRY_CODE_RE.test(code)) ||
      targetCountries.length > 250 ||
      !targetCountries.every((cc) => COUNTRY_CODE_RE.test(cc))
    ) {
      return { ok: false, status: 400, code: 'invalid_input', detail: 'invalid_segment_targets' }
    }
  }

  const rawReason = (input.reason ?? '').trim()
  const reason = rawReason.length >= 4 ? rawReason.slice(0, 2000) : `Publish platform announcement: ${(titleEn || titleZh).slice(0, 120)}`

  const titleJson: Record<string, string> = {}
  if (titleEn) titleJson.en = titleEn
  if (titleZh) titleJson['zh-CN'] = titleZh

  const bodyJson: Record<string, string> = {}
  if (bodyEn) bodyJson.en = bodyEn
  if (bodyZh) bodyJson['zh-CN'] = bodyZh

  const rawIdem = input.idempotencyKey?.trim() ?? ''
  const idempotencyKey = IDEMPOTENCY_KEY_RE.test(rawIdem)
    ? rawIdem
    : `ann-pub-${createHash('sha256').update(`${titleEn}:${titleZh}`).digest('hex').slice(0, 10)}-${randomBytes(6).toString('hex')}`

  return await input.db.asPlatform({ staffId: input.staffId, reason }, async (tx) => {
    const draftRes = await tx.query<{ id: string }>(
      `INSERT INTO announcement (
         title, body, audience, target_industries, target_countries, status, created_by
       ) VALUES (
         $1::jsonb, $2::jsonb, $3, $4::text[], $5::text[], 'DRAFT', $6::uuid
       )
       RETURNING id::text AS id`,
      [JSON.stringify(titleJson), JSON.stringify(bodyJson), audienceRaw, targetIndustries, targetCountries, input.staffId],
    )
    const createdId = draftRes.rows[0]?.id
    if (!createdId) {
      return { ok: false, status: 409, code: 'conflict' }
    }

    const publishedRes = await tx.query<DbAnnouncementRow>(
      `UPDATE announcement
          SET status = 'PUBLISHED',
              published_by = $1::uuid
        WHERE id = $2::uuid
      RETURNING id::text AS id, title, body, audience, target_industries, target_countries, status, published_at, created_at`,
      [input.staffId, createdId],
    )
    const publishedRow = publishedRes.rows[0]
    if (!publishedRow) {
      return { ok: false, status: 409, code: 'conflict' }
    }

    const noticeRef = toOpsNoticeShortCode(publishedRow.id, 'ANN')
    const saRes = await tx.query<{ id: string }>(
      `INSERT INTO staff_action (
         staff_id, tenant_id, action_type, target_type, target_ref, params, reason, risk_level, review_mode, idempotency_key
       ) VALUES (
         $1::uuid, NULL, 'ANNOUNCEMENT_PUBLISH', 'announcement', $2, $3::jsonb, $4, 'NORMAL', 'NONE', $5
       )
       RETURNING id::text AS id`,
      [input.staffId, noticeRef, JSON.stringify({ noticeRef, audience: audienceRaw, targetIndustries, targetCountries }), reason, idempotencyKey],
    )
    const actionId = saRes.rows[0]?.id ?? noticeRef

    return {
      ok: true,
      announcement: mapAnnouncementRow(publishedRow),
      actionRef: toOpsNoticeShortCode(actionId, 'ACT'),
    }
  })
}
