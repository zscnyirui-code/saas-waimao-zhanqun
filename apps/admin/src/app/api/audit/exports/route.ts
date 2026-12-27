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
import { selectAuditEvents } from '@/server/audit-events'
import { totpEnv } from '@/server/auth'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

// Rows read per query; the export follows the cursor until the chosen range is exhausted
const EXPORT_PAGE_ROWS = 1000
const TOTP_CODE_RE = /^\d{6}$/
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/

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

      const lines: string[] = []
      let before: string | undefined
      for (;;) {
        const page = await selectAuditEvents(tx, session.tenantId, {
          from: fromDate,
          to: toDate,
          actor: filterState.actor,
          category: filterState.category,
          limit: EXPORT_PAGE_ROWS,
          ...(before ? { before } : {}),
        })
        const normalized = normalizeAuditEventsPayload({ events: page }, 'IP unavailable')
        for (const ev of normalized.ok ? filterAuditEvents(normalized.events, filterState) : []) {
          lines.push(
            [ev.code, ev.occurredAt, ev.category, ev.actorName, ev.actorRole, ev.actionKey, ev.actionSummary, ev.targetType, ev.targetCode, ev.ipDisplay]
              .map(escapeCsvCell)
              .join(','),
          )
        }
        if (page.length < EXPORT_PAGE_ROWS) break
        before = page[page.length - 1]?.id
      }

      const receipt = normalizeAuditExportReceipt(
        {
          exportId: exportUuid,
          status: 'READY',
          createdAt,
          recordCount: lines.length,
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
            recordCount: lines.length,
            category: filterState.category,
            hasActorFilter: filterState.actor.length > 0,
            from: fromDate || null,
            to: toDate || null,
          }),
        ],
      )

      const header = ['code', 'occurredAtUtc', 'category', 'actor', 'role', 'action', 'summary', 'targetType', 'targetCode', 'ip'].join(',')
      return {
        exportId: receipt.exportCode,
        status: receipt.status,
        createdAt,
        recordCount: lines.length,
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
