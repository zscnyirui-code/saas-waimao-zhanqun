import type { Db } from '@platform/db'
import type { AdminSession } from './session'
import { sendMailWithReceipt } from './verification-mail'

/** Sends one workspace invitation mail and keeps the provider's message id. True when the provider accepted it. */
export async function sendInviteMail(
  db: Db,
  session: AdminSession,
  mail: {
    readonly kind: 'MEMBER_INVITE' | 'MEMBER_INVITE_RESEND'
    readonly invitationId: string
    readonly email: string
    readonly subject: string
    readonly text: string
  },
): Promise<boolean> {
  const receipt = await sendMailWithReceipt(mail)
  try {
    await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO transactional_mail (tenant_id, kind, invitation_id, recipient, status, provider, provider_message_id, failure_code, sent_by)
         VALUES (app_tenant_id(), $1, $2, $3, $4, 'resend', $5, $6, $7)`,
        [mail.kind, mail.invitationId, mail.email, receipt.ok ? 'SENT' : 'FAILED', receipt.messageId, receipt.failure, session.userId],
      ),
    )
  } catch (error) {
    // The mail is already out (or refused); losing the record must not change what the inviter is told
    console.error('invite mail record failed', mail.invitationId, error)
  }
  return receipt.ok
}
