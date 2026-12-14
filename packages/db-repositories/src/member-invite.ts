// A2-03 / A2-09 / A5-15 / I3-06 / R-035 / R-038 / R-061：
// 由获授权的同租户在任 MEMBER 在 PostgreSQL 同一事务内签发普通邮箱邀请（仅存 32 字节 SHA-256 摘要，不落盘或打印明文令牌）并写入脱敏审计。

import { createHash, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import { AppError, canAssignRole, isRole, type Role } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertUuidInput, insertAuditLog, toIsoTimestamp } from './helpers.ts'

/** R-061 / A5-15：tenant.free_limit_members 为空时的平台默认在任成员上限 */
export const DEFAULT_FREE_LIMIT_MEMBERS = 10

export const ASSIGNABLE_INVITE_ROLES = ['ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as const
export type AssignableInviteRole = (typeof ASSIGNABLE_INVITE_ROLES)[number]

export interface IssueMemberInviteInput {
  readonly email: string
  readonly role: AssignableInviteRole
}

export interface IssueMemberInviteContext {
  readonly tenantId: string
  readonly userId: string
  readonly ip?: string | null
}

export interface PersistedMemberInvite {
  readonly id: string
  readonly tenantId: string
  readonly email: string
  readonly role: AssignableInviteRole
  readonly invitedByUserId: string
  readonly status: 'PENDING'
  readonly createdAtIso: string
  readonly expiresAtIso: string
}

export type IssueMemberInviteResult =
  | {
      readonly created: true
      readonly invite: PersistedMemberInvite
      readonly token: string
    }
  | {
      readonly created: false
      readonly invite: PersistedMemberInvite
      readonly token: null
    }

interface SqlInviteRow {
  readonly id: string
  readonly tenant_id: string
  readonly email: string
  readonly role: AssignableInviteRole
  readonly invited_by: string
  readonly status: 'PENDING'
  readonly created_at: Date | string
  readonly expires_at: Date | string
  readonly is_expired?: boolean
}

const MAX_EMAIL_LENGTH = 254
const STRICT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function validateInviteInput(input: IssueMemberInviteInput): { email: string; role: AssignableInviteRole } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError('invalid_input', '邀请参数必须是对象')
  }
  const record = input as unknown as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== 2 || !Object.hasOwn(record, 'email') || !Object.hasOwn(record, 'role')) {
    throw new AppError('invalid_input', '邀请参数只接受 email 与 role')
  }

  const rawRole = record.role
  if (!isRole(rawRole)) {
    throw new AppError('invalid_input', '未知的成员角色')
  }
  if (rawRole === 'OWNER') {
    throw new AppError('forbidden', '所有者角色不能经由普通邀请分配')
  }

  const rawEmail = record.email
  if (
    typeof rawEmail !== 'string' ||
    rawEmail.length === 0 ||
    rawEmail.length > MAX_EMAIL_LENGTH ||
    rawEmail !== rawEmail.trim() ||
    !STRICT_EMAIL_RE.test(rawEmail)
  ) {
    throw new AppError('invalid_input', '受邀邮箱格式不合法')
  }

  return {
    email: rawEmail.toLowerCase(),
    role: rawRole,
  }
}

function validateOptionalIp(ip: string | null | undefined): string | null {
  if (ip === undefined || ip === null) return null
  if (typeof ip !== 'string' || ip.length === 0 || ip !== ip.trim() || isIP(ip) === 0) {
    throw new AppError('invalid_input', '客户端来源 IP 格式不合法')
  }
  return ip
}

function mapPersistedInvite(row: SqlInviteRow): PersistedMemberInvite {
  const createdAtIso = toIsoTimestamp(row.created_at)
  const expiresAtIso = toIsoTimestamp(row.expires_at)
  if (!createdAtIso || !expiresAtIso) {
    throw new AppError('internal', '邀请时间戳缺失')
  }
  return {
    id: row.id,
    tenantId: row.tenant_id,
    email: row.email,
    role: row.role,
    invitedByUserId: row.invited_by,
    status: 'PENDING',
    createdAtIso,
    expiresAtIso,
  }
}

/**
 * 在已有 MEMBER 事务内核验权限、成员关系、席位限额并签发 7 天有效期的 PENDING 邮箱邀请与单条脱敏审计。
 * 若相同邮箱与相同角色的未过期 PENDING 邀请已存在，则幂等返回 created: false 且不回吐历史令牌、不增写审计。
 */
export async function issueMemberInviteInTx(tx: Tx, input: IssueMemberInviteInput, opts?: { readonly ip?: string | null }): Promise<IssueMemberInviteResult> {
  if (tx.role !== 'app_user' || !tx.tenantId || !tx.userId) {
    throw new AppError('forbidden', '需要已认证的同租户在任成员读写事务')
  }
  const normalizedIp = validateOptionalIp(opts?.ip)
  const { email, role } = validateInviteInput(input)

  const sessionState = (
    await tx.query<{ ro: string | null; initiator: string | null }>("SELECT current_setting('transaction_read_only', true) AS ro, app_initiator() AS initiator")
  ).rows[0]
  if (sessionState?.ro === 'on' || sessionState?.initiator !== 'MEMBER') {
    throw new AppError('forbidden', '只允许在任成员在读写事务中签发邀请')
  }

  // 锁住当前租户行，作为并发重复签发与席位限额核对的统一串行点
  const tenantRow = (
    await tx.query<{ status: string; free_limit_members: number | null }>(
      `SELECT status, free_limit_members
         FROM tenant
        WHERE id = app_tenant_id()
          AND status IN ('ONBOARDING', 'ACTIVE')
        FOR UPDATE`,
    )
  ).rows[0]
  if (!tenantRow) {
    throw new AppError('forbidden', '当前租户状态不允许签发成员邀请')
  }

  const callerMember = (
    await tx.query<{ role: Role }>(
      `SELECT role
         FROM membership
        WHERE tenant_id = app_tenant_id()
          AND user_id = app_user_id()
          AND status = 'ACTIVE'
        FOR SHARE`,
    )
  ).rows[0]
  if (!callerMember) {
    throw new AppError('forbidden', '需要在任成员身份')
  }

  const permCheck = (await tx.query<{ allowed: boolean }>("SELECT app_member_can(app_tenant_id(), 'member.manage', 'write') AS allowed")).rows[0]
  if (!permCheck?.allowed || !canAssignRole({ role: callerMember.role }, null, role)) {
    throw new AppError('forbidden', '当前成员无权签发该角色邀请')
  }

  // user_visible RLS 允许读取同租户全部成员（含 ACTIVE 与 SUSPENDED）对应的 user_account，且不暴露旁户账号
  const existingMember = await tx.query(
    `SELECT 1
       FROM membership m
       JOIN user_account u ON u.id = m.user_id
      WHERE m.tenant_id = app_tenant_id()
        AND lower(u.email) = $1
      LIMIT 1`,
    [email],
  )
  if (existingMember.rows.length > 0) {
    throw new AppError('conflict', '受邀邮箱已属于本租户现有成员')
  }

  const existingPending = (
    await tx.query<SqlInviteRow>(
      `SELECT id, tenant_id, email, role, invited_by, status, created_at, expires_at,
              (expires_at <= now()) AS is_expired
         FROM member_invite
        WHERE tenant_id = app_tenant_id()
          AND email = $1
          AND status = 'PENDING'
        FOR SHARE`,
      [email],
    )
  ).rows[0]

  if (existingPending) {
    if (existingPending.is_expired || existingPending.role !== role) {
      throw new AppError('conflict', '该邮箱已有未结清或不同角色的待处理邀请')
    }
    return {
      created: false,
      invite: mapPersistedInvite(existingPending),
      token: null,
    }
  }

  const seatLimit = tenantRow.free_limit_members ?? DEFAULT_FREE_LIMIT_MEMBERS
  const activeSeats =
    (await tx.query<{ cnt: number }>("SELECT count(*)::int AS cnt FROM membership WHERE tenant_id = app_tenant_id() AND status = 'ACTIVE'")).rows[0]?.cnt ?? 0
  if (activeSeats >= seatLimit) {
    throw new AppError('precondition_failed', '当前租户在任成员席位已达上限')
  }

  const rawToken = randomBytes(32).toString('base64url')
  const digestBytes = createHash('sha256').update(rawToken, 'utf8').digest()

  const inserted = (
    await tx.query<SqlInviteRow>(
      `INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by)
       VALUES (app_tenant_id(), $1, $2, $3, app_user_id())
       ON CONFLICT (tenant_id, email) WHERE status = 'PENDING' DO NOTHING
       RETURNING id, tenant_id, email, role, invited_by, status, created_at, expires_at`,
      [email, role, digestBytes],
    )
  ).rows[0]

  if (!inserted) {
    const raced = (
      await tx.query<SqlInviteRow>(
        `SELECT id, tenant_id, email, role, invited_by, status, created_at, expires_at,
                (expires_at <= now()) AS is_expired
           FROM member_invite
          WHERE tenant_id = app_tenant_id()
            AND email = $1
            AND status = 'PENDING'`,
        [email],
      )
    ).rows[0]
    if (!raced || raced.is_expired || raced.role !== role) {
      throw new AppError('conflict', '该邮箱已有冲突的待接受邀请')
    }
    return {
      created: false,
      invite: mapPersistedInvite(raced),
      token: null,
    }
  }

  // I3-06：审计只存目标编号与脱敏摘要（仅记录分配角色），绝不写入明文邀请令牌或受邀人邮箱 PII
  await insertAuditLog(tx, {
    tenantId: tx.tenantId,
    actor: { type: 'USER', id: tx.userId },
    action: 'member.invited',
    targetType: 'member_invite',
    targetId: inserted.id,
    ip: normalizedIp ?? undefined,
    metadata: { role },
  })

  return {
    created: true,
    invite: mapPersistedInvite(inserted),
    token: rawToken,
  }
}

/**
 * 以已认证同租户在任 MEMBER 会话开启事务并签发普通邮箱邀请。
 */
export async function issueMemberInviteInDb(db: Db, ctx: IssueMemberInviteContext, input: IssueMemberInviteInput): Promise<IssueMemberInviteResult> {
  if (!ctx || typeof ctx !== 'object') {
    throw new AppError('invalid_input', '缺少成员会话上下文')
  }
  const tenantId = assertUuidInput(ctx.tenantId, 'tenantId')
  const userId = assertUuidInput(ctx.userId, 'userId')
  const ip = validateOptionalIp(ctx.ip)
  validateInviteInput(input)

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, (tx) => issueMemberInviteInTx(tx, input, { ip }))
  } catch (error) {
    if (error instanceof AppError) throw error
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', '该用户不是此租户的在任成员')
    }
    throw error
  }
}
