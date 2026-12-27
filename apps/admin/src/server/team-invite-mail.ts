import { publicUrl } from '@platform/access-gate'
import type { Db } from '@platform/db'
import type { AssignableInviteRole } from '@platform/db-repositories/member-invite'
import en from '../app/invite/[token]/messages.en.json'
import zhCN from '../app/invite/[token]/messages.zh-CN.json'
import { sendInviteMail } from './invite-mail'
import { mailLocale } from './mail-locale'
import type { AdminSession } from './session'
import { isVerificationMailConfigured } from './verification-mail'

const WEB_ADDRESS = /:\/\/|www\.|[a-z0-9-]\.(?!(?:ltd|limited|inc|llc|corp|co)\b)[a-z]{2,}/i

const oneLine = (value: string): string =>
  value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim()
    .slice(0, 120)

/** Subject and body in the inviter's language, naming the company and the role. The mail is plain text. */
export async function inviteMailContent(
  db: Db,
  session: AdminSession,
  invite: { readonly dbRole: AssignableInviteRole; readonly url: string; readonly again: boolean },
): Promise<{ readonly subject: string; readonly text: string }> {
  const locale = await mailLocale()
  const { rows } = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ legal_name: string | null; display_name_zh: string | null }>('SELECT legal_name, display_name_zh FROM tenant WHERE id = app_tenant_id()'),
  )
  const names = locale === 'en' ? [rows[0]?.legal_name, rows[0]?.display_name_zh] : [rows[0]?.display_name_zh, rows[0]?.legal_name]
  const named = oneLine(names.find((name) => name?.trim()) ?? '')
  // The name is the merchant's own text in a mail from the platform: one that reads as a web address is left out
  const company = WEB_ADDRESS.test(named) ? '' : named
  const role = (locale === 'en' ? en : zhCN).roles[invite.dbRole]
  if (locale === 'zh-CN') {
    const who = company || '一家商户'
    const opening = invite.again ? `${who} 重新向您发送了邀请：请您以“${role}”身份加入其工作区。` : `${who} 邀请您以“${role}”身份加入其工作区。`
    return { subject: `邀请您加入 ${who}（${role}）`, text: `${opening}请在 7 天内打开下面的链接查看并接受：\n\n${invite.url}` }
  }
  const who = company || 'a merchant workspace'
  const opening = invite.again
    ? `${who} has sent your invitation again: you are invited to join its workspace as ${role}.`
    : `${who} has invited you to join its workspace as ${role}.`
  return { subject: `Invitation to join ${who} (${role})`, text: `${opening} Open the link below within 7 days to review and accept:\n\n${invite.url}` }
}

/** Emails the invitation. When no email went out, the answer carries the link so the inviter can pass it on. */
export async function deliverTeamInvitation<T extends { readonly id: string; readonly email: string }>(
  request: Request,
  db: Db,
  session: AdminSession,
  kind: 'MEMBER_INVITE' | 'MEMBER_INVITE_RESEND',
  issued: { readonly inviteUrl: string; readonly dbRole: AssignableInviteRole; readonly invitation: T },
): Promise<{ readonly emailConfigured: boolean; readonly invitation: T & { readonly manualInviteUrl: string | null } }> {
  const mailSent =
    isVerificationMailConfigured() &&
    (await sendInviteMail(db, session, {
      kind,
      invitationId: issued.invitation.id,
      email: issued.invitation.email,
      ...(await inviteMailContent(db, session, {
        dbRole: issued.dbRole,
        url: `${publicUrl(request).origin}${issued.inviteUrl}`,
        again: kind === 'MEMBER_INVITE_RESEND',
      })),
    }))
  return { emailConfigured: mailSent, invitation: { ...issued.invitation, manualInviteUrl: mailSent ? null : issued.inviteUrl } }
}
