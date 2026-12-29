import type { Db } from '@platform/db'
import type { AssignableInviteRole } from '@platform/db-repositories/member-invite'
import en from '../app/invite/[token]/messages.en.json'
import zhCN from '../app/invite/[token]/messages.zh-CN.json'
import { sendInviteMail } from './invite-mail'
import { mailLocale } from './mail-locale'
import { configuredAdminOrigin } from './public-admin-origin'
import type { AdminSession } from './session'
import { isVerificationMailConfigured, sendMail } from './verification-mail'

const WEB_ADDRESS = /:\/\/|www\.|[a-z0-9-]\.(?!(?:ltd|limited|inc|llc|corp|co)\b)[a-z]{2,}/i

const oneLine = (value: string): string =>
  value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim()
    .slice(0, 120)

/** The company as the mail names it, or '' when its name reads as a web address: it is the merchant's own text in a platform mail. */
function companyName(row: { legal_name: string | null; display_name_zh: string | null } | undefined, locale: 'en' | 'zh-CN'): string {
  const names = locale === 'en' ? [row?.legal_name, row?.display_name_zh] : [row?.display_name_zh, row?.legal_name]
  const named = oneLine(names.find((name) => name?.trim()) ?? '')
  return WEB_ADDRESS.test(named) ? '' : named
}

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
  const company = companyName(rows[0], locale)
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
  db: Db,
  session: AdminSession,
  kind: 'MEMBER_INVITE' | 'MEMBER_INVITE_RESEND',
  issued: { readonly inviteUrl: string; readonly dbRole: AssignableInviteRole; readonly invitation: T },
): Promise<{ readonly emailConfigured: boolean; readonly invitation: T & { readonly manualInviteUrl: string | null } }> {
  // an invitation mail is its link: without the admin's address the inviter passes the link on instead
  const origin = configuredAdminOrigin()
  const mailSent =
    origin !== '' &&
    isVerificationMailConfigured() &&
    (await sendInviteMail(db, session, {
      kind,
      invitationId: issued.invitation.id,
      email: issued.invitation.email,
      ...(await inviteMailContent(db, session, {
        dbRole: issued.dbRole,
        url: `${origin}${issued.inviteUrl}`,
        again: kind === 'MEMBER_INVITE_RESEND',
      })),
    }))
  return { emailConfigured: mailSent, invitation: { ...issued.invitation, manualInviteUrl: mailSent ? null : issued.inviteUrl } }
}

export type RestoreMailOutcome = 'sent' | 'failed' | 'not_configured'

/** Tells a restored member, in the language on their account. Never fails the restore that has already happened. */
export async function deliverRestoreMail(db: Db, session: AdminSession, memberId: string): Promise<RestoreMailOutcome> {
  if (!isVerificationMailConfigured()) return 'not_configured'
  try {
    const { rows } = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ email: string | null; locale: string; role: AssignableInviteRole; legal_name: string | null; display_name_zh: string | null }>(
        `SELECT u.email, u.preferred_locale AS locale, m.role, t.legal_name, t.display_name_zh
           FROM membership m JOIN user_account u ON u.id = m.user_id JOIN tenant t ON t.id = m.tenant_id
          WHERE m.tenant_id = app_tenant_id() AND m.id = $1::uuid AND m.status = 'ACTIVE'`,
        [memberId],
      ),
    )
    const member = rows[0]
    if (!member?.email) return 'failed'
    const locale = member.locale === 'zh-CN' ? 'zh-CN' : 'en'
    const company = companyName(member, locale)
    const role = (locale === 'en' ? en : zhCN).roles[member.role]
    const origin = configuredAdminOrigin()
    const link = origin ? `\n\n${origin}/login` : ''
    const mail =
      locale === 'zh-CN'
        ? {
            subject: `您在 ${company || '一家商户'} 的访问权限已恢复`,
            text: `${company || '一家商户'} 已恢复您的访问权限，您的角色是“${role}”。请用这个邮箱登录商户后台。${link}`,
          }
        : {
            subject: `Your access to ${company || 'a merchant workspace'} is restored`,
            text: `${company || 'A merchant workspace'} has restored your access as ${role}. Sign in to the admin with this email address.${link}`,
          }
    return (await sendMail({ email: member.email, ...mail })) ? 'sent' : 'failed'
  } catch (error) {
    console.error('restore mail failed', memberId, error instanceof Error ? error.name : 'unknown')
    return 'failed'
  }
}
