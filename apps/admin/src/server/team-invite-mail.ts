import { publicUrl } from '@platform/access-gate'
import type { AssignableInviteRole } from '@platform/db-repositories/member-invite'
import { isVerificationMailConfigured, sendMail } from './verification-mail'

/** Emails the invitation. When no email went out, the answer carries the link so the inviter can pass it on. */
export async function deliverTeamInvitation<T extends { readonly email: string }>(
  request: Request,
  issued: { readonly inviteUrl: string; readonly dbRole: AssignableInviteRole; readonly invitation: T },
): Promise<{ readonly emailConfigured: boolean; readonly invitation: T & { readonly manualInviteUrl: string | null } }> {
  const mailSent =
    isVerificationMailConfigured() &&
    (await sendMail({
      email: issued.invitation.email,
      subject: `Workspace team invitation (${issued.dbRole})`,
      text: `You have been invited to join a merchant workspace as ${issued.dbRole}. Open the link below within 7 days to review and accept:\n\n${publicUrl(request).origin}${issued.inviteUrl}`,
    }))
  return { emailConfigured: mailSent, invitation: { ...issued.invitation, manualInviteUrl: mailSent ? null : issued.inviteUrl } }
}
