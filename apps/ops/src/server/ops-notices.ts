// 运营台 /notices 与 /api/ops/announcements（及 /api/ops/notices）：真实 PostgreSQL announcement 读写（DRAFT -> PUBLISHED / WITHDRAWN）与 staff_action 审计留痕。
import { createHash } from 'node:crypto'
import { AppError, type StaffRole } from '@platform/core'
import type { getOpsDb } from '@/server/db'
import { notifyMerchantMembers } from '@/server/ops-notify'
import { isValidOpsUuid, type OpsVerifiedStaff, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

export const ANNOUNCEMENT_WRITE_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS']

const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const RAW_UUID_SINGLE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const CJK_RE = /[\u4e00-\u9fff]/
const SHORT_ANN_REF_RE = /^ANN-[0-9A-F]{8}$/i
const INDUSTRY_CODE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const COUNTRY_CODE_RE = /^[A-Z]{2}$/
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{16,128}$/

function shaHex(value: string, length: number): string {
  return createHash('sha256').update(value.trim().toLowerCase()).digest('hex').toUpperCase().slice(0, length)
}

export function toShortAnnouncementRef(id: string): string {
  const trimmed = id.trim()
  if (SHORT_ANN_REF_RE.test(trimmed)) return trimmed.toUpperCase()
  return `ANN-${shaHex(trimmed, 8)}`
}

export function toShortNoticeStaffRef(staffId: string): string {
  return `STF-${shaHex(staffId, 6)}`
}

export function toShortNoticeAuditRef(staffActionId: string): string {
  return `AUD-${shaHex(staffActionId, 8)}`
}

export function redactNoticeRawUuids(value: string): string {
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `REF-${shaHex(matched, 8)}`)
}

export function canPublishOpsAnnouncements(staffRole: StaffRole, qaTenantIds?: readonly string[]): boolean {
  if (qaTenantIds) return false
  return ANNOUNCEMENT_WRITE_ROLES.includes(staffRole)
}

export interface OpsAnnouncementLocaleText {
  readonly 'zh-CN': string
  readonly en: string
}

export interface OpsAnnouncementItem {
  readonly announcementRef: string
  readonly title: OpsAnnouncementLocaleText
  readonly body: OpsAnnouncementLocaleText
  readonly audience: 'ALL' | 'SEGMENT' | 'TENANTS'
  readonly targetIndustries: readonly string[]
  readonly targetCountries: readonly string[]
  readonly targetTenantCount: number
  readonly status: 'PUBLISHED' | 'WITHDRAWN'
  readonly publishedByRef: string | null
  readonly publishedByName: string | null
  readonly publishedAtIso: string
  readonly withdrawnAtIso: string | null
}

export interface OpsAnnouncementsSnapshot {
  readonly canPublish: boolean
  readonly currentStaffRef: string
  readonly currentStaffRole: StaffRole
  readonly publishedIndustries: readonly string[]
  readonly announcements: readonly OpsAnnouncementItem[]
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function normalizeLocaleJson(raw: unknown): OpsAnnouncementLocaleText {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const zh = typeof obj['zh-CN'] === 'string' ? redactNoticeRawUuids(obj['zh-CN']) : ''
  const en = typeof obj.en === 'string' ? redactNoticeRawUuids(obj.en) : ''
  const vi = typeof obj.vi === 'string' ? redactNoticeRawUuids(obj.vi) : ''
  const fallback = en || zh || vi
  return {
    'zh-CN': zh || fallback,
    en: en || fallback,
  }
}

export async function readOpsAnnouncementsSnapshot(
  db: OpsDb,
  input: {
    readonly staff: Pick<OpsVerifiedStaff, 'staffId' | 'staffRole'>
    readonly qaTenantIds?: readonly string[]
  },
): Promise<OpsAnnouncementsSnapshot> {
  const reason = '运营台读取平台站内公告台账'
  const canPublish = canPublishOpsAnnouncements(input.staff.staffRole, input.qaTenantIds)
  const qaRestricted = Boolean(input.qaTenantIds)

  const { announcements, publishedIndustries } = await db.asPlatform({ staffId: input.staff.staffId, reason }, async (tx) => {
    const annRes = await tx.query<{
      id: string
      title: unknown
      body: unknown
      audience: 'ALL' | 'SEGMENT' | 'TENANTS'
      target_industries: string[]
      target_countries: string[]
      target_tenant_count: number
      status: 'PUBLISHED' | 'WITHDRAWN'
      published_by: string | null
      published_by_name: string | null
      published_at: Date | string | null
      withdrawn_at: Date | string | null
      created_at: Date | string
    }>(
      `SELECT a.id::text AS id,
              a.title,
              a.body,
              a.audience,
              a.target_industries,
              a.target_countries,
              cardinality(a.target_tenant_ids) AS target_tenant_count,
              a.status,
              a.published_by::text AS published_by,
              pu.display_name AS published_by_name,
              a.published_at,
              a.withdrawn_at,
              a.created_at
         FROM announcement a
         LEFT JOIN user_account pu ON pu.id = a.published_by
        WHERE a.status IN ('PUBLISHED', 'WITHDRAWN')
          AND ($1::boolean = false OR a.audience IN ('ALL', 'SEGMENT'))
        ORDER BY COALESCE(a.published_at, a.created_at) DESC
        LIMIT 100`,
      [qaRestricted],
    )

    const packsRes = await tx.query<{ pack_code: string }>(
      `SELECT DISTINCT pack_code
         FROM pack_version
        WHERE status = 'PUBLISHED'
        ORDER BY pack_code ASC
        LIMIT 50`,
    )

    return {
      publishedIndustries: packsRes.rows.map((p) => p.pack_code),
      announcements: annRes.rows.map(
        (r): OpsAnnouncementItem => ({
          announcementRef: toShortAnnouncementRef(r.id),
          title: normalizeLocaleJson(r.title),
          body: normalizeLocaleJson(r.body),
          audience: r.audience,
          targetIndustries: r.target_industries ?? [],
          targetCountries: r.target_countries ?? [],
          targetTenantCount: qaRestricted ? 0 : Number(r.target_tenant_count ?? 0),
          status: r.status,
          publishedByRef: r.published_by ? toShortNoticeStaffRef(r.published_by) : null,
          publishedByName: r.published_by_name ? redactNoticeRawUuids(r.published_by_name) : null,
          publishedAtIso: toIso(r.published_at ?? r.created_at),
          withdrawnAtIso: r.withdrawn_at ? toIso(r.withdrawn_at) : null,
        }),
      ),
    }
  })

  return {
    canPublish,
    currentStaffRef: toShortNoticeStaffRef(input.staff.staffId),
    currentStaffRole: input.staff.staffRole,
    publishedIndustries,
    announcements,
  }
}

function parseValidatedText(value: unknown, maxLen: number, forbidCjk: boolean): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (trimmed.length < 1 || trimmed.length > maxLen) {
    throw new AppError('invalid_input', 'Announcement text out of bounds')
  }
  if (RAW_UUID_SINGLE_RE.test(trimmed)) {
    throw new AppError('invalid_input', 'Raw internal UUID forbidden in merchant announcement')
  }
  if (forbidCjk && CJK_RE.test(trimmed)) {
    throw new AppError('invalid_input', 'English announcement copy must not contain CJK characters')
  }
  return trimmed
}

function parseStringList(raw: unknown, pattern: RegExp, maxItems: number, upperCase = false): readonly string[] {
  if (raw === undefined || raw === null) return []
  const items: string[] = Array.isArray(raw)
    ? raw.map((item) => {
        if (typeof item !== 'string') throw new AppError('invalid_input', 'Target array element must be string')
        return item.trim()
      })
    : typeof raw === 'string'
      ? raw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : (() => {
          throw new AppError('invalid_input', 'Invalid target filter list')
        })()

  const deduped: string[] = []
  const seen = new Set<string>()
  for (const rawItem of items) {
    if (!rawItem) continue
    const normalized = upperCase ? rawItem.toUpperCase() : rawItem.toLowerCase()
    if (!pattern.test(normalized)) {
      throw new AppError('invalid_input', 'Invalid target filter code')
    }
    if (!seen.has(normalized)) {
      seen.add(normalized)
      deduped.push(normalized)
    }
  }
  if (deduped.length > maxItems) {
    throw new AppError('invalid_input', 'Too many target filter codes')
  }
  return deduped
}

export interface MutateOpsAnnouncementResult {
  readonly ok: true
  readonly statusCode: 200 | 201
  readonly auditRef: string
  readonly announcement: OpsAnnouncementItem
}

export async function mutateOpsAnnouncementInDb(
  db: OpsDb,
  input: {
    readonly staff: Pick<OpsVerifiedStaff, 'staffId' | 'staffRole' | 'displayName'>
    readonly qaTenantIds?: readonly string[]
    readonly body: Readonly<Record<string, unknown>>
  },
): Promise<MutateOpsAnnouncementResult> {
  if (!canPublishOpsAnnouncements(input.staff.staffRole, input.qaTenantIds)) {
    throw new AppError('forbidden', 'Staff role cannot publish or withdraw announcements')
  }

  const operation = input.body.operation ?? 'publish'
  if (operation !== 'publish' && operation !== 'withdraw') {
    throw new AppError('invalid_input', 'Unsupported announcement operation')
  }

  const reason = typeof input.body.reason === 'string' ? input.body.reason.trim() : ''
  if (reason.length < 4 || reason.length > 2000 || RAW_UUID_SINGLE_RE.test(reason)) {
    throw new AppError('invalid_input', 'Invalid staff audit reason')
  }

  const idempotencyKey = typeof input.body.idempotencyKey === 'string' ? input.body.idempotencyKey.trim() : ''
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    throw new AppError('invalid_input', 'Invalid idempotency key')
  }

  const actor = input.staff.staffId.toLowerCase()

  if (operation === 'withdraw') {
    const rawRefCandidate = input.body.announcementRef ?? input.body.announcementId
    const rawRef = typeof rawRefCandidate === 'string' ? rawRefCandidate.trim() : ''
    const isUuidRef = isValidOpsUuid(rawRef)
    const isShortRef = SHORT_ANN_REF_RE.test(rawRef)
    if (!isUuidRef && !isShortRef) {
      throw new AppError('invalid_input', 'Invalid announcement reference')
    }

    return db.asPlatform({ staffId: actor, reason }, async (tx) => {
      let targetId: string | null = isUuidRef ? rawRef.toLowerCase() : null
      if (!targetId) {
        const normalizedShort = rawRef.toUpperCase()
        const candidates = await tx.query<{ id: string }>(
          `SELECT id::text AS id
             FROM announcement
            WHERE status IN ('PUBLISHED', 'WITHDRAWN')
            ORDER BY created_at DESC
            LIMIT 500`,
        )
        targetId = candidates.rows.find((row) => toShortAnnouncementRef(row.id) === normalizedShort)?.id ?? null
      }
      if (!targetId) {
        throw new AppError('not_found', 'Announcement not found')
      }

      const lockedRes = await tx.query<{
        id: string
        title: unknown
        body: unknown
        audience: 'ALL' | 'SEGMENT' | 'TENANTS'
        target_industries: string[]
        target_countries: string[]
        target_tenant_count: number
        status: 'DRAFT' | 'PUBLISHED' | 'WITHDRAWN'
        published_by: string | null
        published_at: Date | string | null
        withdrawn_at: Date | string | null
        created_at: Date | string
      }>(
        `SELECT id::text AS id,
                title,
                body,
                audience,
                target_industries,
                target_countries,
                cardinality(target_tenant_ids) AS target_tenant_count,
                status,
                published_by::text AS published_by,
                published_at,
                withdrawn_at,
                created_at
           FROM announcement
          WHERE id = $1::uuid
            FOR UPDATE`,
        [targetId],
      )
      const target = lockedRes.rows[0]
      if (!target) {
        throw new AppError('not_found', 'Announcement not found')
      }

      const existingAction = await tx.query<{ id: string; target_ref: string }>(
        `SELECT id::text AS id, target_ref
           FROM staff_action
          WHERE idempotency_key = $1
            AND staff_id = $2::uuid
            AND action_type = 'ANNOUNCEMENT_PUBLISH'`,
        [idempotencyKey, actor],
      )
      if (existingAction.rows[0] && existingAction.rows[0].target_ref === target.id && target.status === 'WITHDRAWN') {
        return {
          ok: true,
          statusCode: 200,
          auditRef: toShortNoticeAuditRef(existingAction.rows[0].id),
          announcement: {
            announcementRef: toShortAnnouncementRef(target.id),
            title: normalizeLocaleJson(target.title),
            body: normalizeLocaleJson(target.body),
            audience: target.audience,
            targetIndustries: target.target_industries ?? [],
            targetCountries: target.target_countries ?? [],
            targetTenantCount: Number(target.target_tenant_count ?? 0),
            status: 'WITHDRAWN',
            publishedByRef: target.published_by ? toShortNoticeStaffRef(target.published_by) : null,
            publishedByName: null,
            publishedAtIso: toIso(target.published_at ?? target.created_at),
            withdrawnAtIso: target.withdrawn_at ? toIso(target.withdrawn_at) : null,
          },
        }
      }

      if (target.status !== 'PUBLISHED') {
        throw new AppError('conflict', 'announcement_not_published')
      }

      const updatedRes = await tx.query<{
        published_at: Date | string
        withdrawn_at: Date | string
      }>(
        `UPDATE announcement
            SET status = 'WITHDRAWN'
          WHERE id = $1::uuid
            AND status = 'PUBLISHED'
        RETURNING published_at, withdrawn_at`,
        [target.id],
      )
      const updated = updatedRes.rows[0]
      if (!updated) {
        throw new AppError('conflict', 'announcement_withdraw_failed')
      }

      // a withdrawn notice leaves every member's inbox, unread count included
      await tx.query(`DELETE FROM notification WHERE event_type = 'announcement.published' AND dedupe_key = $1`, [`announcement:${target.id}`])

      const saRes = await tx.query<{ id: string }>(
        `INSERT INTO staff_action (
           staff_id, tenant_id, action_type, target_type, target_ref, params, reason, risk_level, review_mode, idempotency_key
         ) VALUES (
           $1::uuid, NULL, 'ANNOUNCEMENT_PUBLISH', 'announcement', $2, jsonb_build_object('operation', 'withdraw'), $3, 'NORMAL', 'NONE', $4
         )
         RETURNING id::text AS id`,
        [actor, target.id, reason, idempotencyKey],
      )
      const saId = saRes.rows[0]?.id
      if (!saId) {
        throw new AppError('conflict', 'staff_action_insert_failed')
      }

      return {
        ok: true,
        statusCode: 200,
        auditRef: toShortNoticeAuditRef(saId),
        announcement: {
          announcementRef: toShortAnnouncementRef(target.id),
          title: normalizeLocaleJson(target.title),
          body: normalizeLocaleJson(target.body),
          audience: target.audience,
          targetIndustries: target.target_industries ?? [],
          targetCountries: target.target_countries ?? [],
          targetTenantCount: Number(target.target_tenant_count ?? 0),
          status: 'WITHDRAWN',
          publishedByRef: target.published_by ? toShortNoticeStaffRef(target.published_by) : null,
          publishedByName: redactNoticeRawUuids(input.staff.displayName),
          publishedAtIso: toIso(updated.published_at),
          withdrawnAtIso: toIso(updated.withdrawn_at),
        },
      }
    })
  }

  // operation === 'publish'
  const titleObj =
    input.body.title && typeof input.body.title === 'object' && !Array.isArray(input.body.title) ? (input.body.title as Record<string, unknown>) : null
  const bodyObj =
    input.body.body && typeof input.body.body === 'object' && !Array.isArray(input.body.body) ? (input.body.body as Record<string, unknown>) : null

  const titleZh = parseValidatedText(input.body.titleZh ?? titleObj?.['zh-CN'], 200, false)
  const titleEn = parseValidatedText(input.body.titleEn ?? titleObj?.en, 200, true)
  const bodyZh = parseValidatedText(input.body.bodyZh ?? bodyObj?.['zh-CN'], 5000, false)
  const bodyEn = parseValidatedText(input.body.bodyEn ?? bodyObj?.en, 5000, true)

  const audience = input.body.audience
  if (audience !== 'ALL' && audience !== 'SEGMENT') {
    throw new AppError('invalid_input', 'Unsupported announcement audience')
  }

  const targetIndustries = audience === 'SEGMENT' ? parseStringList(input.body.targetIndustries, INDUSTRY_CODE_RE, 50, false) : []
  const targetCountries = audience === 'SEGMENT' ? parseStringList(input.body.targetCountries, COUNTRY_CODE_RE, 250, true) : []

  if (audience === 'SEGMENT' && targetIndustries.length === 0 && targetCountries.length === 0) {
    throw new AppError('invalid_input', 'SEGMENT audience requires at least one industry or country')
  }
  if (
    audience === 'ALL' &&
    ((Array.isArray(input.body.targetIndustries) && input.body.targetIndustries.length > 0) ||
      (Array.isArray(input.body.targetCountries) && input.body.targetCountries.length > 0))
  ) {
    throw new AppError('invalid_input', 'ALL audience cannot specify target industries or countries')
  }

  const titleJson: OpsAnnouncementLocaleText = { 'zh-CN': titleZh, en: titleEn }
  const bodyJson: OpsAnnouncementLocaleText = { 'zh-CN': bodyZh, en: bodyEn }

  return publishAnnouncement(db, {
    staff: input.staff,
    title: titleJson,
    body: bodyJson,
    audience,
    targetIndustries,
    targetCountries,
    targetTenantIds: [],
    reason,
    idempotencyKey,
  })
}

/** Stores and publishes one announcement and delivers it to the members of every targeted merchant, in one transaction. */
async function publishAnnouncement(
  db: OpsDb,
  input: {
    readonly staff: Pick<OpsVerifiedStaff, 'staffId' | 'displayName'>
    readonly title: OpsAnnouncementLocaleText
    readonly body: OpsAnnouncementLocaleText
    readonly audience: 'ALL' | 'SEGMENT' | 'TENANTS'
    readonly targetIndustries: readonly string[]
    readonly targetCountries: readonly string[]
    readonly targetTenantIds: readonly string[]
    readonly reason: string
    readonly idempotencyKey: string
  },
): Promise<MutateOpsAnnouncementResult & { readonly delivered: number }> {
  const { title: titleJson, body: bodyJson, audience, targetIndustries, targetCountries, targetTenantIds, reason, idempotencyKey } = input
  const actor = input.staff.staffId.toLowerCase()

  return db.asPlatform({ staffId: actor, reason }, async (tx) => {
    const existingAction = await tx.query<{ id: string; target_ref: string }>(
      `SELECT id::text AS id, target_ref
         FROM staff_action
        WHERE idempotency_key = $1
          AND staff_id = $2::uuid
          AND action_type = 'ANNOUNCEMENT_PUBLISH'`,
      [idempotencyKey, actor],
    )
    if (existingAction.rows[0]?.target_ref && isValidOpsUuid(existingAction.rows[0].target_ref)) {
      const prevRes = await tx.query<{
        id: string
        status: 'PUBLISHED' | 'WITHDRAWN'
        published_at: Date | string
        withdrawn_at: Date | string | null
      }>(
        `SELECT id::text AS id, status, published_at, withdrawn_at
           FROM announcement
          WHERE id = $1::uuid
            AND status IN ('PUBLISHED', 'WITHDRAWN')`,
        [existingAction.rows[0].target_ref],
      )
      const prev = prevRes.rows[0]
      if (prev) {
        return {
          ok: true,
          delivered: 0,
          statusCode: 200,
          auditRef: toShortNoticeAuditRef(existingAction.rows[0].id),
          announcement: {
            announcementRef: toShortAnnouncementRef(prev.id),
            title: titleJson,
            body: bodyJson,
            audience,
            targetIndustries,
            targetCountries,
            targetTenantCount: 0,
            status: prev.status,
            publishedByRef: toShortNoticeStaffRef(actor),
            publishedByName: redactNoticeRawUuids(input.staff.displayName),
            publishedAtIso: toIso(prev.published_at),
            withdrawnAtIso: prev.withdrawn_at ? toIso(prev.withdrawn_at) : null,
          },
        }
      }
    }

    const draftRes = await tx.query<{ id: string }>(
      `INSERT INTO announcement (
         title, body, audience, target_industries, target_countries, target_tenant_ids, status, created_by
       ) VALUES (
         $1::jsonb, $2::jsonb, $3, $4::text[], $5::text[], $7::uuid[], 'DRAFT', $6::uuid
       )
       RETURNING id::text AS id`,
      [JSON.stringify(titleJson), JSON.stringify(bodyJson), audience, [...targetIndustries], [...targetCountries], actor, [...targetTenantIds]],
    )
    const announcementId = draftRes.rows[0]?.id
    if (!announcementId) {
      throw new AppError('conflict', 'announcement_draft_insert_failed')
    }

    const publishedRes = await tx.query<{
      id: string
      status: 'PUBLISHED'
      published_at: Date | string
    }>(
      `UPDATE announcement
          SET status = 'PUBLISHED'
        WHERE id = $1::uuid
      RETURNING id::text AS id, status, published_at`,
      [announcementId],
    )
    const published = publishedRes.rows[0]
    if (!published) {
      throw new AppError('conflict', 'announcement_publish_failed')
    }

    const saRes = await tx.query<{ id: string }>(
      `INSERT INTO staff_action (
         staff_id, tenant_id, action_type, target_type, target_ref, params, reason, risk_level, review_mode, idempotency_key
       ) VALUES (
         $1::uuid,
         NULL,
         'ANNOUNCEMENT_PUBLISH',
         'announcement',
         $2,
         $3::jsonb,
         $4,
         'NORMAL',
         'NONE',
         $5
       )
       RETURNING id::text AS id`,
      [
        actor,
        announcementId,
        JSON.stringify({
          operation: 'publish',
          audience,
          targetIndustries,
          targetCountries,
        }),
        reason,
        idempotencyKey,
      ],
    )
    const saId = saRes.rows[0]?.id
    if (!saId) {
      throw new AppError('conflict', 'staff_action_insert_failed')
    }

    let tenantIds: readonly string[] | null = audience === 'TENANTS' ? targetTenantIds : null
    if (audience === 'SEGMENT') {
      const segment = await tx.query<{ id: string }>(
        `SELECT id::text AS id FROM tenant
          WHERE (cardinality($1::text[]) = 0 OR industry_pack = ANY($1::text[]))
            AND (cardinality($2::text[]) = 0 OR country = ANY($2::text[]))`,
        [[...targetIndustries], [...targetCountries]],
      )
      tenantIds = segment.rows.map((r) => r.id)
    }
    const delivered = await notifyMerchantMembers(tx, {
      tenantIds,
      roles: null,
      eventType: 'announcement.published',
      payload: { title: titleJson, body: bodyJson },
      dedupeKey: `announcement:${announcementId}`,
    })

    return {
      ok: true,
      delivered,
      statusCode: 201,
      auditRef: toShortNoticeAuditRef(saId),
      announcement: {
        announcementRef: toShortAnnouncementRef(announcementId),
        title: titleJson,
        body: bodyJson,
        audience,
        targetIndustries,
        targetCountries,
        targetTenantCount: targetTenantIds.length,
        status: 'PUBLISHED',
        publishedByRef: toShortNoticeStaffRef(actor),
        publishedByName: redactNoticeRawUuids(input.staff.displayName),
        publishedAtIso: toIso(published.published_at),
        withdrawnAtIso: null,
      },
    }
  })
}

/**
 * One merchant or all of them, in whichever languages were written; returns how many members were told.
 * The role is read from the database. Sending the same key again tells nobody twice.
 */
export async function publishOpsAnnouncement(db: OpsDb, staffId: string, body: Readonly<Record<string, unknown>>): Promise<{ recipients: number }> {
  const text = (zh: unknown, en: unknown, max: number): Partial<OpsAnnouncementLocaleText> => ({
    ...(typeof zh === 'string' && zh.trim() ? { 'zh-CN': parseValidatedText(zh, max, false) } : {}),
    ...(typeof en === 'string' && en.trim() ? { en: parseValidatedText(en, max, true) } : {}),
  })
  const title = text(body.titleZh, body.titleEn, 200)
  const content = text(body.bodyZh, body.bodyEn, 5000)
  // at least one language, and title and body in the same ones
  const languages = Object.keys(title)
  if (languages.length === 0 || languages.join() !== Object.keys(content).join()) throw new AppError('invalid_input', 'Title and body required')
  const tenantId = typeof body.tenantId === 'string' && body.tenantId ? body.tenantId.toLowerCase() : null
  if (tenantId && !isValidOpsUuid(tenantId)) throw new AppError('invalid_input', 'Invalid merchant')
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : ''
  if (reason.length < 4 || reason.length > 2000 || !IDEMPOTENCY_KEY_RE.test(idempotencyKey)) throw new AppError('invalid_input', 'Reason required')
  const staff = await verifyOpsPlatformStaffInDb(db, { staffId, reason, allowedRoles: ANNOUNCEMENT_WRITE_ROLES })

  const published = await publishAnnouncement(db, {
    staff,
    title: title as OpsAnnouncementLocaleText,
    body: content as OpsAnnouncementLocaleText,
    audience: tenantId ? 'TENANTS' : 'ALL',
    targetIndustries: [],
    targetCountries: [],
    targetTenantIds: tenantId ? [tenantId] : [],
    reason,
    idempotencyKey,
  })
  return { recipients: published.delivered }
}

/** The published notices with how many members received and read each one. */
export async function readOpsAnnouncements(db: OpsDb, input: { readonly staffId: string; readonly email: string }) {
  const reason = '运营台读取平台公告'
  const staff = await verifyOpsPlatformStaffInDb(db, { ...input, reason })
  const snapshot = await readOpsAnnouncementsSnapshot(db, { staff })
  const counts = await db.asPlatform({ staffId: staff.staffId, reason }, (tx) =>
    tx.query<{ id: string; recipients: number; read: number }>(
      `SELECT a.id::text AS id, count(n.id)::int AS recipients, count(n.read_at)::int AS read
         FROM announcement a
         LEFT JOIN notification n ON n.event_type = 'announcement.published' AND n.dedupe_key = 'announcement:' || a.id
        WHERE a.status = 'PUBLISHED'
        GROUP BY a.id`,
    ),
  )
  const byRef = new Map(counts.rows.map((r) => [toShortAnnouncementRef(r.id), r]))
  return {
    canPublish: snapshot.canPublish,
    items: snapshot.announcements
      .filter((a) => a.status === 'PUBLISHED')
      .map((a) => ({ ...a, recipients: byRef.get(a.announcementRef)?.recipients ?? 0, read: byRef.get(a.announcementRef)?.read ?? 0 })),
  }
}
