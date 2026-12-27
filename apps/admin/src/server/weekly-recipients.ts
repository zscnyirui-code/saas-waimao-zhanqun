import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'

export interface WeeklyRecipientMember {
  readonly userId: string
  readonly name: string | null
  readonly email: string | null
}

export interface WeeklyRecipientsDirectory {
  readonly items: readonly WeeklyRecipientMember[]
  readonly directory: readonly WeeklyRecipientMember[]
}

export async function readWeeklyRecipientCandidates(session: AdminSession): Promise<WeeklyRecipientsDirectory | null> {
  const db = await getDb()
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const actor = await tx.query<{ role: string; canManage: boolean }>(
      `SELECT m.role,
              (m.role = 'OWNER' OR app_member_can($1::uuid, 'member.manage', 'write')) AS "canManage"
         FROM membership m
         JOIN tenant t ON t.id = m.tenant_id
        WHERE m.tenant_id = $1::uuid
          AND m.user_id = $2::uuid
          AND m.status = 'ACTIVE'
          AND t.status IN ('ACTIVE', 'ONBOARDING')`,
      [session.tenantId, session.userId],
    )
    if (!actor.rows[0]?.canManage) return null

    const activeRes = await tx.query<WeeklyRecipientMember>(
      `SELECT m.user_id AS "userId", u.display_name AS name, u.email
         FROM membership m
         JOIN user_account u ON u.id = m.user_id
        WHERE m.tenant_id = $1::uuid
          AND m.status = 'ACTIVE'
          AND m.role <> 'OWNER'
        ORDER BY lower(u.email) ASC, m.user_id ASC
        LIMIT 200`,
      [session.tenantId],
    )

    const registeredRes = await tx.query<WeeklyRecipientMember>(
      `SELECT r.user_id AS "userId", u.display_name AS name, u.email
         FROM weekly_report_recipient r
         JOIN user_account u ON u.id = r.user_id
        WHERE r.tenant_id = $1::uuid
        ORDER BY lower(u.email) ASC, r.user_id ASC
        LIMIT 200`,
      [session.tenantId],
    )

    const directoryMap = new Map<string, WeeklyRecipientMember>()
    for (const member of [...activeRes.rows, ...registeredRes.rows]) {
      directoryMap.set(member.userId.toLowerCase(), member)
    }

    return {
      items: activeRes.rows,
      directory: [...directoryMap.values()],
    }
  })
}
