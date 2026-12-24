// 平台运营台 /enforcement 真实 PostgreSQL 快照对齐与分拣、四级合规处置、高危双人复核/撤销及双关联结案写入接口。
import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import {
  containsRawUuid,
  type EnforcementActionKind,
  type EnforcementPolicyCode,
  filterActiveActions,
  filterQueueItems,
  isValidEnforcementKind,
  isValidPolicyCode,
  MAX_MERCHANT_NOTICE_LENGTH,
  MAX_OPERATION_REASON_LENGTH,
  MIN_MERCHANT_NOTICE_LENGTH,
  MIN_OPERATION_REASON_LENGTH,
  parseEnforcementSnapshotPayload,
  toDomSafeKey,
  toShortEntityRef,
} from '@/app/enforcement/enforcement-model'
import type { getOpsDb } from '@/server/db'
import { ENFORCEMENT_REVIEW_ROLES, ENFORCEMENT_WRITE_ROLES } from '@/server/ops-enforcement'
import type { OpsVerifiedStaff } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>
type OpsTx = Parameters<Parameters<OpsDb['asPlatform']>[1]>[0]

const IDEM_CLEAN_RE = /[^A-Za-z0-9_.:-]/g

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

function buildValidIdempotencyKey(prefix: string, rawCandidate?: unknown, fallbackParts?: readonly string[]): string {
  if (typeof rawCandidate === 'string') {
    const cleaned = rawCandidate.trim().replace(IDEM_CLEAN_RE, '_')
    if (cleaned.length >= 16 && cleaned.length <= 128) {
      return cleaned
    }
    if (cleaned.length > 0) {
      return `${prefix}:${cleaned}`.replace(IDEM_CLEAN_RE, '_').padEnd(16, '0').slice(0, 128)
    }
  }
  const joined = (fallbackParts ?? [])
    .map((p) => p.trim().replace(IDEM_CLEAN_RE, '_'))
    .filter((p) => p.length > 0)
    .join(':')
  if (joined.length > 0) {
    return `${prefix}:${joined}`.padEnd(16, '0').slice(0, 128)
  }
  return `${prefix}:${randomUUID()}`.slice(0, 128)
}

function requireValidText(raw: unknown, min: number, max: number, label: string, forbidUuid = true): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (trimmed.length < min || trimmed.length > max) {
    throw new AppError('invalid_input', `Invalid ${label}`)
  }
  if (forbidUuid && containsRawUuid(trimmed)) {
    throw new AppError('invalid_input', `${label} must not contain raw UUID`)
  }
  return trimmed
}

function matchesEntityRef(
  rawUuid: string,
  candidate: string,
  prefixes: readonly ('TNT' | 'QUE' | 'RPT' | 'ENF' | 'REV')[],
  domPrefixes: readonly string[],
): boolean {
  const idLower = rawUuid.trim().toLowerCase()
  const candTrim = candidate.trim()
  if (!candTrim) return false
  if (idLower === candTrim.toLowerCase()) return true
  const candUpper = candTrim.toUpperCase()
  for (const prefix of prefixes) {
    if (toShortEntityRef(idLower, prefix).toUpperCase() === candUpper) return true
  }
  const candLower = candTrim.toLowerCase()
  for (const dp of domPrefixes) {
    if (toDomSafeKey(idLower, dp).toLowerCase() === candLower) return true
  }
  return false
}

async function resolveTenantByRef(tx: OpsTx, ref: string): Promise<{ id: string; status: string; site_status: string }> {
  const rows = (
    await tx.query<{ id: string; status: string; site_status: string }>(
      `SELECT id::text AS id, status, site_status
         FROM tenant`,
    )
  ).rows
  const matched = rows.find((r) => matchesEntityRef(r.id, ref, ['TNT'], ['tnt']))
  if (!matched) {
    throw new AppError('not_found', 'Target tenant not found')
  }
  return { id: matched.id.toLowerCase(), status: matched.status, site_status: matched.site_status }
}

async function resolveReportByRef(tx: OpsTx, ref: string): Promise<{ id: string; tenant_id: string | null; status: string; category: string }> {
  const rows = (
    await tx.query<{ id: string; tenant_id: string | null; status: string; category: string }>(
      `SELECT id::text AS id, tenant_id::text AS tenant_id, status, category
         FROM abuse_report`,
    )
  ).rows
  const matched = rows.find((r) => matchesEntityRef(r.id, ref, ['QUE', 'RPT'], ['que']))
  if (!matched) {
    throw new AppError('not_found', 'Abuse report queue item not found')
  }
  const locked = (
    await tx.query<{ id: string; tenant_id: string | null; status: string; category: string }>(
      `SELECT id::text AS id, tenant_id::text AS tenant_id, status, category
         FROM abuse_report
        WHERE id = $1::uuid
        FOR UPDATE`,
      [matched.id],
    )
  ).rows[0]
  if (!locked) {
    throw new AppError('not_found', 'Abuse report queue item not found')
  }
  return {
    id: locked.id.toLowerCase(),
    tenant_id: locked.tenant_id ? locked.tenant_id.toLowerCase() : null,
    status: locked.status,
    category: locked.category,
  }
}

async function resolveEnforcementActionByRef(tx: OpsTx, ref: string): Promise<{ id: string; tenant_id: string; status: string; kind: string }> {
  const rows = (
    await tx.query<{ id: string; tenant_id: string; status: string; kind: string }>(
      `SELECT id::text AS id, tenant_id::text AS tenant_id, status, kind
         FROM enforcement_action`,
    )
  ).rows
  const matched = rows.find((r) => matchesEntityRef(r.id, ref, ['ENF'], ['enf']))
  if (!matched) {
    throw new AppError('not_found', 'Enforcement action not found')
  }
  return {
    id: matched.id.toLowerCase(),
    tenant_id: matched.tenant_id.toLowerCase(),
    status: matched.status,
    kind: matched.kind,
  }
}

async function resolvePendingEnforcementStaffActionId(db: OpsDb, staffId: string, reason: string, reviewRefRaw: string): Promise<string> {
  return db.asPlatform({ staffId, reason }, async (tx) => {
    const candidates = (
      await tx.query<{ id: string }>(
        `SELECT id::text AS id
           FROM staff_action
          WHERE action_type IN ('SITE_FREEZE', 'SERVICE_TERMINATION', 'PAGE_TAKEDOWN')`,
      )
    ).rows
    const matched = candidates.find((c) => matchesEntityRef(c.id, reviewRefRaw, ['REV'], ['rev']))
    if (!matched) {
      throw new AppError('not_found', 'Pending enforcement review item not found')
    }
    return matched.id.toLowerCase()
  })
}

async function writeEnforcementAudit(
  tx: OpsTx,
  input: {
    readonly tenantId: string
    readonly staffId: string
    readonly action: string
    readonly targetType: string
    readonly targetId: string
    readonly reason: string
    readonly metadata?: Readonly<Record<string, unknown>>
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata)
     VALUES ($1::uuid, 'STAFF', $2::uuid, $3, $4, $5::uuid, $6, $7::jsonb)`,
    [input.tenantId, input.staffId, input.action, input.targetType, input.targetId, input.reason, JSON.stringify(input.metadata ?? {})],
  )
}

export async function readOpsEnforcementSnapshotPayload(
  db: OpsDb,
  input: {
    readonly staff: OpsVerifiedStaff
    readonly qaTenantIds?: readonly string[]
    readonly category?: string | null
    readonly keyword?: string | null
  },
) {
  const canWrite = ENFORCEMENT_WRITE_ROLES.includes(input.staff.staffRole) && !input.qaTenantIds
  const scopedTenantIds = input.qaTenantIds ? input.qaTenantIds.map((id) => id.toLowerCase()) : null

  const rawPayload = await db.asPlatform({ staffId: input.staff.staffId, reason: '运营台读取合规处置工作台快照' }, async (tx) => {
    const tenantsRes = await tx.query<{
      tenant_id: string
      tenant_name: string
      slug: string
      status: string
      site_status: string
    }>(
      `SELECT id::text AS tenant_id,
              COALESCE(NULLIF(btrim(display_name_zh), ''), legal_name) AS tenant_name,
              slug,
              status,
              site_status
         FROM tenant
        WHERE ($1::uuid[] IS NULL OR id = ANY($1::uuid[]))
        ORDER BY updated_at DESC
        LIMIT 200`,
      [scopedTenantIds],
    )

    const reportsRes = await tx.query<{
      report_id: string
      tenant_id: string | null
      source: string
      category: string
      target_url: string
      description: string
      reporter_name: string | null
      reporter_email: string | null
      status: string
      received_at: Date | string
      linked_enforcement_id: string | null
      has_closure_audit: boolean
    }>(
      `SELECT r.id::text AS report_id,
              r.tenant_id::text AS tenant_id,
              r.source,
              r.category,
              r.target_url,
              r.description,
              r.reporter_name,
              r.reporter_email,
              r.status,
              r.received_at,
              ea.id::text AS linked_enforcement_id,
              EXISTS (
                SELECT 1
                  FROM audit_log al
                 WHERE al.action = 'enforcement.report_closed'
                   AND al.target_type = 'abuse_report'
                   AND al.target_id = r.id
              ) AS has_closure_audit
         FROM abuse_report r
         LEFT JOIN LATERAL (
           SELECT e.id
             FROM enforcement_action e
            WHERE e.abuse_report_id = r.id
            ORDER BY e.decided_at DESC
            LIMIT 1
         ) ea ON true
        WHERE ($1::uuid[] IS NULL OR r.tenant_id = ANY($1::uuid[]))
        ORDER BY r.received_at DESC
        LIMIT 100`,
      [scopedTenantIds],
    )

    const actionsRes = await tx.query<{
      action_id: string
      tenant_id: string
      tenant_name: string
      abuse_report_id: string | null
      kind: string
      policy_code: string
      page_route: string | null
      merchant_notice: string
      staff_reason: string | null
      status: string
      decided_by: string
      reviewed_by: string | null
      decided_at: Date | string
    }>(
      `SELECT e.id::text AS action_id,
              e.tenant_id::text AS tenant_id,
              COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name,
              e.abuse_report_id::text AS abuse_report_id,
              e.kind,
              e.policy_code,
              p.route AS page_route,
              e.merchant_notice,
              sa.reason AS staff_reason,
              e.status,
              e.decided_by::text AS decided_by,
              sa.reviewed_by::text AS reviewed_by,
              e.decided_at
         FROM enforcement_action e
         JOIN tenant t ON t.id = e.tenant_id
         LEFT JOIN staff_action sa ON sa.id = e.staff_action_id
         LEFT JOIN page p ON p.tenant_id = e.tenant_id AND p.id = e.page_id
        WHERE e.status = 'ACTIVE'
          AND ($1::uuid[] IS NULL OR e.tenant_id = ANY($1::uuid[]))
        ORDER BY e.decided_at DESC
        LIMIT 100`,
      [scopedTenantIds],
    )

    const pendingRes = await tx.query<{
      review_id: string
      tenant_id: string
      action_type: string
      review_mode: string
      reason: string
      staff_id: string
      requested_at: Date | string
      effective_at: Date | string | null
      params: Record<string, unknown>
    }>(
      `SELECT s.id::text AS review_id,
              s.tenant_id::text AS tenant_id,
              s.action_type,
              s.review_mode,
              s.reason,
              s.staff_id::text AS staff_id,
              s.requested_at,
              s.effective_at,
              s.params
         FROM staff_action s
        WHERE s.action_type IN ('SITE_FREEZE', 'SERVICE_TERMINATION')
          AND s.status = 'PENDING_REVIEW'
          AND s.tenant_id IS NOT NULL
          AND s.params ? 'merchantNotice'
          AND ($1::uuid[] IS NULL OR s.tenant_id = ANY($1::uuid[]))
        ORDER BY s.requested_at ASC
        LIMIT 100`,
      [scopedTenantIds],
    )

    return {
      canWrite,
      tenants: tenantsRes.rows.map((t) => ({
        tenantId: t.tenant_id.toLowerCase(),
        tenantName: t.tenant_name,
        primaryDomain: `${t.slug}.residential-agent.com`,
        siteStatus: t.status === 'CLOSED' ? 'TERMINATED' : t.site_status === 'FROZEN' ? 'FROZEN' : 'ONLINE',
      })),
      queueItems: reportsRes.rows.map((r) => {
        const mappedStatus =
          r.status === 'DISMISSED' || r.has_closure_audit
            ? 'CLOSED'
            : r.status === 'ACTIONED' || r.linked_enforcement_id !== null
              ? 'ACTIONED'
              : r.status === 'IN_REVIEW' || r.tenant_id !== null
                ? 'TRIAGED'
                : 'NEW'
        return {
          queueItemId: r.report_id.toLowerCase(),
          reportId: r.report_id.toLowerCase(),
          tenantId: r.tenant_id ? r.tenant_id.toLowerCase() : null,
          source: r.source,
          sourceChannel: r.source,
          category: r.category,
          policyCategory: r.category,
          targetUrl: r.target_url,
          description: r.description,
          summary: r.description,
          reporterName: r.reporter_name,
          reporterEmail: r.reporter_email,
          status: mappedStatus,
          triageStatus: r.status,
          linkedEnforcementId: r.linked_enforcement_id ? r.linked_enforcement_id.toLowerCase() : null,
          receivedAt: toIso(r.received_at),
        }
      }),
      activeActions: actionsRes.rows.map((a) => ({
        actionId: a.action_id.toLowerCase(),
        tenantId: a.tenant_id.toLowerCase(),
        tenantName: a.tenant_name,
        linkedQueueItemId: a.abuse_report_id ? a.abuse_report_id.toLowerCase() : null,
        kind: a.kind,
        actionKind: a.kind,
        policyCode: a.policy_code,
        policyCategory: a.policy_code,
        targetPagePath: a.page_route,
        merchantNotice: a.merchant_notice,
        reasonSummary: a.merchant_notice,
        internalReason: a.staff_reason ?? '',
        status: a.status,
        initiatorStaffId: a.decided_by.toLowerCase(),
        initiatedByStaffId: a.decided_by.toLowerCase(),
        reviewerStaffId: a.reviewed_by ? a.reviewed_by.toLowerCase() : null,
        effectiveAt: toIso(a.decided_at),
      })),
      pendingReviews: pendingRes.rows.map((p) => {
        const policyCode = typeof p.params.policyCode === 'string' && isValidPolicyCode(p.params.policyCode) ? p.params.policyCode : 'OTHER'
        const merchantNotice = typeof p.params.merchantNotice === 'string' ? p.params.merchantNotice : ''
        const scheduledMs = p.effective_at ? new Date(p.effective_at).getTime() : null
        return {
          reviewId: p.review_id.toLowerCase(),
          tenantId: p.tenant_id.toLowerCase(),
          kind: p.action_type === 'SERVICE_TERMINATION' ? 'SERVICE_TERMINATION' : 'SITE_FREEZE',
          policyCode,
          merchantNotice,
          internalReason: p.reason,
          reviewMode: p.review_mode === 'DELAYED' ? 'DELAYED' : 'SECOND_PERSON',
          scheduledEffectiveAtMs: scheduledMs && Number.isFinite(scheduledMs) ? scheduledMs : null,
          initiatorStaffId: p.staff_id.toLowerCase(),
          requestedAt: toIso(p.requested_at),
        }
      }),
    }
  })

  const cat = input.category?.trim() ?? 'ALL'
  const kw = input.keyword?.trim() ?? ''
  if ((cat && cat !== 'ALL') || kw) {
    const parsed = parseEnforcementSnapshotPayload(rawPayload, { currentRole: input.staff.staffRole })
    if (parsed.ok) {
      const filters = { category: cat || 'ALL', keyword: kw }
      const allowedQueueRefs = new Set(filterQueueItems(parsed.snapshot.queueItems, filters).map((q) => q.shortRef))
      const allowedActionRefs = new Set(filterActiveActions(parsed.snapshot.activeActions, filters).map((a) => a.shortRef))
      const kwLower = kw.toLowerCase()
      const allowedPendingIds = new Set(
        parsed.snapshot.pendingReviews
          .filter((item) => {
            if (cat && cat !== 'ALL' && item.policyCode !== cat) return false
            if (!kwLower) return true
            return (
              item.reviewId.toLowerCase().includes(kwLower) ||
              item.proposedEnforcementShortRef.toLowerCase().includes(kwLower) ||
              item.tenantShortRef.toLowerCase().includes(kwLower) ||
              item.tenantName.toLowerCase().includes(kwLower) ||
              item.merchantNotice.toLowerCase().includes(kwLower)
            )
          })
          .map((item) => item.reviewId.toUpperCase()),
      )
      return {
        ...rawPayload,
        queueItems: rawPayload.queueItems.filter((q) => allowedQueueRefs.has(toShortEntityRef(q.queueItemId, 'QUE'))),
        activeActions: rawPayload.activeActions.filter((a) => allowedActionRefs.has(toShortEntityRef(a.actionId, 'ENF'))),
        pendingReviews: rawPayload.pendingReviews.filter((p) => allowedPendingIds.has(toShortEntityRef(p.reviewId, 'REV').toUpperCase())),
      }
    }
  }

  return rawPayload
}

export async function executeOpsEnforcementTriageInDb(
  db: OpsDb,
  input: {
    readonly staff: OpsVerifiedStaff
    readonly body: Readonly<Record<string, unknown>>
  },
) {
  if (!ENFORCEMENT_WRITE_ROLES.includes(input.staff.staffRole)) {
    throw new AppError('forbidden', 'Current staff role cannot triage abuse reports')
  }

  const queueRefRaw =
    typeof input.body.queueShortRef === 'string' ? input.body.queueShortRef : typeof input.body.reportId === 'string' ? input.body.reportId : ''
  const tenantRefRaw =
    typeof input.body.tenantShortRef === 'string' ? input.body.tenantShortRef : typeof input.body.tenantId === 'string' ? input.body.tenantId : ''
  if (!queueRefRaw.trim() || !tenantRefRaw.trim()) {
    throw new AppError('invalid_input', 'queueShortRef and tenantShortRef are required')
  }
  const reason =
    typeof input.body.reason === 'string' && input.body.reason.trim().length >= MIN_OPERATION_REASON_LENGTH
      ? requireValidText(input.body.reason, MIN_OPERATION_REASON_LENGTH, MAX_OPERATION_REASON_LENGTH, 'reason')
      : '运营台分拣绑定入站内容与滥用举报至目标租户'

  return db.asPlatform({ staffId: input.staff.staffId, reason }, async (tx) => {
    const report = await resolveReportByRef(tx, queueRefRaw)
    const tenant = await resolveTenantByRef(tx, tenantRefRaw)

    if (report.status === 'ACTIONED' || report.status === 'DISMISSED') {
      throw new AppError('conflict', 'Abuse report is already resolved')
    }
    if (report.tenant_id !== null && report.tenant_id !== tenant.id) {
      throw new AppError('conflict', 'Bound tenant on abuse report cannot be reassigned')
    }

    await tx.query(
      `UPDATE abuse_report
          SET tenant_id = COALESCE(tenant_id, $2::uuid),
              status = CASE WHEN status = 'NEW' THEN 'IN_REVIEW' ELSE status END,
              assignee_id = COALESCE(assignee_id, $3::uuid)
        WHERE id = $1::uuid`,
      [report.id, tenant.id, input.staff.staffId],
    )

    await writeEnforcementAudit(tx, {
      tenantId: tenant.id,
      staffId: input.staff.staffId,
      action: 'enforcement.report_triaged',
      targetType: 'abuse_report',
      targetId: report.id,
      reason,
      metadata: {
        queueShortRef: toShortEntityRef(report.id, 'QUE'),
        tenantShortRef: toShortEntityRef(tenant.id, 'TNT'),
      },
    })

    return {
      ok: true,
      reportId: report.id,
      queueShortRef: toShortEntityRef(report.id, 'QUE'),
      tenantShortRef: toShortEntityRef(tenant.id, 'TNT'),
    }
  })
}

export async function executeOpsEnforcementActionInDb(
  db: OpsDb,
  input: {
    readonly staff: OpsVerifiedStaff
    readonly body: Readonly<Record<string, unknown>>
  },
) {
  if (!ENFORCEMENT_WRITE_ROLES.includes(input.staff.staffRole)) {
    throw new AppError('forbidden', 'Current staff role cannot submit enforcement actions')
  }

  const tenantRefRaw =
    typeof input.body.tenantShortRef === 'string' ? input.body.tenantShortRef : typeof input.body.tenantId === 'string' ? input.body.tenantId : ''
  if (!tenantRefRaw.trim()) {
    throw new AppError('invalid_input', 'tenantShortRef is required')
  }

  const kindRaw = typeof input.body.kind === 'string' ? input.body.kind.trim() : ''
  if (!isValidEnforcementKind(kindRaw)) {
    throw new AppError('invalid_input', 'Invalid enforcement kind')
  }
  const kind: EnforcementActionKind = kindRaw

  const policyRaw = typeof input.body.policyCode === 'string' ? input.body.policyCode.trim() : ''
  if (!isValidPolicyCode(policyRaw)) {
    throw new AppError('invalid_input', 'Invalid policyCode')
  }
  const policyCode: EnforcementPolicyCode = policyRaw

  const merchantNotice = requireValidText(input.body.merchantNotice, MIN_MERCHANT_NOTICE_LENGTH, MAX_MERCHANT_NOTICE_LENGTH, 'merchantNotice')
  const internalReason = requireValidText(
    input.body.internalReason ?? input.body.reason,
    MIN_OPERATION_REASON_LENGTH,
    MAX_OPERATION_REASON_LENGTH,
    'internalReason',
  )

  const linkedQueueRefRaw =
    typeof input.body.linkedQueueShortRef === 'string' && input.body.linkedQueueShortRef.trim()
      ? input.body.linkedQueueShortRef.trim()
      : typeof input.body.reportId === 'string' && input.body.reportId.trim()
        ? input.body.reportId.trim()
        : null

  const targetPagePathRaw = typeof input.body.targetPagePath === 'string' && input.body.targetPagePath.trim() ? input.body.targetPagePath.trim() : null

  if (kind === 'PAGE_TAKEDOWN' && !targetPagePathRaw) {
    throw new AppError('invalid_input', 'targetPagePath is required for PAGE_TAKEDOWN')
  }

  const reviewModeRaw = typeof input.body.reviewMode === 'string' && input.body.reviewMode.trim() === 'DELAYED' ? 'DELAYED' : 'SECOND_PERSON'
  const delayMinutesRaw = typeof input.body.delayMinutes === 'number' ? input.body.delayMinutes : Number(input.body.delayMinutes ?? 0)

  const idemKey = buildValidIdempotencyKey('enf-action', input.body.idempotencyKey, [
    typeof input.body.enforcementShortRef === 'string' ? input.body.enforcementShortRef : '',
    typeof input.body.auditRef === 'string' ? input.body.auditRef : '',
  ])

  return db.asPlatform({ staffId: input.staff.staffId, reason: internalReason }, async (tx) => {
    const resolvedTenant = await resolveTenantByRef(tx, tenantRefRaw)
    const lockedTenant = (
      await tx.query<{ status: string; site_status: string }>(
        `SELECT status, site_status
           FROM tenant
          WHERE id = $1::uuid
          FOR UPDATE`,
        [resolvedTenant.id],
      )
    ).rows[0]
    if (!lockedTenant) throw new AppError('not_found', 'Target tenant not found')
    if (lockedTenant.status === 'CLOSED') throw new AppError('conflict', 'Tenant is already closed')

    let reportId: string | null = null
    if (linkedQueueRefRaw) {
      const report = await resolveReportByRef(tx, linkedQueueRefRaw)
      if (report.tenant_id !== resolvedTenant.id) {
        throw new AppError('conflict', 'Linked abuse report is not bound to this tenant')
      }
      reportId = report.id
    }

    let pageId: string | null = null
    if (kind === 'PAGE_TAKEDOWN' && targetPagePathRaw) {
      const normalizedRoute = targetPagePathRaw.startsWith('/') ? targetPagePathRaw : `/${targetPagePathRaw}`
      const pageRes = await tx.query<{ id: string }>(
        `SELECT id::text AS id
           FROM page
          WHERE tenant_id = $1::uuid
            AND route = $2
          ORDER BY updated_at DESC
          LIMIT 1`,
        [resolvedTenant.id, normalizedRoute],
      )
      pageId = pageRes.rows[0]?.id.toLowerCase() ?? null
      if (!pageId) {
        throw new AppError('not_found', 'Target page route not found for tenant')
      }
    }

    if (kind === 'WARNING') {
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO staff_action (
           staff_id, tenant_id, action_type, target_type, target_ref, params, reason, risk_level, review_mode, idempotency_key
         ) VALUES (
           $1::uuid, $2::uuid, 'ENFORCEMENT_WARNING', 'tenant', $2::text, $3::jsonb, $4, 'NORMAL', 'NONE', $5
         )
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING id::text AS id`,
        [input.staff.staffId, resolvedTenant.id, JSON.stringify({ policyCode, merchantNotice, reportId }), internalReason, idemKey],
      )
      const staffActionId = inserted.rows[0]?.id
      if (!staffActionId) {
        return { ok: true, deduplicated: true, queuedForReview: false }
      }

      const actionRes = await tx.query<{ id: string }>(
        `INSERT INTO enforcement_action (
           tenant_id, kind, policy_code, abuse_report_id, staff_action_id, merchant_notice, decided_by
         ) VALUES (
           $1::uuid, 'WARNING', $2, $3::uuid, $4::uuid, $5, $6::uuid
         )
         RETURNING id::text AS id`,
        [resolvedTenant.id, policyCode, reportId, staffActionId, merchantNotice, input.staff.staffId],
      )
      const actionId = (actionRes.rows[0]?.id ?? staffActionId).toLowerCase()
      await writeEnforcementAudit(tx, {
        tenantId: resolvedTenant.id,
        staffId: input.staff.staffId,
        action: 'enforcement.warning_issued',
        targetType: 'enforcement',
        targetId: actionId,
        reason: internalReason,
        metadata: { policyCode, reportId },
      })

      return {
        ok: true,
        deduplicated: false,
        queuedForReview: false,
        actionId,
        enforcementShortRef: toShortEntityRef(actionId, 'ENF'),
      }
    }

    if (kind === 'SITE_FREEZE' && lockedTenant.site_status === 'FROZEN') {
      throw new AppError('conflict', 'Tenant site is already frozen')
    }

    const scheduledAtIso =
      reviewModeRaw === 'DELAYED'
        ? (() => {
            if (!Number.isFinite(delayMinutesRaw) || delayMinutesRaw <= 0) {
              throw new AppError('invalid_input', 'delayMinutes must be a positive integer for DELAYED mode')
            }
            return new Date(Date.now() + Math.trunc(delayMinutesRaw) * 60_000).toISOString()
          })()
        : null

    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO staff_action (
         staff_id, tenant_id, action_type, target_type, target_ref, params, reason, risk_level, review_mode, effective_at, idempotency_key
       ) VALUES (
         $1::uuid, $2::uuid, $3, 'tenant', $2::text, $4::jsonb, $5, 'HIGH', $6, $7::timestamptz, $8
       )
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id::text AS id`,
      [
        input.staff.staffId,
        resolvedTenant.id,
        kind,
        JSON.stringify({ policyCode, merchantNotice, reportId, targetPagePath: targetPagePathRaw, pageId }),
        internalReason,
        reviewModeRaw,
        scheduledAtIso,
        idemKey,
      ],
    )
    const staffActionId = inserted.rows[0]?.id?.toLowerCase()
    if (!staffActionId) {
      return { ok: true, deduplicated: true, queuedForReview: true }
    }

    const auditAction = kind === 'SITE_FREEZE' ? 'enforcement.freeze_requested' : 'enforcement.high_risk_requested'
    await writeEnforcementAudit(tx, {
      tenantId: resolvedTenant.id,
      staffId: input.staff.staffId,
      action: auditAction,
      targetType: 'enforcement',
      targetId: staffActionId,
      reason: internalReason,
      metadata: { kind, policyCode, reviewMode: reviewModeRaw, reportId },
    })

    return {
      ok: true,
      deduplicated: false,
      queuedForReview: true,
      reviewId: toShortEntityRef(staffActionId, 'REV'),
    }
  })
}

export async function approveOpsEnforcementReviewInDb(
  db: OpsDb,
  input: {
    readonly staff: OpsVerifiedStaff
    readonly body: Readonly<Record<string, unknown>>
  },
) {
  if (!ENFORCEMENT_REVIEW_ROLES.includes(input.staff.staffRole)) {
    throw new AppError('forbidden', 'Current staff role cannot approve enforcement reviews')
  }

  const reviewRefRaw =
    typeof input.body.reviewId === 'string' ? input.body.reviewId : typeof input.body.staffActionId === 'string' ? input.body.staffActionId : ''
  if (!reviewRefRaw.trim()) {
    throw new AppError('invalid_input', 'reviewId is required')
  }
  const reviewReason = requireValidText(input.body.reviewReason ?? input.body.reason, MIN_OPERATION_REASON_LENGTH, MAX_OPERATION_REASON_LENGTH, 'reviewReason')

  const staffActionId = await resolvePendingEnforcementStaffActionId(db, input.staff.staffId, reviewReason, reviewRefRaw)

  return db.asPlatform({ staffId: input.staff.staffId, reason: reviewReason, staffActionId }, async (tx) => {
    const pending = (
      await tx.query<{
        id: string
        tenant_id: string
        staff_id: string
        action_type: 'SITE_FREEZE' | 'SERVICE_TERMINATION' | 'PAGE_TAKEDOWN'
        review_mode: 'SECOND_PERSON' | 'DELAYED'
        status: string
        params: Record<string, unknown>
      }>(
        `SELECT id::text AS id,
                tenant_id::text AS tenant_id,
                staff_id::text AS staff_id,
                action_type,
                review_mode,
                status,
                params
           FROM staff_action
          WHERE id = $1::uuid
          FOR UPDATE`,
        [staffActionId],
      )
    ).rows[0]

    if (!pending || typeof pending.params?.merchantNotice !== 'string') {
      throw new AppError('not_found', 'Pending enforcement review item not found')
    }
    if (pending.status !== 'PENDING_REVIEW') {
      throw new AppError('conflict', 'Enforcement review item has already been decided')
    }
    if (pending.staff_id.toLowerCase() === input.staff.staffId.toLowerCase()) {
      throw new AppError('forbidden', 'Self-review is forbidden; a second staff member must approve')
    }

    if (pending.review_mode === 'SECOND_PERSON') {
      await tx.query(
        `UPDATE staff_action
            SET status = 'EFFECTIVE',
                reviewed_by = $2::uuid,
                review_note = $3
          WHERE id = $1::uuid`,
        [pending.id, input.staff.staffId, reviewReason],
      )
    } else {
      await tx.query(`UPDATE staff_action SET status = 'EFFECTIVE' WHERE id = $1::uuid`, [pending.id])
      await tx.query(
        `UPDATE staff_action
            SET reviewed_by = $2::uuid,
                review_note = $3
          WHERE id = $1::uuid`,
        [pending.id, input.staff.staffId, reviewReason],
      )
    }

    if (pending.action_type === 'SITE_FREEZE') {
      await tx.query(`UPDATE tenant SET site_status = 'FROZEN' WHERE id = $1::uuid`, [pending.tenant_id])
    } else if (pending.action_type === 'SERVICE_TERMINATION') {
      await tx.query(`UPDATE tenant SET status = 'CLOSED', site_status = 'OFFLINE' WHERE id = $1::uuid`, [pending.tenant_id])
    }

    const policyCode = typeof pending.params.policyCode === 'string' && isValidPolicyCode(pending.params.policyCode) ? pending.params.policyCode : 'OTHER'
    const reportId = typeof pending.params.reportId === 'string' && pending.params.reportId ? pending.params.reportId : null
    const pageId = typeof pending.params.pageId === 'string' && pending.params.pageId ? pending.params.pageId : null

    const actionRes = await tx.query<{ id: string }>(
      `INSERT INTO enforcement_action (
         tenant_id, kind, policy_code, abuse_report_id, staff_action_id, page_id, merchant_notice, decided_by
       ) VALUES (
         $1::uuid, $2, $3, $4::uuid, $5::uuid, $6::uuid, $7, $8::uuid
       )
       RETURNING id::text AS id`,
      [pending.tenant_id, pending.action_type, policyCode, reportId, pending.id, pageId, pending.params.merchantNotice, pending.staff_id],
    )
    const actionId = (actionRes.rows[0]?.id ?? pending.id).toLowerCase()

    const auditAction =
      pending.action_type === 'SITE_FREEZE'
        ? 'enforcement.site_frozen'
        : pending.action_type === 'SERVICE_TERMINATION'
          ? 'enforcement.service_terminated'
          : 'enforcement.page_takedown_activated'

    await writeEnforcementAudit(tx, {
      tenantId: pending.tenant_id,
      staffId: input.staff.staffId,
      action: auditAction,
      targetType: 'enforcement',
      targetId: actionId,
      reason: reviewReason,
      metadata: { staffActionId: pending.id, policyCode },
    })

    return {
      ok: true,
      actionId,
      enforcementShortRef: toShortEntityRef(actionId, 'ENF'),
    }
  })
}

export async function revokeOpsEnforcementReviewInDb(
  db: OpsDb,
  input: {
    readonly staff: OpsVerifiedStaff
    readonly body: Readonly<Record<string, unknown>>
  },
) {
  if (!ENFORCEMENT_REVIEW_ROLES.includes(input.staff.staffRole)) {
    throw new AppError('forbidden', 'Current staff role cannot revoke enforcement reviews')
  }

  const reviewRefRaw =
    typeof input.body.reviewId === 'string' ? input.body.reviewId : typeof input.body.staffActionId === 'string' ? input.body.staffActionId : ''
  if (!reviewRefRaw.trim()) {
    throw new AppError('invalid_input', 'reviewId is required')
  }
  const revokeReason = requireValidText(input.body.revokeReason ?? input.body.reason, MIN_OPERATION_REASON_LENGTH, MAX_OPERATION_REASON_LENGTH, 'revokeReason')

  const staffActionId = await resolvePendingEnforcementStaffActionId(db, input.staff.staffId, revokeReason, reviewRefRaw)

  return db.asPlatform({ staffId: input.staff.staffId, reason: revokeReason, staffActionId }, async (tx) => {
    const pending = (
      await tx.query<{ id: string; tenant_id: string; status: string }>(
        `SELECT id::text AS id, tenant_id::text AS tenant_id, status
           FROM staff_action
          WHERE id = $1::uuid
          FOR UPDATE`,
        [staffActionId],
      )
    ).rows[0]
    if (!pending) throw new AppError('not_found', 'Pending enforcement review item not found')
    if (pending.status !== 'PENDING_REVIEW') {
      throw new AppError('conflict', 'Enforcement review item is no longer pending')
    }

    await tx.query(
      `UPDATE staff_action
          SET status = 'REVOKED',
              revoked_by = $2::uuid,
              revoke_reason = $3
        WHERE id = $1::uuid`,
      [pending.id, input.staff.staffId, revokeReason],
    )

    await writeEnforcementAudit(tx, {
      tenantId: pending.tenant_id,
      staffId: input.staff.staffId,
      action: 'enforcement.freeze_rejected',
      targetType: 'enforcement',
      targetId: pending.id,
      reason: revokeReason,
    })

    return {
      ok: true,
      reviewId: toShortEntityRef(pending.id.toLowerCase(), 'REV'),
    }
  })
}

export async function executeOpsEnforcementClosureInDb(
  db: OpsDb,
  input: {
    readonly staff: OpsVerifiedStaff
    readonly body: Readonly<Record<string, unknown>>
  },
) {
  if (!ENFORCEMENT_WRITE_ROLES.includes(input.staff.staffRole)) {
    throw new AppError('forbidden', 'Current staff role cannot close enforcement abuse reports')
  }

  const queueRefRaw =
    typeof input.body.queueShortRef === 'string' && input.body.queueShortRef.trim()
      ? input.body.queueShortRef
      : typeof input.body.reportShortRef === 'string' && input.body.reportShortRef.trim()
        ? input.body.reportShortRef
        : typeof input.body.reportId === 'string'
          ? input.body.reportId
          : ''
  const actionRefRaw =
    typeof input.body.enforcementShortRef === 'string' && input.body.enforcementShortRef.trim()
      ? input.body.enforcementShortRef
      : typeof input.body.actionId === 'string'
        ? input.body.actionId
        : ''
  if (!queueRefRaw.trim() || !actionRefRaw.trim()) {
    throw new AppError('invalid_input', 'queueShortRef and enforcementShortRef are required')
  }

  const resolutionNote = requireValidText(
    input.body.resolutionNote ?? input.body.reason,
    MIN_OPERATION_REASON_LENGTH,
    MAX_OPERATION_REASON_LENGTH,
    'resolutionNote',
  )

  return db.asPlatform({ staffId: input.staff.staffId, reason: resolutionNote }, async (tx) => {
    const report = await resolveReportByRef(tx, queueRefRaw)
    if (!report.tenant_id) {
      throw new AppError('conflict', 'Abuse report must be bound to a tenant before closure')
    }
    if (report.status === 'DISMISSED') {
      throw new AppError('conflict', 'Abuse report is already dismissed')
    }

    const alreadyClosed = await tx.query(
      `SELECT 1
         FROM audit_log
        WHERE action = 'enforcement.report_closed'
          AND target_type = 'abuse_report'
          AND target_id = $1::uuid
        LIMIT 1`,
      [report.id],
    )
    if (alreadyClosed.rows.length > 0) {
      throw new AppError('conflict', 'Abuse report is already closed')
    }

    const action = await resolveEnforcementActionByRef(tx, actionRefRaw)
    if (action.status !== 'ACTIVE') {
      throw new AppError('conflict', 'Linked enforcement action is not active')
    }
    if (action.tenant_id !== report.tenant_id) {
      throw new AppError('conflict', 'Enforcement action belongs to a different tenant than the abuse report')
    }

    if (report.status === 'NEW' || report.status === 'IN_REVIEW') {
      await tx.query(
        `UPDATE abuse_report
            SET status = 'ACTIONED',
                resolution_note = $2,
                assignee_id = COALESCE(assignee_id, $3::uuid)
          WHERE id = $1::uuid`,
        [report.id, resolutionNote, input.staff.staffId],
      )
    }

    const closureRef =
      typeof input.body.closureRef === 'string' && !containsRawUuid(input.body.closureRef) ? input.body.closureRef.trim() : toShortEntityRef(report.id, 'CLS')

    await writeEnforcementAudit(tx, {
      tenantId: report.tenant_id,
      staffId: input.staff.staffId,
      action: 'enforcement.report_closed',
      targetType: 'abuse_report',
      targetId: report.id,
      reason: resolutionNote,
      metadata: {
        closureRef,
        enforcementActionId: action.id,
        enforcementShortRef: toShortEntityRef(action.id, 'ENF'),
        queueShortRef: toShortEntityRef(report.id, 'QUE'),
      },
    })

    return {
      ok: true,
      closureRef,
      queueShortRef: toShortEntityRef(report.id, 'QUE'),
      enforcementShortRef: toShortEntityRef(action.id, 'ENF'),
    }
  })
}
