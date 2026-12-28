// A2-03：受邀邮箱还没有任何工作区时，验证码通过即加入邀请方工作区，不另开一个属于自己的空工作区。
import { createHash, randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { isSafeInviteToken } from '../app/invite/[token]/invite-accept-model'

export interface AcceptedInvite {
  readonly ok?: boolean
  readonly inviteId?: string
  readonly tenantId?: string
  readonly membershipId?: string
  readonly role?: string
}

export async function recordInviteAccepted(db: Db, userId: string, invite: AcceptedInvite): Promise<void> {
  const { tenantId, inviteId } = invite
  if (!invite.ok || !tenantId || !inviteId) return
  await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'USER', $2::uuid, 'member.invite_accepted', 'member_invite', $3::uuid, $4::jsonb)`,
      [tenantId, userId, inviteId, JSON.stringify({ membershipId: invite.membershipId ?? null, role: invite.role ?? null })],
    )
  })
}

/** 登录页带着 /invite/<token> 回跳时取出令牌，其余一律返回 null */
export function inviteTokenFromPath(path: string | null | undefined): string | null {
  const token = /^\/invite\/([^/?#]+)/.exec(path ?? '')?.[1]
  return token && isSafeInviteToken(token) ? token : null
}

class InviteNotAccepted extends Error {}

/**
 * 调用方必须已经用验证码核实过 email。账号与成员关系在同一事务里建立：
 * 邀请过期、邮箱不符或席位已满时整笔回滚，不留下没有工作区的账号。
 */
export async function joinInvitedWorkspace(db: Db, email: string, token: string, locale = 'zh-CN'): Promise<boolean> {
  const existing = await db.asAuth({ lookup: { email } }, async (tx) => {
    const res = await tx.query<{ id: string }>('SELECT id FROM user_account WHERE lower(email) = $1 LIMIT 1', [email])
    return res.rows[0]?.id ?? null
  })
  const userId = existing ?? randomUUID()
  try {
    const accepted = await db.asAuth({ userId, lookup: { email } }, async (tx) => {
      if (!existing) {
        await tx.query('INSERT INTO user_account (id, email, display_name, preferred_locale, email_verified_at) VALUES ($1::uuid, $2, $3, $4, now())', [
          userId,
          email,
          (email.split('@')[0] || email).slice(0, 80),
          // mails go out in the language of the page they joined on
          locale,
        ])
      }
      const res = await tx.query<{ payload: AcceptedInvite }>('SELECT a2_accept_member_invite_by_token($1::bytea) AS payload', [
        createHash('sha256').update(token, 'utf8').digest(),
      ])
      const payload = res.rows[0]?.payload
      if (!payload?.ok) throw new InviteNotAccepted()
      return payload
    })
    await recordInviteAccepted(db, userId, accepted)
    return true
  } catch (error) {
    if (error instanceof InviteNotAccepted) return false
    throw error
  }
}
