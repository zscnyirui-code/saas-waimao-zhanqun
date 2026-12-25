// The merchant's audit log rows: filtering and paging run in SQL, so the list and the CSV export reach every stored entry.
import type { Tx } from '@platform/db'
import { type AuditActionCategory, classifyAuditActionCategory } from '@/app/settings/audit/audit-log-model'

export interface AuditEventQuery {
  readonly from?: string
  readonly to?: string
  readonly actor?: string
  readonly category?: AuditActionCategory
  /** id of the oldest entry already shown; only older ones are returned */
  readonly before?: string
  readonly limit: number
}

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

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback
}

// audit_log plus the admin sign-ins of this workspace's members (A2-09), read as one table. $1 is the tenant.
// login_event belongs to the person, so only sign-ins made while they were a member here are this workspace's to see.
// A sign-in opens a session; a two-factor code typed later to confirm an action also logs LOGIN, but without one.
export const AUDIT_ENTRIES = `(SELECT id, tenant_id, actor_type, actor_id, action, target_type, target_id::text AS target_id, ip, metadata, created_at
                    FROM audit_log
                   WHERE tenant_id = $1::uuid
                  UNION ALL
                  SELECT l.id, $1::uuid, 'USER', l.user_id, 'auth.login', 'ACCOUNT', l.user_id::text, l.ip, '{}'::jsonb, l.created_at
                    FROM login_event l
                    JOIN membership lm ON lm.tenant_id = $1::uuid AND lm.user_id = l.user_id
                     AND l.created_at >= lm.created_at AND (lm.suspended_at IS NULL OR l.created_at <= lm.suspended_at)
                   WHERE l.app = 'ADMIN' AND l.event = 'LOGIN' AND l.session_id IS NOT NULL)`

export async function selectAuditEvents(tx: Tx, tenantId: string, query: AuditEventQuery) {
  const params: unknown[] = [tenantId]
  const where: string[] = ['a.tenant_id = $1::uuid']
  const bind = (value: unknown) => `$${params.push(value)}`

  if (query.from) where.push(`a.created_at >= (${bind(query.from)}::date AT TIME ZONE 'UTC')`)
  if (query.to) where.push(`a.created_at < ((${bind(query.to)}::date + 1) AT TIME ZONE 'UTC')`)
  if (query.category && query.category !== 'ALL') {
    // The category is derived from the action name, so pick this workspace's matching actions with the page's own rule.
    const used = await tx.query<{ action: string }>(`SELECT DISTINCT action FROM ${AUDIT_ENTRIES} a`, [tenantId])
    const actions = used.rows.map((r) => r.action).filter((action) => classifyAuditActionCategory(action) === query.category)
    where.push(`a.action = ANY(${bind(actions)}::text[])`)
  }
  if (query.actor) {
    where.push(`position(lower(${bind(query.actor)}) in lower(coalesce(u.display_name, u.email, a.actor_type) || ' ' || coalesce(m.role, a.actor_type))) > 0`)
  }
  if (query.before) {
    where.push(`(a.created_at, a.id) < (SELECT b.created_at, b.id FROM ${AUDIT_ENTRIES} b WHERE b.id = ${bind(query.before)}::uuid)`)
  }

  const res = await tx.query<AuditEventRow>(
    `SELECT a.id::text AS id,
            a.actor_type,
            a.actor_id::text AS actor_id,
            u.display_name AS actor_name,
            u.email AS actor_email,
            m.role AS actor_role,
            a.action,
            a.target_type,
            a.target_id,
            host(a.ip) AS ip,
            a.metadata,
            a.created_at
       FROM ${AUDIT_ENTRIES} a
       LEFT JOIN user_account u ON u.id = a.actor_id
       LEFT JOIN membership m ON m.tenant_id = a.tenant_id AND m.user_id = a.actor_id AND m.status = 'ACTIVE'
      WHERE ${where.join(' AND ')}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT ${bind(query.limit)}`,
    params,
  )

  return res.rows.map((row) => ({
    id: row.id,
    actorType: row.actor_type,
    actorId: row.actor_id,
    actorName: row.actor_name ?? row.actor_email ?? row.actor_type,
    actorEmail: row.actor_email,
    actorRole: row.actor_role ?? row.actor_type.toLowerCase(),
    action: row.action,
    actionSummary: text(row.metadata?.summary, `${row.action} (${row.target_type})`),
    targetType: row.target_type,
    targetId: row.target_id ?? '',
    targetLabel: text(row.metadata?.targetLabel, row.target_type),
    ipAddress: row.ip,
    occurredAt: toIso(row.created_at),
  }))
}
