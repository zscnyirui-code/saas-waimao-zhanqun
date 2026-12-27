// D4：客户跟进移交的唯一实现，/handoff（客户目录）与 /handover（手机端）共用。
import type { Db } from '@platform/db'
import { contactPrivacyAccess } from './contact-privacy'
import type { AdminSession } from './session'

export function handOffContact(db: Db, session: AdminSession, contactId: string, toMemberId: string, note: string) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const me = (
      await tx.query<{ can_write: boolean; display_name: string }>(
        `SELECT app_member_can($1::uuid, 'inquiry.reply', 'write') AS can_write,
                u.display_name
           FROM membership m
           JOIN tenant t ON t.id = m.tenant_id
           JOIN user_account u ON u.id = m.user_id
          WHERE t.id = $1::uuid
            AND m.user_id = $2::uuid
            AND m.status = 'ACTIVE'
            AND t.status IN ('ONBOARDING', 'ACTIVE')`,
        [session.tenantId, session.userId],
      )
    ).rows[0]
    if (!me?.can_write) return 'forbidden' as const

    const targetMember = (
      await tx.query<{ membership_id: string; user_id: string; display_name: string; role: string }>(
        `SELECT m.id::text AS membership_id,
                u.id::text AS user_id,
                u.display_name,
                m.role
           FROM membership m
           JOIN user_account u ON u.id = m.user_id
          WHERE m.tenant_id = $1::uuid
            AND (u.id = $2::uuid OR m.id = $2::uuid)
            AND m.status = 'ACTIVE'
          LIMIT 1`,
        [session.tenantId, toMemberId],
      )
    ).rows[0]
    if (!targetMember || targetMember.role === 'VIEWER') return 'invalid_target' as const
    // only a customer the member's own page would show them
    if ((await contactPrivacyAccess(tx, session, contactId)) !== 'ok') return 'not_found' as const
    if (targetMember.user_id === session.userId) return 'invalid_target' as const

    const contactRow = (
      await tx.query<{ id: string; company_id: string | null; created_by: string | null }>(
        'SELECT id::text AS id, company_id::text AS company_id, created_by::text AS created_by FROM contact WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE',
        [session.tenantId, contactId],
      )
    ).rows[0]
    if (!contactRow) return 'not_found' as const

    await tx.query('SELECT d4_hand_off_inquiries($1::uuid, $2::uuid)', [contactId, targetMember.user_id])

    await tx.query(
      `UPDATE deal
          SET owner_membership_id = $3::uuid
        WHERE tenant_id = $1::uuid
          AND contact_id = $2::uuid
          AND stage NOT IN ('WON', 'LOST')
          -- like the inquiries: a restricted member moves only their own
          AND (NOT app_own_inquiries_only()
               OR owner_membership_id IN (SELECT id FROM membership WHERE tenant_id = $1::uuid AND user_id = app_user_id()))`,
      [session.tenantId, contactId, targetMember.membership_id],
    )

    await tx.query(
      `INSERT INTO activity (tenant_id, kind, contact_id, company_id, note, actor_type, actor_id)
       VALUES ($1::uuid, 'NOTE', $2::uuid, $3::uuid, $4, 'USER', $5::uuid)`,
      [session.tenantId, contactId, contactRow.company_id, note, session.userId],
    )

    const handedOffAtIso = new Date().toISOString()
    const auditRes = await tx.query<{ id: string }>(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'USER', $2::uuid, 'contact.handoff', 'contact', $3::uuid, $4::jsonb)
       RETURNING id::text AS id`,
      [
        session.tenantId,
        session.userId,
        contactId,
        JSON.stringify({
          fromMemberId: session.userId,
          toMemberId: targetMember.user_id,
          toMembershipId: targetMember.membership_id,
          note,
        }),
      ],
    )

    return {
      handoffId: auditRes.rows[0]?.id ?? contactId,
      fromMemberId: session.userId,
      fromMemberName: me.display_name,
      toMemberId: targetMember.user_id,
      toMemberName: targetMember.display_name,
      note,
      handedOffAtIso,
    }
  })
}
