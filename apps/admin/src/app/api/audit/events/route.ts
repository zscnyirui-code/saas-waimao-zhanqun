// A7 / 设置审计日志查询接口 GET /api/audit/events（audit_log 加上本租户成员的后台登录记录（A2-09），仅限本租户有 audit.view 权限的成员读取）。
import { isAuditCalendarDate } from '@/app/settings/audit/audit-calendar-date'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

interface AuditEventRow {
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

function toIso(value: Date | string): string {
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString()
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const url = new URL(request.url)
    const fromDate = url.searchParams.get('from')
    const toDate = url.searchParams.get('to')
    // Never drop a supplied invalid bound: that would turn a narrow audit read into a broader one.
    if (
      url.searchParams.getAll('from').length > 1 ||
      url.searchParams.getAll('to').length > 1 ||
      (fromDate !== null && !isAuditCalendarDate(fromDate)) ||
      (toDate !== null && !isAuditCalendarDate(toDate)) ||
      (fromDate !== null && toDate !== null && fromDate > toDate)
    )
      return jsonFailure('invalid_input')
    const limitParam = Number.parseInt(url.searchParams.get('limit') ?? '100', 10)
    const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, limitParam)) : 100

    const db = await getDb()
    const rows = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const access = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'audit.view', 'read') AS allowed`, [session.tenantId])
      if (!access.rows[0]?.allowed) return null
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

      params.push(limit)
      const res = await tx.query<AuditEventRow>(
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
           FROM (SELECT id, tenant_id, actor_type, actor_id, action, target_type, target_id::text AS target_id, ip, metadata, created_at
                   FROM audit_log
                  WHERE tenant_id = $1::uuid
                 UNION ALL
                 SELECT l.id, $1::uuid, 'USER', l.user_id, 'auth.login', 'ACCOUNT', l.user_id::text, l.ip, '{}'::jsonb, l.created_at
                   FROM login_event l
                   JOIN membership lm ON lm.tenant_id = $1::uuid AND lm.user_id = l.user_id
                  WHERE l.app = 'ADMIN' AND l.event = 'LOGIN') a
           LEFT JOIN user_account u ON u.id = a.actor_id
           LEFT JOIN membership m ON m.tenant_id = a.tenant_id AND m.user_id = a.actor_id AND m.status = 'ACTIVE'
          WHERE ${whereParts.join(' AND ')}
          ORDER BY a.created_at DESC
          LIMIT $${params.length}`,
        params,
      )
      return res.rows
    })
    if (!rows) return jsonFailure('forbidden')

    const events = rows.map((row) => {
      const summary =
        row.metadata && typeof row.metadata.summary === 'string' && row.metadata.summary.trim().length > 0
          ? row.metadata.summary.trim()
          : `${row.action} (${row.target_type})`
      const targetLabel =
        row.metadata && typeof row.metadata.targetLabel === 'string' && row.metadata.targetLabel.trim().length > 0
          ? row.metadata.targetLabel.trim()
          : row.target_type

      return {
        id: row.id,
        actorType: row.actor_type,
        actorId: row.actor_id,
        actorName: row.actor_name ?? row.actor_email ?? row.actor_type,
        actorEmail: row.actor_email,
        actorRole: row.actor_role ?? row.actor_type.toLowerCase(),
        action: row.action,
        actionSummary: summary,
        targetType: row.target_type,
        targetId: row.target_id ?? '',
        targetLabel,
        ipAddress: row.ip,
        occurredAt: toIso(row.created_at),
      }
    })

    return jsonOk({ events, total: events.length })
  } catch (error) {
    return mapRouteError(error)
  }
}
