import { createHash, randomBytes } from 'node:crypto'
import { AppError, can, canAssignRole, type Role } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { type AssignableInviteRole, DEFAULT_FREE_LIMIT_MEMBERS, issueMemberInviteInTx } from '@platform/db-repositories/member-invite'
import {
  normalizeMemberStatus,
  normalizeOffboardRole,
  type OffboardWorkspaceSnapshotInput,
  type OpenWorkItemInput,
  type OpenWorkSnapshotInput,
} from '@/app/team/member-offboard/member-offboard-model'
import { normalizeTeamRole, type TeamInvitationInput, type TeamRole, type TeamWorkspaceSnapshotInput } from '@/app/team/roles-invite/team-roles-invite-model'
import { isValidUuid, jsonFailure } from '@/server/api-http'
import type { AdminSession } from '@/server/session'
import { merchantMoney } from '../lib/money'

const STRICT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const SIX_DIGIT_CODE_RE = /^\d{6}$/

export function hasConfiguredMailDelivery(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.RESEND_API_KEY?.trim() || env.SMTP_HOST?.trim() || env.POSTMARK_SERVER_TOKEN?.trim())
}

export function verifySameOriginMutationRequest(request: Request): boolean {
  const origin = request.headers.get('origin')?.trim()
  if (!origin) return false
  let parsedOrigin: URL
  try {
    parsedOrigin = new URL(origin)
  } catch {
    return false
  }
  const reqUrl = new URL(request.url)
  if (parsedOrigin.origin === reqUrl.origin) return true

  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || request.headers.get('host')?.trim()
  if (!forwardedHost) return false
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || parsedOrigin.protocol.replace(':', '')
  return parsedOrigin.origin === `${forwardedProto}://${forwardedHost}`
}

export async function readOptionalJsonObject(request: Request, maxBytes = 16_384): Promise<Record<string, unknown> | null | Response> {
  if (!request.body) return null
  const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (mediaType && mediaType !== 'application/json') {
    return jsonFailure('invalid_input', 415)
  }

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        total += value.byteLength
        if (total > maxBytes) {
          void reader.cancel().catch(() => {})
          return jsonFailure('invalid_input', 413)
        }
        chunks.push(value)
      }
    }
  } finally {
    reader.releaseLock()
  }
  if (total === 0) return null

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }

  let hasForbiddenProtoKey = false
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(merged)
    const parsed: unknown = JSON.parse(text, (key, val) => {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        hasForbiddenProtoKey = true
      }
      return val
    })
    if (hasForbiddenProtoKey || parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonFailure('invalid_input')
    }
    return parsed as Record<string, unknown>
  } catch {
    return jsonFailure('invalid_input')
  }
}

export function mapUiRoleToDbInviteRole(rawRole: unknown): AssignableInviteRole | 'OWNER_FORBIDDEN' | null {
  const normalized = String(rawRole ?? '')
    .trim()
    .toLowerCase()
  if (normalized === 'owner') return 'OWNER_FORBIDDEN'
  if (normalized === 'admin') return 'ADMIN'
  if (normalized === 'editor') return 'EDITOR'
  if (normalized === 'finance') return 'FINANCE'
  if (normalized === 'sales' || normalized === 'member') return 'SALES'
  if (normalized === 'viewer' || normalized === 'readonly' || normalized === 'read_only') return 'VIEWER'
  return null
}

export function mapUiRoleToDbMemberRole(rawRole: unknown): Role | null {
  const normalized = String(rawRole ?? '')
    .trim()
    .toLowerCase()
  if (normalized === 'owner') return 'OWNER'
  if (normalized === 'admin') return 'ADMIN'
  if (normalized === 'editor') return 'EDITOR'
  if (normalized === 'finance') return 'FINANCE'
  if (normalized === 'sales' || normalized === 'member') return 'SALES'
  if (normalized === 'viewer' || normalized === 'readonly' || normalized === 'read_only') return 'VIEWER'
  return null
}

function toIsoString(val: Date | string | null | undefined): string {
  if (!val) return new Date().toISOString()
  if (val instanceof Date) return val.toISOString()
  const ms = Date.parse(val)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : String(val)
}

function toNullableIsoString(val: Date | string | null | undefined): string | null {
  if (!val) return null
  if (val instanceof Date) return val.toISOString()
  const ms = Date.parse(val)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : String(val)
}

async function writeTeamAuditLog(
  tx: Tx,
  params: {
    readonly tenantId: string
    readonly actorUserId: string
    readonly action: string
    readonly targetType: string
    readonly targetId: string
    readonly metadata?: Record<string, unknown>
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1::uuid, 'USER', $2::uuid, $3, $4, $5::uuid, $6::jsonb)`,
    [params.tenantId, params.actorUserId, params.action, params.targetType, params.targetId, JSON.stringify(params.metadata ?? {})],
  )
}

interface RawMemberSqlRow {
  readonly member_id: string
  readonly user_id: string
  readonly role: Role
  readonly status: 'ACTIVE' | 'SUSPENDED'
  readonly version: number
  readonly suspended_at: Date | string | null
  readonly email: string | null
  readonly display_name: string | null
  readonly open_inquiry_count: number
}

interface RawInviteSqlRow {
  readonly id: string
  readonly email: string
  readonly role: AssignableInviteRole
  readonly status: 'PENDING'
  readonly created_at: Date | string
  readonly expires_at: Date | string
  readonly is_expired: boolean
  readonly invited_by_display: string | null
}

async function fetchWorkspaceRowsInTx(
  tx: Tx,
  tenantId: string,
): Promise<{
  readonly seatLimit: number
  readonly memberRows: readonly RawMemberSqlRow[]
  readonly inviteRows: readonly RawInviteSqlRow[]
}> {
  const tenantRes = await tx.query<{ free_limit_members: number | null }>('SELECT free_limit_members FROM tenant WHERE id = $1::uuid', [tenantId])
  const seatLimit = tenantRes.rows[0]?.free_limit_members ?? DEFAULT_FREE_LIMIT_MEMBERS

  const memberRes = await tx.query<RawMemberSqlRow>(
    `SELECT m.id::text AS member_id,
            m.user_id::text AS user_id,
            m.role,
            m.status,
            COALESCE(m.version, 1)::int AS version,
            m.suspended_at,
            ua.email,
            ua.display_name,
            (
              SELECT count(*)::int
                FROM inquiry i
               WHERE i.tenant_id = m.tenant_id
                 AND i.assignee_id = m.user_id
                 AND i.is_test = false
                 AND i.status NOT IN ('WON', 'LOST', 'SPAM')
            ) AS open_inquiry_count
       FROM membership m
       JOIN user_account ua ON ua.id = m.user_id
      WHERE m.tenant_id = $1::uuid
      ORDER BY m.created_at ASC`,
    [tenantId],
  )

  const inviteRes = await tx.query<RawInviteSqlRow>(
    `SELECT mi.id::text AS id,
            mi.email,
            mi.role,
            mi.status,
            mi.created_at,
            mi.expires_at,
            (mi.expires_at <= now()) AS is_expired,
            inv.display_name AS invited_by_display
       FROM member_invite mi
       LEFT JOIN user_account inv ON inv.id = mi.invited_by
      WHERE mi.tenant_id = $1::uuid
        AND mi.status = 'PENDING'
      ORDER BY mi.created_at DESC`,
    [tenantId],
  )

  return {
    seatLimit,
    memberRows: memberRes.rows,
    inviteRows: inviteRes.rows,
  }
}

/** A2-03/A2-09: pending invitations and other members' sign-in times are only for those who manage members. */
function managesMembers(role: string): boolean {
  return can({ role: role.toUpperCase() as Role }, 'member.manage')
}

export async function loadTeamRolesInviteSnapshotFromDb(db: Db, session: AdminSession): Promise<TeamWorkspaceSnapshotInput | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { seatLimit, memberRows, inviteRows } = await fetchWorkspaceRowsInTx(tx, session.tenantId)
    const callerRow = memberRows.find((r) => r.user_id === session.userId && r.status === 'ACTIVE')
    if (!callerRow) return null

    const activeMembers = memberRows.filter((r) => r.status === 'ACTIVE')
    const invitations: TeamInvitationInput[] = (managesMembers(callerRow.role) ? inviteRows : [])
      .filter((inv) => !inv.is_expired)
      .map((inv) => ({
        id: inv.id,
        email: inv.email,
        role: normalizeTeamRole(inv.role),
        assignedRole: inv.role.toLowerCase(),
        status: 'pending',
        expiresAtIso: toIsoString(inv.expires_at),
        invitedByDisplay: inv.invited_by_display,
        sentCount: 1,
      }))

    return {
      actorRole: normalizeTeamRole(callerRow.role),
      actorMemberId: callerRow.member_id,
      emailConfigured: hasConfiguredMailDelivery(),
      seatLimit,
      members: activeMembers.map((r) => {
        const emailStr = r.email ?? ''
        return {
          id: r.member_id,
          displayName: r.display_name || emailStr.split('@')[0] || 'Member',
          email: emailStr,
          role: normalizeTeamRole(r.role),
          assignedRole: r.role.toLowerCase(),
          status: 'active' as const,
          version: r.version,
          isCurrentUser: r.user_id === session.userId,
        }
      }),
      invitations,
    } satisfies TeamWorkspaceSnapshotInput
  })
}

export async function loadMemberOffboardSnapshotFromDb(db: Db, session: AdminSession): Promise<OffboardWorkspaceSnapshotInput | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { memberRows } = await fetchWorkspaceRowsInTx(tx, session.tenantId)
    const callerRow = memberRows.find((r) => r.user_id === session.userId && r.status === 'ACTIVE')
    if (!callerRow) return null

    // The handoff is recorded in the audit log; the archived record is read back from there after a reload.
    const handoffs = await tx.query<{ member_id: string; assignee_member_id: string | null; transferred: number | null }>(
      `SELECT DISTINCT ON (target_id) target_id::text AS member_id, metadata->>'assigneeMemberId' AS assignee_member_id,
              (metadata->>'transferredCount')::int AS transferred
         FROM audit_log
        WHERE tenant_id = $1::uuid AND action = 'member.offboarded' AND target_type = 'membership'
        ORDER BY target_id, created_at DESC`,
      [session.tenantId],
    )
    const handoffOf = new Map(handoffs.rows.map((h) => [h.member_id, h]))

    return {
      actorRole: normalizeOffboardRole(callerRow.role),
      actorMemberId: callerRow.member_id,
      workspaceId: session.tenantId,
      members: memberRows.map((r) => {
        const emailStr = r.email ?? ''
        const handoff = r.status === 'ACTIVE' ? undefined : handoffOf.get(r.member_id)
        const assignee = memberRows.find((m) => m.member_id === handoff?.assignee_member_id)
        return {
          handoffAssigneeName: assignee ? assignee.display_name || assignee.email : null,
          handoffAssigneeEmail: assignee?.email ?? null,
          archivedTransferredCount: handoff?.transferred ?? 0,
          id: r.member_id,
          displayName: r.display_name || emailStr.split('@')[0] || 'Member',
          email: emailStr,
          role: normalizeOffboardRole(r.role),
          status: normalizeMemberStatus(r.status),
          version: r.version,
          workspaceId: session.tenantId,
          openInquiryCount: r.status === 'ACTIVE' ? r.open_inquiry_count : 0,
          isCurrentUser: r.user_id === session.userId,
          offboardedAtIso: toNullableIsoString(r.suspended_at),
        }
      }),
    } satisfies OffboardWorkspaceSnapshotInput
  })
}

export async function loadMembersDirectoryApiPayloadFromDb(
  db: Db,
  session: AdminSession,
): Promise<{
  readonly actorRole: string
  readonly actorMemberId: string
  readonly workspaceId: string
  readonly seatLimit: number
  readonly activeSeats: number
  readonly members: readonly Record<string, unknown>[]
  readonly invites: readonly Record<string, unknown>[]
} | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { seatLimit, memberRows, inviteRows } = await fetchWorkspaceRowsInTx(tx, session.tenantId)
    const callerRow = memberRows.find((r) => r.user_id === session.userId && r.status === 'ACTIVE')
    if (!callerRow) return null
    const signIns = await tx.query<{ user_id: string; last_login_at: Date | string }>(
      `SELECT l.user_id::text AS user_id, max(l.created_at) AS last_login_at
         FROM login_event l
         JOIN membership m ON m.tenant_id = $2::uuid AND m.user_id = l.user_id
          AND l.created_at >= m.created_at AND (m.suspended_at IS NULL OR l.created_at <= m.suspended_at)
        WHERE l.app = 'ADMIN' AND l.event = 'LOGIN' AND l.user_id = ANY($1::uuid[])
        GROUP BY l.user_id`,
      [memberRows.map((r) => r.user_id), session.tenantId],
    )
    const lastLogin = new Map(signIns.rows.map((r) => [r.user_id, toIsoString(r.last_login_at)]))

    const manages = managesMembers(callerRow.role)
    const members = memberRows.map((r, idx) => {
      const emailStr = r.email ?? ''
      const displayName = r.display_name || emailStr.split('@')[0] || 'Member'
      return {
        code: `MBR-${String(idx + 1).padStart(4, '0')}`,
        id: r.member_id,
        targetId: r.member_id,
        lastLoginAt: manages || r.user_id === session.userId ? (lastLogin.get(r.user_id) ?? null) : null,
        // null above then means "not for this role", not "never signed in"
        lastLoginHidden: !manages && r.user_id !== session.userId,
        name: displayName,
        displayName,
        email: emailStr,
        role: r.role.toUpperCase(),
        status: r.status.toUpperCase(),
        version: r.version,
        workspaceId: session.tenantId,
        openInquiryCount: r.status === 'ACTIVE' ? r.open_inquiry_count : 0,
        isCurrentUser: r.user_id === session.userId,
        offboardedAtIso: toNullableIsoString(r.suspended_at),
      }
    })

    const invites = (manages ? inviteRows : []).map((inv, idx) => ({
      code: `INV-${String(idx + 1).padStart(4, '0')}`,
      id: inv.id,
      targetId: inv.id,
      email: inv.email,
      role: inv.role,
      status: inv.is_expired ? 'EXPIRED' : 'PENDING',
      createdAt: toIsoString(inv.created_at),
      expiresAt: toIsoString(inv.expires_at),
      expiresAtIso: toIsoString(inv.expires_at),
      isExpired: inv.is_expired,
      invitedByDisplay: inv.invited_by_display,
    }))

    return {
      actorRole: callerRow.role.toUpperCase(),
      actorMemberId: callerRow.member_id,
      workspaceId: session.tenantId,
      seatLimit,
      activeSeats: memberRows.filter((m) => m.status === 'ACTIVE').length,
      members,
      invites,
    }
  })
}

async function queryOpenWorkItemsForTargetInTx(
  tx: Tx,
  params: {
    readonly tenantId: string
    readonly targetMemberId: string
    readonly targetUserId: string
  },
): Promise<readonly OpenWorkItemInput[]> {
  const inqRes = await tx.query<{
    id: string
    buyer_name: string | null
    buyer_company: string | null
    buyer_email: string | null
    subject: string | null
    message: string
    deadline_iso: Date | string
  }>(
    `SELECT i.id::text AS id,
            i.buyer_name,
            i.buyer_company,
            i.buyer_email,
            i.subject,
            i.message,
            (i.received_at + make_interval(mins => COALESCE(s.first_response_target_minutes, 120))) AS deadline_iso
       FROM inquiry i
       LEFT JOIN inquiry_setting s ON s.tenant_id = i.tenant_id
      WHERE i.tenant_id = $1::uuid
        AND i.assignee_id = $2::uuid
        AND i.is_test = false
        AND i.status NOT IN ('WON', 'LOST', 'SPAM')
      ORDER BY i.received_at ASC, i.id ASC`,
    [params.tenantId, params.targetUserId],
  )

  const taskRes = await tx.query<{
    id: string
    title: string
    buyer_name: string | null
    buyer_company: string | null
    contact_name: string | null
    deadline_iso: Date | string
  }>(
    `SELECT t.id::text AS id,
            t.title,
            i.buyer_name,
            i.buyer_company,
            c.name AS contact_name,
            COALESCE(t.due_at, t.created_at + interval '24 hours') AS deadline_iso
       FROM task t
       LEFT JOIN inquiry i ON i.tenant_id = t.tenant_id AND i.id = t.inquiry_id
       LEFT JOIN contact c ON c.tenant_id = t.tenant_id AND c.id = t.contact_id
      WHERE t.tenant_id = $1::uuid
        AND t.assignee_membership_id = $2::uuid
        AND t.status = 'OPEN'
      ORDER BY COALESCE(t.due_at, t.created_at) ASC, t.id ASC`,
    [params.tenantId, params.targetMemberId],
  )

  const items: OpenWorkItemInput[] = []
  for (const row of inqRes.rows) {
    items.push({
      id: row.id,
      kind: 'inquiry',
      buyerName: row.buyer_name?.trim() || row.buyer_company?.trim() || row.buyer_email?.trim() || 'Buyer',
      buyerCompany: row.buyer_company?.trim() || null,
      subject: row.subject?.trim() || row.message.trim().slice(0, 80) || 'Inquiry',
      firstResponseDeadlineIso: toIsoString(row.deadline_iso),
    })
  }
  for (const row of taskRes.rows) {
    items.push({
      id: row.id,
      kind: 'followup',
      buyerName: row.buyer_name?.trim() || row.contact_name?.trim() || row.buyer_company?.trim() || 'Follow-up',
      buyerCompany: row.buyer_company?.trim() || null,
      subject: row.title.trim(),
      firstResponseDeadlineIso: toIsoString(row.deadline_iso),
    })
  }
  return items
}

export async function queryMemberOpenWorkFromDb(db: Db, session: AdminSession, memberIdOrUserId: string): Promise<OpenWorkSnapshotInput> {
  if (!isValidUuid(memberIdOrUserId)) {
    throw new AppError('not_found', '目标成员不存在')
  }

  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const callerRes = await tx.query<{ role: Role }>(
      `SELECT role
         FROM membership
        WHERE tenant_id = $1::uuid
          AND user_id = $2::uuid
          AND status = 'ACTIVE'`,
      [session.tenantId, session.userId],
    )
    if (callerRes.rows.length === 0 || callerRes.rows[0]?.role !== 'OWNER') {
      throw new AppError('forbidden', '仅工作区所有者可查看与执行成员离任交接')
    }

    const targetRes = await tx.query<{ member_id: string; user_id: string; version: number }>(
      `SELECT id::text AS member_id, user_id::text AS user_id, COALESCE(version, 1)::int AS version
         FROM membership
        WHERE tenant_id = $1::uuid
          AND (id = $2::uuid OR user_id = $2::uuid)
        LIMIT 1`,
      [session.tenantId, memberIdOrUserId],
    )
    const target = targetRes.rows[0]
    if (!target) {
      throw new AppError('not_found', '目标成员不存在')
    }

    const items = await queryOpenWorkItemsForTargetInTx(tx, {
      tenantId: session.tenantId,
      targetMemberId: target.member_id,
      targetUserId: target.user_id,
    })

    return {
      memberId: target.member_id,
      expectedVersion: target.version,
      items,
    }
  })
}

/** A quote by its number once sent; a draft has none, so the buyer and the total tell it apart. */
export interface LeftQuote {
  readonly id: string
  readonly number: string | null
  readonly buyer: string | null
  readonly total: string
}

/** Columns and joins of a quote `q` read into LeftQuote */
const LEFT_QUOTE = `q.id::text AS id, q.number, coalesce(c.name, i.buyer_company, i.buyer_name) AS buyer, q.total_minor::text AS total, q.currency`
const LEFT_QUOTE_BUYER = `LEFT JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
         LEFT JOIN contact c ON c.tenant_id = q.tenant_id AND c.id = q.contact_id`
const leftQuotes = (rows: (LeftQuote & { currency: string })[]): LeftQuote[] =>
  rows.map(({ currency, total, ...q }) => ({ ...q, total: merchantMoney(total, currency) }))

export interface OffboardMemberMutationResult {
  readonly receiptId: string
  readonly offboardedAtIso: string
  readonly newVersion: number
  readonly sessionsRevoked: true
  readonly revokedSessionCount: number
  readonly transferredItems: readonly { readonly id: string; readonly kind: string; readonly firstResponseDeadlineIso: string }[]
  /** What the removed member started and nobody else was given: the owner can carry on with both. */
  readonly openQuotes: readonly LeftQuote[]
  readonly waitingApprovals: readonly LeftQuote[]
  /** The workspace's reply address, when it is the removed member's own: an owner set it, so it stays. */
  readonly replyToAddress: string | null
}

export type OffboardMemberOutcome =
  | { readonly ok: true; readonly result: OffboardMemberMutationResult }
  | { readonly ok: false; readonly status: 400 | 403 | 404 | 409; readonly code: string; readonly currentVersion?: number }

export async function offboardMemberInDb(
  db: Db,
  session: AdminSession,
  departingIdOrUserId: string,
  body: Record<string, unknown>,
): Promise<OffboardMemberOutcome> {
  if (!isValidUuid(departingIdOrUserId)) {
    return { ok: false, status: 404, code: 'not_found' }
  }

  const assigneeMemberId = typeof body.assigneeMemberId === 'string' ? body.assigneeMemberId.trim() : ''
  const expectedVersion = body.expectedVersion
  const verificationCode = typeof body.verificationCode === 'string' ? body.verificationCode.trim() : ''
  const preserveDeadline = body.preserveFirstResponseDeadline

  if (
    !isValidUuid(assigneeMemberId) ||
    typeof expectedVersion !== 'number' ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1 ||
    // Empty only for an account without two-factor; the route has already checked the code of one that has it.
    (verificationCode !== '' && !SIX_DIGIT_CODE_RE.test(verificationCode)) ||
    preserveDeadline !== true
  ) {
    return { ok: false, status: 400, code: 'invalid_input' }
  }

  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const callerRes = await tx.query<{ member_id: string; role: Role }>(
      `SELECT id::text AS member_id, role
         FROM membership
        WHERE tenant_id = $1::uuid
          AND user_id = $2::uuid
          AND status = 'ACTIVE'
        FOR SHARE`,
      [session.tenantId, session.userId],
    )
    const caller = callerRes.rows[0]
    if (caller?.role !== 'OWNER') {
      return { ok: false, status: 403, code: 'forbidden' }
    }

    const departingRes = await tx.query<{
      member_id: string
      user_id: string
      role: Role
      status: 'ACTIVE' | 'SUSPENDED'
      version: number
    }>(
      `SELECT id::text AS member_id,
              user_id::text AS user_id,
              role,
              status,
              COALESCE(version, 1)::int AS version
         FROM membership
        WHERE tenant_id = $1::uuid
          AND (id = $2::uuid OR user_id = $2::uuid)
        FOR UPDATE`,
      [session.tenantId, departingIdOrUserId],
    )
    const departing = departingRes.rows[0]
    if (!departing) {
      return { ok: false, status: 404, code: 'not_found' }
    }
    if (departing.role === 'OWNER') {
      return { ok: false, status: 409, code: 'CANNOT_OFFBOARD_OWNER', currentVersion: departing.version }
    }
    if (departing.status !== 'ACTIVE') {
      return { ok: false, status: 409, code: 'ALREADY_OFFBOARDED', currentVersion: departing.version }
    }
    if (departing.version !== expectedVersion) {
      return { ok: false, status: 409, code: 'STALE_VERSION', currentVersion: departing.version }
    }

    const assigneeRes = await tx.query<{
      member_id: string
      user_id: string
      role: Role
      status: 'ACTIVE' | 'SUSPENDED'
      has_inquiry_grant: boolean
    }>(
      `SELECT m.id::text AS member_id,
              m.user_id::text AS user_id,
              m.role,
              m.status,
              EXISTS (
                SELECT 1
                  FROM role_grant rg
                 WHERE rg.tenant_id = m.tenant_id
                   AND rg.membership_id = m.id
                   AND rg.permission = 'inquiry.reply'
                   AND rg.revoked_at IS NULL
              ) AS has_inquiry_grant
         FROM membership m
        WHERE m.tenant_id = $1::uuid
          AND (m.id = $2::uuid OR m.user_id = $2::uuid)
        FOR SHARE`,
      [session.tenantId, assigneeMemberId],
    )
    const assignee = assigneeRes.rows[0]
    if (assignee?.status !== 'ACTIVE' || assignee.member_id === departing.member_id) {
      return { ok: false, status: 400, code: 'invalid_assignee' }
    }
    const canHandleInquiries =
      assignee.role === 'OWNER' || assignee.role === 'ADMIN' || assignee.role === 'SALES' || (assignee.role !== 'VIEWER' && assignee.has_inquiry_grant)
    if (!canHandleInquiries) {
      return { ok: false, status: 400, code: 'assignee_lacks_inquiry_permission' }
    }

    const beforeItems = await queryOpenWorkItemsForTargetInTx(tx, {
      tenantId: session.tenantId,
      targetMemberId: departing.member_id,
      targetUserId: departing.user_id,
    })

    // 严格保留原 received_at / first_replied_at（绝不重置首次响应截止时间）
    await tx.query(
      `UPDATE inquiry
          SET assignee_id = $3::uuid
        WHERE tenant_id = $1::uuid
          AND assignee_id = $2::uuid
          AND is_test = false
          AND status NOT IN ('WON', 'LOST', 'SPAM')`,
      [session.tenantId, departing.user_id, assignee.user_id],
    )

    // 严格保留原 due_at（绝不重置跟进任务截止时间）
    await tx.query(
      `UPDATE task
          SET assignee_membership_id = $3::uuid
        WHERE tenant_id = $1::uuid
          AND assignee_membership_id = $2::uuid
          AND status = 'OPEN'`,
      [session.tenantId, departing.member_id, assignee.member_id],
    )

    const updatedRes = await tx.query<{ version: number; suspended_at: Date | string }>(
      `UPDATE membership
          SET status = 'SUSPENDED',
              suspended_at = now(),
              version = COALESCE(version, 1) + 1
        WHERE tenant_id = $1::uuid
          AND id = $2::uuid
        RETURNING version, suspended_at`,
      [session.tenantId, departing.member_id],
    )
    const nextVersion = updatedRes.rows[0]?.version ?? departing.version + 1
    const offboardedAtIso = toIsoString(updatedRes.rows[0]?.suspended_at)

    const revokeRes = await tx.query<{ count: number }>(`SELECT a2_revoke_offboarded_member_sessions($1::uuid, 'MEMBER_SUSPENDED')::int AS count`, [
      departing.user_id,
    ])
    const revokedSessionCount = Number(revokeRes.rows[0]?.count ?? 0)

    const transferredItems = beforeItems.map((item) => ({
      id: item.id,
      kind: String(item.kind ?? 'inquiry'),
      firstResponseDeadlineIso: item.firstResponseDeadlineIso,
    }))

    const openQuotes = await tx.query<LeftQuote & { currency: string }>(
      `SELECT ${LEFT_QUOTE} FROM quote q
         ${LEFT_QUOTE_BUYER}
        WHERE q.tenant_id = $1::uuid AND q.created_by = $2::uuid AND q.status IN ('DRAFT', 'SENT', 'VIEWED')
          AND (q.status = 'DRAFT' OR (q.public_token_hash IS NOT NULL AND (q.valid_until IS NULL OR q.valid_until > now())))
        ORDER BY q.created_at, q.id`,
      [session.tenantId, departing.user_id],
    )
    const waitingApprovals = await tx.query<LeftQuote & { currency: string }>(
      `SELECT ${LEFT_QUOTE}
         FROM approval_request a
         JOIN quote q ON q.tenant_id = a.tenant_id AND q.id = a.subject_id AND q.status = 'DRAFT'
         JOIN workflow_run r ON r.tenant_id = a.tenant_id AND r.id = a.run_id
         ${LEFT_QUOTE_BUYER}
        WHERE a.tenant_id = $1::uuid AND a.subject_type = 'QUOTE' AND a.status = 'PENDING' AND a.expires_at > now()
          AND r.trigger_info->>'requestedBy' = $2
        ORDER BY a.created_at, a.id`,
      [session.tenantId, departing.user_id],
    )

    const replyTo = await tx.query<{ reply_to_email: string }>(
      `SELECT s.reply_to_email FROM inquiry_setting s JOIN user_account u ON lower(u.email) = s.reply_to_email
        WHERE s.tenant_id = $1::uuid AND u.id = $2::uuid`,
      [session.tenantId, departing.user_id],
    )

    const receiptId = `${departing.member_id}:${nextVersion}`
    await writeTeamAuditLog(tx, {
      tenantId: session.tenantId,
      actorUserId: session.userId,
      action: 'member.offboarded',
      targetType: 'membership',
      targetId: departing.member_id,
      metadata: {
        assigneeMemberId: assignee.member_id,
        transferredCount: transferredItems.length,
        preserveFirstResponseDeadline: true,
        revokedSessionCount,
      },
    })

    return {
      ok: true,
      result: {
        receiptId,
        offboardedAtIso,
        newVersion: nextVersion,
        sessionsRevoked: true,
        revokedSessionCount,
        transferredItems,
        openQuotes: leftQuotes(openQuotes.rows),
        waitingApprovals: leftQuotes(waitingApprovals.rows),
        replyToAddress: replyTo.rows[0]?.reply_to_email ?? null,
      },
    }
  })
}

export type CreateInvitationOutcome =
  | {
      readonly ok: true
      readonly status: 200 | 201
      readonly emailConfigured: boolean
      readonly inviteUrl: string | null
      readonly dbRole: AssignableInviteRole
      readonly invitation: TeamInvitationInput
    }
  | { readonly ok: false; readonly status: 400 | 403 | 409; readonly code: string }

/**
 * R-061: members plus open invitations may not exceed the workspace's seats, else the last invited person is turned away.
 * The tenant row lock makes two invitations sent at once take turns.
 */
async function seatsAreTaken(tx: Tx): Promise<boolean> {
  const tenant = await tx.query<{ free_limit_members: number | null }>('SELECT free_limit_members FROM tenant WHERE id = app_tenant_id() FOR UPDATE')
  const taken = await tx.query<{ occupied: number }>(
    `SELECT ((SELECT count(*) FROM membership WHERE tenant_id = app_tenant_id() AND status = 'ACTIVE')
             + (SELECT count(*) FROM member_invite WHERE tenant_id = app_tenant_id() AND status = 'PENDING' AND expires_at > now()))::int AS occupied`,
  )
  return (taken.rows[0]?.occupied ?? 0) >= (tenant.rows[0]?.free_limit_members ?? DEFAULT_FREE_LIMIT_MEMBERS)
}

export async function createTeamInvitationInDb(db: Db, session: AdminSession, body: Record<string, unknown>): Promise<CreateInvitationOutcome> {
  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!rawEmail || rawEmail.length > 254 || !STRICT_EMAIL_RE.test(rawEmail)) {
    return { ok: false, status: 400, code: 'INVALID_EMAIL_FORMAT' }
  }

  const mappedRole = mapUiRoleToDbInviteRole(body.role)
  if (mappedRole === 'OWNER_FORBIDDEN') {
    return { ok: false, status: 403, code: 'FORBIDDEN_ROLE' }
  }
  if (!mappedRole) {
    return { ok: false, status: 400, code: 'invalid_input' }
  }

  const emailConfigured = hasConfiguredMailDelivery()

  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const callerRes = await tx.query<{ role: Role; allowed: boolean }>(
      `SELECT m.role,
              app_member_can(app_tenant_id(), 'member.manage', 'write') AS allowed
         FROM membership m
        WHERE m.tenant_id = app_tenant_id()
          AND m.user_id = app_user_id()
          AND m.status = 'ACTIVE'
        FOR SHARE`,
    )
    const caller = callerRes.rows[0]
    if (!caller?.allowed || !canAssignRole({ role: caller.role }, null, mappedRole)) {
      return { ok: false, status: 403, code: 'forbidden' }
    }

    const existingMember = await tx.query<{ status: 'ACTIVE' | 'SUSPENDED' }>(
      `SELECT m.status
         FROM membership m
         JOIN user_account ua ON ua.id = m.user_id
        WHERE m.tenant_id = app_tenant_id()
          AND lower(ua.email) = $1
        LIMIT 1`,
      [rawEmail],
    )
    if (existingMember.rows[0]) {
      // a removed member is not invited: their row is restored on the members page
      return { ok: false, status: 409, code: existingMember.rows[0].status === 'SUSPENDED' ? 'MEMBER_REMOVED' : 'ALREADY_MEMBER' }
    }

    const existingInvite = await tx.query<{ id: string; is_expired: boolean }>(
      `SELECT id::text AS id, (expires_at <= now()) AS is_expired
         FROM member_invite
        WHERE tenant_id = app_tenant_id()
          AND email = $1
          AND status = 'PENDING'
        FOR UPDATE`,
      [rawEmail],
    )
    if (existingInvite.rows[0] && !existingInvite.rows[0].is_expired) {
      return { ok: false, status: 409, code: 'DUPLICATE_PENDING_INVITE' }
    }

    if (await seatsAreTaken(tx)) {
      return { ok: false, status: 409, code: 'SEAT_LIMIT_REACHED' }
    }

    const requestedUiRole = String(body.role ?? '')
      .trim()
      .toLowerCase()
    const issued = await issueMemberInviteInTx(tx, { email: rawEmail, role: mappedRole })
    const inviteUrl = issued.token ? `/invite/${issued.token}` : null
    const manualInviteUrl = !emailConfigured ? inviteUrl : null

    return {
      ok: true,
      status: issued.created ? 201 : 200,
      emailConfigured,
      inviteUrl,
      dbRole: issued.invite.role,
      invitation: {
        id: issued.invite.id,
        email: issued.invite.email,
        role: requestedUiRole === 'member' ? 'member' : normalizeTeamRole(issued.invite.role),
        assignedRole: issued.invite.role.toLowerCase(),
        status: 'pending',
        expiresAtIso: issued.invite.expiresAtIso,
        manualInviteUrl,
        sentCount: 1,
      },
    }
  })
}

export async function resendTeamInvitationInDb(
  db: Db,
  session: AdminSession,
  invitationId: string,
): Promise<
  | {
      readonly ok: true
      readonly emailConfigured: boolean
      readonly inviteUrl: string
      readonly dbRole: AssignableInviteRole
      readonly invitation: TeamInvitationInput
    }
  | { readonly ok: false; readonly status: 403 | 404 | 409; readonly code: string }
> {
  if (!isValidUuid(invitationId)) {
    return { ok: false, status: 404, code: 'not_found' }
  }

  const emailConfigured = hasConfiguredMailDelivery()

  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const callerRes = await tx.query<{ role: Role; allowed: boolean }>(
      `SELECT m.role,
              app_member_can(app_tenant_id(), 'member.manage', 'write') AS allowed
         FROM membership m
        WHERE m.tenant_id = app_tenant_id()
          AND m.user_id = app_user_id()
          AND m.status = 'ACTIVE'
        FOR SHARE`,
    )
    const caller = callerRes.rows[0]
    if (!caller?.allowed) {
      return { ok: false, status: 403, code: 'forbidden' }
    }

    const oldRes = await tx.query<{
      id: string
      email: string
      role: AssignableInviteRole
      status: string
      is_expired: boolean
    }>(
      `SELECT id::text AS id, email, role, status, (expires_at <= now()) AS is_expired
         FROM member_invite
        WHERE tenant_id = app_tenant_id()
          AND id = $1::uuid
        FOR UPDATE`,
      [invitationId],
    )
    const oldInvite = oldRes.rows[0]
    if (!oldInvite) {
      return { ok: false, status: 404, code: 'not_found' }
    }
    if (oldInvite.status !== 'PENDING') {
      return { ok: false, status: 409, code: 'INVITE_NOT_PENDING' }
    }
    if (!canAssignRole({ role: caller.role }, null, oldInvite.role)) {
      return { ok: false, status: 403, code: 'forbidden' }
    }

    // renewing an expired invitation takes a seat again
    if (oldInvite.is_expired && (await seatsAreTaken(tx))) {
      return { ok: false, status: 409, code: 'SEAT_LIMIT_REACHED' }
    }

    // trg_member_invite_guard 要求内容不可原地篡改，必须先撤销旧 PENDING 记录再签发新一次性令牌哈希
    await tx.query(
      `UPDATE member_invite
          SET status = 'REVOKED'
        WHERE tenant_id = app_tenant_id()
          AND id = $1::uuid`,
      [oldInvite.id],
    )

    const token = randomBytes(32).toString('base64url')
    const tokenHash = createHash('sha256').update(token, 'utf8').digest()

    const newRes = await tx.query<{
      id: string
      email: string
      role: AssignableInviteRole
      expires_at: Date | string
    }>(
      `INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by, status)
       VALUES (app_tenant_id(), $1, $2, $3, app_user_id(), 'PENDING')
       RETURNING id::text AS id, email, role, expires_at`,
      [oldInvite.email, oldInvite.role, tokenHash],
    )
    const created = newRes.rows[0]
    if (!created) {
      throw new AppError('internal', '重发成员邀请写入失败')
    }

    await writeTeamAuditLog(tx, {
      tenantId: session.tenantId,
      actorUserId: session.userId,
      action: 'member.invite_resent',
      targetType: 'member_invite',
      targetId: created.id,
      metadata: {
        previousInviteId: oldInvite.id,
        role: created.role,
      },
    })

    return {
      ok: true,
      emailConfigured,
      inviteUrl: `/invite/${token}`,
      dbRole: created.role,
      invitation: {
        id: created.id,
        email: created.email,
        role: normalizeTeamRole(created.role),
        assignedRole: created.role.toLowerCase(),
        status: 'pending',
        expiresAtIso: toIsoString(created.expires_at),
        manualInviteUrl: !emailConfigured ? `/invite/${token}` : null,
        sentCount: 2,
      },
    }
  })
}

export async function revokeTeamInvitationInDb(
  db: Db,
  session: AdminSession,
  invitationId: string,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly status: 403 | 404 | 409; readonly code: string }> {
  if (!isValidUuid(invitationId)) {
    return { ok: false, status: 404, code: 'not_found' }
  }

  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const callerRes = await tx.query<{ allowed: boolean }>(
      `SELECT app_member_can(app_tenant_id(), 'member.manage', 'write') AS allowed
         FROM membership m
        WHERE m.tenant_id = app_tenant_id()
          AND m.user_id = app_user_id()
          AND m.status = 'ACTIVE'
        FOR SHARE`,
    )
    if (!callerRes.rows[0]?.allowed) {
      return { ok: false, status: 403, code: 'forbidden' }
    }

    const invRes = await tx.query<{ id: string; status: string; role: AssignableInviteRole }>(
      `SELECT id::text AS id, status, role
         FROM member_invite
        WHERE tenant_id = app_tenant_id()
          AND id = $1::uuid
        FOR UPDATE`,
      [invitationId],
    )
    const inv = invRes.rows[0]
    if (!inv) {
      return { ok: false, status: 404, code: 'not_found' }
    }
    if (inv.status === 'REVOKED') {
      return { ok: true }
    }
    if (inv.status !== 'PENDING') {
      return { ok: false, status: 409, code: 'INVITE_ALREADY_CLOSED' }
    }

    await tx.query(
      `UPDATE member_invite
          SET status = 'REVOKED'
        WHERE tenant_id = app_tenant_id()
          AND id = $1::uuid`,
      [invitationId],
    )

    await writeTeamAuditLog(tx, {
      tenantId: session.tenantId,
      actorUserId: session.userId,
      action: 'member.invite_revoked',
      targetType: 'member_invite',
      targetId: invitationId,
      metadata: { role: inv.role },
    })

    return { ok: true }
  })
}

export async function updateTeamMemberRoleInDb(
  db: Db,
  session: AdminSession,
  memberIdOrUserId: string,
  body: Record<string, unknown>,
): Promise<
  | { readonly ok: true; readonly member: { readonly id: string; readonly role: TeamRole; readonly version: number } }
  | { readonly ok: false; readonly status: 400 | 403 | 404 | 409; readonly code: string; readonly currentVersion?: number }
> {
  if (!isValidUuid(memberIdOrUserId)) {
    return { ok: false, status: 404, code: 'not_found' }
  }

  const nextDbRole = mapUiRoleToDbMemberRole(body.role)
  if (!nextDbRole) {
    return { ok: false, status: 400, code: 'invalid_input' }
  }

  const expectedVersion =
    typeof body.expectedVersion === 'number' && Number.isInteger(body.expectedVersion) && body.expectedVersion >= 1 ? body.expectedVersion : null

  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const callerRes = await tx.query<{ member_id: string; role: Role; allowed: boolean }>(
      `SELECT m.id::text AS member_id,
              m.role,
              app_member_can(app_tenant_id(), 'member.manage', 'write') AS allowed
         FROM membership m
        WHERE m.tenant_id = app_tenant_id()
          AND m.user_id = app_user_id()
          AND m.status = 'ACTIVE'
        FOR UPDATE`,
    )
    const caller = callerRes.rows[0]
    if (!caller?.allowed) {
      return { ok: false, status: 403, code: 'forbidden' }
    }

    const targetRes = await tx.query<{
      member_id: string
      user_id: string
      role: Role
      status: 'ACTIVE' | 'SUSPENDED'
      version: number
    }>(
      `SELECT id::text AS member_id,
              user_id::text AS user_id,
              role,
              status,
              COALESCE(version, 1)::int AS version
         FROM membership
        WHERE tenant_id = app_tenant_id()
          AND (id = $1::uuid OR user_id = $1::uuid)
        FOR UPDATE`,
      [memberIdOrUserId],
    )
    const target = targetRes.rows[0]
    if (target?.status !== 'ACTIVE') {
      return { ok: false, status: 404, code: 'not_found' }
    }

    if (expectedVersion !== null && target.version !== expectedVersion) {
      return { ok: false, status: 409, code: 'STALE_VERSION', currentVersion: target.version }
    }

    if (caller.role !== 'OWNER' && (target.role === 'OWNER' || nextDbRole === 'OWNER')) {
      return { ok: false, status: 403, code: 'forbidden' }
    }

    // Members cannot change their own role.
    if (caller.role !== 'OWNER' && target.member_id === caller.member_id) {
      return { ok: false, status: 403, code: 'forbidden' }
    }

    // Ownership moves only through /settings/ownership (consent, 2FA, waiting period), never by a role change.
    if (nextDbRole === 'OWNER' && target.role !== 'OWNER') {
      return { ok: false, status: 409, code: 'OWNERSHIP_TRANSFER_REQUIRED', currentVersion: target.version }
    }

    if (target.role === 'OWNER' && nextDbRole !== 'OWNER') {
      const ownersRes = await tx.query<{ c: number }>(
        `SELECT count(*)::int AS c
           FROM membership
          WHERE tenant_id = app_tenant_id()
            AND role = 'OWNER'
            AND status = 'ACTIVE'`,
      )
      if ((ownersRes.rows[0]?.c ?? 0) <= 1) {
        return { ok: false, status: 409, code: 'LAST_OWNER_LOCKOUT', currentVersion: target.version }
      }
    }

    const updatedRes = await tx.query<{ version: number }>(
      `UPDATE membership
          SET role = $2,
              version = COALESCE(version, 1) + 1
        WHERE tenant_id = app_tenant_id()
          AND id = $1::uuid
        RETURNING version`,
      [target.member_id, nextDbRole],
    )
    const nextVersion = updatedRes.rows[0]?.version ?? target.version + 1

    await writeTeamAuditLog(tx, {
      tenantId: session.tenantId,
      actorUserId: session.userId,
      action: 'member.role_updated',
      targetType: 'membership',
      targetId: target.member_id,
      metadata: {
        previousRole: target.role,
        nextRole: nextDbRole,
      },
    })

    const requestedUiRole = String(body.role ?? '')
      .trim()
      .toLowerCase()
    return {
      ok: true,
      member: {
        id: target.member_id,
        role: requestedUiRole === 'member' ? 'member' : normalizeTeamRole(nextDbRole),
        version: nextVersion,
      },
    }
  })
}

export async function removeTeamMemberInDb(
  db: Db,
  session: AdminSession,
  memberIdOrUserId: string,
  body: Record<string, unknown> | null,
): Promise<
  | { readonly ok: true; readonly removedId: string }
  | { readonly ok: false; readonly status: 403 | 404 | 409; readonly code: string; readonly currentVersion?: number }
> {
  if (!isValidUuid(memberIdOrUserId)) {
    return { ok: false, status: 404, code: 'not_found' }
  }

  const expectedVersion =
    body && typeof body.expectedVersion === 'number' && Number.isInteger(body.expectedVersion) && body.expectedVersion >= 1 ? body.expectedVersion : null

  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const callerRes = await tx.query<{ role: Role; allowed: boolean }>(
      `SELECT m.role,
              app_member_can(app_tenant_id(), 'member.manage', 'write') AS allowed
         FROM membership m
        WHERE m.tenant_id = app_tenant_id()
          AND m.user_id = app_user_id()
          AND m.status = 'ACTIVE'
        FOR SHARE`,
    )
    const caller = callerRes.rows[0]
    if (!caller?.allowed) {
      return { ok: false, status: 403, code: 'forbidden' }
    }

    const targetRes = await tx.query<{
      member_id: string
      user_id: string
      role: Role
      status: 'ACTIVE' | 'SUSPENDED'
      version: number
    }>(
      `SELECT id::text AS member_id,
              user_id::text AS user_id,
              role,
              status,
              COALESCE(version, 1)::int AS version
         FROM membership
        WHERE tenant_id = app_tenant_id()
          AND (id = $1::uuid OR user_id = $1::uuid)
        FOR UPDATE`,
      [memberIdOrUserId],
    )
    const target = targetRes.rows[0]
    if (!target) {
      return { ok: false, status: 404, code: 'not_found' }
    }
    if (caller.role !== 'OWNER' && target.role === 'OWNER') {
      return { ok: false, status: 403, code: 'forbidden' }
    }
    if (target.role === 'OWNER') {
      return { ok: false, status: 409, code: 'LAST_OWNER_LOCKOUT', currentVersion: target.version }
    }
    if (expectedVersion !== null && target.version !== expectedVersion) {
      return { ok: false, status: 409, code: 'STALE_VERSION', currentVersion: target.version }
    }

    if (target.status === 'ACTIVE') {
      await tx.query(
        `UPDATE membership
            SET status = 'SUSPENDED',
                suspended_at = now(),
                version = COALESCE(version, 1) + 1
          WHERE tenant_id = app_tenant_id()
            AND id = $1::uuid`,
        [target.member_id],
      )
      await tx.query(`SELECT a2_revoke_offboarded_member_sessions($1::uuid, 'MEMBER_SUSPENDED')`, [target.user_id])
      await writeTeamAuditLog(tx, {
        tenantId: session.tenantId,
        actorUserId: session.userId,
        action: 'member.removed',
        targetType: 'membership',
        targetId: target.member_id,
        metadata: { previousRole: target.role },
      })
    }

    return { ok: true, removedId: target.member_id }
  })
}

/**
 * A removed member gets access back on their own row, with a role the caller may assign. Seats are counted as for an
 * invitation and individual grants of the old membership stay gone. Sessions ended at removal stay ended; a session
 * kept because the person has another active workspace can open this one again.
 */
export async function restoreTeamMemberInDb(
  db: Db,
  session: AdminSession,
  memberId: string,
  body: Record<string, unknown> | null,
): Promise<{ readonly ok: true; readonly restoredId: string } | { readonly ok: false; readonly status: 400 | 403 | 404 | 409; readonly code: string }> {
  if (!isValidUuid(memberId)) return { ok: false, status: 404, code: 'not_found' }
  const role = mapUiRoleToDbInviteRole(body?.role)
  if (role === 'OWNER_FORBIDDEN') return { ok: false, status: 403, code: 'FORBIDDEN_ROLE' }
  if (!role) return { ok: false, status: 400, code: 'invalid_input' }

  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const caller = (
      await tx.query<{ role: Role; allowed: boolean }>(
        `SELECT m.role, app_member_can(app_tenant_id(), 'member.manage', 'write') AS allowed
           FROM membership m
          WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'ACTIVE'
          FOR SHARE`,
      )
    ).rows[0]
    if (!caller?.allowed) return { ok: false, status: 403, code: 'forbidden' }

    // removal locks the member and then the tenant: answer about somebody still active before taking the tenant lock
    const seen = (await tx.query<{ status: string }>('SELECT status FROM membership WHERE tenant_id = app_tenant_id() AND id = $1::uuid', [memberId])).rows[0]
    if (!seen) return { ok: false, status: 404, code: 'not_found' }
    if (seen.status !== 'SUSPENDED') return { ok: false, status: 409, code: 'NOT_REMOVED' }

    // locks the tenant row first, as an invitation does, so two of them cannot take the last seat
    const full = await seatsAreTaken(tx)
    const target = (
      await tx.query<{ role: Role; status: 'ACTIVE' | 'SUSPENDED'; version: number }>(
        `SELECT role, status, COALESCE(version, 1)::int AS version
           FROM membership WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE`,
        [memberId],
      )
    ).rows[0]
    if (!target) return { ok: false, status: 404, code: 'not_found' }
    if (!canAssignRole({ role: caller.role }, target.role, role)) return { ok: false, status: 403, code: 'forbidden' }
    if (target.status !== 'SUSPENDED') return { ok: false, status: 409, code: 'NOT_REMOVED' }
    if (typeof body?.expectedVersion === 'number' && body.expectedVersion !== target.version) {
      return { ok: false, status: 409, code: 'STALE_VERSION' }
    }
    if (full) return { ok: false, status: 409, code: 'SEAT_LIMIT_REACHED' }

    await tx.query(
      `UPDATE role_grant SET revoked_at = now(), revoked_by = app_user_id()
        WHERE tenant_id = app_tenant_id() AND membership_id = $1::uuid AND revoked_at IS NULL`,
      [memberId],
    )
    await tx.query(
      `UPDATE membership SET role = $2, status = 'ACTIVE', suspended_at = NULL, version = COALESCE(version, 1) + 1
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [memberId, role],
    )
    await writeTeamAuditLog(tx, {
      tenantId: session.tenantId,
      actorUserId: session.userId,
      action: 'member.restored',
      targetType: 'membership',
      targetId: memberId,
      metadata: { previousRole: target.role, role },
    })
    return { ok: true, restoredId: memberId }
  })
}
