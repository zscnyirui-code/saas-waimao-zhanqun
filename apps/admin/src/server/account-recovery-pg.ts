// A1-08: a member who lost the second factor and the recovery codes asks for manual recovery without being signed in.
// The request becomes a support ticket in their workspace; nothing about the account changes here.
import { createHash } from 'node:crypto'
import type { Db } from '@platform/db'
import { findMerchantUserByEmailInDb } from '@platform/db-repositories/merchant-auth-pg'
import type { AppealFormValues } from '@/app/login/recover/factor-recovery-model'

/** Derived from what was typed, so the receipt is the same whether or not the account exists */
export function recoveryReference({ workspaceIdentifier, accountEmail }: AppealFormValues): string {
  const digest = createHash('sha256').update(`${workspaceIdentifier.toLowerCase()}\n${accountEmail.toLowerCase()}`).digest('hex')
  return `APL-${digest.slice(0, 6).toUpperCase()}`
}

/** Records the request and alerts the workspace's owners and admins; returns the addresses to email, empty when nothing new was opened. */
export async function openRecoveryTicketInDb(db: Db, appeal: AppealFormValues): Promise<readonly string[]> {
  const user = await findMerchantUserByEmailInDb(db, { email: appeal.accountEmail })
  if (!user) return []
  const { userId } = user
  const reference = recoveryReference(appeal)
  const body = [
    `Account recovery request ${reference}`,
    `Account email: ${user.email}`,
    `Business document number: ${appeal.businessDocumentNumber}`,
    `Alternate contact: ${appeal.alternateContact}`,
  ].join('\n')

  for (const { tenantId } of user.memberships) {
    const alerted = await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      const tenant = await tx.query("SELECT 1 FROM tenant WHERE id = app_tenant_id() AND slug = $1 AND status <> 'CLOSED'", [
        appeal.workspaceIdentifier.toLowerCase(),
      ])
      if (tenant.rows.length === 0) return null

      await tx.query("SELECT pg_advisory_xact_lock(hashtext('a1_account_recovery'), hashtext($1))", [userId])
      const open = await tx.query<{ id: string }>(
        `SELECT id FROM ticket
          WHERE tenant_id = app_tenant_id() AND opened_by = app_user_id() AND category = 'ACCOUNT_RECOVERY' AND status IN ('OPEN', 'WAITING_CUSTOMER')
          LIMIT 1`,
      )
      const existing = open.rows[0]?.id
      const ticketId =
        existing ??
        (
          await tx.query<{ id: string }>(
            `INSERT INTO ticket (tenant_id, category, priority, subject, source, opened_by, context)
             VALUES (app_tenant_id(), 'ACCOUNT_RECOVERY', 'HIGH', $1, 'ADMIN', app_user_id(), $2::jsonb)
             RETURNING id`,
            [`Account recovery ${reference}`, JSON.stringify({ reference, holdHours: 72 })],
          )
        ).rows[0]?.id
      // A corrected resubmission joins the open ticket; an identical one adds nothing
      await tx.query(
        `INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body)
         SELECT app_tenant_id(), $1::uuid, 'USER', app_user_id(), $2::text
          WHERE NOT EXISTS (SELECT 1 FROM ticket_message WHERE tenant_id = app_tenant_id() AND ticket_id = $1::uuid AND body = $2::text)`,
        [ticketId, body],
      )
      if (existing) return []

      const admins = await tx.query<{ user_id: string; email: string }>(
        `SELECT m.user_id, u.email FROM membership m JOIN user_account u ON u.id = m.user_id
          WHERE m.tenant_id = app_tenant_id() AND m.status = 'ACTIVE' AND m.role IN ('OWNER', 'ADMIN')`,
      )
      for (const admin of admins.rows) {
        await tx.query(
          `INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, dedupe_key, status, event_type)
           VALUES (app_tenant_id(), $1::uuid, 'IN_APP', 'security.alert', $2::jsonb, $3, 'DELIVERED', 'security.alert')`,
          [admin.user_id, JSON.stringify({ kind: 'account_recovery', reference }), `account_recovery:${ticketId}`],
        )
      }
      return admins.rows.map((admin) => admin.email)
    })
    if (alerted) return alerted
  }
  return []
}
