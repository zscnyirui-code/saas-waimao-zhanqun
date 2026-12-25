// OPS-PLATFORM-CORE-PG-WIRING（UI-OP-01..04 / P0）：
// 平台运营台（apps/ops）专用 PostgreSQL 真库会话校验、租户治理（冻结/解冻/应急下线开关）、
// 页脚举报工单（abuse_report）分拣处置与不可篡改审计日志（audit_log）仓储实现。
// 严格遵循 DB_ENTRY=ops（仅开放 app_platform / app_auth）、强制 UUID staffId 校验与 R-044 / R-047 / R-108 / R-142 数据库约束。

import { createHash, randomBytes } from 'node:crypto'
import { AppError, currencyExponent, STAFF_ROLES, type StaffRole } from '@platform/core'
import { connectFromEnv, type Db, SYSTEM_STAFF_ID, type Tx } from '@platform/db'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{16,128}$/

export type OpsMappedConsoleRole = 'OPS_READONLY' | 'OPS_SUPPORT' | 'OPS_RISK' | 'OPS_SUPER_ADMIN'

export type OpsTenantStatus = 'ONBOARDING' | 'ACTIVE' | 'SUSPENDED' | 'CLOSED'
export type OpsTenantSiteStatus = 'NORMAL' | 'SUBDOMAIN_ONLY' | 'FROZEN' | 'OFFLINE'
export type OpsTenantTrustLevel = 'T0' | 'T1' | 'T2'

export type OpsAbuseReportSource = 'SITE_FOOTER' | 'EMAIL' | 'PRE_PUBLISH_SCAN' | 'STAFF'
export type OpsAbuseReportCategory = 'COUNTERFEIT' | 'PROHIBITED_GOODS' | 'EXPORT_CONTROLLED' | 'FRAUD' | 'COPYRIGHT' | 'TRADEMARK' | 'IMPERSONATION' | 'OTHER'
export type OpsAbuseReportStatus = 'NEW' | 'IN_REVIEW' | 'ACTIONED' | 'DISMISSED'

export type OpsGovernanceOperation = 'EMERGENCY_OFFLINE' | 'EMERGENCY_RESTORE' | 'REQUEST_FREEZE' | 'APPROVE_FREEZE' | 'UNFREEZE'

export interface OpsVerifiedStaff {
  readonly staffId: string
  readonly email: string | null
  readonly displayName: string
  readonly staffRole: StaffRole
  readonly opsRole: OpsMappedConsoleRole
  readonly preferredLocale: string
  readonly isQaReadOnly?: boolean
}

export interface OpsTenantRecord {
  readonly tenantId: string
  readonly slug: string
  readonly legalName: string
  readonly displayNameZh: string
  readonly country: string
  readonly trustLevel: OpsTenantTrustLevel
  readonly status: OpsTenantStatus
  readonly siteStatus: OpsTenantSiteStatus
  readonly industryPack: string | null
  readonly industryPackVersion: string | null
  readonly primaryDomain: string | null
  readonly inquiries30dCount: number
  readonly openAbuseReportCount: number
  readonly createdAt: string
  readonly updatedAt: string
  readonly shortRef?: string
  readonly walletDisplay?: string
  readonly canWriteGovernance?: boolean
}

export interface OpsStaffActionRecord {
  readonly id: string
  readonly staffId: string
  readonly tenantId: string | null
  readonly actionType: string
  readonly status: 'PENDING_REVIEW' | 'EFFECTIVE' | 'REVOKED'
  readonly riskLevel: 'NORMAL' | 'HIGH'
  readonly reviewMode: 'NONE' | 'SECOND_PERSON' | 'DELAYED'
  readonly reason: string
  readonly requestedAt: string
  readonly effectiveAt: string | null
  readonly reviewedBy: string | null
  readonly reviewedAt: string | null
  readonly reviewNote: string | null
}

export interface OpsAuditLogRecord {
  readonly id: string
  readonly tenantId: string | null
  readonly actorType: string
  readonly actorId: string | null
  readonly staffId: string | null
  readonly action: string
  readonly targetType: string
  readonly targetId: string | null
  readonly accessReason: string | null
  readonly requestId: string | null
  readonly metadata: Readonly<Record<string, unknown>>
  readonly createdAt: string
}

export interface OpsTenantDetailSnapshot {
  readonly tenant: OpsTenantRecord
  readonly edgeRoutes: readonly { readonly hostname: string; readonly siteStatus: OpsTenantSiteStatus }[]
  readonly pendingActions: readonly OpsStaffActionRecord[]
  readonly recentAuditLogs: readonly OpsAuditLogRecord[]
}

export interface OpsTenantGovernanceMutationInput {
  readonly staffId: string
  readonly tenantId: string
  readonly operation: OpsGovernanceOperation
  readonly reason: string
  readonly idempotencyKey?: string | null
  readonly freezeKind?: 'TENANT_FREEZE' | 'SITE_FREEZE'
  readonly staffActionId?: string | null
}

export interface OpsTenantGovernanceMutationResult {
  readonly tenant: OpsTenantRecord
  readonly staffAction: OpsStaffActionRecord
}

export interface OpsAbuseReportRecord {
  readonly id: string
  readonly tenantId: string | null
  readonly tenantSlug: string | null
  readonly tenantLegalName: string | null
  readonly tenantSiteStatus: OpsTenantSiteStatus | null
  readonly source: OpsAbuseReportSource
  readonly category: OpsAbuseReportCategory
  readonly targetUrl: string
  readonly description: string
  readonly reporterEmailMasked: string | null
  readonly status: OpsAbuseReportStatus
  readonly assigneeId: string | null
  readonly resolutionNote: string | null
  readonly resolvedBy: string | null
  readonly resolvedAt: string | null
  readonly receivedAt: string
  readonly updatedAt: string
}

export function isValidOpsUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

export function assertOpsUuid(value: unknown, fieldName: string): string {
  if (!isValidOpsUuid(value)) {
    throw new AppError('invalid_input', `${fieldName} must be a valid UUID`)
  }
  return value.toLowerCase()
}

export function assertOpsDbEntry(db: Db): void {
  if (!db.roles.includes('app_platform')) {
    throw new AppError('forbidden', 'DB_ENTRY=ops (app_platform) database entry is required')
  }
}

export function mapDbStaffRoleToOpsRole(role: StaffRole): OpsMappedConsoleRole {
  switch (role) {
    case 'PLATFORM_ADMIN':
      return 'OPS_SUPER_ADMIN'
    case 'OPERATIONS':
    case 'REVIEWER':
      return 'OPS_RISK'
    case 'SUPPORT':
      return 'OPS_SUPPORT'
    case 'FINANCE_OPS':
      return 'OPS_READONLY'
  }
}

function assertAuditReason(raw: unknown, fieldName = 'reason'): string {
  if (typeof raw !== 'string') {
    throw new AppError('invalid_input', `${fieldName} is required`)
  }
  const trimmed = raw.trim()
  if (trimmed.length < 4 || trimmed.length > 500) {
    throw new AppError('invalid_input', `${fieldName} must be between 4 and 500 characters`)
  }
  return trimmed
}

function assertIdempotencyKey(raw: unknown): string {
  if (typeof raw !== 'string' || !IDEMPOTENCY_KEY_RE.test(raw.trim())) {
    throw new AppError('invalid_input', 'idempotencyKey must be 16-128 characters matching [A-Za-z0-9_.:-]')
  }
  return raw.trim()
}

function toIsoString(val: Date | string): string {
  if (val instanceof Date) return val.toISOString()
  const parsed = new Date(val)
  return Number.isNaN(parsed.getTime()) ? String(val) : parsed.toISOString()
}

function toOptionalIsoString(val: Date | string | null | undefined): string | null {
  if (val === null || val === undefined) return null
  return toIsoString(val)
}

function parseJsonObject(val: unknown): Readonly<Record<string, unknown>> {
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val) as unknown
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return {}
    }
  }
  if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, unknown>
  }
  return {}
}

function maskEmail(email: string | null): string | null {
  if (!email) return null
  const at = email.indexOf('@')
  if (at <= 0) return '***'
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  return `${local.slice(0, 1)}***@${domain}`
}

function isStaffRole(role: unknown): role is StaffRole {
  return typeof role === 'string' && (STAFF_ROLES as readonly string[]).includes(role)
}

function mapPgMutationError(error: unknown): never {
  if (error instanceof AppError) throw error
  const pg = error as { code?: string; constraint?: string } | null
  if (pg?.code === '23505') {
    throw new AppError('conflict', pg.constraint ? `Duplicate key constraint: ${pg.constraint}` : 'Duplicate operation conflict')
  }
  if (pg?.code === '42501') {
    throw new AppError('forbidden', 'Database role or staff permission denied')
  }
  if (pg?.code === '23514') {
    throw new AppError('conflict', 'Database state constraint rejected this operation')
  }
  throw error
}

/** 建立 DB_ENTRY=ops 的真实平台运营台连接池（仅开放 app_platform 与 app_auth） */
export async function connectOpsDbFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<Db> {
  return connectFromEnv({ entry: 'ops', env })
}

/**
 * 真实平台管理员/运营员工会话校验：
 * - 非 UUID staffId（如历史假绿 'staff-demo'）一律 401 unauthenticated 拒绝；
 * - SYSTEM_STAFF_ID、非 staff_account、is_system=true、erased_at 非空一律 403 forbidden 拒绝；
 * - 若该员工在 session 表存在 OPS 会话且已全部吊销/过期，返回 401 unauthenticated。
 */
export async function verifyOpsPlatformStaffInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly email?: string | null
    readonly sessionId?: string
    readonly reason?: string
    readonly allowedRoles?: readonly StaffRole[]
  },
): Promise<OpsVerifiedStaff> {
  assertOpsDbEntry(db)
  if (!isValidOpsUuid(input.staffId)) {
    throw new AppError('unauthenticated', 'staffId must be a valid UUID')
  }
  const staffId = input.staffId.toLowerCase()
  if (staffId === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'System staff account cannot establish an operator session')
  }
  const reason = assertAuditReason(input.reason ?? '运营台平台员工会话校验', 'reason')

  return db.asPlatform({ staffId, reason }, async (tx) => {
    const res = await tx.query<{
      user_id: string
      role: string
      is_system: boolean
      email: string | null
      display_name: string
      preferred_locale: string
      erased_at: Date | string | null
      has_ops_sessions: boolean
      has_active_ops_session: boolean
    }>(
      `SELECT
         s.user_id,
         s.role,
         s.is_system,
         u.email,
         u.display_name,
         u.preferred_locale,
         u.erased_at,
         EXISTS (
           SELECT 1 FROM session sess
           WHERE sess.user_id = s.user_id AND sess.app = 'OPS'
         ) AS has_ops_sessions,
         EXISTS (
           SELECT 1 FROM session sess
           WHERE sess.user_id = s.user_id
             AND sess.app = 'OPS'
             AND ($2::uuid IS NULL OR sess.id = $2::uuid)
             AND sess.revoked_at IS NULL
             AND sess.mfa_verified_at IS NOT NULL
             AND sess.expires_at > now()
             AND sess.idle_expires_at > now()
         ) AS has_active_ops_session
       FROM staff_account s
       JOIN user_account u ON u.id = s.user_id
       WHERE s.user_id = $1::uuid`,
      [staffId, input.sessionId ? assertOpsUuid(input.sessionId, 'sessionId') : null],
    )
    const row = res.rows[0]
    if (!row || !isStaffRole(row.role)) {
      throw new AppError('forbidden', 'Active platform staff account not found')
    }
    if (row.is_system || row.erased_at !== null) {
      throw new AppError('forbidden', 'Platform staff account is system-reserved or deactivated')
    }
    if (input.email && input.email.trim() !== '') {
      const expectedEmail = input.email.trim().toLowerCase()
      if (!row.email || row.email.trim().toLowerCase() !== expectedEmail) {
        throw new AppError('unauthenticated', 'Staff session email does not match database account')
      }
    }
    if ((input.sessionId || row.has_ops_sessions) && !row.has_active_ops_session) {
      throw new AppError('unauthenticated', 'All OPS sessions for this staff member have expired or been revoked')
    }
    if (input.allowedRoles && input.allowedRoles.length > 0 && !input.allowedRoles.includes(row.role)) {
      throw new AppError('forbidden', 'Insufficient platform staff role for this action')
    }

    return {
      staffId: row.user_id.toLowerCase(),
      email: row.email,
      displayName: row.display_name,
      staffRole: row.role,
      opsRole: mapDbStaffRoleToOpsRole(row.role),
      preferredLocale: row.preferred_locale,
    }
  })
}

/**
 * 运营台登录两步验证通过后的真库身份核验与服务端会话落库：
 * 先经 app_auth 按邮箱精确查找 user_account，再经 app_platform 校验活跃 staff_account 并写入 session (app='OPS') 与 login_event。
 */
export async function authenticateOpsStaffByEmailInDb(
  db: Db,
  input: {
    readonly email: string
    readonly ip?: string | null
    readonly userAgent?: string | null
  },
): Promise<{ readonly staff: OpsVerifiedStaff; readonly sessionId: string }> {
  assertOpsDbEntry(db)
  if (!db.roles.includes('app_auth')) {
    throw new AppError('forbidden', 'DB_ENTRY=ops requires app_auth role for login lookup')
  }
  const normalizedEmail = String(input.email ?? '')
    .trim()
    .toLowerCase()
  if (!EMAIL_RE.test(normalizedEmail)) {
    throw new AppError('invalid_input', 'Invalid staff email format')
  }

  const user = await db.asAuth({ lookup: { email: normalizedEmail } }, async (tx) => {
    const res = await tx.query<{
      id: string
      email: string | null
      display_name: string
      preferred_locale: string
      erased_at: Date | string | null
    }>(
      `SELECT id, email, display_name, preferred_locale, erased_at
       FROM user_account
       WHERE lower(email) = $1
       LIMIT 1`,
      [normalizedEmail],
    )
    return res.rows[0] ?? null
  })

  if (!user || user.erased_at !== null || user.id.toLowerCase() === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'No active platform staff account found for this email')
  }

  const staffId = user.id.toLowerCase()
  const ipParam = typeof input.ip === 'string' && input.ip.trim().length > 0 ? input.ip.trim() : null
  const uaParam = typeof input.userAgent === 'string' && input.userAgent.trim().length > 0 ? input.userAgent.trim().slice(0, 512) : null

  return db.asPlatform({ staffId, reason: '运营台员工两步验证登录签发会话' }, async (tx) => {
    const staffRes = await tx.query<{ user_id: string; role: string; is_system: boolean }>(
      `SELECT user_id, role, is_system
       FROM staff_account
       WHERE user_id = $1::uuid`,
      [staffId],
    )
    const staffRow = staffRes.rows[0]
    if (!staffRow || staffRow.is_system || !isStaffRole(staffRow.role)) {
      throw new AppError('forbidden', 'Account is not an authorized platform staff member')
    }

    const tokenHash = createHash('sha256').update(randomBytes(32)).digest()
    const identifierHash = createHash('sha256').update(normalizedEmail).digest()

    const sessRes = await tx.query<{ id: string }>(
      `INSERT INTO session (
         user_id, app, token_hash, login_method, mfa_verified_at,
         ip, user_agent, idle_expires_at, expires_at
       ) VALUES (
         $1::uuid, 'OPS', $2, 'EMAIL_CODE', now(),
         $3::inet, $4, now() + interval '8 hours', now() + interval '8 hours'
       )
       RETURNING id`,
      [staffId, tokenHash, ipParam, uaParam],
    )
    const sessionId = sessRes.rows[0]?.id
    if (!sessionId) {
      throw new AppError('internal', 'Failed to create OPS staff session')
    }

    await tx.query(
      `INSERT INTO login_event (
         user_id, session_id, event, method, app, identifier_hash, ip, user_agent
       ) VALUES (
         $1::uuid, $2::uuid, 'LOGIN', 'TOTP', 'OPS', $3, $4::inet, $5
       )`,
      [staffId, sessionId, identifierHash, ipParam, uaParam],
    )

    return {
      sessionId,
      staff: {
        staffId,
        email: user.email,
        displayName: user.display_name,
        staffRole: staffRow.role,
        opsRole: mapDbStaffRoleToOpsRole(staffRow.role),
        preferredLocale: user.preferred_locale,
      },
    }
  })
}

const EN_INT_FORMATTER = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
  useGrouping: true,
})

function formatTenantWalletMicros(rawCurrency: string | null | undefined, rawMicros: string | null | undefined): string | undefined {
  if (!rawCurrency) return undefined
  const upper = rawCurrency.trim().toUpperCase()
  const micros = typeof rawMicros === 'string' && /^-?\d+$/.test(rawMicros.trim()) ? BigInt(rawMicros.trim()) : 0n
  if (/^[A-Z]{3}$/.test(upper) && currencyExponent(upper) === 0) {
    return `${upper} ${EN_INT_FORMATTER.format(micros / 1_000_000n)}`
  }
  const hundredths = micros / 10_000n
  const negative = hundredths < 0n
  const abs = negative ? -hundredths : hundredths
  const whole = abs / 100n
  const rem = abs % 100n
  return `${upper} ${negative ? '-' : ''}${EN_INT_FORMATTER.format(whole)}.${String(rem).padStart(2, '0')}`
}

function toShortTenantCode(idLower: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < idLower.length; i += 1) {
    hash ^= idLower.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `TNT-${(hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(-6)}`
}

interface SqlTenantRow {
  readonly id: string
  readonly slug: string
  readonly legal_name: string
  readonly display_name_zh: string
  readonly country: string
  readonly trust_level: OpsTenantTrustLevel
  readonly status: OpsTenantStatus
  readonly site_status: OpsTenantSiteStatus
  readonly industry_pack: string | null
  readonly industry_pack_version: string | null
  readonly primary_domain: string | null
  readonly wallet_currency: string | null
  readonly wallet_balance_micros: string | null
  readonly inquiries_30d_count: number | string
  readonly open_abuse_report_count: number | string
  readonly created_at: Date | string
  readonly updated_at: Date | string
}

function mapSqlTenantRow(row: SqlTenantRow, canWriteGovernance?: boolean): OpsTenantRecord {
  const idLower = row.id.toLowerCase()
  const walletDisplay = formatTenantWalletMicros(row.wallet_currency, row.wallet_balance_micros)
  return {
    tenantId: idLower,
    slug: row.slug,
    legalName: row.legal_name,
    displayNameZh: row.display_name_zh,
    country: row.country,
    trustLevel: row.trust_level,
    status: row.status,
    siteStatus: row.site_status,
    industryPack: row.industry_pack,
    industryPackVersion: row.industry_pack_version,
    primaryDomain: row.primary_domain,
    inquiries30dCount: Number(row.inquiries_30d_count),
    openAbuseReportCount: Number(row.open_abuse_report_count),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    shortRef: toShortTenantCode(idLower),
    ...(walletDisplay ? { walletDisplay } : {}),
    ...(canWriteGovernance !== undefined ? { canWriteGovernance } : {}),
  }
}

async function querySingleTenantRecord(tx: Tx, tenantId: string): Promise<OpsTenantRecord> {
  const res = await tx.query<SqlTenantRow>(
    `SELECT
       t.id,
       t.slug,
       t.legal_name,
       t.display_name_zh,
       t.country,
       t.trust_level,
       t.status,
       t.site_status,
       t.industry_pack,
       t.industry_pack_version,
       (
         SELECT sd.hostname
         FROM site_domain sd
         WHERE sd.tenant_id = t.id AND sd.is_primary = true AND sd.status <> 'REMOVED'
         LIMIT 1
       ) AS primary_domain,
       (
         SELECT w.currency
         FROM wallet w
         WHERE w.tenant_id = t.id
         LIMIT 1
       ) AS wallet_currency,
       (
         SELECT coalesce(g.balance_micros, 0)::text
         FROM balance_gate g
         WHERE g.tenant_id = t.id
         LIMIT 1
       ) AS wallet_balance_micros,
       (
         SELECT count(*)::int
         FROM inquiry i
         WHERE i.tenant_id = t.id AND i.received_at >= now() - interval '30 days'
       ) AS inquiries_30d_count,
       (
         SELECT count(*)::int
         FROM abuse_report ar
         WHERE ar.tenant_id = t.id AND ar.status IN ('NEW', 'IN_REVIEW')
       ) AS open_abuse_report_count,
       t.created_at,
       t.updated_at
     FROM tenant t
     WHERE t.id = $1::uuid`,
    [tenantId],
  )
  const row = res.rows[0]
  if (!row) throw new AppError('not_found', 'Tenant not found')
  return mapSqlTenantRow(row)
}

interface SqlStaffActionRow {
  readonly id: string
  readonly staff_id: string
  readonly tenant_id: string | null
  readonly action_type: string
  readonly status: 'PENDING_REVIEW' | 'EFFECTIVE' | 'REVOKED'
  readonly risk_level: 'NORMAL' | 'HIGH'
  readonly review_mode: 'NONE' | 'SECOND_PERSON' | 'DELAYED'
  readonly reason: string
  readonly requested_at: Date | string
  readonly effective_at: Date | string | null
  readonly reviewed_by: string | null
  readonly reviewed_at: Date | string | null
  readonly review_note: string | null
}

function mapSqlStaffActionRow(row: SqlStaffActionRow): OpsStaffActionRecord {
  return {
    id: row.id.toLowerCase(),
    staffId: row.staff_id.toLowerCase(),
    tenantId: row.tenant_id ? row.tenant_id.toLowerCase() : null,
    actionType: row.action_type,
    status: row.status,
    riskLevel: row.risk_level,
    reviewMode: row.review_mode,
    reason: row.reason,
    requestedAt: toIsoString(row.requested_at),
    effectiveAt: toOptionalIsoString(row.effective_at),
    reviewedBy: row.reviewed_by ? row.reviewed_by.toLowerCase() : null,
    reviewedAt: toOptionalIsoString(row.reviewed_at),
    reviewNote: row.review_note,
  }
}

interface SqlAuditLogRow {
  readonly id: string
  readonly tenant_id: string | null
  readonly actor_type: string
  readonly actor_id: string | null
  readonly staff_id: string | null
  readonly action: string
  readonly target_type: string
  readonly target_id: string | null
  readonly access_reason: string | null
  readonly request_id: string | null
  readonly metadata: unknown
  readonly created_at: Date | string
}

function mapSqlAuditLogRow(row: SqlAuditLogRow): OpsAuditLogRecord {
  return {
    id: row.id.toLowerCase(),
    tenantId: row.tenant_id ? row.tenant_id.toLowerCase() : null,
    actorType: row.actor_type,
    actorId: row.actor_id ? row.actor_id.toLowerCase() : null,
    staffId: row.staff_id ? row.staff_id.toLowerCase() : null,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id ? row.target_id.toLowerCase() : null,
    accessReason: row.access_reason,
    requestId: row.request_id,
    metadata: parseJsonObject(row.metadata),
    createdAt: toIsoString(row.created_at),
  }
}

async function appendPlatformBusinessAudit(
  tx: Tx,
  entry: {
    readonly tenantId: string | null
    readonly staffId: string
    readonly action: string
    readonly targetType: string
    readonly targetId: string | null
    readonly reason: string
    readonly metadata: Readonly<Record<string, unknown>>
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (
       tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata
     ) VALUES (
       $1::uuid, 'STAFF', $2::uuid, $3, $4, $5::uuid, $6, $7::jsonb
     )`,
    [entry.tenantId, entry.staffId, entry.action, entry.targetType, entry.targetId, entry.reason, JSON.stringify(entry.metadata)],
  )
}

/** 真库读取平台租户台账列表（脱敏，不含买家联系信息与原始询盘正文） */
export async function listOpsTenantsFromDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly search?: string
    readonly tenantIds?: readonly string[]
    readonly status?: string
    readonly siteStatus?: string
    readonly trustLevel?: string
    readonly limit?: number
  },
): Promise<readonly OpsTenantRecord[]> {
  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason: '运营台读取租户台账目录',
  })

  const clauses: string[] = []
  const params: unknown[] = []

  if (input.tenantIds) {
    params.push(input.tenantIds.map((id) => assertOpsUuid(id, 'tenantId')))
    clauses.push(`t.id = ANY($${params.length}::uuid[])`)
  }

  const search = input.search?.trim()
  if (search) {
    params.push(`%${search.toLowerCase()}%`)
    const idx = params.length
    clauses.push(
      `(lower(t.slug) LIKE $${idx} OR lower(t.legal_name) LIKE $${idx} OR lower(t.display_name_zh) LIKE $${idx} OR lower(t.id::text) LIKE $${idx} OR EXISTS (SELECT 1 FROM site_domain sd WHERE sd.tenant_id = t.id AND lower(sd.hostname) LIKE $${idx}))`,
    )
  }

  const status = input.status?.trim().toUpperCase()
  if (status && status !== 'ALL') {
    if (!['ONBOARDING', 'ACTIVE', 'SUSPENDED', 'CLOSED'].includes(status)) {
      throw new AppError('invalid_input', 'Invalid tenant status filter')
    }
    params.push(status)
    clauses.push(`t.status = $${params.length}`)
  }

  const siteStatus = input.siteStatus?.trim().toUpperCase()
  if (siteStatus && siteStatus !== 'ALL') {
    if (!['NORMAL', 'SUBDOMAIN_ONLY', 'FROZEN', 'OFFLINE'].includes(siteStatus)) {
      throw new AppError('invalid_input', 'Invalid tenant siteStatus filter')
    }
    params.push(siteStatus)
    clauses.push(`t.site_status = $${params.length}`)
  }

  const trustLevel = input.trustLevel?.trim().toUpperCase()
  if (trustLevel && trustLevel !== 'ALL') {
    if (!['T0', 'T1', 'T2'].includes(trustLevel)) {
      throw new AppError('invalid_input', 'Invalid tenant trustLevel filter')
    }
    params.push(trustLevel)
    clauses.push(`t.trust_level = $${params.length}`)
  }

  const safeLimit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200)
  params.push(safeLimit)
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const canWriteGovernance = (verified.staffRole === 'PLATFORM_ADMIN' || verified.staffRole === 'OPERATIONS') && !Array.isArray(input.tenantIds)

  return db.asPlatform({ staffId: verified.staffId, reason: '运营台查询租户台账目录' }, async (tx) => {
    const res = await tx.query<SqlTenantRow>(
      `SELECT
         t.id,
         t.slug,
         t.legal_name,
         t.display_name_zh,
         t.country,
         t.trust_level,
         t.status,
         t.site_status,
         t.industry_pack,
         t.industry_pack_version,
         (
           SELECT sd.hostname
           FROM site_domain sd
           WHERE sd.tenant_id = t.id AND sd.is_primary = true AND sd.status <> 'REMOVED'
           LIMIT 1
         ) AS primary_domain,
         (
           SELECT w.currency
           FROM wallet w
           WHERE w.tenant_id = t.id
           LIMIT 1
         ) AS wallet_currency,
         (
           SELECT coalesce(g.balance_micros, 0)::text
           FROM balance_gate g
           WHERE g.tenant_id = t.id
           LIMIT 1
         ) AS wallet_balance_micros,
         (
           SELECT count(*)::int
           FROM inquiry i
           WHERE i.tenant_id = t.id AND i.received_at >= now() - interval '30 days'
         ) AS inquiries_30d_count,
         (
           SELECT count(*)::int
           FROM abuse_report ar
           WHERE ar.tenant_id = t.id AND ar.status IN ('NEW', 'IN_REVIEW')
         ) AS open_abuse_report_count,
         t.created_at,
         t.updated_at
       FROM tenant t
       ${whereSql}
       ORDER BY t.updated_at DESC, t.id ASC
       LIMIT $${params.length}`,
      params,
    )
    return res.rows.map((r) => mapSqlTenantRow(r, canWriteGovernance))
  })
}

/** 读取单租户 360 脱敏概览、边缘路由状态、待复核高危动作及近期审计日志，并记录访问留痕 */
export async function getOpsTenantDetailFromDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly tenantId: string
    readonly reason?: string
  },
): Promise<OpsTenantDetailSnapshot> {
  const tenantId = assertOpsUuid(input.tenantId, 'tenantId')
  const reason = assertAuditReason(input.reason ?? '运营台查看租户360脱敏概览', 'reason')
  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason,
  })

  return db.asPlatform({ staffId: verified.staffId, reason, tenantId }, async (tx) => {
    const tenant = await querySingleTenantRecord(tx, tenantId)

    await appendPlatformBusinessAudit(tx, {
      tenantId,
      staffId: verified.staffId,
      action: 'tenant.ops_detail_view',
      targetType: 'tenant',
      targetId: tenantId,
      reason,
      metadata: {
        slug: tenant.slug,
        status: tenant.status,
        siteStatus: tenant.siteStatus,
      },
    })

    const routesRes = await tx.query<{ hostname: string; site_status: OpsTenantSiteStatus }>(
      `SELECT hostname, site_status
       FROM edge_route
       WHERE tenant_id = $1::uuid
       ORDER BY hostname ASC`,
      [tenantId],
    )

    const actionsRes = await tx.query<SqlStaffActionRow>(
      `SELECT
         id, staff_id, tenant_id, action_type, status, risk_level, review_mode,
         reason, requested_at, effective_at, reviewed_by, reviewed_at, review_note
       FROM staff_action
       WHERE tenant_id = $1::uuid
       ORDER BY requested_at DESC, id DESC
       LIMIT 20`,
      [tenantId],
    )

    const logsRes = await tx.query<SqlAuditLogRow>(
      `SELECT
         id, tenant_id, actor_type, actor_id, staff_id, action,
         target_type, target_id, access_reason, request_id, metadata, created_at
       FROM audit_log
       WHERE tenant_id = $1::uuid
       ORDER BY created_at DESC, id DESC
       LIMIT 25`,
      [tenantId],
    )

    return {
      tenant,
      edgeRoutes: routesRes.rows.map((r) => ({ hostname: r.hostname, siteStatus: r.site_status })),
      pendingActions: actionsRes.rows.map(mapSqlStaffActionRow),
      recentAuditLogs: logsRes.rows.map(mapSqlAuditLogRow),
    }
  })
}

function restoredSiteStatusForTrust(trustLevel: OpsTenantTrustLevel): OpsTenantSiteStatus {
  return trustLevel === 'T0' ? 'SUBDOMAIN_ONLY' : 'NORMAL'
}

/**
 * 租户状态治理（应急下线开关 / 应急恢复 / 冻结双人复核申请 / 独立第二人复核生效 / 解冻恢复）：
 * - 全部写操作均在同一事务内登记 staff_action、更新 tenant（并经 trg_tenant_guards 同步本租户全部 edge_route）且写入不可篡改 audit_log；
 * - TENANT_FREEZE / SITE_FREEZE 遵循 R-044 第 2 款高危双人复核（禁止自审自批）。
 */
export async function mutateOpsTenantGovernanceInDb(db: Db, input: OpsTenantGovernanceMutationInput): Promise<OpsTenantGovernanceMutationResult> {
  const tenantId = assertOpsUuid(input.tenantId, 'tenantId')
  const reason = assertAuditReason(input.reason, 'reason')
  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason,
    allowedRoles: ['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER'],
  })

  if (input.operation === 'APPROVE_FREEZE') {
    const staffActionId = assertOpsUuid(input.staffActionId, 'staffActionId')
    try {
      return await db.asPlatform(
        {
          staffId: verified.staffId,
          reason,
          tenantId,
          staffActionId,
        },
        async (tx) => {
          const tenantLock = await tx.query<{
            id: string
            status: OpsTenantStatus
            site_status: OpsTenantSiteStatus
            trust_level: OpsTenantTrustLevel
            industry_pack: string | null
          }>(
            `SELECT id, status, site_status, trust_level, industry_pack
             FROM tenant
             WHERE id = $1::uuid
             FOR UPDATE`,
            [tenantId],
          )
          const currentTenant = tenantLock.rows[0]
          if (!currentTenant) throw new AppError('not_found', 'Tenant not found')
          if (currentTenant.status === 'CLOSED') {
            throw new AppError('conflict', 'Closed tenant cannot be modified')
          }

          const actionLock = await tx.query<SqlStaffActionRow>(
            `SELECT
               id, staff_id, tenant_id, action_type, status, risk_level, review_mode,
               reason, requested_at, effective_at, reviewed_by, reviewed_at, review_note
             FROM staff_action
             WHERE id = $1::uuid AND tenant_id = $2::uuid
             FOR UPDATE`,
            [staffActionId, tenantId],
          )
          const pending = actionLock.rows[0]
          if (!pending) throw new AppError('not_found', 'Pending freeze staff_action not found')
          if (pending.status !== 'PENDING_REVIEW') {
            throw new AppError('conflict', 'Freeze staff_action is not in PENDING_REVIEW status')
          }
          if (pending.staff_id.toLowerCase() === verified.staffId) {
            throw new AppError('forbidden', 'High-risk freeze requires an independent second reviewer (self-approval forbidden)')
          }
          if (pending.action_type !== 'TENANT_FREEZE' && pending.action_type !== 'SITE_FREEZE') {
            throw new AppError('invalid_input', 'staffActionId is not a freeze action')
          }

          const updatedActionRes = await tx.query<SqlStaffActionRow>(
            `UPDATE staff_action
             SET status = 'EFFECTIVE',
                 reviewed_by = $1::uuid,
                 review_note = $2
             WHERE id = $3::uuid
             RETURNING
               id, staff_id, tenant_id, action_type, status, risk_level, review_mode,
               reason, requested_at, effective_at, reviewed_by, reviewed_at, review_note`,
            [verified.staffId, reason, staffActionId],
          )
          const effectiveAction = updatedActionRes.rows[0]
          if (!effectiveAction) throw new AppError('internal', 'Failed to approve freeze staff_action')

          await tx.query(`SELECT set_config('app.staff_action_id', $1, true)`, [staffActionId])

          let nextStatus = currentTenant.status
          let nextSiteStatus = currentTenant.site_status
          if (pending.action_type === 'TENANT_FREEZE') {
            nextStatus = 'SUSPENDED'
            nextSiteStatus = 'OFFLINE'
            await tx.query(`UPDATE tenant SET status = 'SUSPENDED', site_status = 'OFFLINE' WHERE id = $1::uuid`, [tenantId])
          } else {
            nextSiteStatus = 'FROZEN'
            await tx.query(`UPDATE tenant SET site_status = 'FROZEN' WHERE id = $1::uuid`, [tenantId])
          }

          await appendPlatformBusinessAudit(tx, {
            tenantId,
            staffId: verified.staffId,
            action: pending.action_type === 'TENANT_FREEZE' ? 'tenant.frozen' : 'tenant.site_frozen',
            targetType: 'tenant',
            targetId: tenantId,
            reason,
            metadata: {
              previousStatus: currentTenant.status,
              nextStatus,
              previousSiteStatus: currentTenant.site_status,
              nextSiteStatus,
              staffActionId,
              requestedBy: pending.staff_id.toLowerCase(),
            },
          })

          return {
            tenant: await querySingleTenantRecord(tx, tenantId),
            staffAction: mapSqlStaffActionRow(effectiveAction),
          }
        },
      )
    } catch (error) {
      mapPgMutationError(error)
    }
  }

  const idempotencyKey = assertIdempotencyKey(input.idempotencyKey)

  try {
    return await db.asPlatform({ staffId: verified.staffId, reason, tenantId }, async (tx) => {
      const tenantLock = await tx.query<{
        id: string
        status: OpsTenantStatus
        site_status: OpsTenantSiteStatus
        trust_level: OpsTenantTrustLevel
        industry_pack: string | null
      }>(
        `SELECT id, status, site_status, trust_level, industry_pack
         FROM tenant
         WHERE id = $1::uuid
         FOR UPDATE`,
        [tenantId],
      )
      const currentTenant = tenantLock.rows[0]
      if (!currentTenant) throw new AppError('not_found', 'Tenant not found')
      if (currentTenant.status === 'CLOSED') {
        throw new AppError('conflict', 'Closed tenant cannot be reactivated or modified')
      }

      if (input.operation === 'EMERGENCY_OFFLINE') {
        const actionRes = await tx.query<SqlStaffActionRow>(
          `INSERT INTO staff_action (
             staff_id, tenant_id, action_type, target_type, target_ref,
             params, reason, risk_level, review_mode, idempotency_key
           ) VALUES (
             $1::uuid, $2::uuid, 'SITE_TAKEDOWN', 'tenant', $3,
             '{"emergency":true}'::jsonb, $4, 'HIGH', 'SECOND_PERSON', $5
           )
           RETURNING
             id, staff_id, tenant_id, action_type, status, risk_level, review_mode,
             reason, requested_at, effective_at, reviewed_by, reviewed_at, review_note`,
          [verified.staffId, tenantId, tenantId, reason, idempotencyKey],
        )
        const actionRow = actionRes.rows[0]
        if (!actionRow) throw new AppError('internal', 'Failed to record emergency takedown staff_action')

        await tx.query(`UPDATE tenant SET site_status = 'OFFLINE' WHERE id = $1::uuid`, [tenantId])

        await appendPlatformBusinessAudit(tx, {
          tenantId,
          staffId: verified.staffId,
          action: 'tenant.emergency_offline',
          targetType: 'tenant',
          targetId: tenantId,
          reason,
          metadata: {
            previousSiteStatus: currentTenant.site_status,
            nextSiteStatus: 'OFFLINE',
            staffActionId: actionRow.id.toLowerCase(),
            idempotencyKey,
          },
        })

        return {
          tenant: await querySingleTenantRecord(tx, tenantId),
          staffAction: mapSqlStaffActionRow(actionRow),
        }
      }

      if (input.operation === 'EMERGENCY_RESTORE') {
        const nextSiteStatus = restoredSiteStatusForTrust(currentTenant.trust_level)
        const actionRes = await tx.query<SqlStaffActionRow>(
          `INSERT INTO staff_action (
             staff_id, tenant_id, action_type, target_type, target_ref,
             params, reason, risk_level, review_mode, idempotency_key
           ) VALUES (
             $1::uuid, $2::uuid, 'SITE_RESTORE', 'tenant', $3,
             $4::jsonb, $5, 'NORMAL', 'NONE', $6
           )
           RETURNING
             id, staff_id, tenant_id, action_type, status, risk_level, review_mode,
             reason, requested_at, effective_at, reviewed_by, reviewed_at, review_note`,
          [verified.staffId, tenantId, tenantId, JSON.stringify({ restoredSiteStatus: nextSiteStatus }), reason, idempotencyKey],
        )
        const actionRow = actionRes.rows[0]
        if (!actionRow) throw new AppError('internal', 'Failed to record site restore staff_action')

        await tx.query(`UPDATE tenant SET site_status = $2 WHERE id = $1::uuid`, [tenantId, nextSiteStatus])

        await appendPlatformBusinessAudit(tx, {
          tenantId,
          staffId: verified.staffId,
          action: 'tenant.emergency_restore',
          targetType: 'tenant',
          targetId: tenantId,
          reason,
          metadata: {
            previousSiteStatus: currentTenant.site_status,
            nextSiteStatus,
            staffActionId: actionRow.id.toLowerCase(),
            idempotencyKey,
          },
        })

        return {
          tenant: await querySingleTenantRecord(tx, tenantId),
          staffAction: mapSqlStaffActionRow(actionRow),
        }
      }

      if (input.operation === 'REQUEST_FREEZE') {
        const freezeKind = input.freezeKind ?? 'TENANT_FREEZE'
        if (freezeKind !== 'TENANT_FREEZE' && freezeKind !== 'SITE_FREEZE') {
          throw new AppError('invalid_input', 'Invalid freezeKind')
        }
        if (freezeKind === 'TENANT_FREEZE' && currentTenant.industry_pack === null) {
          throw new AppError('conflict', 'Onboarding tenant without industry pack cannot enter SUSPENDED; use SITE_FREEZE or EMERGENCY_OFFLINE')
        }

        const actionRes = await tx.query<SqlStaffActionRow>(
          `INSERT INTO staff_action (
             staff_id, tenant_id, action_type, target_type, target_ref,
             params, reason, risk_level, review_mode, idempotency_key
           ) VALUES (
             $1::uuid, $2::uuid, $3, 'tenant', $4,
             '{}'::jsonb, $5, 'HIGH', 'SECOND_PERSON', $6
           )
           RETURNING
             id, staff_id, tenant_id, action_type, status, risk_level, review_mode,
             reason, requested_at, effective_at, reviewed_by, reviewed_at, review_note`,
          [verified.staffId, tenantId, freezeKind, tenantId, reason, idempotencyKey],
        )
        const actionRow = actionRes.rows[0]
        if (!actionRow) throw new AppError('internal', 'Failed to create freeze request staff_action')

        return {
          tenant: await querySingleTenantRecord(tx, tenantId),
          staffAction: mapSqlStaffActionRow(actionRow),
        }
      }

      if (input.operation === 'UNFREEZE') {
        const nextStatus: OpsTenantStatus = currentTenant.industry_pack !== null ? 'ACTIVE' : 'ONBOARDING'
        const nextSiteStatus = restoredSiteStatusForTrust(currentTenant.trust_level)

        const actionRes = await tx.query<SqlStaffActionRow>(
          `INSERT INTO staff_action (
             staff_id, tenant_id, action_type, target_type, target_ref,
             params, reason, risk_level, review_mode, idempotency_key
           ) VALUES (
             $1::uuid, $2::uuid, 'TENANT_UNFREEZE', 'tenant', $3,
             $4::jsonb, $5, 'NORMAL', 'NONE', $6
           )
           RETURNING
             id, staff_id, tenant_id, action_type, status, risk_level, review_mode,
             reason, requested_at, effective_at, reviewed_by, reviewed_at, review_note`,
          [verified.staffId, tenantId, tenantId, JSON.stringify({ nextStatus, nextSiteStatus }), reason, idempotencyKey],
        )
        const actionRow = actionRes.rows[0]
        if (!actionRow) throw new AppError('internal', 'Failed to create unfreeze staff_action')

        await tx.query(`UPDATE tenant SET status = $2, site_status = $3 WHERE id = $1::uuid`, [tenantId, nextStatus, nextSiteStatus])

        await appendPlatformBusinessAudit(tx, {
          tenantId,
          staffId: verified.staffId,
          action: 'tenant.unfrozen',
          targetType: 'tenant',
          targetId: tenantId,
          reason,
          metadata: {
            previousStatus: currentTenant.status,
            nextStatus,
            previousSiteStatus: currentTenant.site_status,
            nextSiteStatus,
            staffActionId: actionRow.id.toLowerCase(),
            idempotencyKey,
          },
        })

        return {
          tenant: await querySingleTenantRecord(tx, tenantId),
          staffAction: mapSqlStaffActionRow(actionRow),
        }
      }

      throw new AppError('invalid_input', 'Unsupported tenant governance operation')
    })
  } catch (error) {
    mapPgMutationError(error)
  }
}

interface SqlAbuseReportRow {
  readonly id: string
  readonly tenant_id: string | null
  readonly tenant_slug: string | null
  readonly tenant_legal_name: string | null
  readonly tenant_site_status: OpsTenantSiteStatus | null
  readonly source: OpsAbuseReportSource
  readonly category: OpsAbuseReportCategory
  readonly target_url: string
  readonly description: string
  readonly reporter_email: string | null
  readonly status: OpsAbuseReportStatus
  readonly assignee_id: string | null
  readonly resolution_note: string | null
  readonly resolved_by: string | null
  readonly resolved_at: Date | string | null
  readonly received_at: Date | string
  readonly updated_at: Date | string
}

function mapSqlAbuseReportRow(row: SqlAbuseReportRow): OpsAbuseReportRecord {
  return {
    id: row.id.toLowerCase(),
    tenantId: row.tenant_id ? row.tenant_id.toLowerCase() : null,
    tenantSlug: row.tenant_slug,
    tenantLegalName: row.tenant_legal_name,
    tenantSiteStatus: row.tenant_site_status,
    source: row.source,
    category: row.category,
    targetUrl: row.target_url,
    description: row.description,
    reporterEmailMasked: maskEmail(row.reporter_email),
    status: row.status,
    assigneeId: row.assignee_id ? row.assignee_id.toLowerCase() : null,
    resolutionNote: row.resolution_note,
    resolvedBy: row.resolved_by ? row.resolved_by.toLowerCase() : null,
    resolvedAt: toOptionalIsoString(row.resolved_at),
    receivedAt: toIsoString(row.received_at),
    updatedAt: toIsoString(row.updated_at),
  }
}

async function querySingleAbuseReportRecord(tx: Tx, reportId: string): Promise<OpsAbuseReportRecord> {
  const res = await tx.query<SqlAbuseReportRow>(
    `SELECT
       ar.id,
       ar.tenant_id,
       t.slug AS tenant_slug,
       t.legal_name AS tenant_legal_name,
       t.site_status AS tenant_site_status,
       ar.source,
       ar.category,
       ar.target_url,
       ar.description,
       ar.reporter_email,
       ar.status,
       ar.assignee_id,
       ar.resolution_note,
       ar.resolved_by,
       ar.resolved_at,
       ar.received_at,
       ar.updated_at
     FROM abuse_report ar
     LEFT JOIN tenant t ON t.id = ar.tenant_id
     WHERE ar.id = $1::uuid`,
    [reportId],
  )
  const row = res.rows[0]
  if (!row) throw new AppError('not_found', 'Abuse report not found')
  return mapSqlAbuseReportRow(row)
}

/** 真库读取页脚举报与安全工单队列（对举报人联系邮箱自动脱敏） */
export async function listOpsAbuseReportsFromDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly status?: string
    readonly source?: string
    readonly category?: string
    readonly tenantId?: string
    readonly tenantIds?: readonly string[]
    readonly search?: string
    readonly limit?: number
  },
): Promise<readonly OpsAbuseReportRecord[]> {
  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason: '运营台读取页脚举报与信任安全工单队列',
  })

  const clauses: string[] = []
  const params: unknown[] = []

  const status = input.status?.trim().toUpperCase()
  if (status && status !== 'ALL') {
    if (!['NEW', 'IN_REVIEW', 'ACTIONED', 'DISMISSED'].includes(status)) {
      throw new AppError('invalid_input', 'Invalid abuse report status filter')
    }
    params.push(status)
    clauses.push(`ar.status = $${params.length}`)
  }

  const source = input.source?.trim().toUpperCase()
  if (source && source !== 'ALL') {
    if (!['SITE_FOOTER', 'EMAIL', 'PRE_PUBLISH_SCAN', 'STAFF'].includes(source)) {
      throw new AppError('invalid_input', 'Invalid abuse report source filter')
    }
    params.push(source)
    clauses.push(`ar.source = $${params.length}`)
  }

  const category = input.category?.trim().toUpperCase()
  if (category && category !== 'ALL') {
    if (!['COUNTERFEIT', 'PROHIBITED_GOODS', 'EXPORT_CONTROLLED', 'FRAUD', 'COPYRIGHT', 'TRADEMARK', 'IMPERSONATION', 'OTHER'].includes(category)) {
      throw new AppError('invalid_input', 'Invalid abuse report category filter')
    }
    params.push(category)
    clauses.push(`ar.category = $${params.length}`)
  }

  if (input.tenantId && input.tenantId.trim() !== '') {
    params.push(assertOpsUuid(input.tenantId, 'tenantId'))
    clauses.push(`ar.tenant_id = $${params.length}::uuid`)
  }

  if (Array.isArray(input.tenantIds)) {
    params.push(input.tenantIds.map((id) => assertOpsUuid(id, 'tenantId')))
    clauses.push(`ar.tenant_id = ANY($${params.length}::uuid[])`)
  }

  const search = input.search?.trim()
  if (search) {
    params.push(`%${search.toLowerCase()}%`)
    const idx = params.length
    clauses.push(
      `(lower(ar.target_url) LIKE $${idx} OR lower(ar.id::text) LIKE $${idx} OR lower(coalesce(t.slug, '')) LIKE $${idx} OR lower(coalesce(t.legal_name, '')) LIKE $${idx})`,
    )
  }

  const safeLimit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200)
  params.push(safeLimit)
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''

  return db.asPlatform({ staffId: verified.staffId, reason: '运营台查询信任与安全举报队列' }, async (tx) => {
    const res = await tx.query<SqlAbuseReportRow>(
      `SELECT
         ar.id,
         ar.tenant_id,
         t.slug AS tenant_slug,
         t.legal_name AS tenant_legal_name,
         t.site_status AS tenant_site_status,
         ar.source,
         ar.category,
         ar.target_url,
         ar.description,
         ar.reporter_email,
         ar.status,
         ar.assignee_id,
         ar.resolution_note,
         ar.resolved_by,
         ar.resolved_at,
         ar.received_at,
         ar.updated_at
       FROM abuse_report ar
       LEFT JOIN tenant t ON t.id = ar.tenant_id
       ${whereSql}
       ORDER BY
         CASE WHEN ar.status IN ('NEW', 'IN_REVIEW') THEN 0 ELSE 1 END ASC,
         ar.received_at DESC,
         ar.id DESC
       LIMIT $${params.length}`,
      params,
    )
    return res.rows.map(mapSqlAbuseReportRow)
  })
}

/**
 * 页脚举报与安全工单分拣/处置原子事务：
 * - 支持 NEW -> IN_REVIEW | ACTIONED | DISMISSED 与 IN_REVIEW -> ACTIONED | DISMISSED，已结案禁止重开（409）；
 * - 同步推进关联的 ops_queue_item（queue='ABUSE_REPORT'）；
 * - 结案为 ACTIONED 且勾选 emergencyOfflineTenant 时，同事务联动将涉事租户站点设为 OFFLINE（同步 edge_route）；
 * - 除数据库触发器 abuse_report_audit 自动记录变更列外，同事务写入业务级不可篡改 audit_log。
 */
export async function resolveOpsAbuseReportInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly reportId: string
    readonly nextStatus: 'IN_REVIEW' | 'ACTIONED' | 'DISMISSED'
    readonly reason: string
    readonly resolutionNote?: string | null
    readonly assignTenantId?: string | null
    readonly emergencyOfflineTenant?: boolean
  },
): Promise<OpsAbuseReportRecord> {
  const reportId = assertOpsUuid(input.reportId, 'reportId')
  const reason = assertAuditReason(input.reason, 'reason')
  if (input.nextStatus !== 'IN_REVIEW' && input.nextStatus !== 'ACTIONED' && input.nextStatus !== 'DISMISSED') {
    throw new AppError('invalid_input', 'nextStatus must be IN_REVIEW, ACTIONED, or DISMISSED')
  }

  let trimmedNote: string | null = null
  if (input.nextStatus === 'ACTIONED' || input.nextStatus === 'DISMISSED') {
    if (typeof input.resolutionNote !== 'string' || input.resolutionNote.trim().length < 1 || input.resolutionNote.trim().length > 4000) {
      throw new AppError('invalid_input', 'resolutionNote (1-4000 characters) is required when closing an abuse report')
    }
    trimmedNote = input.resolutionNote.trim()
  }

  const assignedTenantParam =
    input.assignTenantId !== undefined && input.assignTenantId !== null && input.assignTenantId.trim() !== ''
      ? assertOpsUuid(input.assignTenantId, 'assignTenantId')
      : null

  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason,
    allowedRoles: ['PLATFORM_ADMIN', 'OPERATIONS', 'SUPPORT', 'REVIEWER'],
  })

  try {
    return await db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
      const currentRes = await tx.query<{
        id: string
        tenant_id: string | null
        source: OpsAbuseReportSource
        category: OpsAbuseReportCategory
        status: OpsAbuseReportStatus
      }>(
        `SELECT id, tenant_id, source, category, status
         FROM abuse_report
         WHERE id = $1::uuid
         FOR UPDATE`,
        [reportId],
      )
      const current = currentRes.rows[0]
      if (!current) throw new AppError('not_found', 'Abuse report not found')

      const validTransition =
        (current.status === 'NEW' && (input.nextStatus === 'IN_REVIEW' || input.nextStatus === 'ACTIONED' || input.nextStatus === 'DISMISSED')) ||
        (current.status === 'IN_REVIEW' && (input.nextStatus === 'ACTIONED' || input.nextStatus === 'DISMISSED'))
      if (!validTransition) {
        throw new AppError('conflict', `Cannot transition abuse report from ${current.status} to ${input.nextStatus}`)
      }

      if (current.tenant_id !== null && assignedTenantParam !== null && current.tenant_id.toLowerCase() !== assignedTenantParam) {
        throw new AppError('conflict', 'Assigned tenant on abuse report cannot be changed to another tenant')
      }
      const effectiveTenantId = current.tenant_id ? current.tenant_id.toLowerCase() : assignedTenantParam

      if (input.nextStatus === 'IN_REVIEW') {
        await tx.query(
          `UPDATE abuse_report
           SET status = 'IN_REVIEW',
               tenant_id = COALESCE(tenant_id, $2::uuid),
               assignee_id = COALESCE(assignee_id, $3::uuid)
           WHERE id = $1::uuid`,
          [reportId, effectiveTenantId, verified.staffId],
        )
        await tx.query(
          `UPDATE ops_queue_item
           SET status = 'IN_PROGRESS',
               tenant_id = COALESCE(tenant_id, $2::uuid),
               assignee_id = COALESCE(assignee_id, $3::uuid)
           WHERE queue = 'ABUSE_REPORT'
             AND abuse_report_id = $1::uuid
             AND status = 'OPEN'`,
          [reportId, effectiveTenantId, verified.staffId],
        )
      } else {
        await tx.query(
          `UPDATE abuse_report
           SET status = $2,
               tenant_id = COALESCE(tenant_id, $3::uuid),
               assignee_id = COALESCE(assignee_id, $4::uuid),
               resolution_note = $5
           WHERE id = $1::uuid`,
          [reportId, input.nextStatus, effectiveTenantId, verified.staffId, trimmedNote],
        )
        const queueTerminal = input.nextStatus === 'ACTIONED' ? 'RESOLVED' : 'DISMISSED'
        await tx.query(
          `UPDATE ops_queue_item
           SET status = $2,
               tenant_id = COALESCE(tenant_id, $3::uuid),
               resolution = $4
           WHERE queue = 'ABUSE_REPORT'
             AND abuse_report_id = $1::uuid
             AND status IN ('OPEN', 'IN_PROGRESS', 'WAITING')`,
          [reportId, queueTerminal, effectiveTenantId, trimmedNote],
        )
      }

      let emergencyOfflineApplied = false
      if (input.nextStatus === 'ACTIONED' && input.emergencyOfflineTenant === true && effectiveTenantId !== null) {
        const tRes = await tx.query<{ status: OpsTenantStatus }>(`SELECT status FROM tenant WHERE id = $1::uuid FOR UPDATE`, [effectiveTenantId])
        if (tRes.rows[0] && tRes.rows[0].status !== 'CLOSED') {
          await tx.query(`UPDATE tenant SET site_status = 'OFFLINE' WHERE id = $1::uuid`, [effectiveTenantId])
          emergencyOfflineApplied = true
        }
      }

      await appendPlatformBusinessAudit(tx, {
        tenantId: effectiveTenantId,
        staffId: verified.staffId,
        action: input.nextStatus === 'IN_REVIEW' ? 'abuse_report.triage' : 'abuse_report.resolve',
        targetType: 'abuse_report',
        targetId: reportId,
        reason,
        metadata: {
          previousStatus: current.status,
          nextStatus: input.nextStatus,
          source: current.source,
          category: current.category,
          emergencyOfflineApplied,
        },
      })

      return querySingleAbuseReportRecord(tx, reportId)
    })
  } catch (error) {
    mapPgMutationError(error)
  }
}

/** 真库读取不可篡改平台审计日志（支持按租户、操作人 UUID、动作、目标、请求号检索） */
export async function listOpsAuditLogsFromDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly tenantId?: string
    readonly tenantIds?: readonly string[]
    readonly actorId?: string
    readonly action?: string
    readonly targetType?: string
    readonly targetId?: string
    readonly requestId?: string
    readonly limit?: number
    /** Server-side scan for the sanitized staff directory; raw cursor never leaves the server. */
    readonly staffPage?: {
      readonly actionType?: string
      readonly startAt?: string
      readonly endAt?: string
      readonly through?: string
      readonly after?: { readonly at: string; readonly id: string }
    }
  },
): Promise<readonly OpsAuditLogRecord[]> {
  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason: '运营台检索不可篡改审计日志',
  })

  const clauses: string[] = []
  const params: unknown[] = []

  if (input.tenantId && input.tenantId.trim() !== '') {
    params.push(assertOpsUuid(input.tenantId, 'tenantId'))
    clauses.push(`a.tenant_id = $${params.length}::uuid`)
  }
  if (Array.isArray(input.tenantIds)) {
    params.push(input.tenantIds.map((id) => assertOpsUuid(id, 'tenantId')))
    clauses.push(`a.tenant_id = ANY($${params.length}::uuid[])`)
  }
  if (input.actorId && input.actorId.trim() !== '') {
    params.push(assertOpsUuid(input.actorId, 'actorId'))
    clauses.push(`(a.actor_id = $${params.length}::uuid OR a.staff_id = $${params.length}::uuid)`)
  }
  if (input.action && input.action.trim() !== '' && input.action.trim().toLowerCase() !== 'all') {
    params.push(input.action.trim())
    clauses.push(`a.action = $${params.length}`)
  }
  if (input.targetType && input.targetType.trim() !== '') {
    params.push(input.targetType.trim())
    clauses.push(`a.target_type = $${params.length}`)
  }
  if (input.targetId && input.targetId.trim() !== '') {
    params.push(assertOpsUuid(input.targetId, 'targetId'))
    clauses.push(`a.target_id = $${params.length}::uuid`)
  }
  if (input.requestId && input.requestId.trim() !== '') {
    params.push(input.requestId.trim())
    clauses.push(`a.request_id = $${params.length}`)
  }

  // Use the same millisecond timestamp as the sanitized audit item, with UUID
  // only as an internal scan tie-breaker (never part of the public cursor).
  const scan = input.staffPage
  const timeKey = scan ? "date_trunc('milliseconds', a.created_at)" : 'a.created_at'
  if (scan) {
    if (scan.actionType && scan.actionType.toUpperCase() !== 'ALL') {
      params.push(scan.actionType.toUpperCase())
      clauses.push(`upper(CASE
        WHEN jsonb_typeof(a.metadata->'actionType') = 'string' THEN a.metadata->>'actionType'
        WHEN jsonb_typeof(a.metadata->'action_type') = 'string' THEN a.metadata->>'action_type'
        ELSE regexp_replace(a.action, '[.-]', '_', 'g') END) = $${params.length}`)
    }
    for (const [operator, boundary] of [
      ['>=', scan.startAt],
      ['<=', scan.endAt],
      ['<=', scan.through],
    ] as const) {
      if (boundary) {
        params.push(boundary)
        clauses.push(`${timeKey} ${operator} $${params.length}::timestamptz`)
      }
    }
    if (scan.after) {
      params.push(scan.after.at, assertOpsUuid(scan.after.id, 'audit cursor id'))
      clauses.push(`(${timeKey}, a.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`)
    }
    // A business audit row supersedes its trigger shadow even across scan batches.
    clauses.push(`NOT (a.action IN ('staff_action.request', 'staff_action.execute')
      AND a.target_type = 'staff_action' AND EXISTS (
        SELECT 1 FROM audit_log paired
        WHERE lower(paired.metadata->>'staffActionId') = a.target_id::text
      ))`)
  }

  const safeLimit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200)
  params.push(safeLimit)
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''

  return db.asPlatform({ staffId: verified.staffId, reason: '运营台分页读取不可篡改审计表' }, async (tx) => {
    const res = await tx.query<SqlAuditLogRow>(
      `SELECT
         a.id,
         a.tenant_id,
         a.actor_type,
         a.actor_id,
         a.staff_id,
         a.action,
         a.target_type,
         a.target_id,
         a.access_reason,
         a.request_id,
         a.metadata,
         a.created_at
       FROM audit_log a
       ${whereSql}
       ORDER BY ${timeKey} DESC, a.id DESC
       LIMIT $${params.length}`,
      params,
    )
    return res.rows.map(mapSqlAuditLogRow)
  })
}

export const listOpsStaffAuditLogsFromDb = listOpsAuditLogsFromDb

export interface OpsTenantOverviewKpis {
  readonly totalTenants: number
  readonly pendingQueueCount: number
  readonly failedWorkflowsToday: number
  readonly externalTelemetryRate: null
}

/** 真库读取租户目录顶部聚合指标（支持 qaTenantIds 租户隔离） */
export async function queryOpsTenantOverviewKpisFromDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly tenantIds?: readonly string[]
  },
): Promise<OpsTenantOverviewKpis> {
  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason: '运营台租户目录顶部聚合指标查询',
  })
  const scopedIds = Array.isArray(input.tenantIds) ? input.tenantIds.map((id) => assertOpsUuid(id, 'tenantId')) : null

  return db.asPlatform({ staffId: verified.staffId, reason: '运营台租户目录 KPI 统计' }, async (tx) => {
    const [tenantCountRes, kybPendingRes, reportPendingRes, workflowFailedRes] = await Promise.all([
      tx.query<{ c: number }>('SELECT count(*)::int AS c FROM tenant WHERE ($1::uuid[] IS NULL OR id = ANY($1::uuid[]))', [scopedIds]),
      tx.query<{ c: number }>(
        "SELECT count(*)::int AS c FROM kyb_case WHERE status IN ('IN_REVIEW', 'NEEDS_INFO') AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))",
        [scopedIds],
      ),
      tx.query<{ c: number }>(
        "SELECT count(*)::int AS c FROM abuse_report WHERE status IN ('NEW', 'IN_REVIEW') AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))",
        [scopedIds],
      ),
      tx.query<{ c: number }>(
        "SELECT count(*)::int AS c FROM workflow_run WHERE status = 'FAILED' AND started_at >= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))",
        [scopedIds],
      ),
    ])

    return {
      totalTenants: Number(tenantCountRes.rows[0]?.c ?? 0),
      pendingQueueCount: Number(kybPendingRes.rows[0]?.c ?? 0) + Number(reportPendingRes.rows[0]?.c ?? 0),
      failedWorkflowsToday: Number(workflowFailedRes.rows[0]?.c ?? 0),
      externalTelemetryRate: null,
    }
  })
}

export type OpsWiringKybStatus = 'NOT_SUBMITTED' | 'IN_REVIEW' | 'APPROVED' | 'NEEDS_INFO' | 'REJECTED'
export type OpsWiringKybRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH'

export interface OpsWiringRedactedKybCaseView {
  readonly id: string
  readonly tenantId: string
  readonly version: number
  readonly status: OpsWiringKybStatus
  readonly reviewRound: number
  readonly appealUsed: boolean
  readonly registrationCountry: string | null
  readonly registrationNoMasked: string | null
  readonly legalName: string | null
  readonly riskLevel: OpsWiringKybRiskLevel | null
  readonly riskScore: number | null
  readonly registryCheck: 'MATCH' | 'MISMATCH' | 'UNAVAILABLE' | null
  readonly decidedBy: string | null
  readonly decidedAtIso: string | null
  readonly decisionReason: string | null
  readonly approvedAtIso: string | null
  readonly submittedAtIso: string | null
  readonly updatedAtIso: string
}

const VALID_WIRING_KYB_STATUS_FILTER = new Set<string>(['NOT_SUBMITTED', 'IN_REVIEW', 'APPROVED', 'NEEDS_INFO', 'REJECTED'])

function fnv1aTail36(seed: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(-6)
}

function maskKybRegistrationNo(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.length <= 4) return '****'
  return `****${trimmed.slice(-4)}`
}

interface SqlWiringKybRow {
  readonly id: string
  readonly tenant_id: string
  readonly version: number | string
  readonly status: OpsWiringKybStatus
  readonly review_round: number | string
  readonly appeal_used: boolean
  readonly registration_country: string | null
  readonly registration_no: string | null
  readonly legal_name: string | null
  readonly risk_level: OpsWiringKybRiskLevel | null
  readonly risk_score: number | string | null
  readonly registry_check: 'MATCH' | 'MISMATCH' | 'UNAVAILABLE' | null
  readonly decided_by: string | null
  readonly decided_at: Date | string | null
  readonly decision_reason: string | null
  readonly approved_at: Date | string | null
  readonly submitted_at: Date | string | null
  readonly updated_at: Date | string
}

function mapSqlWiringKybRow(row: SqlWiringKybRow): OpsWiringRedactedKybCaseView {
  return {
    id: row.id.toLowerCase(),
    tenantId: row.tenant_id.toLowerCase(),
    version: Number(row.version),
    status: row.status,
    reviewRound: Number(row.review_round),
    appealUsed: Boolean(row.appeal_used),
    registrationCountry: row.registration_country ? row.registration_country.trim() : null,
    registrationNoMasked: maskKybRegistrationNo(row.registration_no),
    legalName: row.legal_name,
    riskLevel: row.risk_level,
    riskScore: row.risk_score === null || row.risk_score === undefined ? null : Number(row.risk_score),
    registryCheck: row.registry_check,
    decidedBy: row.decided_by ? row.decided_by.toLowerCase() : null,
    decidedAtIso: toOptionalIsoString(row.decided_at),
    decisionReason: row.decision_reason,
    approvedAtIso: toOptionalIsoString(row.approved_at),
    submittedAtIso: toOptionalIsoString(row.submitted_at),
    updatedAtIso: toIsoString(row.updated_at),
  }
}

/** 真库读取脱敏企业验证案件列表/单件快照（支持 tenantIds 租户隔离） */
export async function listRedactedOpsKybCasesFromDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly caseId?: string | null
    readonly status?: string | null
    readonly queueStatus?: string | null
    readonly keyword?: string | null
    readonly tenantIds?: readonly string[]
    readonly limit?: number
  },
): Promise<readonly OpsWiringRedactedKybCaseView[]> {
  assertOpsDbEntry(db)
  const reason = '运营台接口读取企业验证案件队列快照'
  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason,
    allowedRoles: ['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER', 'SUPPORT', 'FINANCE_OPS'],
  })
  const scopedIds = Array.isArray(input.tenantIds) ? input.tenantIds.map((id) => assertOpsUuid(id, 'tenantId')) : null

  const cols = `
    id, tenant_id, version, status, review_round, appeal_used,
    registration_country, registration_no, legal_name, risk_level, risk_score,
    registry_check, decided_by, decided_at, decision_reason, approved_at, submitted_at, updated_at
  `

  if (input.caseId && input.caseId.trim().length > 0) {
    const trimmedCase = input.caseId.trim()
    return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
      if (isValidOpsUuid(trimmedCase)) {
        const res = await tx.query<SqlWiringKybRow>(
          `SELECT ${cols}
             FROM kyb_case
            WHERE id = $1::uuid
              AND ($2::uuid[] IS NULL OR tenant_id = ANY($2::uuid[]))
            LIMIT 1`,
          [trimmedCase.toLowerCase(), scopedIds],
        )
        const found = res.rows[0]
        if (!found) throw new AppError('not_found', 'KYB case not found')
        return [mapSqlWiringKybRow(found)]
      }
      const res = await tx.query<SqlWiringKybRow>(
        `SELECT ${cols}
           FROM kyb_case
          WHERE ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))`,
        [scopedIds],
      )
      const rawCaseStr = String(trimmedCase)
      const lower = rawCaseStr.toLowerCase()
      const upper = rawCaseStr.toUpperCase()
      const matched = res.rows.find((row) => {
        const tail = fnv1aTail36(row.id.toLowerCase())
        return `kyb-${tail.toLowerCase()}` === lower || `KYB-${tail}` === upper
      })
      if (!matched) throw new AppError('not_found', 'KYB case not found')
      return [mapSqlWiringKybRow(matched)]
    })
  }

  const statusFilter = input.status?.trim() ? input.status.trim().toUpperCase() : null
  if (statusFilter !== null && !VALID_WIRING_KYB_STATUS_FILTER.has(statusFilter)) {
    throw new AppError('invalid_input', `Invalid KYB status filter: ${statusFilter}`)
  }
  const queueBucket = input.queueStatus?.trim() ? input.queueStatus.trim().toUpperCase() : null
  const keywordLower = input.keyword?.trim().toLowerCase() ?? ''
  const safeLimit = typeof input.limit === 'number' && Number.isInteger(input.limit) && input.limit >= 1 && input.limit <= 200 ? input.limit : 50

  const allMapped = await db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    const clauses: string[] = []
    const params: unknown[] = []
    if (scopedIds !== null) {
      params.push(scopedIds)
      clauses.push(`tenant_id = ANY($${params.length}::uuid[])`)
    }
    if (statusFilter) {
      params.push(statusFilter)
      clauses.push(`status = $${params.length}`)
    } else if (queueBucket === 'PENDING') {
      clauses.push(`status IN ('NOT_SUBMITTED', 'IN_REVIEW')`)
    } else if (queueBucket === 'NEEDS_INFO') {
      clauses.push(`status = 'NEEDS_INFO'`)
    } else if (queueBucket === 'RESOLVED') {
      clauses.push(`status IN ('APPROVED', 'REJECTED')`)
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const fetchCap = keywordLower ? 200 : safeLimit
    params.push(fetchCap)
    const res = await tx.query<SqlWiringKybRow>(`SELECT ${cols} FROM kyb_case ${whereSql} ORDER BY updated_at DESC, id ASC LIMIT $${params.length}`, params)
    return res.rows.map(mapSqlWiringKybRow)
  })

  if (!keywordLower) return allMapped
  return allMapped
    .filter((item) => {
      const caseTail = fnv1aTail36(item.id)
      const tenantTail = fnv1aTail36(item.tenantId)
      return (
        (item.legalName?.toLowerCase().includes(keywordLower) ?? false) ||
        (item.registrationCountry?.toLowerCase().includes(keywordLower) ?? false) ||
        `kyb-${caseTail.toLowerCase()}`.includes(keywordLower) ||
        `tnt-${tenantTail.toLowerCase()}`.includes(keywordLower)
      )
    })
    .slice(0, safeLimit)
}
