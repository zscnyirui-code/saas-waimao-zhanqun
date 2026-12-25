// LEGAL-RESIGN-GATE-ENFORCE：协议版本与接受记录 PostgreSQL 落库及网站发布前强制重签门禁服务。
// 复用既有迁移表：
//   - legal_document_version（0105_a1_auth.sql，PLATFORM 表，app_platform 写入、app_user 只读）
//   - legal_acceptance（0001_init.sql / 0105_a1_auth.sql / 0950_cross_domain_fks.sql，TENANT 表，FORCE RLS 租户隔离、只增不改）
import { isIP } from 'node:net'
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { readMemberTenantState } from '@platform/db-repositories/member-tenant-state'
import { isEnabledAdminLocale } from '@platform/i18n'
import { getLocale } from 'next-intl/server'
import {
  ALL_LEGAL_DOC_KINDS,
  ALL_PG_WORKSPACE_LEGAL_DOC_TYPES,
  buildLegalHoldHref,
  DEFAULT_REQUIRED_LEGAL_DOCS,
  formatLegalConsentCookieStamp,
  fromPgLegalDocType,
  hasExplicitLegalHoldDocsInput,
  LEGAL_DOC_CATALOG,
  type LegalDocDescriptor,
  type LegalDocKind,
  type PgWorkspaceLegalDocType,
  parseLegalHoldDocs,
  toPgLegalDocType,
} from '@/app/legal-hold/legal-hold-model'
import { LOCAL_DEV_TENANT_ID } from '@/server/auth'
import { isLocalProfile } from '@/server/profile'
import type { AdminSession } from '@/server/session'

export interface EffectiveLegalDocVersion {
  readonly kind: LegalDocKind
  readonly docType: PgWorkspaceLegalDocType
  readonly version: string
  readonly effectiveAt: string
  readonly requiresReacceptance: boolean
  readonly summary: string | null
}

export interface PersistedLegalAcceptanceReceipt {
  readonly id: string
  readonly tenantId: string
  readonly kind: LegalDocKind
  readonly docType: PgWorkspaceLegalDocType
  readonly docVersion: string
  readonly acceptedBy: string
  readonly acceptedAt: string
  readonly ip: string | null
}

export interface PendingLegalDocItem {
  readonly kind: LegalDocKind
  readonly docType: PgWorkspaceLegalDocType
  readonly requiredVersion: string
  readonly acceptedVersion: string | null
  readonly effectiveAt: string
  readonly requiresReacceptance: boolean
  readonly summary: string | null
}

export type TenantLegalPublishGateEvaluation =
  | {
      readonly allowed: true
      readonly hasConfiguredVersions: boolean
      readonly effectiveVersions: readonly EffectiveLegalDocVersion[]
      readonly acceptedReceipts: readonly PersistedLegalAcceptanceReceipt[]
      readonly pendingDocs: readonly []
    }
  | {
      readonly allowed: false
      readonly code: 'legal_reconsent_required'
      readonly hasConfiguredVersions: true
      readonly effectiveVersions: readonly EffectiveLegalDocVersion[]
      readonly acceptedReceipts: readonly PersistedLegalAcceptanceReceipt[]
      readonly pendingDocs: readonly PendingLegalDocItem[]
      readonly message: string
      readonly issues: string[]
      readonly reconsentUrl: string
    }

export type LegalVersionPublishActor =
  | { readonly kind: 'staff'; readonly staffId: string; readonly reason: string }
  | { readonly kind: 'system'; readonly workflowKey?: string; readonly runId?: string }

export interface RegisterLegalDocumentVersionInput {
  readonly kind?: LegalDocKind
  readonly docType?: PgWorkspaceLegalDocType
  readonly version: string
  readonly effectiveAt?: Date | string
  readonly requiresReacceptance?: boolean
  readonly summary?: string | null
  readonly actor?: LegalVersionPublishActor
}

interface SqlLegalVersionRow {
  readonly doc_type: string
  readonly version: string
  readonly effective_at: Date | string
  readonly requires_reacceptance: boolean
  readonly summary: string | null
}

interface SqlLegalAcceptanceRow {
  readonly id: string
  readonly tenant_id: string
  readonly doc_type: string
  readonly doc_version: string
  readonly accepted_by: string
  readonly accepted_at: Date | string
  readonly ip: string | null
}

function toIsoTimestamp(value: Date | string): string {
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString()
}

function sanitizeRunIdToken(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 96)
  return cleaned.length > 0 ? cleaned : 'legal-version'
}

export async function resolveAdminUiLocale(explicit?: 'zh-CN' | 'en'): Promise<'zh-CN' | 'en'> {
  if (explicit === 'en' || explicit === 'zh-CN') return explicit
  try {
    const l = await getLocale()
    return isEnabledAdminLocale(l) ? l : 'zh-CN'
  } catch {
    return 'zh-CN'
  }
}

export function extractClientIpFromHeaders(headerBag: { get(name: string): string | null } | null | undefined): string | null {
  if (!headerBag) return null
  const forwarded = headerBag.get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim() ?? ''
    if (first && isIP(first) !== 0) return first
  }
  const realIp = headerBag.get('x-real-ip')?.trim() ?? ''
  if (realIp && isIP(realIp) !== 0) return realIp
  return null
}

function normalizeClientIp(rawIp: string | null | undefined): string | null {
  if (!rawIp) return null
  const trimmed = rawIp.trim()
  return trimmed && isIP(trimmed) !== 0 ? trimmed : null
}

function mapVersionRow(row: SqlLegalVersionRow): EffectiveLegalDocVersion | null {
  const kind = fromPgLegalDocType(row.doc_type)
  if (!kind) return null
  return {
    kind,
    docType: toPgLegalDocType(kind),
    version: row.version,
    effectiveAt: toIsoTimestamp(row.effective_at),
    requiresReacceptance: Boolean(row.requires_reacceptance),
    summary: row.summary ?? null,
  }
}

function mapAcceptanceRow(row: SqlLegalAcceptanceRow): PersistedLegalAcceptanceReceipt | null {
  const kind = fromPgLegalDocType(row.doc_type)
  if (!kind) return null
  return {
    id: row.id,
    tenantId: row.tenant_id,
    kind,
    docType: toPgLegalDocType(kind),
    docVersion: row.doc_version,
    acceptedBy: row.accepted_by,
    acceptedAt: toIsoTimestamp(row.accepted_at),
    ip: row.ip ?? null,
  }
}

async function runWithPlatformRole<T>(db: Db, actor: LegalVersionPublishActor | undefined, defaultRunId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (actor?.kind === 'staff') {
    return db.asPlatform({ staffId: actor.staffId, reason: actor.reason }, fn)
  }
  const workflowKey = actor?.kind === 'system' && actor.workflowKey ? actor.workflowKey : 'legal.version_registry'
  const runId = actor?.kind === 'system' && actor.runId ? sanitizeRunIdToken(actor.runId) : sanitizeRunIdToken(defaultRunId)
  return db.asSystem({ workflowKey, runId }, fn)
}

/**
 * 向 PostgreSQL legal_document_version 登记协议版本（平台角色写入，幂等保留既有生效时间）。
 */
export async function registerLegalDocumentVersionInDb(db: Db, input: RegisterLegalDocumentVersionInput): Promise<EffectiveLegalDocVersion> {
  const resolvedKind: LegalDocKind | null = input.kind ?? (input.docType ? fromPgLegalDocType(input.docType) : null)
  if (!resolvedKind) {
    throw new AppError('invalid_input', 'Unsupported legal document type')
  }
  const pgDocType = toPgLegalDocType(resolvedKind)
  const version = typeof input.version === 'string' ? input.version.trim() : ''
  if (!version) {
    throw new AppError('invalid_input', 'Legal document version must not be empty')
  }
  const effectiveAtIso =
    input.effectiveAt === undefined ? null : input.effectiveAt instanceof Date ? input.effectiveAt.toISOString() : new Date(input.effectiveAt).toISOString()
  if (effectiveAtIso !== null && effectiveAtIso === 'Invalid Date') {
    throw new AppError('invalid_input', 'Invalid effectiveAt timestamp')
  }
  const requiresReacceptance = Boolean(input.requiresReacceptance)
  const summary = typeof input.summary === 'string' && input.summary.trim().length > 0 ? input.summary.trim() : null

  return runWithPlatformRole(db, input.actor, `${pgDocType}-${version}`, async (tx) => {
    const ins = await tx.query<SqlLegalVersionRow>(
      `INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance, summary)
       VALUES ($1, $2, COALESCE($3::timestamptz, now()), $4, $5)
       ON CONFLICT (doc_type, version) DO NOTHING
       RETURNING doc_type, version, effective_at, requires_reacceptance, summary`,
      [pgDocType, version, effectiveAtIso, requiresReacceptance, summary],
    )
    const row =
      ins.rows[0] ??
      (
        await tx.query<SqlLegalVersionRow>(
          `SELECT doc_type, version, effective_at, requires_reacceptance, summary
             FROM legal_document_version
            WHERE doc_type = $1 AND version = $2
            LIMIT 1`,
          [pgDocType, version],
        )
      ).rows[0]

    const mapped = row ? mapVersionRow(row) : null
    if (!mapped) {
      throw new AppError('internal', 'Failed to persist legal_document_version row')
    }
    return mapped
  })
}

/**
 * 批量幂等种子化协议目录基线版本到 PostgreSQL legal_document_version。
 */
export async function seedCatalogLegalDocumentVersionsInDb(
  db: Db,
  options?: {
    readonly kinds?: readonly LegalDocKind[]
    readonly effectiveAt?: Date | string
    readonly requiresReacceptance?: boolean
    readonly actor?: LegalVersionPublishActor
  },
): Promise<readonly EffectiveLegalDocVersion[]> {
  const kinds = options?.kinds && options.kinds.length > 0 ? options.kinds : DEFAULT_REQUIRED_LEGAL_DOCS
  const effectiveAtIso =
    options?.effectiveAt === undefined
      ? null
      : options.effectiveAt instanceof Date
        ? options.effectiveAt.toISOString()
        : new Date(options.effectiveAt).toISOString()
  const requiresReacceptance = options?.requiresReacceptance ?? true

  return runWithPlatformRole(db, options?.actor, 'seed-catalog-legal-versions', async (tx) => {
    const results: EffectiveLegalDocVersion[] = []
    for (const kind of kinds) {
      const descriptor = LEGAL_DOC_CATALOG[kind]
      const pgDocType = toPgLegalDocType(kind)
      const ins = await tx.query<SqlLegalVersionRow>(
        `INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance, summary)
         VALUES ($1, $2, COALESCE($3::timestamptz, now()), $4, $5)
         ON CONFLICT (doc_type, version) DO NOTHING
         RETURNING doc_type, version, effective_at, requires_reacceptance, summary`,
        [pgDocType, descriptor.version, effectiveAtIso, requiresReacceptance, descriptor.summaryZh],
      )
      const row =
        ins.rows[0] ??
        (
          await tx.query<SqlLegalVersionRow>(
            `SELECT doc_type, version, effective_at, requires_reacceptance, summary
               FROM legal_document_version
              WHERE doc_type = $1 AND version = $2
              LIMIT 1`,
            [pgDocType, descriptor.version],
          )
        ).rows[0]
      const mapped = row ? mapVersionRow(row) : null
      if (mapped) results.push(mapped)
    }
    return results
  })
}

async function queryLatestEffectiveVersionsInTx(tx: Tx, asOf?: Date): Promise<Map<LegalDocKind, EffectiveLegalDocVersion>> {
  const asOfIso = asOf ? asOf.toISOString() : null
  const res = await tx.query<SqlLegalVersionRow>(
    `SELECT DISTINCT ON (doc_type)
            doc_type,
            version,
            effective_at,
            requires_reacceptance,
            summary
       FROM legal_document_version
      WHERE doc_type = ANY($1::text[])
        AND effective_at <= COALESCE($2::timestamptz, now())
      ORDER BY doc_type, effective_at DESC, created_at DESC, version DESC`,
    [[...ALL_PG_WORKSPACE_LEGAL_DOC_TYPES], asOfIso],
  )
  const byKind = new Map<LegalDocKind, EffectiveLegalDocVersion>()
  for (const row of res.rows) {
    const mapped = mapVersionRow(row)
    if (mapped && !byKind.has(mapped.kind)) {
      byKind.set(mapped.kind, mapped)
    }
  }
  return byKind
}

async function queryTenantAcceptancesInTx(tx: Tx, tenantId: string): Promise<readonly PersistedLegalAcceptanceReceipt[]> {
  const res = await tx.query<SqlLegalAcceptanceRow>(
    `SELECT id,
            tenant_id,
            doc_type,
            doc_version,
            accepted_by,
            accepted_at,
            host(ip) AS ip
       FROM legal_acceptance
      WHERE tenant_id = $1::uuid
        AND doc_type = ANY($2::text[])
      ORDER BY accepted_at DESC, id DESC`,
    [tenantId, [...ALL_PG_WORKSPACE_LEGAL_DOC_TYPES]],
  )
  const receipts: PersistedLegalAcceptanceReceipt[] = []
  for (const row of res.rows) {
    const mapped = mapAcceptanceRow(row)
    if (mapped) receipts.push(mapped)
  }
  return receipts
}

function formatPendingLegalGateMessages(params: {
  readonly pendingDocs: readonly PendingLegalDocItem[]
  readonly uiLocale: 'zh-CN' | 'en'
  readonly reconsentUrl: string
}): { readonly message: string; readonly issues: string[] } {
  const { pendingDocs, uiLocale, reconsentUrl } = params
  const zh = uiLocale !== 'en'

  const labels = pendingDocs.map((item) => `${item.kind} ${item.requiredVersion}`).join(zh ? '、' : ', ')
  const issues = pendingDocs.map((item) => {
    const desc = LEGAL_DOC_CATALOG[item.kind]
    if (zh) {
      const prev = item.acceptedVersion ? `（当前仅接受 ${item.acceptedVersion}）` : '（尚未签署接受记录）'
      return `${desc.titleZh}需接受最新生效版本 ${item.requiredVersion}${prev}，请前往 ${reconsentUrl} 完成签署。`
    }
    const prev = item.acceptedVersion ? ` (currently accepted: ${item.acceptedVersion})` : ' (no acceptance recorded)'
    return `${desc.titleEn} requires acceptance of latest effective version ${item.requiredVersion}${prev}. Complete signing at ${reconsentUrl}.`
  })

  const message = zh
    ? `当前企业尚有必签协议未接受最新生效版本（${labels}），请先前往 ${reconsentUrl} 完成签署后再发布网站。`
    : `Required legal agreements have unaccepted latest effective versions (${labels}). Complete re-acceptance at ${reconsentUrl} before publishing your site.`

  return { message, issues }
}

/**
 * 在已有 MEMBER 租户事务内评估当前租户是否已接受 PostgreSQL 中全部最新生效必签协议版本（零嵌套连接，兼容 PGlite）。
 */
export async function evaluateTenantLegalPublishGateInTx(
  tx: Tx,
  params: {
    readonly tenantId: string
    readonly uiLocale: 'zh-CN' | 'en'
    readonly returnPath?: string
    readonly asOf?: Date
  },
): Promise<TenantLegalPublishGateEvaluation> {
  const [effectiveByKind, acceptedReceipts] = await Promise.all([
    queryLatestEffectiveVersionsInTx(tx, params.asOf),
    queryTenantAcceptancesInTx(tx, params.tenantId),
  ])

  const effectiveVersions: EffectiveLegalDocVersion[] = []
  for (const kind of ALL_LEGAL_DOC_KINDS) {
    const eff = effectiveByKind.get(kind)
    if (eff) effectiveVersions.push(eff)
  }

  if (effectiveVersions.length === 0) {
    return {
      allowed: true,
      hasConfiguredVersions: false,
      effectiveVersions: [],
      acceptedReceipts,
      pendingDocs: [],
    }
  }

  const pendingDocs: PendingLegalDocItem[] = []
  for (const eff of effectiveVersions) {
    const hasExactLatestAcceptance = acceptedReceipts.some((r) => r.kind === eff.kind && r.docVersion === eff.version)
    if (hasExactLatestAcceptance) continue

    const latestHistorical = acceptedReceipts.find((r) => r.kind === eff.kind)
    pendingDocs.push({
      kind: eff.kind,
      docType: eff.docType,
      requiredVersion: eff.version,
      acceptedVersion: latestHistorical?.docVersion ?? null,
      effectiveAt: eff.effectiveAt,
      requiresReacceptance: eff.requiresReacceptance,
      summary: eff.summary,
    })
  }

  if (pendingDocs.length === 0) {
    return {
      allowed: true,
      hasConfiguredVersions: true,
      effectiveVersions,
      acceptedReceipts,
      pendingDocs: [],
    }
  }

  const reconsentUrl = buildLegalHoldHref(
    pendingDocs.map((item) => item.kind),
    params.returnPath ?? '/editor',
  )
  const { message, issues } = formatPendingLegalGateMessages({
    pendingDocs,
    uiLocale: params.uiLocale,
    reconsentUrl,
  })

  return {
    allowed: false,
    code: 'legal_reconsent_required',
    hasConfiguredVersions: true,
    effectiveVersions,
    acceptedReceipts,
    pendingDocs,
    message,
    issues,
    reconsentUrl,
  }
}

/**
 * 独立只读评估当前租户发布前必签协议版本状态。
 */
export async function evaluateTenantLegalPublishGate(
  db: Db,
  session: AdminSession,
  options?: {
    readonly uiLocale?: 'zh-CN' | 'en'
    readonly returnPath?: string
    readonly asOf?: Date
  },
): Promise<TenantLegalPublishGateEvaluation> {
  const uiLocale = await resolveAdminUiLocale(options?.uiLocale)
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await readMemberTenantState(tx)
    return evaluateTenantLegalPublishGateInTx(tx, {
      tenantId: session.tenantId,
      uiLocale,
      returnPath: options?.returnPath,
      asOf: options?.asOf,
    })
  })
}

/**
 * 在发布 API 入口单次只读事务内核对 site.publish 权限与必签协议最新版本接受记录。
 */
export async function checkPublishPermissionAndLegalGate(
  db: Db,
  session: AdminSession,
  options?: {
    readonly uiLocale?: 'zh-CN' | 'en'
    readonly returnPath?: string
    readonly asOf?: Date
  },
): Promise<
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'legal_blocked'; readonly gate: Extract<TenantLegalPublishGateEvaluation, { allowed: false }> }
  | { readonly kind: 'allowed'; readonly gate: Extract<TenantLegalPublishGateEvaluation, { allowed: true }> }
> {
  const uiLocale = await resolveAdminUiLocale(options?.uiLocale)
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await readMemberTenantState(tx)
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'site.publish', 'write') AS allowed`, [session.tenantId])
    if (perm.rows[0]?.allowed !== true) {
      return { kind: 'forbidden' }
    }
    const gate = await evaluateTenantLegalPublishGateInTx(tx, {
      tenantId: session.tenantId,
      uiLocale,
      returnPath: options?.returnPath,
      asOf: options?.asOf,
    })
    if (!gate.allowed) {
      return { kind: 'legal_blocked', gate }
    }
    return { kind: 'allowed', gate }
  })
}

/**
 * 从 PostgreSQL 读取当前租户已落库的全部协议接受记录（受 FORCE RLS 严格隔离）。
 */
export async function listTenantLegalAcceptancesFromDb(db: Db, session: AdminSession): Promise<readonly PersistedLegalAcceptanceReceipt[]> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await readMemberTenantState(tx)
    return queryTenantAcceptancesInTx(tx, session.tenantId)
  })
}

/**
 * 将用户在 /legal-hold 勾选确认的协议接受记录真实写入 PostgreSQL legal_acceptance 表（幂等保留不可变证据）。
 */
export async function recordTenantLegalAcceptancesInDb(params: {
  readonly db: Db
  readonly session: AdminSession
  readonly kinds: readonly LegalDocKind[]
  readonly expectedVersions?: Partial<Record<LegalDocKind, string>>
  readonly ip?: string | null
  readonly asOf?: Date
}): Promise<{
  readonly receipts: readonly PersistedLegalAcceptanceReceipt[]
  readonly cookieStamp: string
}> {
  const { db, session, kinds, expectedVersions, asOf } = params
  if (kinds.length === 0) {
    throw new AppError('invalid_input', 'At least one legal document must be specified for acceptance')
  }
  const cleanIp = normalizeClientIp(params.ip)

  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    await readMemberTenantState(tx)
    const roleRes = await tx.query<{ role: string | null }>(`SELECT app_member_role(app_tenant_id(), app_user_id()) AS role`)
    const memberRole = roleRes.rows[0]?.role ?? null
    if (memberRole !== 'OWNER') {
      throw new AppError('forbidden', 'Only the workspace owner can accept legal agreements on behalf of the organization')
    }

    const effectiveByKind = await queryLatestEffectiveVersionsInTx(tx, asOf)
    const recordedReceipts: PersistedLegalAcceptanceReceipt[] = []

    for (const kind of kinds) {
      const eff = effectiveByKind.get(kind)
      if (!eff) {
        throw new AppError('precondition_failed', `Effective legal document version for ${kind} is not registered in database`)
      }
      const expectedVer = expectedVersions?.[kind]?.trim()
      if (expectedVer && expectedVer !== eff.version) {
        throw new AppError('conflict', `Legal document ${kind} version updated to ${eff.version}`)
      }

      const ins = await tx.query<SqlLegalAcceptanceRow>(
        `INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by, ip)
         VALUES ($1::uuid, $2, $3, $4::uuid, $5::inet)
         ON CONFLICT (tenant_id, doc_type, doc_version) DO NOTHING
         RETURNING id,
                   tenant_id,
                   doc_type,
                   doc_version,
                   accepted_by,
                   accepted_at,
                   host(ip) AS ip`,
        [session.tenantId, eff.docType, eff.version, session.userId, cleanIp],
      )

      const row =
        ins.rows[0] ??
        (
          await tx.query<SqlLegalAcceptanceRow>(
            `SELECT id,
                    tenant_id,
                    doc_type,
                    doc_version,
                    accepted_by,
                    accepted_at,
                    host(ip) AS ip
               FROM legal_acceptance
              WHERE tenant_id = $1::uuid
                AND doc_type = $2
                AND doc_version = $3
              LIMIT 1`,
            [session.tenantId, eff.docType, eff.version],
          )
        ).rows[0]

      const mapped = row ? mapAcceptanceRow(row) : null
      if (!mapped) {
        throw new AppError('internal', `Failed to resolve persisted legal_acceptance row for ${kind}`)
      }
      recordedReceipts.push(mapped)
    }

    const allTenantAcceptances = await queryTenantAcceptancesInTx(tx, session.tenantId)
    const stampEntries: Array<{ kind: LegalDocKind; version: string }> = []
    for (const kind of ALL_LEGAL_DOC_KINDS) {
      const eff = effectiveByKind.get(kind)
      if (!eff) continue
      if (allTenantAcceptances.some((r) => r.kind === kind && r.docVersion === eff.version)) {
        stampEntries.push({ kind, version: eff.version })
      }
    }
    const cookieStamp = formatLegalConsentCookieStamp(
      stampEntries.length > 0 ? stampEntries : recordedReceipts.map((r) => ({ kind: r.kind, version: r.docVersion })),
    )

    return {
      receipts: recordedReceipts,
      cookieStamp,
    }
  })
}

/**
 * 为 /legal-hold 页面解析待展示的协议列表与数据库实时版本号；无库或未开通本地演示会话时优雅回退静态目录。
 */
export async function resolveLegalHoldPageDocs(params: {
  readonly db: Db | null
  readonly session: AdminSession
  readonly rawDocsQuery: string | string[] | undefined
}): Promise<{
  readonly requiredDocs: readonly LegalDocKind[]
  readonly docCatalog: Readonly<Record<LegalDocKind, LegalDocDescriptor>>
  readonly backedByDb: boolean
  /** Set when every agreement in force is already accepted: nothing is left to sign and publishing is not paused. */
  readonly clearedReceipts?: readonly PersistedLegalAcceptanceReceipt[]
  /** False for a member who is not the owner: they see the hold, the owner signs. */
  readonly canSign?: boolean
}> {
  const { db, session, rawDocsQuery } = params
  const hasExplicitDocs = hasExplicitLegalHoldDocsInput(rawDocsQuery)
  const explicitDocs = parseLegalHoldDocs(rawDocsQuery)

  if (!db) {
    return {
      requiredDocs: explicitDocs,
      docCatalog: LEGAL_DOC_CATALOG,
      backedByDb: false,
    }
  }

  try {
    const gate = await evaluateTenantLegalPublishGate(db, session, { uiLocale: 'zh-CN', returnPath: '/' })
    if (!gate.hasConfiguredVersions) {
      return {
        requiredDocs: explicitDocs,
        docCatalog: LEGAL_DOC_CATALOG,
        backedByDb: true,
      }
    }

    const mergedCatalog: Record<LegalDocKind, LegalDocDescriptor> = { ...LEGAL_DOC_CATALOG }
    for (const eff of gate.effectiveVersions) {
      const base = LEGAL_DOC_CATALOG[eff.kind]
      mergedCatalog[eff.kind] = {
        ...base,
        version: eff.version,
      }
    }

    if (gate.allowed) {
      const clearedReceipts = gate.effectiveVersions.flatMap((eff) =>
        gate.acceptedReceipts.filter((r) => r.kind === eff.kind && r.docVersion === eff.version).slice(0, 1),
      )
      return { requiredDocs: [], docCatalog: mergedCatalog, backedByDb: true, clearedReceipts }
    }

    const canSign = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ role: string | null }>(`SELECT app_member_role(app_tenant_id(), app_user_id()) AS role`)
      return res.rows[0]?.role === 'OWNER'
    })

    let requiredDocs: readonly LegalDocKind[]
    if (hasExplicitDocs) {
      requiredDocs = explicitDocs
    } else {
      requiredDocs = gate.pendingDocs.map((item) => item.kind)
    }

    return {
      requiredDocs: requiredDocs.length > 0 ? requiredDocs : DEFAULT_REQUIRED_LEGAL_DOCS,
      docCatalog: mergedCatalog,
      backedByDb: true,
      canSign,
    }
  } catch (err) {
    if (isLocalProfile() && session.tenantId === LOCAL_DEV_TENANT_ID && err instanceof Error && err.message.includes('该用户不是此租户的 ACTIVE 成员')) {
      return {
        requiredDocs: explicitDocs,
        docCatalog: LEGAL_DOC_CATALOG,
        backedByDb: false,
      }
    }
    throw err
  }
}
