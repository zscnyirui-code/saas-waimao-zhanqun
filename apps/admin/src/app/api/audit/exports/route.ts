import { randomUUID } from 'node:crypto'
import { verifyMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { z } from 'zod'
import { isAuditCalendarDate } from '@/app/settings/audit/audit-calendar-date'
import {
  AUDIT_ACTION_CATEGORIES,
  type AuditFilterState,
  filterAuditEvents,
  normalizeAuditEventsPayload,
  normalizeAuditExportReceipt,
} from '@/app/settings/audit/audit-log-model'
import { hasConfiguredDatabaseUrl, jsonFailure, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { totpEnv } from '@/server/auth'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const MAX_EXPORT_ROWS = 2000
const TOTP_CODE_RE = /^\d{6}$/
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/

interface AuditExportRow {
  id: string
  actor_type: string
  actor_id: string | null
  actor_name: string | null
  actor_email: string | null
  actor_role: string | null
  action: string
  target_type: string
  target_id: string | null
  ip: string | null
  metadata: Record<string, unknown> | null
  created_at: Date | string
}

const exportRequestSchema = z.strictObject({
  format: z.literal('csv'),
  stepUpCode: z.string().optional(),
  filters: z
    .strictObject({
      actor: z.string().max(200).optional(),
      category: z.enum(AUDIT_ACTION_CATEGORIES).optional(),
      from: z.string().max(32).optional(),
      to: z.string().max(32).optional(),
    })
    .optional(),
})

function toIso(value: Date | string): string {
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString()
}

function escapeCsvCell(raw: string): string {
  const safe = FORMULA_PREFIX_RE.test(raw) ? `'${raw}` : raw
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`
  }
  return safe
}

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const parsed = exportRequestSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const headerCodeRaw = request.headers.get('x-step-up-code')
    const headerCode = headerCodeRaw?.trim() ?? ''
    const bodyCode = parsed.data.stepUpCode?.trim() ?? ''
    if (headerCodeRaw !== null && !TOTP_CODE_RE.test(headerCode)) return jsonFailure('invalid_input')
    if (parsed.data.stepUpCode !== undefined && !TOTP_CODE_RE.test(bodyCode)) return jsonFailure('invalid_input')
    if (headerCode && bodyCode && headerCode !== bodyCode) return jsonFailure('invalid_input')
    const stepUpCode = bodyCode || headerCode
    if (!TOTP_CODE_RE.test(stepUpCode)) return jsonFailure('invalid_input')

    const rawFilters = parsed.data.filters
    const fromDate = rawFilters?.from?.trim() ?? ''
    const toDate = rawFilters?.to?.trim() ?? ''
    if (
      (fromDate.length > 0 && !isAuditCalendarDate(fromDate)) ||
      (toDate.length > 0 && !isAuditCalendarDate(toDate)) ||
      (fromDate.length > 0 && toDate.length > 0 && fromDate > toDate)
    ) {
      return jsonFailure('invalid_input')
    }

    const filterState: AuditFilterState = {
      actor: rawFilters?.actor?.trim() ?? '',
      category: rawFilters?.category ?? 'ALL',
      dateFrom: fromDate,
      dateTo: toDate,
    }

    const { session } = gated
    const db = await getDb()

    const roleOk = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ role: string }>(
        `SELECT m.role
           FROM membership m
           JOIN tenant t ON t.id = m.tenant_id
          WHERE t.id = $1::uuid
            AND m.user_id = $2::uuid
            AND m.status = 'ACTIVE'
            AND t.status IN ('ONBOARDING', 'ACTIVE')`,
        [session.tenantId, session.userId],
      )
      const role = res.rows[0]?.role?.toUpperCase() ?? ''
      return role === 'OWNER' || role === 'ADMIN'
    })
    if (!roleOk) return jsonFailure('forbidden')

    const verified = await verifyMerchantTotpFactorInDb(db, {
      userId: session.userId,
      tenantId: session.tenantId,
      code: stepUpCode,
      env: totpEnv(),
    })
    if (!verified.verified) {
      return verified.reason === 'locked' ? jsonFailure('unauthenticated', 429) : jsonFailure('forbidden')
    }

    const exportUuid = randomUUID()
    const createdAt = new Date().toISOString()

    const outcome = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const active = await tx.query<{ role: string }>(
        `SELECT m.role
           FROM membership m
           JOIN tenant t ON t.id = m.tenant_id
          WHERE t.id = $1::uuid
            AND m.user_id = $2::uuid
            AND m.status = 'ACTIVE'
            AND t.status IN ('ONBOARDING', 'ACTIVE')
            FOR SHARE OF t, m`,
        [session.tenantId, session.userId],
      )
      const role = active.rows[0]?.role?.toUpperCase() ?? ''
      if (role !== 'OWNER' && role !== 'ADMIN') return null

      const params: unknown[] = [session.tenantId]
      const whereParts: string[] = ['a.tenant_id = $1::uuid']
      if (fromDate) {
        params.push(fromDate)
        whereParts.push(`a.created_at >= ($${params.length}::date AT TIME ZONE 'UTC')`)
      }
      if (toDate) {
        params.push(toDate)
        whereParts.push(`a.created_at < (($${params.length}::date + 1) AT TIME ZONE 'UTC')`)
      }
      params.push(MAX_EXPORT_ROWS)

      const res = await tx.query<AuditExportRow>(
        `SELECT a.id::text AS id,
                a.actor_type,
                a.actor_id::text AS actor_id,
                u.display_name AS actor_name,
                u.email AS actor_email,
                m.role AS actor_role,
                a.action,
                a.target_type,
                a.target_id::text AS target_id,
                host(a.ip) AS ip,
                a.metadata,
                a.created_at
           FROM audit_log a
           LEFT JOIN user_account u ON u.id = a.actor_id
           LEFT JOIN membership m ON m.tenant_id = a.tenant_id AND m.user_id = a.actor_id AND m.status = 'ACTIVE'
          WHERE ${whereParts.join(' AND ')}
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT $${params.length}`,
        params,
      )

      const mapped = res.rows.map((row) => ({
        id: row.id,
        actorType: row.actor_type,
        actorId: row.actor_id,
        actorName: row.actor_name ?? row.actor_email ?? row.actor_type,
        actorEmail: row.actor_email,
        actorRole: row.actor_role ?? row.actor_type.toLowerCase(),
        action: row.action,
        actionSummary:
          row.metadata && typeof row.metadata.summary === 'string' && row.metadata.summary.trim().length > 0
            ? row.metadata.summary.trim()
            : `${row.action} (${row.target_type})`,
        targetType: row.target_type,
        targetId: row.target_id ?? '',
        targetLabel:
          row.metadata && typeof row.metadata.targetLabel === 'string' && row.metadata.targetLabel.trim().length > 0
            ? row.metadata.targetLabel.trim()
            : row.target_type,
        ipAddress: row.ip,
        occurredAt: toIso(row.created_at),
      }))

      const normalized = normalizeAuditEventsPayload({ events: mapped }, 'IP unavailable')
      const filtered = normalized.ok ? filterAuditEvents(normalized.events, filterState) : []

      const receipt = normalizeAuditExportReceipt(
        {
          exportId: exportUuid,
          status: 'READY',
          createdAt,
          recordCount: filtered.length,
        },
        filterState,
        createdAt,
      )

      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1::uuid, 'USER', $2::uuid, 'audit.exported', 'audit_export', $3::uuid, $4::jsonb)`,
        [
          session.tenantId,
          session.userId,
          exportUuid,
          JSON.stringify({
            exportCode: receipt.exportCode,
            format: 'csv',
            recordCount: filtered.length,
            category: filterState.category,
            hasActorFilter: filterState.actor.length > 0,
            from: fromDate || null,
            to: toDate || null,
          }),
        ],
      )

      const header = ['code', 'occurredAtUtc', 'category', 'actor', 'role', 'action', 'summary', 'targetType', 'targetCode', 'ip'].join(',')
      const lines = filtered.map((ev) =>
        [ev.code, ev.occurredAt, ev.category, ev.actorName, ev.actorRole, ev.actionKey, ev.actionSummary, ev.targetType, ev.targetCode, ev.ipDisplay]
          .map(escapeCsvCell)
          .join(','),
      )

      return {
        exportId: receipt.exportCode,
        status: receipt.status,
        createdAt,
        recordCount: filtered.length,
        csv: [header, ...lines].join('\n'),
      }
    })

    if (!outcome) return jsonFailure('forbidden')
    return Response.json(outcome, {
      status: 201,
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
