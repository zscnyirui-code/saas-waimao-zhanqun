// ADM-SET 设置页面的服务端仓库（规格 docs/engineering/adm-set-spec.md 第 A 节）：成员与角色、单独授权、邀请、所有权转让、
// 支持人员代入、询盘设置与分配规则、通知偏好。所有读写经 asMember；租户号、用户号只取会话；SQL 一律参数化。
// 邀请令牌只存 SHA-256、明文只在 inviteMember 的返回值里出现一次；转让冷静期、代入时长、邀请有效期由数据库触发器计时（0110）。
import { createHash, randomBytes } from 'node:crypto'
import {
  AppError,
  accessOf,
  EVENTS,
  grantablePermissions,
  isPermission,
  NOTIFIABLE_EVENTS,
  PERMISSION_MATRIX,
  PERMISSIONS,
  type Permission,
  ROLES,
  type Role,
} from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { type AdminSessionLike, asMember, assertUuid, type CurrentMember, loadMember } from './member'

export const MEMBER_LIMIT = 10
export const INVITABLE_ROLES = ['ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as const
export const ASSIGNMENT_MODES = ['MANUAL', 'RULES', 'ROUND_ROBIN'] as const
export const R1_CHANNELS = ['WEB_PUSH', 'EMAIL'] as const
export const LATER_CHANNELS = ['WHATSAPP', 'TELEGRAM', 'WECHAT'] as const
const MAX_RULES = 100
const MAX_EVENTS_PER_SAVE = 50
const DEFAULT_CHANNELS = ['WEB_PUSH', 'EMAIL']
const DEFAULT_REMIND = 5
const DEFAULT_ESCALATE = 30

// ---------------------------------------------------------------- 共用

type Row = Record<string, unknown>
const toDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)))
const toDateOrNull = (v: unknown): Date | null => (v === null || v === undefined ? null : toDate(v))
const nameOf = (r: Row, prefix = ''): string => {
  const n = r[`${prefix}display_name`] as string | null
  if (n && n.trim()) return n
  const e = (r[`${prefix}email`] as string | null) ?? ''
  return e.split('@')[0] || '—'
}

function mapDbError(e: unknown): never {
  if (e instanceof AppError) throw e
  const code = (e as { code?: unknown })?.code
  const msg = e instanceof Error ? e.message : String(e)
  if (code === '42501') throw new AppError('forbidden', msg)
  if (code === '23505' || /duplicate key|unique constraint/i.test(msg)) throw new AppError('conflict', msg)
  if (code === '23514') {
    if (/violates check constraint/i.test(msg)) throw new AppError('invalid_input', msg)
    throw new AppError('precondition_failed', msg)
  }
  if (code === 'P0001') throw new AppError('precondition_failed', msg)
  if (code === '23503' || code === '22P02' || code === '23502' || code === '22007' || code === '22008') throw new AppError('invalid_input', msg)
  throw e
}

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    mapDbError(e)
  }
}

const run = <T>(db: Db, session: AdminSessionLike, fn: (tx: Tx) => Promise<T>) => guard(() => asMember(db, session, fn))

async function audit(tx: Tx, session: AdminSessionLike, action: string, targetType: string, targetId: string | null, metadata: Record<string, unknown> = {}) {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1::uuid, 'USER', $2::uuid, $3::text, $4::text, $5::uuid, $6::jsonb)`,
    [session.tenantId, session.userId, action, targetType, targetId, JSON.stringify(metadata)],
  )
}

async function manager(tx: Tx, session: AdminSessionLike, mode: 'read' | 'write'): Promise<CurrentMember> {
  // 写操作先对执行人自己的成员行加共享锁，与同时进行的降级、停用、转让完成串行（安全审查 P1），再读角色
  if (mode === 'write') await lockSelf(tx, session)
  const m = await loadMember(tx, session)
  const lv = accessOf(m, 'member.manage').level
  if (mode === 'write' ? lv !== 'write' : lv === 'none') throw new AppError('forbidden', `role ${m.role} lacks member.manage (${mode})`)
  return m
}

async function lockSelf(tx: Tx, session: AdminSessionLike): Promise<void> {
  await tx.query(`SELECT 1 FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid FOR SHARE`, [session.tenantId, session.userId])
}

/** 此人不再能管理成员（被移除、停用、降级）时，他发出的待接受邀请一并作废并审计（安全审查 C2） */
async function revokeInvitesBy(tx: Tx, session: AdminSessionLike, userId: string, reason: string): Promise<number> {
  const r = await tx.query<{ id: string }>(
    `UPDATE member_invite SET status = 'REVOKED' WHERE tenant_id = $1::uuid AND invited_by = $2::uuid AND status = 'PENDING' RETURNING id`,
    [session.tenantId, userId],
  )
  for (const x of r.rows) await audit(tx, session, 'member.invite_revoke', 'member_invite', x.id, { reason })
  return r.rows.length
}

function intIn(v: unknown, min: number, max: number, what: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new AppError('invalid_input', `${what} must be an integer ${min}..${max}`)
  return v
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
function emailOf(v: unknown, what = 'email'): string {
  if (typeof v !== 'string') throw new AppError('invalid_input', `${what} must be a string`)
  const e = v.trim().toLowerCase()
  if (e.length === 0 || e.length > 254 || !EMAIL_RE.test(e)) throw new AppError('invalid_input', `${what} is not a valid email`)
  return e
}

/**
 * 执行人只能指派不超出自己写权限的角色（安全审查 C1）：新角色有 W 的每一格，执行人本人也必须是 W。
 * 按现行矩阵，这只挡住“管理员指派财务”（财务对钱包、收款服务、退款、对账有写权限，管理员没有），所以财务只能由所有者指派。
 */
export function assignableRoles(actorRole: Role): Role[] {
  return INVITABLE_ROLES.filter((r) => {
    if (r === 'ADMIN' && actorRole !== 'OWNER') return false
    return PERMISSIONS.every((p) => PERMISSION_MATRIX[p].marks[r] !== 'W' || PERMISSION_MATRIX[p].marks[actorRole] === 'W')
  })
}

const ROLE_ORDER = (r: string) => (ROLES as readonly string[]).indexOf(r)

// ---------------------------------------------------------------- 0 能力

export async function settingsCapabilities(db: Db, session: AdminSessionLike): Promise<{ canManageMembers: boolean; isOwner: boolean; role: Role }> {
  return run(db, session, async (tx) => {
    const m = await loadMember(tx, session)
    return { canManageMembers: accessOf(m, 'member.manage').level === 'write', isOwner: m.role === 'OWNER', role: m.role }
  })
}

// ---------------------------------------------------------------- 1 成员列表

export interface MemberItem {
  membershipId: string
  userId: string
  name: string
  email: string
  role: Role
  status: 'ACTIVE' | 'SUSPENDED'
  joinedAt: Date
  isSelf: boolean
  grants: Permission[]
}

async function seatsUsed(tx: Tx, tenantId: string): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT (SELECT count(*) FROM membership WHERE tenant_id = $1::uuid)
          + (SELECT count(*) FROM member_invite WHERE tenant_id = $1::uuid AND status = 'PENDING' AND expires_at > now()) AS n`,
    [tenantId],
  )
  return Number(r.rows[0]?.n ?? 0)
}

export async function listMembers(db: Db, session: AdminSessionLike): Promise<{ items: MemberItem[]; limit: number; used: number }> {
  return run(db, session, async (tx) => {
    await manager(tx, session, 'read')
    const r = await tx.query<Row>(
      `SELECT m.id, m.user_id, m.role, m.status, m.created_at, u.display_name, u.email,
              COALESCE((SELECT array_agg(g.permission ORDER BY g.permission) FROM role_grant g
                         WHERE g.tenant_id = m.tenant_id AND g.membership_id = m.id AND g.revoked_at IS NULL), '{}') AS grants
         FROM membership m JOIN user_account u ON u.id = m.user_id
        WHERE m.tenant_id = $1::uuid`,
      [session.tenantId],
    )
    const items = r.rows
      .map((x) => ({
        membershipId: x.id as string,
        userId: x.user_id as string,
        name: nameOf(x),
        email: (x.email as string | null) ?? '',
        role: x.role as Role,
        status: x.status as 'ACTIVE' | 'SUSPENDED',
        joinedAt: toDate(x.created_at),
        isSelf: x.user_id === session.userId,
        grants: ((x.grants as string[] | null) ?? []).filter(isPermission),
      }))
      .sort((a, b) => ROLE_ORDER(a.role) - ROLE_ORDER(b.role) || a.joinedAt.getTime() - b.joinedAt.getTime())
    return { items, limit: MEMBER_LIMIT, used: await seatsUsed(tx, session.tenantId) }
  })
}

// ---------------------------------------------------------------- 2、3、4 邀请

export interface InviteItem {
  id: string
  email: string
  role: string
  invitedBy: { id: string; name: string } | null
  createdAt: Date
  expiresAt: Date
  expired: boolean
}

export async function listInvites(db: Db, session: AdminSessionLike): Promise<InviteItem[]> {
  return run(db, session, async (tx) => {
    await manager(tx, session, 'read')
    const r = await tx.query<Row>(
      `SELECT i.id, i.email, i.role, i.invited_by, i.created_at, i.expires_at, (i.expires_at <= now()) AS expired,
              u.display_name AS u_display_name, u.email AS u_email
         FROM member_invite i LEFT JOIN user_account u ON u.id = i.invited_by
        WHERE i.tenant_id = $1::uuid AND i.status = 'PENDING'
        ORDER BY i.created_at DESC`,
      [session.tenantId],
    )
    return r.rows.map((x) => ({
      id: x.id as string,
      email: x.email as string,
      role: x.role as string,
      invitedBy: x.invited_by ? { id: x.invited_by as string, name: nameOf(x, 'u_') } : null,
      createdAt: toDate(x.created_at),
      expiresAt: toDate(x.expires_at),
      expired: x.expired === true,
    }))
  })
}

export async function inviteMember(
  db: Db,
  session: AdminSessionLike,
  input: { email: unknown; role: unknown },
): Promise<{ id: string; token: string; expiresAt: Date }> {
  return run(db, session, async (tx) => {
    const me = await manager(tx, session, 'write')
    const email = emailOf(input?.email)
    const role = input?.role
    if (typeof role !== 'string' || !(INVITABLE_ROLES as readonly string[]).includes(role)) throw new AppError('invalid_input', 'role is not invitable')
    if (me.role !== 'OWNER' && role === 'ADMIN') throw new AppError('forbidden', 'only the owner can invite admins')
    if (!assignableRoles(me.role).includes(role as Role)) throw new AppError('forbidden', `role ${me.role} cannot assign ${role}`)
    // 同一租户的邀请串行化：上限与“同邮箱只有一张待接受的”都要在锁内核对
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [`member_invite:${session.tenantId}`])
    const dup = await tx.query(
      `SELECT 1 FROM membership m JOIN user_account u ON u.id = m.user_id WHERE m.tenant_id = $1::uuid AND lower(u.email) = $2::text`,
      [session.tenantId, email],
    )
    if (dup.rows.length > 0) throw new AppError('conflict', 'already a member')
    // 过期还没被标记的先标 EXPIRED，免得挡住新邀请
    await tx.query(
      `UPDATE member_invite SET status = 'EXPIRED' WHERE tenant_id = $1::uuid AND email = $2::text AND status = 'PENDING' AND expires_at <= now()`,
      [session.tenantId, email],
    )
    const pending = await tx.query(`SELECT 1 FROM member_invite WHERE tenant_id = $1::uuid AND email = $2::text AND status = 'PENDING'`, [
      session.tenantId,
      email,
    ])
    if (pending.rows.length > 0) throw new AppError('conflict', 'an invite is already pending for this email')
    if ((await seatsUsed(tx, session.tenantId)) >= MEMBER_LIMIT) throw new AppError('precondition_failed', `member limit ${MEMBER_LIMIT} reached`)
    const token = randomBytes(32).toString('base64url')
    const hash = createHash('sha256').update(token).digest()
    const r = await tx.query<{ id: string; expires_at: unknown }>(
      `INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by) VALUES ($1::uuid, $2::text, $3::text, $4::bytea, $5::uuid) RETURNING id, expires_at`,
      [session.tenantId, email, role, hash, session.userId],
    )
    const row = r.rows[0]
    if (!row) throw new AppError('internal', 'invite not created')
    await audit(tx, session, 'member.invite', 'member_invite', row.id, { role })
    return { id: row.id, token, expiresAt: toDate(row.expires_at) }
  })
}

export async function revokeInvite(db: Db, session: AdminSessionLike, id: unknown): Promise<void> {
  const inviteId = assertUuid(id)
  await run(db, session, async (tx) => {
    const me = await manager(tx, session, 'write')
    const r = await tx.query<{ status: string; role: string }>(
      `SELECT status, role FROM member_invite WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
      [session.tenantId, inviteId],
    )
    const row = r.rows[0]
    if (!row) throw new AppError('not_found', 'invite not found')
    // 管理员的邀请只归所有者管（安全审查 C3）
    if (row.role === 'ADMIN' && me.role !== 'OWNER') throw new AppError('forbidden', 'only the owner can revoke admin invites')
    if (row.status !== 'PENDING') throw new AppError('invalid_transition', `invite is ${row.status}`)
    await tx.query(`UPDATE member_invite SET status = 'REVOKED' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, inviteId])
    await audit(tx, session, 'member.invite_revoke', 'member_invite', inviteId)
  })
}

// ---------------------------------------------------------------- 5～9 成员管理

interface TargetMember {
  id: string
  userId: string
  role: Role
  status: string
}

/** 读目标成员并加锁；落实“管理员不能动所有者与其他管理员、谁都不能动自己” */
async function target(tx: Tx, session: AdminSessionLike, me: CurrentMember, membershipId: unknown): Promise<TargetMember> {
  const id = assertUuid(membershipId, 'membershipId')
  const r = await tx.query<Row>(`SELECT id, user_id, role, status FROM membership WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`, [
    session.tenantId,
    id,
  ])
  const row = r.rows[0]
  if (!row) throw new AppError('not_found', 'member not found')
  const t = { id: row.id as string, userId: row.user_id as string, role: row.role as Role, status: row.status as string }
  if (t.userId === session.userId) throw new AppError('invalid_input', 'you cannot change your own membership')
  if (t.role === 'OWNER') throw new AppError('forbidden', 'the owner can only change via ownership transfer')
  if (me.role !== 'OWNER' && t.role === 'ADMIN') throw new AppError('forbidden', 'only the owner can manage admins')
  return t
}

export async function changeRole(db: Db, session: AdminSessionLike, membershipId: unknown, role: unknown): Promise<{ revokedGrants: Permission[] }> {
  return run(db, session, async (tx) => {
    const me = await manager(tx, session, 'write')
    if (typeof role !== 'string' || !(INVITABLE_ROLES as readonly string[]).includes(role)) throw new AppError('invalid_input', 'role must be a non-owner role')
    const t = await target(tx, session, me, membershipId)
    if (me.role !== 'OWNER' && role === 'ADMIN') throw new AppError('forbidden', 'only the owner can make admins')
    if (!assignableRoles(me.role).includes(role as Role)) throw new AppError('forbidden', `role ${me.role} cannot assign ${role}`)
    if (t.role === role) throw new AppError('invalid_transition', 'role unchanged')
    const keep = grantablePermissions(role as Role)
    const g = await tx.query<{ permission: string }>(
      `UPDATE role_grant SET revoked_at = now(), revoked_by = $3::uuid
        WHERE tenant_id = $1::uuid AND membership_id = $2::uuid AND revoked_at IS NULL AND NOT (permission = ANY($4::text[]))
        RETURNING permission`,
      [session.tenantId, t.id, session.userId, keep],
    )
    await tx.query(`UPDATE membership SET role = $3::text WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, t.id, role])
    if (accessOf({ role: role as Role }, 'member.manage').level !== 'write') await revokeInvitesBy(tx, session, t.userId, 'inviter_demoted')
    const revokedGrants = g.rows.map((x) => x.permission).filter(isPermission)
    await audit(tx, session, 'member.role', 'membership', t.id, { from: t.role, to: role, revokedGrants })
    return { revokedGrants }
  })
}

export async function setMemberStatus(db: Db, session: AdminSessionLike, membershipId: unknown, status: unknown): Promise<void> {
  await run(db, session, async (tx) => {
    const me = await manager(tx, session, 'write')
    if (status !== 'ACTIVE' && status !== 'SUSPENDED') throw new AppError('invalid_input', 'status must be ACTIVE or SUSPENDED')
    const t = await target(tx, session, me, membershipId)
    if (t.status === status) throw new AppError('invalid_transition', `member is already ${status}`)
    await tx.query(
      `UPDATE membership SET status = $3::text, suspended_at = CASE WHEN $3::text = 'SUSPENDED' THEN now() ELSE NULL END
        WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [session.tenantId, t.id, status],
    )
    if (status === 'SUSPENDED') await revokeInvitesBy(tx, session, t.userId, 'inviter_suspended')
    await audit(tx, session, status === 'SUSPENDED' ? 'member.suspend' : 'member.reactivate', 'membership', t.id, { role: t.role })
  })
}

export async function removeMember(db: Db, session: AdminSessionLike, membershipId: unknown): Promise<{ unassignedInquiries: number }> {
  return run(db, session, async (tx) => {
    const me = await manager(tx, session, 'write')
    const t = await target(tx, session, me, membershipId)
    const open = await tx.query(
      `SELECT 1 FROM ownership_transfer WHERE tenant_id = $1::uuid AND to_user_id = $2::uuid AND status IN ('PENDING', 'COOLING_OFF')`,
      [session.tenantId, t.userId],
    )
    if (open.rows.length > 0) throw new AppError('precondition_failed', 'this member is receiving an ownership transfer; cancel it first')
    const u = await tx.query(
      `UPDATE inquiry SET assignee_id = NULL
        WHERE tenant_id = $1::uuid AND assignee_id = $2::uuid AND status NOT IN ('WON', 'LOST', 'SPAM') RETURNING id`,
      [session.tenantId, t.userId],
    )
    await revokeInvitesBy(tx, session, t.userId, 'inviter_removed')
    await tx.query(`DELETE FROM membership WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, t.id])
    await audit(tx, session, 'member.remove', 'membership', t.id, { role: t.role, unassignedInquiries: u.rows.length })
    return { unassignedInquiries: u.rows.length }
  })
}

export async function grantPermission(db: Db, session: AdminSessionLike, membershipId: unknown, permission: unknown): Promise<void> {
  await run(db, session, async (tx) => {
    const me = await manager(tx, session, 'write')
    const t = await target(tx, session, me, membershipId)
    if (!isPermission(permission) || !grantablePermissions(t.role).includes(permission))
      throw new AppError('invalid_input', `permission is not grantable to ${t.role}`)
    if (t.status !== 'ACTIVE') throw new AppError('precondition_failed', 'member is suspended')
    const ex = await tx.query(
      `SELECT 1 FROM role_grant WHERE tenant_id = $1::uuid AND membership_id = $2::uuid AND permission = $3::text AND revoked_at IS NULL`,
      [session.tenantId, t.id, permission],
    )
    if (ex.rows.length > 0) throw new AppError('invalid_transition', 'already granted')
    await tx.query(`INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by) VALUES ($1::uuid, $2::uuid, $3::text, $4::uuid)`, [
      session.tenantId,
      t.id,
      permission,
      session.userId,
    ])
    await audit(tx, session, 'member.grant', 'membership', t.id, { permission })
  })
}

export async function revokePermission(db: Db, session: AdminSessionLike, membershipId: unknown, permission: unknown): Promise<void> {
  await run(db, session, async (tx) => {
    const me = await manager(tx, session, 'write')
    const t = await target(tx, session, me, membershipId)
    if (!isPermission(permission)) throw new AppError('invalid_input', 'unknown permission')
    const r = await tx.query(
      `UPDATE role_grant SET revoked_at = now(), revoked_by = $4::uuid
        WHERE tenant_id = $1::uuid AND membership_id = $2::uuid AND permission = $3::text AND revoked_at IS NULL RETURNING id`,
      [session.tenantId, t.id, permission, session.userId],
    )
    if (r.rows.length === 0) throw new AppError('invalid_transition', 'not granted')
    await audit(tx, session, 'member.grant_revoke', 'membership', t.id, { permission })
  })
}

// ---------------------------------------------------------------- 10 权限矩阵

export type Mark = 'W' | 'R' | 'G' | '-'
export function permissionMatrix(): { permission: Permission; label: string; marks: Record<Role, Mark> }[] {
  return PERMISSIONS.map((p) => ({ permission: p, label: PERMISSION_MATRIX[p].label, marks: { ...PERMISSION_MATRIX[p].marks } as Record<Role, Mark> }))
}

// ---------------------------------------------------------------- 11～15 所有权转让

export interface TransferView {
  id: string
  kind: string
  from: { id: string; name: string }
  to: { id: string; name: string }
  status: 'PENDING' | 'COOLING_OFF'
  fromConfirmedAt: Date | null
  toConfirmedAt: Date | null
  coolingOffUntil: Date | null
  canAccept: boolean
  canComplete: boolean
  canCancel: boolean
  createdAt: Date
}

export async function getOwnershipTransfer(db: Db, session: AdminSessionLike): Promise<TransferView | null> {
  return run(db, session, async (tx) => {
    const me = await loadMember(tx, session)
    const r = await tx.query<Row>(
      `SELECT t.*, (t.cooling_off_until IS NOT NULL AND t.cooling_off_until <= now()) AS cooled,
              f.display_name AS f_display_name, f.email AS f_email, o.display_name AS o_display_name, o.email AS o_email
         FROM ownership_transfer t
         JOIN user_account f ON f.id = t.from_user_id
         JOIN user_account o ON o.id = t.to_user_id
        WHERE t.tenant_id = $1::uuid AND t.status IN ('PENDING', 'COOLING_OFF')`,
      [session.tenantId],
    )
    const x = r.rows[0]
    if (!x) return null
    const party = x.from_user_id === session.userId || x.to_user_id === session.userId
    const isManager = accessOf(me, 'member.manage').level === 'write'
    // 邮箱只给当事方和能管理成员的人：其余成员看不到由邮箱前缀拼出的名字（安全审查 C4）
    const nm = (prefix: string) => (party || isManager ? nameOf(x, prefix) : (x[`${prefix}display_name`] as string | null)?.trim() || '—')
    return {
      id: x.id as string,
      kind: x.kind as string,
      from: { id: x.from_user_id as string, name: nm('f_') },
      to: { id: x.to_user_id as string, name: nm('o_') },
      status: x.status as 'PENDING' | 'COOLING_OFF',
      fromConfirmedAt: toDateOrNull(x.from_confirmed_at),
      toConfirmedAt: toDateOrNull(x.to_confirmed_at),
      coolingOffUntil: toDateOrNull(x.cooling_off_until),
      canAccept: x.status === 'PENDING' && x.to_user_id === session.userId && x.to_confirmed_at === null,
      canComplete: x.status === 'COOLING_OFF' && x.cooled === true && party,
      canCancel: party || isManager,
      createdAt: toDate(x.created_at),
    }
  })
}

export async function startOwnershipTransfer(db: Db, session: AdminSessionLike, toMembershipId: unknown): Promise<string> {
  const mid = assertUuid(toMembershipId, 'toMembershipId')
  return run(db, session, async (tx) => {
    await lockSelf(tx, session)
    const me = await loadMember(tx, session)
    if (me.role !== 'OWNER') throw new AppError('forbidden', 'only the owner can transfer ownership')
    const r = await tx.query<Row>(`SELECT user_id, status FROM membership WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, mid])
    const to = r.rows[0]
    if (!to || to.status !== 'ACTIVE' || to.user_id === session.userId) throw new AppError('invalid_input', 'the new owner must be another active member')
    const open = await tx.query(`SELECT 1 FROM ownership_transfer WHERE tenant_id = $1::uuid AND status IN ('PENDING', 'COOLING_OFF')`, [session.tenantId])
    if (open.rows.length > 0) throw new AppError('conflict', 'a transfer is already in progress')
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO ownership_transfer (tenant_id, kind, from_user_id, to_user_id) VALUES ($1::uuid, 'TRANSFER', $2::uuid, $3::uuid) RETURNING id`,
      [session.tenantId, session.userId, to.user_id],
    )
    const id = ins.rows[0]?.id as string
    await audit(tx, session, 'ownership.transfer_start', 'ownership_transfer', id, { toUserId: to.user_id })
    return id
  })
}

async function transferRow(tx: Tx, session: AdminSessionLike, id: unknown): Promise<Row> {
  const tid = assertUuid(id)
  const r = await tx.query<Row>(
    `SELECT *, (cooling_off_until IS NOT NULL AND cooling_off_until <= now()) AS cooled FROM ownership_transfer WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
    [session.tenantId, tid],
  )
  const row = r.rows[0]
  if (!row) throw new AppError('not_found', 'transfer not found')
  return row
}

export async function acceptOwnershipTransfer(db: Db, session: AdminSessionLike, id: unknown): Promise<void> {
  await run(db, session, async (tx) => {
    await loadMember(tx, session)
    const t = await transferRow(tx, session, id)
    if (t.to_user_id !== session.userId) throw new AppError('forbidden', 'only the new owner can accept')
    if (t.status !== 'PENDING') throw new AppError('invalid_transition', `transfer is ${t.status}`)
    await tx.query(`UPDATE ownership_transfer SET to_confirmed_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, t.id])
    await tx.query(`UPDATE ownership_transfer SET status = 'COOLING_OFF' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, t.id])
    await audit(tx, session, 'ownership.transfer_accept', 'ownership_transfer', t.id as string)
  })
}

export async function completeOwnershipTransfer(db: Db, session: AdminSessionLike, id: unknown): Promise<void> {
  await run(db, session, async (tx) => {
    await loadMember(tx, session)
    const t = await transferRow(tx, session, id)
    if (t.from_user_id !== session.userId && t.to_user_id !== session.userId) throw new AppError('forbidden', 'only the two parties can complete')
    if (t.status !== 'COOLING_OFF') throw new AppError('invalid_transition', `transfer is ${t.status}`)
    if (t.cooled !== true) throw new AppError('precondition_failed', 'cooling-off period has not ended')
    const to = await tx.query<{ status: string }>(`SELECT status FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid FOR UPDATE`, [
      session.tenantId,
      t.to_user_id,
    ])
    if (to.rows[0]?.status !== 'ACTIVE') throw new AppError('precondition_failed', 'the new owner is no longer an active member')
    // 先降原所有者再升接手方：一个租户只能有一个所有者（唯一索引）
    await tx.query(`UPDATE membership SET role = 'ADMIN' WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND role = 'OWNER'`, [
      session.tenantId,
      t.from_user_id,
    ])
    await tx.query(`UPDATE membership SET role = 'OWNER' WHERE tenant_id = $1::uuid AND user_id = $2::uuid`, [session.tenantId, t.to_user_id])
    // 接手方成了所有者，原有的单独授权已无意义，一并撤销
    await tx.query(
      `UPDATE role_grant SET revoked_at = now(), revoked_by = $3::uuid
        WHERE tenant_id = $1::uuid AND revoked_at IS NULL
          AND membership_id = (SELECT id FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid)`,
      [session.tenantId, t.to_user_id, session.userId],
    )
    await tx.query(`UPDATE ownership_transfer SET status = 'COMPLETED' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, t.id])
    await audit(tx, session, 'ownership.transfer_complete', 'ownership_transfer', t.id as string, { fromUserId: t.from_user_id, toUserId: t.to_user_id })
  })
}

export async function cancelOwnershipTransfer(db: Db, session: AdminSessionLike, id: unknown): Promise<void> {
  await run(db, session, async (tx) => {
    const me = await loadMember(tx, session)
    const t = await transferRow(tx, session, id)
    const party = t.from_user_id === session.userId || t.to_user_id === session.userId
    if (!party && accessOf(me, 'member.manage').level !== 'write') throw new AppError('forbidden', 'not allowed to cancel this transfer')
    if (t.status !== 'PENDING' && t.status !== 'COOLING_OFF') throw new AppError('invalid_transition', `transfer is ${t.status}`)
    await tx.query(`UPDATE ownership_transfer SET status = 'CANCELLED', cancelled_by = $3::uuid WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
      session.tenantId,
      t.id,
      session.userId,
    ])
    await audit(tx, session, 'ownership.transfer_cancel', 'ownership_transfer', t.id as string)
  })
}

// ---------------------------------------------------------------- 16～18 支持人员代入

export interface SupportAccessItem {
  id: string
  staffName: string
  reason: string
  accessMode: string
  status: string
  requestedAt: Date
  decidedAt: Date | null
  expiresAt: Date | null
  endedAt: Date | null
  active: boolean
}

export async function listSupportAccess(db: Db, session: AdminSessionLike): Promise<SupportAccessItem[]> {
  return run(db, session, async (tx) => {
    await manager(tx, session, 'read')
    const r = await tx.query<Row>(
      `SELECT g.*, (g.status = 'APPROVED' AND g.expires_at > now()) AS active, u.display_name
         FROM support_access_grant g LEFT JOIN user_account u ON u.id = g.staff_user_id
        WHERE g.tenant_id = $1::uuid ORDER BY g.requested_at DESC LIMIT 20`,
      [session.tenantId],
    )
    return r.rows.map((x) => ({
      id: x.id as string,
      staffName: (x.display_name as string | null)?.trim() || '平台员工',
      reason: x.reason as string,
      accessMode: x.access_mode as string,
      status: x.status as string,
      requestedAt: toDate(x.requested_at),
      decidedAt: toDateOrNull(x.decided_at),
      expiresAt: toDateOrNull(x.expires_at),
      endedAt: toDateOrNull(x.ended_at),
      active: x.active === true,
    }))
  })
}

export async function decideSupportAccess(db: Db, session: AdminSessionLike, id: unknown, decision: unknown, opts: { minutes?: unknown } = {}): Promise<void> {
  const gid = assertUuid(id)
  if (decision !== 'APPROVE' && decision !== 'DENY') throw new AppError('invalid_input', 'decision must be APPROVE or DENY')
  const minutes = opts.minutes === undefined || opts.minutes === null ? 120 : intIn(opts.minutes, 1, 120, 'minutes')
  await run(db, session, async (tx) => {
    await manager(tx, session, 'write')
    const r = await tx.query<{ status: string }>(`SELECT status FROM support_access_grant WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`, [
      session.tenantId,
      gid,
    ])
    const row = r.rows[0]
    if (!row) throw new AppError('not_found', 'request not found')
    if (row.status !== 'REQUESTED') throw new AppError('invalid_transition', `request is ${row.status}`)
    if (decision === 'APPROVE') {
      await tx.query(
        `UPDATE support_access_grant SET status = 'APPROVED', consent_via = 'ADMIN_CONSOLE', decided_by = $3::uuid,
                expires_at = now() + make_interval(mins => $4::int)
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, gid, session.userId, minutes],
      )
      await audit(tx, session, 'support_access.approve', 'support_access_grant', gid, { minutes })
    } else {
      await tx.query(`UPDATE support_access_grant SET status = 'DENIED', decided_by = $3::uuid WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        session.tenantId,
        gid,
        session.userId,
      ])
      await audit(tx, session, 'support_access.deny', 'support_access_grant', gid)
    }
  })
}

export async function revokeSupportAccess(db: Db, session: AdminSessionLike, id: unknown): Promise<void> {
  const gid = assertUuid(id)
  await run(db, session, async (tx) => {
    await manager(tx, session, 'write')
    const r = await tx.query<{ status: string; live: boolean }>(
      `SELECT status, (expires_at IS NULL OR expires_at > now()) AS live FROM support_access_grant WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
      [session.tenantId, gid],
    )
    const row = r.rows[0]
    if (!row) throw new AppError('not_found', 'request not found')
    if (!(row.status === 'REQUESTED' || (row.status === 'APPROVED' && row.live))) throw new AppError('invalid_transition', `request is ${row.status}`)
    await tx.query(`UPDATE support_access_grant SET status = 'REVOKED', ended_by = $3::uuid WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
      session.tenantId,
      gid,
      session.userId,
    ])
    await audit(tx, session, 'support_access.revoke', 'support_access_grant', gid)
  })
}

// ---------------------------------------------------------------- 19～21 询盘设置

export interface InquirySettings {
  firstResponseTargetMinutes: number
  assignmentMode: (typeof ASSIGNMENT_MODES)[number]
  retentionMonths: number
  chatRetentionDays: number
  replyToEmail: string | null
  salesSeesOwnOnly: boolean
  sendingPaused: { at: Date; reason: string } | null
  dailySendLimit: number | null
}

async function readInquirySettings(tx: Tx, tenantId: string): Promise<InquirySettings> {
  const r = await tx.query<Row>(
    `SELECT t.sales_sees_own_inquiries_only, s.* FROM tenant t LEFT JOIN inquiry_setting s ON s.tenant_id = t.id WHERE t.id = $1::uuid`,
    [tenantId],
  )
  const x = r.rows[0] ?? {}
  return {
    firstResponseTargetMinutes: x.first_response_target_minutes == null ? 120 : Number(x.first_response_target_minutes),
    assignmentMode: ((x.assignment_mode as string | null) ?? 'MANUAL') as InquirySettings['assignmentMode'],
    retentionMonths: x.retention_months == null ? 12 : Number(x.retention_months),
    chatRetentionDays: x.chat_retention_days == null ? 90 : Number(x.chat_retention_days),
    replyToEmail: (x.reply_to_email as string | null) ?? null,
    salesSeesOwnOnly: x.sales_sees_own_inquiries_only === true,
    sendingPaused: x.sending_paused_at ? { at: toDate(x.sending_paused_at), reason: x.sending_pause_reason as string } : null,
    dailySendLimit: x.daily_send_limit == null ? null : Number(x.daily_send_limit),
  }
}

export async function getInquirySettings(db: Db, session: AdminSessionLike): Promise<InquirySettings> {
  return run(db, session, async (tx) => {
    await manager(tx, session, 'read')
    return readInquirySettings(tx, session.tenantId)
  })
}

export async function updateInquirySettings(
  db: Db,
  session: AdminSessionLike,
  patch: { firstResponseTargetMinutes?: unknown; assignmentMode?: unknown; retentionMonths?: unknown; chatRetentionDays?: unknown; replyToEmail?: unknown },
): Promise<void> {
  await run(db, session, async (tx) => {
    await manager(tx, session, 'write')
    const p = patch ?? {}
    const next: Record<string, unknown> = {}
    if (p.firstResponseTargetMinutes !== undefined)
      next.first_response_target_minutes = intIn(p.firstResponseTargetMinutes, 5, 10080, 'firstResponseTargetMinutes')
    if (p.assignmentMode !== undefined) {
      if (typeof p.assignmentMode !== 'string' || !(ASSIGNMENT_MODES as readonly string[]).includes(p.assignmentMode))
        throw new AppError('invalid_input', 'bad assignmentMode')
      next.assignment_mode = p.assignmentMode
    }
    if (p.retentionMonths !== undefined) next.retention_months = intIn(p.retentionMonths, 1, 60, 'retentionMonths')
    if (p.chatRetentionDays !== undefined) next.chat_retention_days = intIn(p.chatRetentionDays, 1, 90, 'chatRetentionDays')
    if (p.replyToEmail !== undefined) next.reply_to_email = p.replyToEmail === null || p.replyToEmail === '' ? null : emailOf(p.replyToEmail, 'replyToEmail')
    const keys = Object.keys(next)
    if (keys.length === 0) throw new AppError('invalid_input', 'nothing to update')
    const cur = await readInquirySettings(tx, session.tenantId)
    const curCols: Record<string, unknown> = {
      first_response_target_minutes: cur.firstResponseTargetMinutes,
      assignment_mode: cur.assignmentMode,
      retention_months: cur.retentionMonths,
      chat_retention_days: cur.chatRetentionDays,
      reply_to_email: cur.replyToEmail,
    }
    const changed = keys.filter((k) => curCols[k] !== next[k])
    if (changed.length === 0) throw new AppError('invalid_transition', 'settings unchanged')
    const vals = { ...curCols, ...next }
    await tx.query(
      `INSERT INTO inquiry_setting (tenant_id, first_response_target_minutes, assignment_mode, retention_months, chat_retention_days, reply_to_email)
       VALUES ($1::uuid, $2::int, $3::text, $4::int, $5::int, $6::text)
       ON CONFLICT (tenant_id) DO UPDATE SET first_response_target_minutes = EXCLUDED.first_response_target_minutes,
         assignment_mode = EXCLUDED.assignment_mode, retention_months = EXCLUDED.retention_months,
         chat_retention_days = EXCLUDED.chat_retention_days, reply_to_email = EXCLUDED.reply_to_email`,
      [session.tenantId, vals.first_response_target_minutes, vals.assignment_mode, vals.retention_months, vals.chat_retention_days, vals.reply_to_email],
    )
    await audit(tx, session, 'inquiry_settings.update', 'tenant', session.tenantId, { fields: changed })
  })
}

export async function setInquiryVisibility(db: Db, session: AdminSessionLike, salesSeesOwnOnly: unknown): Promise<void> {
  if (typeof salesSeesOwnOnly !== 'boolean') throw new AppError('invalid_input', 'salesSeesOwnOnly must be a boolean')
  await run(db, session, async (tx) => {
    await manager(tx, session, 'write')
    const r = await tx.query<{ v: boolean }>(`SELECT sales_sees_own_inquiries_only AS v FROM tenant WHERE id = $1::uuid FOR UPDATE`, [session.tenantId])
    if (r.rows[0]?.v === salesSeesOwnOnly) throw new AppError('invalid_transition', 'visibility unchanged')
    await tx.query(`UPDATE tenant SET sales_sees_own_inquiries_only = $2::boolean WHERE id = $1::uuid`, [session.tenantId, salesSeesOwnOnly])
    await audit(tx, session, 'inquiry_visibility.update', 'tenant', session.tenantId, { salesSeesOwnOnly })
  })
}

// ---------------------------------------------------------------- 22～25 分配规则

export interface AssignmentRuleItem {
  id: string
  position: number
  matchCountry: string | null
  matchCategory: { id: string; name: string } | null
  member: { membershipId: string; name: string; role: Role }
  enabled: boolean
  lastAssignedAt: Date | null
}

export async function listAssignmentRules(db: Db, session: AdminSessionLike): Promise<AssignmentRuleItem[]> {
  return run(db, session, async (tx) => {
    await manager(tx, session, 'read')
    const r = await tx.query<Row>(
      `SELECT r.*, c.name_zh AS category_name, m.role, u.display_name, u.email
         FROM inquiry_assignment_rule r
         JOIN membership m ON m.tenant_id = r.tenant_id AND m.id = r.membership_id
         JOIN user_account u ON u.id = m.user_id
         LEFT JOIN product_category c ON c.tenant_id = r.tenant_id AND c.id = r.match_category_id
        WHERE r.tenant_id = $1::uuid ORDER BY r.position, r.created_at`,
      [session.tenantId],
    )
    return r.rows.map((x) => ({
      id: x.id as string,
      position: Number(x.position),
      matchCountry: ((x.match_country as string | null) ?? null)?.trim() || null,
      matchCategory: x.match_category_id ? { id: x.match_category_id as string, name: (x.category_name as string | null) ?? '' } : null,
      member: { membershipId: x.membership_id as string, name: nameOf(x), role: x.role as Role },
      enabled: x.enabled === true,
      lastAssignedAt: toDateOrNull(x.last_assigned_at),
    }))
  })
}

export async function createAssignmentRule(
  db: Db,
  session: AdminSessionLike,
  input: { membershipId: unknown; matchCountry?: unknown; matchCategoryId?: unknown; position?: unknown },
): Promise<string> {
  return run(db, session, async (tx) => {
    await manager(tx, session, 'write')
    const mid = assertUuid(input?.membershipId, 'membershipId')
    const country =
      input.matchCountry === undefined || input.matchCountry === null || input.matchCountry === ''
        ? null
        : typeof input.matchCountry === 'string' && /^[A-Z]{2}$/.test(input.matchCountry)
          ? input.matchCountry
          : (() => {
              throw new AppError('invalid_input', 'matchCountry must be two upper-case letters')
            })()
    const category =
      input.matchCategoryId === undefined || input.matchCategoryId === null || input.matchCategoryId === ''
        ? null
        : assertUuid(input.matchCategoryId, 'matchCategoryId')
    const m = await tx.query<{ role: string; status: string }>(`SELECT role, status FROM membership WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
      session.tenantId,
      mid,
    ])
    const mem = m.rows[0]
    if (!mem || mem.status !== 'ACTIVE' || accessOf({ role: mem.role as Role }, 'inquiry.reply').level !== 'write')
      throw new AppError('invalid_input', 'the member must be active and able to reply to inquiries')
    if (category) {
      const c = await tx.query(`SELECT 1 FROM product_category WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, category])
      if (c.rows.length === 0) throw new AppError('invalid_input', 'category not found')
    }
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [`inquiry_rule:${session.tenantId}`])
    const cnt = await tx.query<{ n: string; maxpos: number | null }>(
      `SELECT count(*) AS n, max(position) AS maxpos FROM inquiry_assignment_rule WHERE tenant_id = $1::uuid`,
      [session.tenantId],
    )
    if (Number(cnt.rows[0]?.n ?? 0) >= MAX_RULES) throw new AppError('precondition_failed', `at most ${MAX_RULES} rules`)
    const position =
      input.position === undefined || input.position === null ? Math.min(999, (cnt.rows[0]?.maxpos ?? -10) + 10) : intIn(input.position, 0, 999, 'position')
    const r = await tx.query<{ id: string }>(
      `INSERT INTO inquiry_assignment_rule (tenant_id, position, match_country, match_category_id, membership_id)
       VALUES ($1::uuid, $2::int, $3::char(2), $4::uuid, $5::uuid) RETURNING id`,
      [session.tenantId, position, country, category, mid],
    )
    const id = r.rows[0]?.id as string
    await audit(tx, session, 'inquiry_rule.create', 'inquiry_assignment_rule', id, { position })
    return id
  })
}

export async function updateAssignmentRule(db: Db, session: AdminSessionLike, id: unknown, patch: { enabled?: unknown; position?: unknown }): Promise<void> {
  const rid = assertUuid(id)
  await run(db, session, async (tx) => {
    await manager(tx, session, 'write')
    const p = patch ?? {}
    if (p.enabled === undefined && p.position === undefined) throw new AppError('invalid_input', 'nothing to update')
    if (p.enabled !== undefined && typeof p.enabled !== 'boolean') throw new AppError('invalid_input', 'enabled must be a boolean')
    const position = p.position === undefined ? undefined : intIn(p.position, 0, 999, 'position')
    const r = await tx.query<{ enabled: boolean; position: number }>(
      `SELECT enabled, position FROM inquiry_assignment_rule WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
      [session.tenantId, rid],
    )
    const cur = r.rows[0]
    if (!cur) throw new AppError('not_found', 'rule not found')
    const enabled = p.enabled === undefined ? cur.enabled : (p.enabled as boolean)
    const pos = position === undefined ? Number(cur.position) : position
    if (enabled === cur.enabled && pos === Number(cur.position)) throw new AppError('invalid_transition', 'rule unchanged')
    await tx.query(`UPDATE inquiry_assignment_rule SET enabled = $3::boolean, position = $4::int WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
      session.tenantId,
      rid,
      enabled,
      pos,
    ])
    const fields = [enabled !== cur.enabled ? 'enabled' : null, pos !== Number(cur.position) ? 'position' : null].filter(Boolean)
    await audit(tx, session, 'inquiry_rule.update', 'inquiry_assignment_rule', rid, { fields })
  })
}

export async function deleteAssignmentRule(db: Db, session: AdminSessionLike, id: unknown): Promise<void> {
  const rid = assertUuid(id)
  await run(db, session, async (tx) => {
    await manager(tx, session, 'write')
    const r = await tx.query(`DELETE FROM inquiry_assignment_rule WHERE tenant_id = $1::uuid AND id = $2::uuid RETURNING id`, [session.tenantId, rid])
    if (r.rows.length === 0) throw new AppError('not_found', 'rule not found')
    await audit(tx, session, 'inquiry_rule.delete', 'inquiry_assignment_rule', rid)
  })
}

// ---------------------------------------------------------------- 26～29 通知偏好

const EVENT_GROUP: [string, string][] = [
  ['inquiry.', 'inquiry'],
  ['quote.', 'payment'],
  ['payment.', 'payment'],
  ['social.', 'social'],
  ['autopilot.', 'social'],
  ['content_plan.', 'social'],
  ['post.', 'social'],
  ['site.', 'site'],
  ['domain.', 'site'],
  ['certificate.', 'site'],
  ['wallet.', 'wallet'],
  ['budget.', 'wallet'],
  ['refund_request.', 'wallet'],
]
export const EVENT_GROUPS = ['inquiry', 'payment', 'social', 'site', 'wallet', 'account'] as const

export function notificationEvents(): { eventType: string; description: string; group: (typeof EVENT_GROUPS)[number] }[] {
  return NOTIFIABLE_EVENTS.map((t) => ({
    eventType: t,
    description: EVENTS[t].description,
    group: (EVENT_GROUP.find(([p]) => t.startsWith(p))?.[1] ?? 'account') as (typeof EVENT_GROUPS)[number],
  }))
}

const isNotifiable = (v: unknown): v is string => typeof v === 'string' && (NOTIFIABLE_EVENTS as readonly string[]).includes(v)

function channelsOf(v: unknown, what = 'channels'): string[] {
  if (!Array.isArray(v) || v.length > R1_CHANNELS.length) throw new AppError('invalid_input', `${what} must be an array of WEB_PUSH / EMAIL`)
  const seen = new Set<string>()
  for (const c of v) {
    if (typeof c !== 'string' || !(R1_CHANNELS as readonly string[]).includes(c) || seen.has(c))
      throw new AppError('invalid_input', `${what} has a bad channel`)
    seen.add(c)
  }
  return R1_CHANNELS.filter((c) => seen.has(c))
}

function minuteOf(v: unknown, what: string): number {
  if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw new AppError('invalid_input', `${what} must be HH:MM`)
  return Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5))
}
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

let TZ: Set<string> | null = null
function timeZoneOf(v: unknown): string {
  if (typeof v !== 'string') throw new AppError('invalid_input', 'timeZone must be a string')
  TZ ??= new Set(Intl.supportedValuesOf('timeZone'))
  if (!TZ.has(v) && v !== 'UTC') throw new AppError('invalid_input', 'unknown time zone')
  return v
}

export interface MyNotificationPrefs {
  timeZone: string
  defaults: { channels: string[]; digest: boolean; quiet: { start: string; end: string } | null }
  events: { eventType: string; channels: string[] | null; digest: boolean | null }[]
  tenant: { channels: string[] | null; inquiryRemindMinutes: number; inquiryEscalateMinutes: number }
}

export async function getMyNotificationPrefs(db: Db, session: AdminSessionLike): Promise<MyNotificationPrefs> {
  return (await getMyNotificationForm(db, session)).prefs
}

// 服务端提交需要知道每列取消个人覆盖后会继承什么；不从浏览器接收这份基线。
export async function getMyNotificationForm(db: Db, session: AdminSessionLike) {
  return run(db, session, async (tx) => {
    await loadMember(tx, session)
    const tz = await tx.query<{ u: string | null; t: string | null }>(
      `SELECT (SELECT time_zone FROM user_account WHERE id = $2::uuid) AS u, (SELECT time_zone FROM tenant WHERE id = $1::uuid) AS t`,
      [session.tenantId, session.userId],
    )
    const r = await tx.query<Row>(
      `SELECT user_id, event_type, channels, digest, quiet_start_minute, quiet_end_minute, inquiry_remind_minutes, inquiry_escalate_minutes
         FROM notification_pref WHERE tenant_id = $1::uuid AND (user_id = $2::uuid OR user_id IS NULL)`,
      [session.tenantId, session.userId],
    )
    const mine = r.rows.filter((x) => x.user_id === session.userId)
    const tenantRow = r.rows.find((x) => x.user_id === null && x.event_type === '*')
    const myDefault = mine.find((x) => x.event_type === '*')
    const byEvent = new Map(mine.filter((x) => x.event_type !== '*').map((x) => [x.event_type as string, x]))
    const tenantEvents = new Map(r.rows.filter((x) => x.user_id === null && x.event_type !== '*').map((x) => [x.event_type as string, x]))
    const qs = myDefault?.quiet_start_minute
    const inherited = new Map<string, { channels: string[]; digest: boolean }>()
    const prefs: MyNotificationPrefs = {
      timeZone: tz.rows[0]?.u ?? tz.rows[0]?.t ?? 'UTC',
      defaults: {
        channels: (myDefault?.channels as string[] | null) ?? (tenantRow?.channels as string[] | null) ?? [...DEFAULT_CHANNELS],
        digest: (myDefault?.digest ?? tenantRow?.digest) === true,
        quiet: qs == null ? null : { start: hhmm(Number(qs)), end: hhmm(Number(myDefault?.quiet_end_minute)) },
      },
      events: NOTIFIABLE_EVENTS.map((t) => {
        const x = byEvent.get(t)
        // 与有效偏好读取一致，逐列取本人事件、本人默认、租户事件、租户默认。[] 和 false 不是空值。
        const tenantEvent = tenantEvents.get(t)
        const eventChannels = myDefault?.channels == null ? (tenantEvent?.channels as string[] | null) : null
        const eventDigest = myDefault?.digest == null ? (tenantEvent?.digest as boolean | null) : null
        inherited.set(t, {
          channels: (myDefault?.channels as string[] | null) ?? eventChannels ?? (tenantRow?.channels as string[] | null) ?? [...DEFAULT_CHANNELS],
          digest: (myDefault?.digest ?? eventDigest ?? tenantRow?.digest) === true,
        })
        return {
          eventType: t,
          channels: (x?.channels as string[] | null) ?? eventChannels ?? null,
          digest: (x?.digest as boolean | null) ?? eventDigest ?? null,
        }
      }),
      tenant: {
        channels: (tenantRow?.channels as string[] | null | undefined) ?? null,
        inquiryRemindMinutes: tenantRow?.inquiry_remind_minutes == null ? DEFAULT_REMIND : Number(tenantRow.inquiry_remind_minutes),
        inquiryEscalateMinutes: tenantRow?.inquiry_escalate_minutes == null ? DEFAULT_ESCALATE : Number(tenantRow.inquiry_escalate_minutes),
      },
    }
    return { prefs, inherited }
  })
}

type DefaultsInput = { channels?: unknown; digest?: unknown; quiet?: unknown }

export async function saveMyNotificationPrefs(
  db: Db,
  session: AdminSessionLike,
  input: { defaults?: DefaultsInput; events?: unknown; timeZone?: unknown },
): Promise<void> {
  const inp = input ?? {}
  // 先把入参全部校验完，再开事务
  let def: { channels: string[] | null | undefined; digest: boolean | null | undefined; quiet: { s: number; e: number } | null | undefined } | null = null
  if (inp.defaults !== undefined) {
    const d = inp.defaults
    if (d === null || typeof d !== 'object') throw new AppError('invalid_input', 'defaults must be an object')
    const channels = d.channels === undefined ? undefined : d.channels === null ? null : channelsOf(d.channels)
    if (d.digest !== undefined && d.digest !== null && typeof d.digest !== 'boolean') throw new AppError('invalid_input', 'digest must be a boolean')
    let quiet: { s: number; e: number } | null | undefined
    if (d.quiet === undefined) quiet = undefined
    else if (d.quiet === null) quiet = null
    else {
      const q = d.quiet as { start?: unknown; end?: unknown }
      if (typeof q !== 'object') throw new AppError('invalid_input', 'quiet must be an object')
      const s = minuteOf(q.start, 'quiet.start')
      const e = minuteOf(q.end, 'quiet.end')
      if (s === e) throw new AppError('invalid_input', 'quiet start and end must differ')
      quiet = { s, e }
    }
    def = { channels, digest: d.digest as boolean | null | undefined, quiet }
  }
  let events: { eventType: string; channels: string[] | null | undefined; digest: boolean | null | undefined }[] = []
  if (inp.events !== undefined) {
    if (!Array.isArray(inp.events) || inp.events.length > MAX_EVENTS_PER_SAVE)
      throw new AppError('invalid_input', `events must be an array of at most ${MAX_EVENTS_PER_SAVE}`)
    const seen = new Set<string>()
    events = inp.events.map((x: unknown) => {
      const e = x as { eventType?: unknown; channels?: unknown; digest?: unknown }
      if (!e || typeof e !== 'object' || !isNotifiable(e.eventType)) throw new AppError('invalid_input', 'unknown event type')
      if (seen.has(e.eventType)) throw new AppError('invalid_input', 'duplicate event type')
      seen.add(e.eventType)
      if (e.digest !== undefined && e.digest !== null && typeof e.digest !== 'boolean') throw new AppError('invalid_input', 'digest must be a boolean')
      return {
        eventType: e.eventType,
        channels: e.channels == null ? e.channels : channelsOf(e.channels),
        digest: e.digest as boolean | null | undefined,
      }
    })
  }
  const tz = inp.timeZone === undefined ? undefined : timeZoneOf(inp.timeZone)
  if (def === null && events.length === 0 && tz === undefined) throw new AppError('invalid_input', 'nothing to save')

  await run(db, session, async (tx) => {
    await loadMember(tx, session)
    if (tz !== undefined) await tx.query(`UPDATE user_account SET time_zone = $2::text WHERE id = $1::uuid`, [session.userId, tz])
    if (def) {
      const cur = await tx.query<Row>(`SELECT * FROM notification_pref WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND event_type = '*'`, [
        session.tenantId,
        session.userId,
      ])
      const c = cur.rows[0]
      const channels = def.channels === undefined ? ((c?.channels as string[] | null) ?? null) : def.channels
      const digest = def.digest === undefined ? ((c?.digest as boolean | null) ?? null) : def.digest
      const qs = def.quiet === undefined ? ((c?.quiet_start_minute as number | null) ?? null) : (def.quiet?.s ?? null)
      const qe = def.quiet === undefined ? ((c?.quiet_end_minute as number | null) ?? null) : (def.quiet?.e ?? null)
      if (channels === null && digest === null && qs === null) {
        await tx.query(`DELETE FROM notification_pref WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND event_type = '*'`, [
          session.tenantId,
          session.userId,
        ])
      } else {
        await tx.query(
          `INSERT INTO notification_pref (tenant_id, user_id, event_type, channels, digest, quiet_start_minute, quiet_end_minute, updated_by)
           VALUES ($1::uuid, $2::uuid, '*', $3::text[], $4::boolean, $5::smallint, $6::smallint, $2::uuid)
           ON CONFLICT (tenant_id, user_id, event_type) DO UPDATE SET channels = EXCLUDED.channels, digest = EXCLUDED.digest,
             quiet_start_minute = EXCLUDED.quiet_start_minute, quiet_end_minute = EXCLUDED.quiet_end_minute, updated_by = EXCLUDED.updated_by`,
          [session.tenantId, session.userId, channels, digest, qs, qe],
        )
      }
    }
    for (const e of events) {
      if (e.channels === undefined && e.digest === undefined) continue
      const keys = [session.tenantId, session.userId, e.eventType]
      if (e.channels == null && e.digest == null) {
        // null 清除这一列；未传的列不动。行不能全空，清除最后一个覆盖时直接删除。
        const args = [...keys, e.channels !== undefined, e.digest !== undefined]
        await tx.query(
          `DELETE FROM notification_pref WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND event_type = $3::text
             AND ($4::boolean OR channels IS NULL) AND ($5::boolean OR digest IS NULL)`,
          args,
        )
        if (e.channels === undefined || e.digest === undefined) {
          await tx.query(
            `UPDATE notification_pref SET channels = CASE WHEN $4::boolean THEN NULL ELSE channels END,
               digest = CASE WHEN $5::boolean THEN NULL ELSE digest END, updated_by = $2::uuid
             WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND event_type = $3::text
               AND (($4::boolean AND digest IS NOT NULL) OR ($5::boolean AND channels IS NOT NULL))`,
            args,
          )
        }
      } else {
        await tx.query(
          `INSERT INTO notification_pref (tenant_id, user_id, event_type, channels, digest, updated_by)
           VALUES ($1::uuid, $2::uuid, $3::text, $4::text[], $5::boolean, $2::uuid)
           ON CONFLICT (tenant_id, user_id, event_type) DO UPDATE SET
             channels = CASE WHEN $6::boolean THEN EXCLUDED.channels ELSE notification_pref.channels END,
             digest = CASE WHEN $7::boolean THEN EXCLUDED.digest ELSE notification_pref.digest END, updated_by = EXCLUDED.updated_by`,
          [...keys, e.channels ?? null, e.digest ?? null, e.channels !== undefined, e.digest !== undefined],
        )
      }
    }
  })
}

export async function saveNotificationDefaults(
  db: Db,
  session: AdminSessionLike,
  input: { channels?: unknown; inquiryRemindMinutes?: unknown; inquiryEscalateMinutes?: unknown },
): Promise<void> {
  const inp = input ?? {}
  if (inp.channels === undefined && inp.inquiryRemindMinutes === undefined && inp.inquiryEscalateMinutes === undefined)
    throw new AppError('invalid_input', 'nothing to save')
  const channels = inp.channels === undefined ? undefined : inp.channels === null ? null : channelsOf(inp.channels)
  const remind =
    inp.inquiryRemindMinutes === undefined
      ? undefined
      : inp.inquiryRemindMinutes === null
        ? null
        : intIn(inp.inquiryRemindMinutes, 1, 1440, 'inquiryRemindMinutes')
  const escalate =
    inp.inquiryEscalateMinutes === undefined
      ? undefined
      : inp.inquiryEscalateMinutes === null
        ? null
        : intIn(inp.inquiryEscalateMinutes, 1, 10080, 'inquiryEscalateMinutes')
  await run(db, session, async (tx) => {
    await manager(tx, session, 'write')
    const cur = await tx.query<Row>(`SELECT * FROM notification_pref WHERE tenant_id = $1::uuid AND user_id IS NULL AND event_type = '*' FOR UPDATE`, [
      session.tenantId,
    ])
    const c = cur.rows[0]
    const ch = channels === undefined ? ((c?.channels as string[] | null) ?? null) : channels
    const rm = remind === undefined ? ((c?.inquiry_remind_minutes as number | null) ?? null) : remind
    const es = escalate === undefined ? ((c?.inquiry_escalate_minutes as number | null) ?? null) : escalate
    if ((es ?? DEFAULT_ESCALATE) < (rm ?? DEFAULT_REMIND)) throw new AppError('invalid_input', 'escalation must not be earlier than the reminder')
    // Other modules also own digest and quiet hours on this same defaults row.
    if (ch === null && rm === null && es === null && c?.digest == null && c?.quiet_start_minute == null) {
      await tx.query(`DELETE FROM notification_pref WHERE tenant_id = $1::uuid AND user_id IS NULL AND event_type = '*'`, [session.tenantId])
    } else if (c) {
      await tx.query(
        `UPDATE notification_pref SET channels = $2::text[], inquiry_remind_minutes = $3::int, inquiry_escalate_minutes = $4::int, updated_by = $5::uuid
          WHERE tenant_id = $1::uuid AND user_id IS NULL AND event_type = '*'`,
        [session.tenantId, ch, rm, es, session.userId],
      )
    } else {
      await tx.query(
        `INSERT INTO notification_pref (tenant_id, user_id, event_type, channels, inquiry_remind_minutes, inquiry_escalate_minutes, updated_by)
         VALUES ($1::uuid, NULL, '*', $2::text[], $3::int, $4::int, $5::uuid)`,
        [session.tenantId, ch, rm, es, session.userId],
      )
    }
    const fields = [
      channels !== undefined ? 'channels' : null,
      remind !== undefined ? 'inquiryRemindMinutes' : null,
      escalate !== undefined ? 'inquiryEscalateMinutes' : null,
    ].filter(Boolean)
    await audit(tx, session, 'notification_defaults.update', 'tenant', session.tenantId, { fields })
  })
}

/** 分配规则表单里的品类下拉（本租户的产品品类，最多 200 个） */
export async function listRuleCategories(db: Db, session: AdminSessionLike): Promise<{ id: string; name: string }[]> {
  return run(db, session, async (tx) => {
    await manager(tx, session, 'read')
    const r = await tx.query<{ id: string; name_zh: string }>(
      `SELECT id, name_zh FROM product_category WHERE tenant_id = $1::uuid ORDER BY name_zh LIMIT 200`,
      [session.tenantId],
    )
    return r.rows.map((x) => ({ id: x.id, name: x.name_zh }))
  })
}
