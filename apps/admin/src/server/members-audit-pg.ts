// Read model for /settings/members-audit: the same members, KYB case and audit_log that the Team, Verification and Audit pages use.
import { isAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { AUDIT_ENTRIES } from './audit-events'
import { readKybCaseStatus } from './kyb-case-status'
import type { AdminSession } from './session'
import { loadMembersDirectoryApiPayloadFromDb } from './team-members-pg'

const UI_ROLE: Record<string, string> = {
  OWNER: 'owner',
  ADMIN: 'admin',
  SALES: 'sales',
  EDITOR: 'editor',
  FINANCE: 'finance',
  VIEWER: 'viewer',
}
const uiRole = (role: unknown) => UI_ROLE[String(role).trim().toUpperCase()] ?? 'member'

const KYB_STATUS = { NOT_SUBMITTED: 'unsubmitted', IN_REVIEW: 'pending_review', APPROVED: 'approved', NEEDS_INFO: 'rejected', REJECTED: 'rejected' } as const

function auditCategory(action: string): string {
  if (action === 'member.role_updated') return 'role_permission'
  if (action.startsWith('kyb.')) return 'kyb_verification'
  if (action.startsWith('audit.')) return 'security_export'
  return 'member_access'
}

export async function hasTwoFactor(db: Db, { userId }: AdminSession): Promise<boolean> {
  const res = await db.asAuth({ userId }, (tx) =>
    tx.query("SELECT 1 FROM auth_factor WHERE user_id = app_user_id() AND kind = 'TOTP' AND verified_at IS NOT NULL LIMIT 1"),
  )
  return res.rows.length > 0
}

export async function loadMembersAuditSnapshot(db: Db, session: AdminSession) {
  const directory = await loadMembersDirectoryApiPayloadFromDb(db, session)
  if (!directory) return null

  const access = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const can = await tx.query<{ manage: boolean; audit: boolean }>(
      `SELECT app_member_can($1::uuid, 'member.manage', 'write') AS manage, app_member_can($1::uuid, 'audit.view', 'read') AS audit`,
      [session.tenantId],
    )
    const manage = can.rows[0]?.manage === true
    const events =
      can.rows[0]?.audit === true
        ? await tx.query<{
            id: string
            action: string
            target_type: string
            actor_type: string
            actor_name: string | null
            actor_email: string | null
            created_at: Date | string
          }>(
            `SELECT a.id::text AS id, a.action, a.target_type, a.actor_type, u.display_name AS actor_name, u.email AS actor_email, a.created_at
               FROM audit_log a LEFT JOIN user_account u ON u.id = a.actor_id
              WHERE a.tenant_id = $1::uuid
                AND (a.action LIKE 'member.%' OR a.action LIKE 'kyb.%' OR a.action LIKE 'audit.%')
              ORDER BY a.created_at DESC, a.id DESC
              LIMIT 200`,
            [session.tenantId],
          )
        : { rows: [] }
    // What the export of each range will really contain: the audit log and the sign-ins from that UTC day.
    const day = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
    const counts =
      can.rows[0]?.audit === true
        ? await tx.query<Record<string, number>>(
            `SELECT ${[1, 7, 30, 90].map((d, i) => `count(*) FILTER (WHERE created_at >= ($${i + 2}::date AT TIME ZONE 'UTC'))::int AS d${d}`).join(', ')}
               FROM ${AUDIT_ENTRIES} a`,
            [session.tenantId, day(1), day(7), day(30), day(90)],
          )
        : { rows: [] }
    const n = counts.rows[0]
    return { manage, events: events.rows, exportCounts: n ? { '24h': n.d1, '7d': n.d7, '30d': n.d30, '90d': n.d90 } : undefined }
  })

  // Only the owner may read the verification case.
  let kyb: { status: string } | null = null
  try {
    const found = await readKybCaseStatus(db, session)
    kyb = { status: found ? KYB_STATUS[found.status] : 'unsubmitted' }
  } catch (error) {
    if (!isAppError(error) || error.code !== 'forbidden') throw error
  }

  return {
    canManage: access.manage,
    body: {
      actorRole: uiRole(directory.actorRole),
      currentOperatorId: directory.actorMemberId,
      members: [
        ...directory.members
          .filter((m) => m.status === 'ACTIVE')
          .map((m) => ({
            id: m.id,
            name: m.name,
            email: m.email,
            role: uiRole(m.role),
            status: 'active',
            lastActiveAtIso: m.lastLoginAt,
            lastActiveHidden: m.lastLoginHidden === true,
            isCurrentUser: m.isCurrentUser,
          })),
        ...directory.invites
          .filter((i) => i.status === 'PENDING')
          .map((i) => ({ id: i.id, name: String(i.email).split('@')[0], email: i.email, role: uiRole(i.role), status: 'invited' })),
      ],
      kyb,
      kybVisible: kyb !== null,
      exportCounts: access.exportCounts,
      // Verification needs documents, which only the Verification page collects.
      kybSubmissionAvailable: false,
      stepUpRequired: await hasTwoFactor(db, session),
      auditEvents: access.events.map((e) => ({
        id: e.id,
        category: auditCategory(e.action),
        actionLabel: e.action,
        actorName: e.actor_name ?? e.actor_email ?? e.actor_type,
        actorEmail: e.actor_email,
        targetSummary: e.target_type,
        occurredAtIso: new Date(e.created_at).toISOString(),
      })),
    },
  }
}
