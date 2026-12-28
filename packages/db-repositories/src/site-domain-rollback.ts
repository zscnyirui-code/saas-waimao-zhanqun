// SITE-DOMAIN-TLS-ROLLBACK-PG：站点自定义域名绑定与 DNS TXT/CNAME 校验状态持久化、历史版本一键原子静态路由回滚仓储实现。

import { createHash, randomUUID } from 'node:crypto'
import { resolveCname, resolveTxt } from 'node:dns/promises'
import type { Dirent } from 'node:fs'
import { lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertUuidInput, insertAuditLog, toIsoTimestamp, toJsonbParam } from './helpers.ts'

export type SiteDomainStatus = 'PENDING_DNS' | 'VERIFYING' | 'ACTIVE' | 'FAILED' | 'REMOVED'
export type SiteDomainSslStatus = 'PENDING' | 'ISSUING' | 'ACTIVE' | 'FAILED' | 'EXPIRED'
export type SiteDomainFailureReason = 'DNS_RECORD_MISMATCH' | 'CAA_RESTRICTED' | 'HOSTNAME_IN_USE' | 'CERTIFICATE_FAILED' | 'SAFE_BROWSING_FLAGGED' | 'OTHER'

export type DomainCheckKind = 'OWNERSHIP_TXT' | 'CNAME' | 'NS_LOOKUP' | 'CERTIFICATE' | 'SAFE_BROWSING' | 'REGISTRATION'
export type DomainCheckResult = 'PASS' | 'FAIL' | 'ERROR'

export interface SiteDomainVerificationRecords {
  readonly txtRecordName: string
  readonly txtRecordValue: string
  readonly cnameTarget: string
}

export interface PersistedDomainCheckRecord {
  readonly id: string
  readonly tenantId: string
  readonly domainId: string
  readonly kind: DomainCheckKind
  readonly result: DomainCheckResult
  readonly failureReason: SiteDomainFailureReason | null
  readonly observed: Readonly<Record<string, unknown>> | null
  readonly checkedAt: string
}

export interface PersistedSiteDomainRecord {
  readonly id: string
  readonly tenantId: string
  readonly siteId: string
  readonly hostname: string
  readonly isPrimary: boolean
  readonly status: SiteDomainStatus
  readonly sslStatus: SiteDomainSslStatus | null
  readonly failureReason: SiteDomainFailureReason | null
  readonly verification: SiteDomainVerificationRecords
  readonly ownershipVerifiedAt: string | null
  readonly activatedAt: string | null
  readonly removedAt: string | null
  readonly createdAt: string
  readonly updatedAt: string
  readonly latestTxtCheck: PersistedDomainCheckRecord | null
  readonly latestCnameCheck: PersistedDomainCheckRecord | null
  /** expiry of the installed certificate as last reported by the server's certificate run */
  readonly certificateNotAfter: string | null
}

export interface CustomDomainHostnameValidationOptions {
  readonly platformSiteRootDomain?: string
  readonly adminControlPlaneDomain?: string
  readonly cnameTarget?: string
}

export interface BindSiteCustomDomainInput {
  readonly tenantId: string
  readonly userId: string
  readonly hostname: string
  readonly isPrimary?: boolean
  readonly siteId?: string
  readonly systemDb?: Db | null
  readonly platformSiteRootDomain?: string
  readonly adminControlPlaneDomain?: string
  readonly cnameTarget?: string
}

export interface BindSiteCustomDomainResult {
  readonly created: boolean
  readonly domain: PersistedSiteDomainRecord
}

export interface ListSiteCustomDomainsInput {
  readonly tenantId: string
  readonly userId: string
  readonly includeRemoved?: boolean
  readonly platformSiteRootDomain?: string
  readonly cnameTarget?: string
}

export interface SiteDomainEventRecord {
  readonly id: string
  readonly action: string
  readonly hostname: string
  readonly verificationState: string | null
  /** what was recorded with the event: the DNS lookup result of a check */
  readonly findings: Readonly<Record<string, unknown>> | null
  readonly occurredAt: string
}

export interface ListSiteCustomDomainsResult {
  readonly siteId: string | null
  readonly domains: readonly PersistedSiteDomainRecord[]
  /** The platform subdomain the storefront is published under, and the live release version (null: never published) */
  readonly platformSite: { readonly hostname: string; readonly liveVersion: number | null } | null
  readonly recentChecks: readonly PersistedDomainCheckRecord[]
  readonly recentEvents: readonly SiteDomainEventRecord[]
}

export interface SiteDomainDnsObservation {
  readonly probeAvailable: boolean
  readonly txtRecords?: readonly string[]
  readonly cnameRecords?: readonly string[]
  readonly lookupError?: string | null
  readonly caaRestricted?: boolean
  readonly safeBrowsingFlagged?: boolean
  /** UNAVAILABLE: no certificate provider is connected, so nothing is being issued */
  readonly certificateStatus?: 'ACTIVE' | 'ISSUING' | 'FAILED' | 'UNAVAILABLE'
}

export type SiteDomainDnsResolver = (params: {
  readonly tenantId: string
  readonly siteId: string
  readonly domainId: string
  readonly hostname: string
  readonly expected: SiteDomainVerificationRecords
}) => Promise<SiteDomainDnsObservation>

export interface VerifySiteCustomDomainDnsInput {
  readonly tenantId: string
  readonly userId: string
  readonly domainId: string
  readonly resolver?: SiteDomainDnsResolver | null
  readonly systemDb?: Db | null
  readonly staticRootDir?: string | null
  readonly cnameTarget?: string
  readonly now?: () => Date
}

export interface VerifySiteCustomDomainDnsResult {
  readonly ok: true
  readonly probeExecuted: boolean
  readonly verificationState: 'PENDING_PROBE' | 'PENDING_DNS' | 'VERIFYING' | 'ACTIVE' | 'FAILED'
  readonly domain: PersistedSiteDomainRecord
  readonly checksRecorded: readonly PersistedDomainCheckRecord[]
  readonly staticRouteSynced: boolean
  /** What a read-only lookup found when nothing can act on it (no platform role); the domain state is left unchanged */
  readonly dnsFindings?: {
    readonly txtFound: boolean
    readonly txtMatched: boolean
    readonly cnameFound: boolean
    readonly cnameMatched: boolean
    readonly lookupFailed: boolean
    /** the public records that were read, so the page can name what is wrong */
    readonly txtObserved: readonly string[]
    readonly cnameObserved: readonly string[]
  }
}

export interface UnbindSiteCustomDomainInput {
  readonly tenantId: string
  readonly userId: string
  readonly domainId: string
  readonly confirmHostname?: string
  readonly systemDb?: Db | null
  readonly staticRootDir?: string | null
  readonly cnameTarget?: string
}

export interface UnbindSiteCustomDomainResult {
  readonly ok: true
  readonly domain: PersistedSiteDomainRecord
  readonly staticRouteRemoved: boolean
}

export interface SiteReleaseHistoryItem {
  readonly id: string
  readonly version: number
  readonly status: string
  readonly storagePrefix: string | null
  readonly qaReportId: string | null
  readonly qaStatus: string | null
  readonly blockingCount: number
  readonly warningCount: number
  readonly rollbackOfId: string | null
  readonly rollbackOfVersion: number | null
  readonly publishedAt: string | null
  readonly createdAt: string
}

export interface ListSiteReleasesForRollbackResult {
  readonly site: {
    readonly id: string
    readonly defaultLocale: string
    readonly locales: readonly string[]
    readonly currentReleaseId: string | null
  } | null
  readonly releases: readonly SiteReleaseHistoryItem[]
}

export interface AtomicSiteRollbackInput {
  readonly tenantId: string
  readonly userId: string
  readonly targetReleaseId: string
  readonly staticRootDir?: string | null
  readonly platformSiteRootDomain?: string
  readonly reason?: string
  readonly onBeforeRouteSwitch?: (info: { readonly hostname: string; readonly index: number; readonly total: number }) => Promise<void> | void
}

export type AtomicSiteRollbackResult =
  | {
      readonly ok: true
      readonly siteId: string
      readonly previousReleaseId: string | null
      readonly rolledBackToReleaseId: string
      readonly newReleaseId: string
      readonly newSpecVersionId: string
      readonly version: number
      readonly rollbackOfVersion: number
      readonly qaReportId: string
      readonly storagePrefix: string
      readonly switchedHostnames: readonly string[]
      readonly routeFilePaths: readonly string[]
    }
  | {
      readonly ok: false
      readonly code: 'validation_failed'
      readonly releaseId: string
      readonly qaReportId: string
      readonly blockingCount: number
      readonly findings: ReadonlyArray<{
        readonly id: string
        readonly severity: 'BLOCKER' | 'WARNING'
        readonly code: string
        readonly message: string
        readonly fixUrl: string | null
      }>
    }

const DEFAULT_PLATFORM_SITE_ROOT_DOMAIN = 'sites.neutral-host.test'
const DEFAULT_ADMIN_CONTROL_PLANE_DOMAIN = 'admin.neutral-host.test'
const DEFAULT_CUSTOM_DOMAIN_CNAME_TARGET = 'edge.trade-platform.example'
const C6_CHECKER_VERSION = 'c6-db-fact-check/1.0'

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const TLD_LABEL_RE = /^[a-z]{2,63}$/
const STORAGE_SEGMENT_RE = /^[A-Za-z0-9_-]{1,128}$/
const SUBDOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/

const RESERVED_DOMAIN_SUFFIXES = [
  '.local',
  '.localhost',
  '.internal',
  '.invalid',
  '.onion',
  '.arpa',
  '.pages.dev',
  '.workers.dev',
  '.nip.io',
  '.sslip.io',
  '.xip.io',
] as const

const RESERVED_PLATFORM_BASE_ZONES = ['neutral-host.test', 'trade-platform.example'] as const

interface SqlSiteDomainFullRow {
  readonly id: string
  readonly tenant_id: string
  readonly site_id: string
  readonly hostname: string
  readonly is_primary: boolean
  readonly status: SiteDomainStatus
  readonly ssl_status: SiteDomainSslStatus | null
  readonly failure_reason: SiteDomainFailureReason | null
  readonly verification: unknown
  readonly ownership_verified_at: Date | string | null
  readonly activated_at: Date | string | null
  readonly removed_at: Date | string | null
  readonly created_at: Date | string
  readonly updated_at: Date | string
}

interface SqlDomainCheckRow {
  readonly id: string
  readonly tenant_id: string
  readonly domain_id: string
  readonly kind: DomainCheckKind
  readonly result: DomainCheckResult
  readonly failure_reason: SiteDomainFailureReason | null
  readonly observed: Readonly<Record<string, unknown>> | null
  readonly checked_at: Date | string
}

interface SqlReleaseHistoryRow {
  readonly id: string
  readonly version: number
  readonly status: string
  readonly storage_prefix: string | null
  readonly qa_report_id: string | null
  readonly qa_status: string | null
  readonly blocking_count: number | null
  readonly warning_count: number | null
  readonly rollback_of_id: string | null
  readonly rollback_of_version: number | null
  readonly published_at: Date | string | null
  readonly created_at: Date | string
}

interface DiskBackupEntry {
  readonly filePath: string
  readonly previousBytes: Buffer | null
}

interface StoredDiskObjectMeta {
  readonly path?: unknown
  readonly tenantId?: unknown
  readonly contentType?: unknown
  readonly sizeBytes?: unknown
  readonly sha256?: unknown
}

interface StoredDiskManifest {
  readonly schemaVersion?: unknown
  readonly tenantId?: unknown
  readonly releaseId?: unknown
  readonly hostname?: unknown
  readonly storagePrefix?: unknown
  readonly trustLevel?: unknown
  readonly servingState?: unknown
  readonly redirectMap?: unknown
  readonly filePaths?: unknown
  readonly writtenAtIso?: unknown
}

function normalizeZoneOption(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, '')
  return cleaned || fallback
}

export function resolvePlatformRootDomain(explicit?: string): string {
  return normalizeZoneOption(explicit ?? process.env.PLATFORM_SITE_ROOT_DOMAIN, DEFAULT_PLATFORM_SITE_ROOT_DOMAIN)
}

function resolveAdminControlPlaneDomain(explicit?: string): string {
  return normalizeZoneOption(explicit ?? process.env.ADMIN_CONTROL_PLANE_DOMAIN, DEFAULT_ADMIN_CONTROL_PLANE_DOMAIN)
}

export function resolveCnameTarget(explicit?: string): string {
  // With a real platform domain configured the CNAME target must be a host under it, not the reserved `.example` placeholder
  const root = (process.env.PLATFORM_SITE_ROOT_DOMAIN ?? '').trim()
  return normalizeZoneOption(
    explicit ?? process.env.PLATFORM_CUSTOM_DOMAIN_CNAME_TARGET,
    root ? `edge.${root.toLowerCase()}` : DEFAULT_CUSTOM_DOMAIN_CNAME_TARGET,
  )
}

function resolveSystemDb(primaryDb: Db, explicitSystemDb?: Db | null): Db | null {
  if (explicitSystemDb !== undefined) {
    return explicitSystemDb?.roles.includes('app_platform') ? explicitSystemDb : null
  }
  return primaryDb.roles.includes('app_platform') ? primaryDb : null
}

function isSameOrSubdomainOf(hostname: string, zone: string): boolean {
  return hostname === zone || hostname.endsWith(`.${zone}`)
}

export function assertValidCustomDomainHostname(rawHostname: string, opts?: CustomDomainHostnameValidationOptions): string {
  if (typeof rawHostname !== 'string') {
    throw new AppError('invalid_input', 'Custom domain hostname must be a string', { reasonCode: 'empty' })
  }
  const trimmed = rawHostname.trim()
  if (!trimmed) {
    throw new AppError('invalid_input', 'Custom domain hostname must not be empty', { reasonCode: 'empty' })
  }
  if (trimmed.startsWith('.')) {
    throw new AppError('invalid_input', 'Custom domain hostname must not start with a dot', { reasonCode: 'invalid_format' })
  }
  if (trimmed.includes('://') || /[/?#@\\\s\0]/.test(trimmed)) {
    throw new AppError('invalid_input', 'Custom domain hostname must be a bare domain name without URL scheme or path', {
      reasonCode: 'invalid_format',
    })
  }
  if (trimmed.includes(':') || trimmed.startsWith('[') || trimmed.endsWith(']')) {
    throw new AppError('invalid_input', 'IPv6 addresses and host:port are not allowed as custom domains', {
      reasonCode: 'ip_not_allowed',
    })
  }

  const normalized = trimmed.toLowerCase().replace(/\.+$/, '')
  if (!normalized) {
    throw new AppError('invalid_input', 'Custom domain hostname must not be empty', { reasonCode: 'empty' })
  }
  if (normalized === 'localhost' || IPV4_RE.test(normalized)) {
    throw new AppError('invalid_input', 'IP addresses and localhost cannot be bound as custom domains', {
      reasonCode: 'ip_not_allowed',
    })
  }
  if (normalized.length < 4 || normalized.length > 253 || normalized.includes('..') || !normalized.includes('.')) {
    throw new AppError('invalid_input', 'Invalid custom domain hostname length or label structure', {
      reasonCode: 'invalid_format',
    })
  }

  const labels = normalized.split('.')
  if (labels.length < 2 || labels.some((label) => !HOST_LABEL_RE.test(label))) {
    throw new AppError('invalid_input', 'Invalid custom domain DNS labels', { reasonCode: 'invalid_format' })
  }
  const tld = labels[labels.length - 1] ?? ''
  if (!TLD_LABEL_RE.test(tld)) {
    throw new AppError('invalid_input', 'Invalid custom domain top-level domain', { reasonCode: 'invalid_format' })
  }

  if (RESERVED_DOMAIN_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) {
    throw new AppError('invalid_input', 'Reserved domain suffix cannot be bound as a custom domain', {
      reasonCode: 'reserved_suffix',
    })
  }

  const platformRoot = resolvePlatformRootDomain(opts?.platformSiteRootDomain)
  const adminDomain = resolveAdminControlPlaneDomain(opts?.adminControlPlaneDomain)
  const cnameTarget = resolveCnameTarget(opts?.cnameTarget)
  const protectedZones = [platformRoot, adminDomain, cnameTarget, ...RESERVED_PLATFORM_BASE_ZONES]
  if (protectedZones.some((zone) => isSameOrSubdomainOf(normalized, zone))) {
    throw new AppError('invalid_input', 'Platform-managed domain cannot be bound as a custom domain', {
      reasonCode: 'reserved_domain',
    })
  }

  return normalized
}

export function buildSiteDomainVerificationRecords(tenantId: string, hostname: string, cnameTarget?: string): SiteDomainVerificationRecords {
  const validTenantId = assertUuidInput(tenantId, 'tenantId')
  const validHost = assertValidCustomDomainHostname(hostname, { cnameTarget })
  const target = resolveCnameTarget(cnameTarget)
  const token = createHash('sha256').update(`site-domain-verify:${validTenantId}:${validHost}`).digest('hex').slice(0, 24)
  return {
    txtRecordName: `_platform-verify.${validHost}`,
    txtRecordValue: `platform-domain-verify=${token}`,
    cnameTarget: target,
  }
}

function parseStoredVerificationRecords(row: SqlSiteDomainFullRow, cnameTargetOverride?: string): SiteDomainVerificationRecords {
  const raw = typeof row.verification === 'string' ? (JSON.parse(row.verification) as unknown) : row.verification
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as { txtRecordName?: unknown; txtRecordValue?: unknown; cnameTarget?: unknown }
    if (
      typeof rec.txtRecordName === 'string' &&
      rec.txtRecordName.trim().length > 0 &&
      typeof rec.txtRecordValue === 'string' &&
      rec.txtRecordValue.trim().length > 0 &&
      typeof rec.cnameTarget === 'string' &&
      rec.cnameTarget.trim().length > 0
    ) {
      return {
        txtRecordName: rec.txtRecordName.trim(),
        txtRecordValue: rec.txtRecordValue.trim(),
        cnameTarget: rec.cnameTarget.trim(),
      }
    }
  }
  return buildSiteDomainVerificationRecords(row.tenant_id, row.hostname, cnameTargetOverride)
}

function mapDomainCheckRow(row: SqlDomainCheckRow): PersistedDomainCheckRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    domainId: row.domain_id,
    kind: row.kind,
    result: row.result,
    failureReason: row.failure_reason,
    observed: row.observed ?? null,
    checkedAt: toIsoTimestamp(row.checked_at) ?? new Date(0).toISOString(),
  }
}

function mapSiteDomainRow(
  row: SqlSiteDomainFullRow,
  checksByDomainId: ReadonlyMap<string, readonly PersistedDomainCheckRecord[]>,
  cnameTargetOverride?: string,
  certificateNotAfter: string | null = null,
): PersistedSiteDomainRecord {
  const domainChecks = checksByDomainId.get(row.id) ?? []
  const latestTxtCheck = domainChecks.find((c) => c.kind === 'OWNERSHIP_TXT') ?? null
  const latestCnameCheck = domainChecks.find((c) => c.kind === 'CNAME') ?? null
  return {
    id: row.id,
    tenantId: row.tenant_id,
    siteId: row.site_id,
    hostname: row.hostname,
    isPrimary: row.is_primary,
    status: row.status,
    sslStatus: row.ssl_status,
    failureReason: row.failure_reason,
    verification: parseStoredVerificationRecords(row, cnameTargetOverride),
    ownershipVerifiedAt: toIsoTimestamp(row.ownership_verified_at),
    activatedAt: toIsoTimestamp(row.activated_at),
    removedAt: toIsoTimestamp(row.removed_at),
    createdAt: toIsoTimestamp(row.created_at) ?? new Date(0).toISOString(),
    updatedAt: toIsoTimestamp(row.updated_at) ?? new Date(0).toISOString(),
    latestTxtCheck,
    latestCnameCheck,
    certificateNotAfter,
  }
}

/** Latest reported expiry per domain; a separate query because the recent check list is capped */
async function readCertificateExpiriesInTx(tx: Tx): Promise<ReadonlyMap<string, string>> {
  const res = await tx.query<{ domain_id: string; not_after: string }>(
    `SELECT DISTINCT ON (domain_id) domain_id, observed->>'notAfter' AS not_after
       FROM domain_check
      WHERE tenant_id = app_tenant_id() AND kind = 'CERTIFICATE' AND observed->>'notAfter' IS NOT NULL
      ORDER BY domain_id, checked_at DESC, id DESC`,
  )
  return new Map(res.rows.map((r) => [r.domain_id, r.not_after]))
}

const SITE_DOMAIN_SELECT_SQL = `
  SELECT id,
         tenant_id,
         site_id,
         hostname,
         is_primary,
         status,
         ssl_status,
         failure_reason,
         verification,
         ownership_verified_at,
         activated_at,
         removed_at,
         created_at,
         updated_at
    FROM site_domain
`

const DOMAIN_CHECK_SELECT_SQL = `
  SELECT id,
         tenant_id,
         domain_id,
         kind,
         result,
         failure_reason,
         observed,
         checked_at
    FROM domain_check
`

async function readHydratedDomainInTx(tx: Tx, domainId: string, cnameTarget?: string): Promise<PersistedSiteDomainRecord> {
  const domRes = await tx.query<SqlSiteDomainFullRow>(`${SITE_DOMAIN_SELECT_SQL} WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [domainId])
  const domRow = domRes.rows[0]
  if (!domRow) {
    throw new AppError('not_found', 'custom domain not found')
  }
  const chkRes = await tx.query<SqlDomainCheckRow>(
    `${DOMAIN_CHECK_SELECT_SQL}
     WHERE tenant_id = app_tenant_id() AND domain_id = $1::uuid
     ORDER BY checked_at DESC, id DESC
     LIMIT 20`,
    [domainId],
  )
  const mappedChecks = chkRes.rows.map(mapDomainCheckRow)
  const expiries = await readCertificateExpiriesInTx(tx)
  return mapSiteDomainRow(domRow, new Map([[domainId, mappedChecks]]), cnameTarget, expiries.get(domainId) ?? null)
}

async function assertExistingNonSymlinkStaticRoot(staticRootRaw: string): Promise<string> {
  const trimmed = staticRootRaw.trim()
  if (!trimmed) {
    throw new AppError('precondition_failed', 'STOREFRONT_STATIC_ROOT is not configured')
  }
  const resolved = path.resolve(trimmed)
  try {
    const st = await lstat(resolved)
    if (st.isSymbolicLink()) {
      throw new AppError('precondition_failed', 'STOREFRONT_STATIC_ROOT must not be a symbolic link')
    }
    if (!st.isDirectory()) {
      throw new AppError('precondition_failed', 'STOREFRONT_STATIC_ROOT must be a directory')
    }
  } catch (err) {
    if (err instanceof AppError) throw err
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new AppError('precondition_failed', 'STOREFRONT_STATIC_ROOT directory does not exist')
    }
    throw err
  }
  return resolved
}

async function assertSafeStaticRootNoSymlink(resolvedRoot: string, candidatePath: string): Promise<void> {
  const resolvedCandidate = path.resolve(candidatePath)
  if (resolvedCandidate !== resolvedRoot && !resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new AppError('precondition_failed', 'Refusing to access path outside STOREFRONT_STATIC_ROOT')
  }
  const rootStat = await lstat(resolvedRoot)
  if (rootStat.isSymbolicLink()) {
    throw new AppError('precondition_failed', 'STOREFRONT_STATIC_ROOT must not be a symbolic link')
  }

  const rel = path.relative(resolvedRoot, resolvedCandidate)
  if (!rel) return
  const parts = rel.split(path.sep).filter(Boolean)
  let current = resolvedRoot
  for (const part of parts) {
    if (part === '.' || part === '..') {
      throw new AppError('precondition_failed', 'Relative traversal segment is not allowed in STOREFRONT_STATIC_ROOT')
    }
    current = path.join(current, part)
    try {
      const st = await lstat(current)
      if (st.isSymbolicLink()) {
        throw new AppError('precondition_failed', 'Refusing to traverse symbolic link inside STOREFRONT_STATIC_ROOT')
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
  }
}

async function writeAtomicStaticRootFile(resolvedRoot: string, targetFile: string, content: Uint8Array | string): Promise<void> {
  await assertSafeStaticRootNoSymlink(resolvedRoot, targetFile)
  await mkdir(path.dirname(targetFile), { recursive: true })
  await assertSafeStaticRootNoSymlink(resolvedRoot, path.dirname(targetFile))
  const tmpFile = `${targetFile}.tmp-${randomUUID()}`
  await assertSafeStaticRootNoSymlink(resolvedRoot, tmpFile)
  await writeFile(tmpFile, content)
  await rename(tmpFile, targetFile)
}

async function readOptionalStaticFileBackup(resolvedRoot: string, targetFile: string): Promise<Buffer | null> {
  await assertSafeStaticRootNoSymlink(resolvedRoot, targetFile)
  try {
    return await readFile(targetFile)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

async function restoreDiskBackups(resolvedRoot: string, backups: readonly DiskBackupEntry[]): Promise<void> {
  for (let i = backups.length - 1; i >= 0; i -= 1) {
    const entry = backups[i]
    if (!entry) continue
    try {
      if (entry.previousBytes === null) {
        await unlink(entry.filePath).catch(() => {})
      } else {
        await writeAtomicStaticRootFile(resolvedRoot, entry.filePath, entry.previousBytes)
      }
    } catch {
      // 尽力恢复先前快照，保留原始触发异常向外抛出
    }
  }
}

function parseValidatedReleasePrefix(
  tenantId: string,
  rawPrefix: string | null,
): {
  readonly normalizedWithSlash: string
  readonly normalizedNoSlash: string
  readonly segment: string
} {
  if (!rawPrefix || typeof rawPrefix !== 'string') {
    throw new AppError('precondition_failed', 'target release does not have a valid storage_prefix')
  }
  const requiredPrefix = `releases/${tenantId}/`
  if (!rawPrefix.startsWith(requiredPrefix)) {
    throw new AppError('precondition_failed', 'target release storage_prefix does not belong to current tenant')
  }
  const rest = rawPrefix.slice(requiredPrefix.length)
  const segment = rest.endsWith('/') ? rest.slice(0, -1) : rest
  if (!segment || segment === '.' || segment === '..' || segment.includes('/') || !STORAGE_SEGMENT_RE.test(segment)) {
    throw new AppError('precondition_failed', 'target release storage_prefix has invalid release segment')
  }
  return {
    normalizedWithSlash: `${requiredPrefix}${segment}/`,
    normalizedNoSlash: `${requiredPrefix}${segment}`,
    segment,
  }
}

async function verifySingleStaticObjectIntegrity(resolvedRoot: string, tenantId: string, storagePrefixNoSlash: string, relFilePath: string): Promise<void> {
  const cleanedRel = relFilePath.replace(/^\/+/, '').trim()
  if (!cleanedRel || cleanedRel.includes('\\') || cleanedRel.includes('\0')) {
    throw new AppError('precondition_failed', `Invalid artifact path in target release: ${relFilePath}`)
  }
  const segments = cleanedRel.split('/')
  if (segments.some((s) => !s || s === '.' || s === '..')) {
    throw new AppError('precondition_failed', `Unsafe artifact path in target release: ${relFilePath}`)
  }

  const objectKey = `${storagePrefixNoSlash}/${segments.join('/')}`
  const objFile = path.resolve(resolvedRoot, 'objects', ...objectKey.split('/'))
  const metaFile = `${objFile}.__meta__.json`
  await assertSafeStaticRootNoSymlink(resolvedRoot, objFile)
  await assertSafeStaticRootNoSymlink(resolvedRoot, metaFile)

  let rawBody: Buffer
  let rawMetaText: string
  try {
    ;[rawBody, rawMetaText] = await Promise.all([readFile(objFile), readFile(metaFile, 'utf8')])
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new AppError('precondition_failed', `Missing static artifact for target release: ${objectKey}`)
    }
    throw err
  }

  let parsedMeta: StoredDiskObjectMeta
  try {
    parsedMeta = JSON.parse(rawMetaText) as StoredDiskObjectMeta
  } catch {
    throw new AppError('precondition_failed', `Corrupted artifact metadata JSON for ${objectKey}`)
  }

  if (parsedMeta.tenantId !== tenantId) {
    throw new AppError('precondition_failed', `Static artifact tenant mismatch for ${objectKey}`)
  }
  if (typeof parsedMeta.sizeBytes === 'number' && parsedMeta.sizeBytes !== rawBody.byteLength) {
    throw new AppError('precondition_failed', `Static artifact byte size mismatch for ${objectKey}`)
  }
  if (typeof parsedMeta.sha256 === 'string' && parsedMeta.sha256.length > 0) {
    const actualSha256 = createHash('sha256').update(rawBody).digest('hex')
    if (actualSha256 !== parsedMeta.sha256.toLowerCase()) {
      throw new AppError('precondition_failed', `Static artifact SHA-256 integrity mismatch for ${objectKey}`)
    }
  }
}

async function collectAllRelObjectFilesUnderPrefix(resolvedRoot: string, storagePrefixNoSlash: string): Promise<readonly string[]> {
  const baseDir = path.resolve(resolvedRoot, 'objects', ...storagePrefixNoSlash.split('/'))
  await assertSafeStaticRootNoSymlink(resolvedRoot, baseDir)
  const collected: string[] = []

  async function walk(currentDir: string, relPrefix: string): Promise<void> {
    let entries: Dirent[] = []
    try {
      entries = await readdir(currentDir, { withFileTypes: true })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      throw err
    }
    for (const entry of entries) {
      const abs = path.join(currentDir, entry.name)
      const st = await lstat(abs)
      if (st.isSymbolicLink()) {
        throw new AppError('precondition_failed', 'Refusing to traverse symbolic link inside STOREFRONT_STATIC_ROOT/objects')
      }
      const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (st.isDirectory()) {
        await walk(abs, nextRel)
      } else if (st.isFile() && !entry.name.endsWith('.__meta__.json') && !entry.name.includes('.tmp-')) {
        collected.push(nextRel)
      }
    }
  }

  await walk(baseDir, '')
  return collected.sort()
}

async function verifyTargetReleaseStaticArtifacts(
  resolvedRoot: string,
  tenantId: string,
  storagePrefixNoSlash: string,
  segment: string,
): Promise<StoredDiskManifest | null> {
  const manifestPath = path.resolve(resolvedRoot, 'releases', tenantId, `${segment}.manifest.json`)
  await assertSafeStaticRootNoSymlink(resolvedRoot, manifestPath)

  let manifest: StoredDiskManifest | null = null
  try {
    const rawManifest = await readFile(manifestPath, 'utf8')
    manifest = JSON.parse(rawManifest) as StoredDiskManifest
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new AppError('precondition_failed', 'Failed to parse target release disk manifest')
    }
  }

  const discoveredRelFiles = await collectAllRelObjectFilesUnderPrefix(resolvedRoot, storagePrefixNoSlash)
  const filesToVerify = new Set<string>(['index.html', ...discoveredRelFiles])
  if (manifest) {
    if (manifest.tenantId !== tenantId) {
      throw new AppError('precondition_failed', 'Target release manifest belongs to a different tenant')
    }
    if (Array.isArray(manifest.filePaths)) {
      for (const fp of manifest.filePaths) {
        if (typeof fp === 'string' && fp.trim().length > 0) {
          filesToVerify.add(fp)
        }
      }
    }
  }

  const sortedRelFiles = [...filesToVerify].sort()
  for (const relPath of sortedRelFiles) {
    await verifySingleStaticObjectIntegrity(resolvedRoot, tenantId, storagePrefixNoSlash, relPath)
  }

  return manifest
}

export function defaultPlatformSubdomainForTenant(tenantSlug: string, tenantId: string, platformRoot: string): string {
  const slug = tenantSlug.trim().toLowerCase()
  const label = slug.length >= 3 && slug.length <= 63 && SUBDOMAIN_LABEL_RE.test(slug) ? slug : `merchant-${tenantId.slice(0, 8)}`
  return `${label}.${platformRoot}`
}

async function collectTenantStaticRouteHostnames(params: {
  readonly resolvedRoot: string
  readonly tenantId: string
  readonly tenantSlug: string
  readonly activeCustomDomains: readonly string[]
  readonly manifestHostname: string | null
  readonly platformSiteRootDomain?: string
}): Promise<readonly string[]> {
  const { resolvedRoot, tenantId, tenantSlug, activeCustomDomains, manifestHostname } = params
  const routesDir = path.resolve(resolvedRoot, 'routes')
  await assertSafeStaticRootNoSymlink(resolvedRoot, routesDir)

  const hostnames = new Set<string>()
  const foreignOwnedHostnames = new Set<string>()

  try {
    const entries = await readdir(routesDir)
    for (const entryName of entries) {
      const fullEntryPath = path.resolve(routesDir, entryName)
      const st = await lstat(fullEntryPath)
      if (st.isSymbolicLink()) {
        throw new AppError('precondition_failed', 'Refusing to traverse symbolic link inside STOREFRONT_STATIC_ROOT/routes')
      }
      if (!st.isFile() || !entryName.endsWith('.json')) continue
      let parsed: { hostname?: unknown; tenantId?: unknown }
      try {
        parsed = JSON.parse(await readFile(fullEntryPath, 'utf8')) as { hostname?: unknown; tenantId?: unknown }
      } catch {
        throw new AppError('precondition_failed', `Corrupted route pointer file in STOREFRONT_STATIC_ROOT/routes: ${entryName}`)
      }
      if (typeof parsed.hostname === 'string' && parsed.hostname.trim().length > 0) {
        const normalizedHost = parsed.hostname.trim().toLowerCase()
        if (parsed.tenantId === tenantId) {
          hostnames.add(normalizedHost)
        } else {
          foreignOwnedHostnames.add(normalizedHost)
        }
      }
    }
  } catch (err) {
    if (err instanceof AppError) throw err
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }

  for (const customHost of activeCustomDomains) {
    const h = customHost.trim().toLowerCase()
    if (!h) continue
    if (foreignOwnedHostnames.has(h)) {
      throw new AppError('conflict', `Route file for active custom domain ${h} is owned by another tenant`)
    }
    hostnames.add(h)
  }

  if (manifestHostname) {
    const mh = manifestHostname.trim().toLowerCase()
    if (mh && !foreignOwnedHostnames.has(mh)) {
      hostnames.add(mh)
    }
  }

  const platformRoot = resolvePlatformRootDomain(params.platformSiteRootDomain)
  const fallbackSubdomain = defaultPlatformSubdomainForTenant(tenantSlug, tenantId, platformRoot)
  if (!foreignOwnedHostnames.has(fallbackSubdomain)) {
    hostnames.add(fallbackSubdomain)
  }

  const sorted = [...hostnames].sort()
  if (sorted.length === 0) {
    throw new AppError('precondition_failed', 'No valid storefront hostname resolved for static route rollback')
  }
  return sorted
}

function normalizeDnsRecords(observation: SiteDomainDnsObservation) {
  return {
    observedTxt: (observation.txtRecords ?? [])
      .map((v) =>
        v
          .trim()
          .replace(/^"+|"+$/g, '')
          .trim(),
      )
      .filter((v) => v.length > 0),
    observedCname: (observation.cnameRecords ?? []).map((v) => v.trim().toLowerCase().replace(/\.+$/, '')).filter((v) => v.length > 0),
  }
}

function summarizeDnsObservation(observation: SiteDomainDnsObservation, expected: SiteDomainVerificationRecords) {
  const { observedTxt, observedCname } = normalizeDnsRecords(observation)
  return {
    txtFound: observedTxt.length > 0,
    txtMatched: observedTxt.includes(expected.txtRecordValue),
    cnameFound: observedCname.length > 0,
    cnameMatched: observedCname.includes(expected.cnameTarget),
    lookupFailed: Boolean(observation.lookupError?.trim()),
    txtObserved: observedTxt.slice(0, 3).map((v) => v.slice(0, 120)),
    cnameObserved: observedCname.slice(0, 3),
  }
}

export async function bindSiteCustomDomainInDb(db: Db, input: BindSiteCustomDomainInput): Promise<BindSiteCustomDomainResult> {
  const tenantId = assertUuidInput(input.tenantId, 'tenantId')
  const userId = assertUuidInput(input.userId, 'userId')
  const hostname = assertValidCustomDomainHostname(input.hostname, {
    platformSiteRootDomain: input.platformSiteRootDomain,
    adminControlPlaneDomain: input.adminControlPlaneDomain,
    cnameTarget: input.cnameTarget,
  })
  const explicitSiteId = input.siteId !== undefined ? assertUuidInput(input.siteId, 'siteId') : null
  const isPrimary = Boolean(input.isPrimary)
  const expectedVerification = buildSiteDomainVerificationRecords(tenantId, hostname, input.cnameTarget)
  const effectiveSystemDb = resolveSystemDb(db, input.systemDb)

  let bindOutcome: { readonly created: boolean; readonly domainId: string; readonly needsSystemInit: boolean }
  try {
    bindOutcome = await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'domain.manage', 'write') AS allowed`)
      if (!perm.rows[0]?.allowed) {
        throw new AppError('forbidden', 'insufficient permission to manage custom domains')
      }

      const tenantRes = await tx.query<{ trust_level: string | null; domain_limit: number }>(
        `SELECT coalesce(to_jsonb(t)->>'trust_level', 'T0') AS trust_level,
                coalesce((to_jsonb(t)->>'free_limit_custom_domains')::int, 2) AS domain_limit
           FROM tenant t
          WHERE t.id = app_tenant_id()`,
      )
      const tenantRow = tenantRes.rows[0]
      if (!tenantRow) {
        throw new AppError('not_found', 'tenant not found')
      }
      if (tenantRow.trust_level === 'T0') {
        throw new AppError('forbidden', 'custom domains require T1 enterprise verification')
      }

      const siteRes = explicitSiteId
        ? await tx.query<{ id: string }>(`SELECT id FROM site WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE`, [explicitSiteId])
        : await tx.query<{ id: string }>(`SELECT id FROM site WHERE tenant_id = app_tenant_id() ORDER BY created_at ASC, id ASC LIMIT 1 FOR UPDATE`)
      const siteId = siteRes.rows[0]?.id
      if (!siteId) {
        throw new AppError('not_found', 'site not found')
      }

      const existingRes = await tx.query<{ id: string; is_primary: boolean; verification: unknown }>(
        `SELECT id, is_primary, verification
           FROM site_domain
          WHERE tenant_id = app_tenant_id()
            AND site_id = $1::uuid
            AND hostname = $2
            AND status <> 'REMOVED'
          FOR UPDATE`,
        [siteId, hostname],
      )
      const existing = existingRes.rows[0]
      if (existing) {
        if (isPrimary && !existing.is_primary) {
          await tx.query(
            `UPDATE site_domain SET is_primary = false WHERE tenant_id = app_tenant_id() AND site_id = $1::uuid AND is_primary AND id <> $2::uuid`,
            [siteId, existing.id],
          )
          await tx.query(`UPDATE site_domain SET is_primary = true WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [existing.id])
        } else if (!isPrimary && existing.is_primary) {
          await tx.query(`UPDATE site_domain SET is_primary = false WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [existing.id])
        }
        return {
          created: false,
          domainId: existing.id,
          needsSystemInit: existing.verification === null,
        }
      }

      const activeCountRes = await tx.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM site_domain WHERE tenant_id = app_tenant_id() AND status <> 'REMOVED'`,
      )
      const activeCount = Number(activeCountRes.rows[0]?.cnt ?? 0)
      if (activeCount >= tenantRow.domain_limit) {
        throw new AppError('precondition_failed', `custom domain quota (${tenantRow.domain_limit}) reached`)
      }

      if (isPrimary) {
        await tx.query(`UPDATE site_domain SET is_primary = false WHERE tenant_id = app_tenant_id() AND site_id = $1::uuid AND is_primary`, [siteId])
      }

      const insertedRes = await tx.query<{ id: string }>(
        `INSERT INTO site_domain (tenant_id, site_id, hostname, is_primary)
         VALUES (app_tenant_id(), $1::uuid, $2, $3::boolean)
         ON CONFLICT (hostname) WHERE status <> 'REMOVED' DO NOTHING
         RETURNING id`,
        [siteId, hostname, isPrimary],
      )
      const insertedId = insertedRes.rows[0]?.id
      if (!insertedId) {
        throw new AppError('conflict', 'hostname is already bound to another site')
      }

      await insertAuditLog(tx, {
        tenantId,
        actor: { type: 'USER', id: userId },
        action: 'domain.bind',
        targetType: 'SITE_DOMAIN',
        targetId: insertedId,
        metadata: {
          siteId,
          hostname,
          isPrimary,
        },
      })

      return {
        created: true,
        domainId: insertedId,
        needsSystemInit: true,
      }
    })
  } catch (err) {
    if (err instanceof AppError) throw err
    const pgCode = (err as { code?: unknown } | null)?.code
    const msg = err instanceof Error ? err.message : ''
    if (pgCode === '42501') {
      if (msg.includes('R-061')) {
        throw new AppError('precondition_failed', 'custom domain quota reached')
      }
      throw new AppError('forbidden', 'custom domain binding is not permitted for current tenant or role')
    }
    if (pgCode === '23505') {
      throw new AppError('conflict', 'hostname is already bound')
    }
    throw err
  }

  if (effectiveSystemDb && bindOutcome.needsSystemInit) {
    await effectiveSystemDb.asSystem({ tenantId, workflowKey: 'site.domain.bind_init', runId: bindOutcome.domainId }, async (tx) => {
      await tx.query(
        `UPDATE site_domain
            SET verification = coalesce(verification, $3::jsonb),
                ssl_status = coalesce(ssl_status, 'PENDING')
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [tenantId, bindOutcome.domainId, toJsonbParam(expectedVerification)],
      )
    })
  }

  const domain = await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, (tx) =>
    readHydratedDomainInTx(tx, bindOutcome.domainId, input.cnameTarget),
  )

  return {
    created: bindOutcome.created,
    domain,
  }
}

export async function listSiteCustomDomainsFromDb(db: Db, input: ListSiteCustomDomainsInput): Promise<ListSiteCustomDomainsResult> {
  const tenantId = assertUuidInput(input.tenantId, 'tenantId')
  const userId = assertUuidInput(input.userId, 'userId')
  const includeRemoved = Boolean(input.includeRemoved)

  return db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(
      `SELECT (app_member_can(app_tenant_id(), 'domain.manage', 'read') OR app_member_can(app_tenant_id(), 'page.edit', 'read')) AS allowed`,
    )
    if (!perm.rows[0]?.allowed) {
      throw new AppError('forbidden', 'insufficient permission to view custom domains')
    }

    const siteRes = await tx.query<{ id: string }>(`SELECT id FROM site WHERE tenant_id = app_tenant_id() ORDER BY created_at ASC, id ASC LIMIT 1`)
    const siteId = siteRes.rows[0]?.id ?? null

    const domainsRes = await tx.query<SqlSiteDomainFullRow>(
      `${SITE_DOMAIN_SELECT_SQL}
       WHERE tenant_id = app_tenant_id()
         AND ($1::boolean OR status <> 'REMOVED')
       ORDER BY is_primary DESC, created_at ASC, id ASC`,
      [includeRemoved],
    )

    const checksRes = await tx.query<SqlDomainCheckRow>(
      `${DOMAIN_CHECK_SELECT_SQL}
       WHERE tenant_id = app_tenant_id()
       ORDER BY checked_at DESC, id DESC
       LIMIT 50`,
    )

    // What members and the system did with a domain, from the workspace's own audit log (row level security applies)
    const eventsRes = await tx.query<{
      id: string
      action: string
      hostname: string
      state: string | null
      metadata: Record<string, unknown>
      created_at: Date | string
    }>(
      `SELECT id::text AS id, action, metadata ->> 'hostname' AS hostname, metadata ->> 'verificationState' AS state, metadata, created_at
         FROM audit_log
        WHERE tenant_id = app_tenant_id() AND target_type = 'SITE_DOMAIN'
          AND action IN ('domain.bind', 'domain.verify', 'domain.verify_requested', 'domain.unbind') AND metadata ->> 'hostname' IS NOT NULL
        ORDER BY created_at DESC, id DESC
        LIMIT 25`,
    )
    const recentEvents = eventsRes.rows.map((row) => ({
      id: row.id,
      action: row.action,
      hostname: row.hostname,
      verificationState: row.state,
      findings: row.action === 'domain.verify_requested' && row.metadata.probeExecuted === true ? row.metadata : null,
      occurredAt: new Date(row.created_at).toISOString(),
    }))

    const recentChecks = checksRes.rows.map(mapDomainCheckRow)
    const checksByDomainId = new Map<string, PersistedDomainCheckRecord[]>()
    for (const check of recentChecks) {
      const bucket = checksByDomainId.get(check.domainId)
      if (bucket) {
        bucket.push(check)
      } else {
        checksByDomainId.set(check.domainId, [check])
      }
    }

    const expiries = await readCertificateExpiriesInTx(tx)
    const platformRes = await tx.query<{ slug: string; live_version: number | null }>(
      `SELECT t.slug,
              COALESCE(
                v.version::int,
                (
                  SELECT v2.version::int
                    FROM site_release r2
                    JOIN site_spec_version v2 ON v2.tenant_id = r2.tenant_id AND v2.id = r2.spec_version_id
                   WHERE r2.tenant_id = t.id
                     AND r2.site_id = $1::uuid
                     AND r2.status = 'LIVE'
                   ORDER BY r2.published_at DESC NULLS LAST, r2.created_at DESC, r2.id DESC
                   LIMIT 1
                )
              ) AS live_version
         FROM tenant t
         LEFT JOIN site s ON s.tenant_id = t.id AND s.id = $1::uuid
         LEFT JOIN site_release r ON r.tenant_id = t.id AND r.id = s.current_release_id AND r.status = 'LIVE'
         LEFT JOIN site_spec_version v ON v.tenant_id = t.id AND v.id = r.spec_version_id
        WHERE t.id = app_tenant_id()`,
      [siteId],
    )
    const platformRow = platformRes.rows[0]

    return {
      siteId,
      platformSite: platformRow
        ? {
            hostname: defaultPlatformSubdomainForTenant(platformRow.slug, tenantId, resolvePlatformRootDomain(input.platformSiteRootDomain)),
            liveVersion: platformRow.live_version,
          }
        : null,
      domains: domainsRes.rows.map((row) => mapSiteDomainRow(row, checksByDomainId, input.cnameTarget, expiries.get(row.id) ?? null)),
      recentChecks,
      recentEvents,
    }
  })
}

/** Writes one observation with the platform role: checks, domain status, edge route and static route file. */
export async function persistSiteDomainDnsObservation(
  systemDb: Db,
  input: {
    readonly tenantId: string
    readonly domainId: string
    readonly hostname: string
    readonly observation: SiteDomainDnsObservation
    readonly actor: { readonly type: 'USER' | 'SYSTEM'; readonly id: string | null }
    readonly staticRootDir: string
    readonly cnameTarget?: string
    readonly now?: () => Date
  },
) {
  const { tenantId, domainId, observation } = input
  const rawStaticRoot = input.staticRootDir
  const nowDate = input.now ? input.now() : new Date()
  const nowIso = nowDate.toISOString()

  const persisted = await systemDb.asSystem({ tenantId, workflowKey: 'site.domain.verify_dns', runId: randomUUID() }, async (tx) => {
    const domRes = await tx.query<SqlSiteDomainFullRow>(`${SITE_DOMAIN_SELECT_SQL} WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`, [
      tenantId,
      domainId,
    ])
    const domRow = domRes.rows[0]
    if (!domRow) {
      throw new AppError('not_found', 'custom domain not found')
    }
    if (domRow.status === 'REMOVED') {
      throw new AppError('conflict', 'cannot verify a removed custom domain')
    }

    const tenantRes = await tx.query<{ trust_level: string; site_status: string }>(
      `SELECT trust_level, site_status FROM tenant WHERE id = $1::uuid FOR UPDATE`,
      [tenantId],
    )
    const tenantRow = tenantRes.rows[0]
    if (!tenantRow) {
      throw new AppError('not_found', 'tenant not found')
    }

    const siteRes = await tx.query<{ id: string; current_release_id: string | null }>(
      `SELECT id, current_release_id FROM site WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
      [tenantId, domRow.site_id],
    )
    const siteRow = siteRes.rows[0]
    if (!siteRow) {
      throw new AppError('not_found', 'site not found')
    }

    const expected = parseStoredVerificationRecords(domRow, input.cnameTarget)
    const checksRecorded: PersistedDomainCheckRecord[] = []

    const appendCheck = async (
      kind: DomainCheckKind,
      result: DomainCheckResult,
      failureReason: SiteDomainFailureReason | null,
      observed: Readonly<Record<string, unknown>>,
    ): Promise<void> => {
      const ins = await tx.query<SqlDomainCheckRow>(
        `INSERT INTO domain_check (tenant_id, domain_id, kind, result, failure_reason, observed, checked_at)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::jsonb, $7::timestamptz)
         RETURNING id, tenant_id, domain_id, kind, result, failure_reason, observed, checked_at`,
        [tenantId, domainId, kind, result, failureReason, toJsonbParam(observed), nowIso],
      )
      if (ins.rows[0]) {
        checksRecorded.push(mapDomainCheckRow(ins.rows[0]))
      }
    }

    let verificationState: 'PENDING_DNS' | 'VERIFYING' | 'ACTIVE' | 'FAILED'
    let staticRouteSynced = false

    if (typeof observation.lookupError === 'string' && observation.lookupError.trim().length > 0) {
      const errMsg = observation.lookupError.trim().slice(0, 300)
      await appendCheck('OWNERSHIP_TXT', 'ERROR', null, {
        expectedName: expected.txtRecordName,
        error: errMsg,
      })
      await appendCheck('CNAME', 'ERROR', null, {
        hostname: domRow.hostname,
        expectedTarget: expected.cnameTarget,
        error: errMsg,
      })
      const nextStatus: SiteDomainStatus = domRow.ownership_verified_at ? 'VERIFYING' : 'PENDING_DNS'
      await tx.query(
        `UPDATE site_domain
            SET verification = coalesce(verification, $3::jsonb),
                status = $4,
                failure_reason = NULL
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [tenantId, domainId, toJsonbParam(expected), nextStatus],
      )
      verificationState = nextStatus
    } else if (observation.safeBrowsingFlagged === true) {
      await appendCheck('SAFE_BROWSING', 'FAIL', 'SAFE_BROWSING_FLAGGED', {
        hostname: domRow.hostname,
        flagged: true,
      })
      await tx.query(
        `UPDATE site_domain
            SET verification = coalesce(verification, $3::jsonb),
                status = 'FAILED',
                failure_reason = 'SAFE_BROWSING_FLAGGED',
                ssl_status = 'FAILED'
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [tenantId, domainId, toJsonbParam(expected)],
      )
      await tx.query(`DELETE FROM edge_route WHERE tenant_id = $1::uuid AND domain_id = $2::uuid`, [tenantId, domainId])
      verificationState = 'FAILED'
    } else {
      const { observedTxt, observedCname } = normalizeDnsRecords(observation)

      const txtMatched = observedTxt.includes(expected.txtRecordValue)
      const cnameMatched = observedCname.includes(expected.cnameTarget)
      const toCheckOutcome = (matched: boolean): DomainCheckResult => {
        if (matched) return 'PASS'
        return 'FAIL'
      }

      await appendCheck('OWNERSHIP_TXT', toCheckOutcome(txtMatched), txtMatched ? null : 'DNS_RECORD_MISMATCH', {
        expectedName: expected.txtRecordName,
        expectedValue: expected.txtRecordValue,
        observedTxt,
        matched: txtMatched,
      })
      await appendCheck('CNAME', toCheckOutcome(cnameMatched), cnameMatched ? null : 'DNS_RECORD_MISMATCH', {
        hostname: domRow.hostname,
        expectedTarget: expected.cnameTarget,
        observedCname,
        matched: cnameMatched,
      })

      if (!txtMatched || !cnameMatched) {
        await tx.query(
          `UPDATE site_domain
              SET verification = coalesce(verification, $3::jsonb),
                  status = 'FAILED',
                  failure_reason = 'DNS_RECORD_MISMATCH',
                  ssl_status = 'PENDING',
                  ownership_verified_at = CASE WHEN $4::boolean THEN coalesce(ownership_verified_at, $5::timestamptz) ELSE ownership_verified_at END
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [tenantId, domainId, toJsonbParam(expected), txtMatched, nowIso],
        )
        await tx.query(`DELETE FROM edge_route WHERE tenant_id = $1::uuid AND domain_id = $2::uuid`, [tenantId, domainId])
        verificationState = 'FAILED'
      } else if (observation.caaRestricted === true) {
        await appendCheck('CERTIFICATE', 'FAIL', 'CAA_RESTRICTED', {
          hostname: domRow.hostname,
          caaRestricted: true,
        })
        await tx.query(
          `UPDATE site_domain
              SET verification = coalesce(verification, $3::jsonb),
                  status = 'FAILED',
                  failure_reason = 'CAA_RESTRICTED',
                  ssl_status = 'FAILED',
                  ownership_verified_at = coalesce(ownership_verified_at, $4::timestamptz)
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [tenantId, domainId, toJsonbParam(expected), nowIso],
        )
        await tx.query(`DELETE FROM edge_route WHERE tenant_id = $1::uuid AND domain_id = $2::uuid`, [tenantId, domainId])
        verificationState = 'FAILED'
      } else if (observation.certificateStatus === 'FAILED') {
        await appendCheck('CERTIFICATE', 'FAIL', 'CERTIFICATE_FAILED', {
          hostname: domRow.hostname,
          certificateStatus: 'FAILED',
        })
        await tx.query(
          `UPDATE site_domain
              SET verification = coalesce(verification, $3::jsonb),
                  status = 'FAILED',
                  failure_reason = 'CERTIFICATE_FAILED',
                  ssl_status = 'FAILED',
                  ownership_verified_at = coalesce(ownership_verified_at, $4::timestamptz)
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [tenantId, domainId, toJsonbParam(expected), nowIso],
        )
        await tx.query(`DELETE FROM edge_route WHERE tenant_id = $1::uuid AND domain_id = $2::uuid`, [tenantId, domainId])
        verificationState = 'FAILED'
      } else if (observation.certificateStatus === 'ISSUING' || observation.certificateStatus === 'UNAVAILABLE') {
        await tx.query(
          `UPDATE site_domain
              SET verification = coalesce(verification, $3::jsonb),
                  status = 'VERIFYING',
                  failure_reason = NULL,
                  ssl_status = $5,
                  ownership_verified_at = coalesce(ownership_verified_at, $4::timestamptz)
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [tenantId, domainId, toJsonbParam(expected), nowIso, observation.certificateStatus === 'ISSUING' ? 'ISSUING' : 'PENDING'],
        )
        verificationState = 'VERIFYING'
      } else {
        await appendCheck('CERTIFICATE', 'PASS', null, {
          hostname: domRow.hostname,
          certificateStatus: 'ACTIVE',
        })
        await tx.query(
          `UPDATE site_domain
              SET verification = coalesce(verification, $3::jsonb),
                  status = 'ACTIVE',
                  failure_reason = NULL,
                  ssl_status = 'ACTIVE',
                  ownership_verified_at = coalesce(ownership_verified_at, $4::timestamptz),
                  activated_at = coalesce(activated_at, $4::timestamptz)
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [tenantId, domainId, toJsonbParam(expected), nowIso],
        )

        let effectiveSiteStatus = tenantRow.site_status
        if (effectiveSiteStatus === 'SUBDOMAIN_ONLY' && (tenantRow.trust_level === 'T1' || tenantRow.trust_level === 'T2')) {
          await tx.query(`UPDATE tenant SET site_status = 'NORMAL' WHERE id = $1::uuid`, [tenantId])
          effectiveSiteStatus = 'NORMAL'
        }

        let liveRelease: { id: string; storage_prefix: string | null } | null = null
        if (siteRow.current_release_id) {
          const relRes = await tx.query<{ id: string; storage_prefix: string | null }>(
            `SELECT id, storage_prefix FROM site_release WHERE tenant_id = $1::uuid AND id = $2::uuid AND status = 'LIVE'`,
            [tenantId, siteRow.current_release_id],
          )
          liveRelease = relRes.rows[0] ?? null
        }

        if (effectiveSiteStatus !== 'SUBDOMAIN_ONLY') {
          await tx.query(
            `INSERT INTO edge_route (hostname, tenant_id, site_id, domain_id, release_id, site_status)
             VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6)
             ON CONFLICT (hostname) DO UPDATE
               SET domain_id = EXCLUDED.domain_id,
                   release_id = EXCLUDED.release_id,
                   site_status = EXCLUDED.site_status,
                   updated_at = now()`,
            [domRow.hostname, tenantId, siteRow.id, domainId, liveRelease?.id ?? null, effectiveSiteStatus],
          )
        }

        if (rawStaticRoot && liveRelease?.storage_prefix) {
          const resolvedRoot = await assertExistingNonSymlinkStaticRoot(rawStaticRoot)
          const parsedPrefix = parseValidatedReleasePrefix(tenantId, liveRelease.storage_prefix)
          const routeFilePath = path.resolve(resolvedRoot, 'routes', `${encodeURIComponent(domRow.hostname)}.json`)
          await writeAtomicStaticRootFile(
            resolvedRoot,
            routeFilePath,
            JSON.stringify({
              hostname: domRow.hostname,
              tenantId,
              releaseId: liveRelease.id,
              storagePrefix: parsedPrefix.normalizedNoSlash,
            }),
          )
          staticRouteSynced = true
        }

        verificationState = 'ACTIVE'
      }
    }

    await insertAuditLog(tx, {
      tenantId,
      actor: input.actor,
      action: 'domain.verify',
      targetType: 'SITE_DOMAIN',
      targetId: domainId,
      metadata: {
        hostname: domRow.hostname,
        verificationState,
        staticRouteSynced,
      },
    })

    return {
      verificationState,
      checksRecorded,
      staticRouteSynced,
    }
  })

  if (persisted.verificationState === 'FAILED' && rawStaticRoot) {
    try {
      const resolvedRoot = await assertExistingNonSymlinkStaticRoot(rawStaticRoot)
      const routeFilePath = path.resolve(resolvedRoot, 'routes', `${encodeURIComponent(input.hostname)}.json`)
      const existingBytes = await readOptionalStaticFileBackup(resolvedRoot, routeFilePath)
      if (existingBytes) {
        const parsed = JSON.parse(existingBytes.toString('utf8')) as { tenantId?: unknown }
        if (parsed.tenantId === tenantId) {
          await unlink(routeFilePath).catch(() => {})
        }
      }
    } catch {
      // 静态根目录未就绪时忽略失败态清理
    }
  }

  return persisted
}

export async function verifySiteCustomDomainDnsInDb(db: Db, input: VerifySiteCustomDomainDnsInput): Promise<VerifySiteCustomDomainDnsResult> {
  const tenantId = assertUuidInput(input.tenantId, 'tenantId')
  const userId = assertUuidInput(input.userId, 'userId')
  const domainId = assertUuidInput(input.domainId, 'domainId')
  const effectiveSystemDb = resolveSystemDb(db, input.systemDb)
  const rawStaticRoot = (input.staticRootDir ?? process.env.STOREFRONT_STATIC_ROOT ?? '').trim()

  const preflight = await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'domain.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) {
      throw new AppError('forbidden', 'insufficient permission to verify custom domains')
    }

    const domRes = await tx.query<SqlSiteDomainFullRow>(`${SITE_DOMAIN_SELECT_SQL} WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE`, [domainId])
    const domRow = domRes.rows[0]
    if (!domRow) {
      throw new AppError('not_found', 'custom domain not found')
    }
    if (domRow.status === 'REMOVED') {
      throw new AppError('conflict', 'cannot verify a removed custom domain')
    }

    return {
      siteId: domRow.site_id,
      hostname: domRow.hostname,
      status: domRow.status,
      expected: parseStoredVerificationRecords(domRow, input.cnameTarget),
    }
  })

  let observation: SiteDomainDnsObservation = { probeAvailable: false }
  if (typeof input.resolver === 'function') {
    observation = await input.resolver({
      tenantId,
      siteId: preflight.siteId,
      domainId,
      hostname: preflight.hostname,
      expected: preflight.expected,
    })
  }

  if (!effectiveSystemDb || !observation.probeAvailable) {
    const dnsFindings = observation.probeAvailable ? summarizeDnsObservation(observation, preflight.expected) : undefined
    // Records that exist but are wrong are a failure worth keeping; no records yet is just waiting
    const failureReason: SiteDomainFailureReason | null =
      !dnsFindings || dnsFindings.lookupFailed
        ? null
        : (dnsFindings.txtFound || dnsFindings.cnameFound) && !(dnsFindings.txtMatched && dnsFindings.cnameMatched)
          ? 'DNS_RECORD_MISMATCH'
          : observation.caaRestricted === true
            ? 'CAA_RESTRICTED'
            : null
    let failureRecorded = false
    await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      if (preflight.status === 'FAILED') {
        await tx.query(`UPDATE site_domain SET status = 'VERIFYING' WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'FAILED'`, [domainId])
      }
      if (failureReason) {
        const res = await tx.query<{ recorded: boolean }>(`SELECT c8_record_domain_failure($1::uuid, $2) AS recorded`, [domainId, failureReason])
        failureRecorded = res.rows[0]?.recorded === true
      }
      await insertAuditLog(tx, {
        tenantId,
        actor: { type: 'USER', id: userId },
        action: 'domain.verify_requested',
        targetType: 'SITE_DOMAIN',
        targetId: domainId,
        metadata: {
          hostname: preflight.hostname,
          probeExecuted: observation.probeAvailable,
          ...dnsFindings,
        },
      })
    })

    const domain = await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, (tx) => readHydratedDomainInTx(tx, domainId, input.cnameTarget))
    return {
      ok: true,
      probeExecuted: observation.probeAvailable,
      verificationState: failureRecorded ? 'FAILED' : observation.probeAvailable ? 'PENDING_DNS' : 'PENDING_PROBE',
      ...(dnsFindings ? { dnsFindings } : {}),
      domain,
      checksRecorded: [],
      staticRouteSynced: false,
    }
  }

  const persisted = await persistSiteDomainDnsObservation(effectiveSystemDb, {
    tenantId,
    domainId,
    hostname: preflight.hostname,
    observation,
    actor: { type: 'USER', id: userId },
    staticRootDir: rawStaticRoot,
    cnameTarget: input.cnameTarget,
    now: input.now,
  })

  const domain = await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, (tx) => readHydratedDomainInTx(tx, domainId, input.cnameTarget))
  return {
    ok: true,
    probeExecuted: true,
    verificationState: persisted.verificationState,
    domain,
    checksRecorded: persisted.checksRecorded,
    staticRouteSynced: persisted.staticRouteSynced,
  }
}

export async function unbindSiteCustomDomainInDb(db: Db, input: UnbindSiteCustomDomainInput): Promise<UnbindSiteCustomDomainResult> {
  const tenantId = assertUuidInput(input.tenantId, 'tenantId')
  const userId = assertUuidInput(input.userId, 'userId')
  const domainId = assertUuidInput(input.domainId, 'domainId')
  const effectiveSystemDb = resolveSystemDb(db, input.systemDb)
  const rawStaticRoot = (input.staticRootDir ?? process.env.STOREFRONT_STATIC_ROOT ?? '').trim()

  const hostname = await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'domain.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) {
      throw new AppError('forbidden', 'insufficient permission to unbind custom domains')
    }

    const domRes = await tx.query<{ id: string; hostname: string; status: SiteDomainStatus }>(
      `SELECT id, hostname, status FROM site_domain WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE`,
      [domainId],
    )
    const domRow = domRes.rows[0]
    if (!domRow) {
      throw new AppError('not_found', 'custom domain not found')
    }

    if (input.confirmHostname !== undefined) {
      const normalizedConfirm = typeof input.confirmHostname === 'string' ? input.confirmHostname.trim().toLowerCase().replace(/\.+$/, '') : ''
      if (normalizedConfirm !== domRow.hostname) {
        throw new AppError('invalid_input', 'confirmHostname does not match target domain hostname')
      }
    }

    if (domRow.status !== 'REMOVED') {
      await tx.query(`UPDATE site_domain SET status = 'REMOVED' WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [domainId])
      await insertAuditLog(tx, {
        tenantId,
        actor: { type: 'USER', id: userId },
        action: 'domain.unbind',
        targetType: 'SITE_DOMAIN',
        targetId: domainId,
        metadata: {
          hostname: domRow.hostname,
        },
      })
    }

    return domRow.hostname
  })

  if (effectiveSystemDb) {
    await effectiveSystemDb.asSystem({ tenantId, workflowKey: 'site.domain.unbind_route', runId: domainId }, async (tx) => {
      await tx.query(`DELETE FROM edge_route WHERE tenant_id = $1::uuid AND domain_id = $2::uuid`, [tenantId, domainId])
    })
  }

  let staticRouteRemoved = false
  if (rawStaticRoot) {
    const resolvedRoot = await assertExistingNonSymlinkStaticRoot(rawStaticRoot)
    const routeFilePath = path.resolve(resolvedRoot, 'routes', `${encodeURIComponent(hostname)}.json`)
    const existingBytes = await readOptionalStaticFileBackup(resolvedRoot, routeFilePath)
    if (existingBytes) {
      const parsed = JSON.parse(existingBytes.toString('utf8')) as { tenantId?: unknown }
      if (parsed.tenantId === tenantId) {
        await unlink(routeFilePath)
        staticRouteRemoved = true
      }
    }
  }

  const domain = await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, (tx) => readHydratedDomainInTx(tx, domainId, input.cnameTarget))
  return {
    ok: true,
    domain,
    staticRouteRemoved,
  }
}

export async function listSiteReleasesForRollbackFromDb(
  db: Db,
  input: { readonly tenantId: string; readonly userId: string },
): Promise<ListSiteReleasesForRollbackResult> {
  const tenantId = assertUuidInput(input.tenantId, 'tenantId')
  const userId = assertUuidInput(input.userId, 'userId')

  return db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(
      `SELECT (app_member_can(app_tenant_id(), 'page.edit', 'read') OR app_member_can(app_tenant_id(), 'site.publish', 'read')) AS allowed`,
    )
    if (!perm.rows[0]?.allowed) {
      throw new AppError('forbidden', 'insufficient permission to view site releases')
    }

    const siteRes = await tx.query<{
      id: string
      default_locale: string
      locales: string[]
      current_release_id: string | null
    }>(
      `SELECT id, default_locale, locales, current_release_id
         FROM site
        WHERE tenant_id = app_tenant_id()
        ORDER BY created_at ASC, id ASC
        LIMIT 1`,
    )
    const siteRow = siteRes.rows[0]
    if (!siteRow) {
      return { site: null, releases: [] }
    }

    const relRes = await tx.query<SqlReleaseHistoryRow>(
      `SELECT r.id,
              coalesce(v.version, 1)::int AS version,
              r.status,
              r.storage_prefix,
              r.qa_report_id,
              q.status AS qa_status,
              q.blocking_count,
              q.warning_count,
              r.rollback_of_id,
              rv.version::int AS rollback_of_version,
              r.published_at,
              r.created_at
         FROM site_release r
         LEFT JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
         LEFT JOIN qa_report q ON q.tenant_id = r.tenant_id AND q.id = r.qa_report_id
         LEFT JOIN site_release rb ON rb.tenant_id = r.tenant_id AND rb.id = r.rollback_of_id
         LEFT JOIN site_spec_version rv ON rv.tenant_id = rb.tenant_id AND rv.id = rb.spec_version_id
        WHERE r.tenant_id = app_tenant_id() AND r.site_id = $1::uuid
        ORDER BY r.created_at DESC, v.version DESC NULLS LAST, r.id DESC
        LIMIT 50`,
      [siteRow.id],
    )

    return {
      site: {
        id: siteRow.id,
        defaultLocale: siteRow.default_locale,
        locales: siteRow.locales,
        currentReleaseId: siteRow.current_release_id,
      },
      releases: relRes.rows.map((row) => ({
        id: row.id,
        version: Number(row.version ?? 1),
        status: row.status,
        storagePrefix: row.storage_prefix,
        qaReportId: row.qa_report_id,
        qaStatus: row.qa_status,
        blockingCount: Number(row.blocking_count ?? 0),
        warningCount: Number(row.warning_count ?? 0),
        rollbackOfId: row.rollback_of_id,
        rollbackOfVersion: row.rollback_of_version === null ? null : Number(row.rollback_of_version),
        publishedAt: toIsoTimestamp(row.published_at),
        createdAt: toIsoTimestamp(row.created_at) ?? new Date(0).toISOString(),
      })),
    }
  })
}

const ROLLBACK_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ROLLBACK_HEX6_RE = /^#[0-9a-fA-F]{6}$/
const BUILTIN_THEME_IDS = new Set([
  'lighting-studio',
  'lighting-architectural',
  'lighting-industrial',
  'appliance-minimal',
  'appliance-warmhome',
  'appliance-precision',
  'machinery-midnight',
  'furniture-warm',
  'textiles-ruby',
  'auto-parts-studio',
  'packaging-forest',
  'electronics-midnight',
  'building-warm',
  'beauty-ruby',
])
const ALLOWED_THEME_COLOR_KEYS = new Set(['primary', 'onPrimary', 'accent', 'onAccent', 'background', 'surface', 'text', 'textMuted', 'border'])
const ALLOWED_THEME_FONT_KEYS = new Set(['heading', 'body'])
const ALLOWED_THEME_FONTS = new Set(['system', 'inter', 'noto-sans', 'noto-serif', 'source-sans', 'ibm-plex-sans', 'manrope'])
const VALID_BRAND_TONES = new Set(['INDUSTRIAL', 'PREMIUM', 'FRIENDLY', 'TECHNICAL'])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseRollbackThemeOverrides(raw: unknown): Record<string, Record<string, string>> | undefined {
  if (!isPlainRecord(raw)) return undefined
  for (const key of Object.keys(raw)) {
    if (key !== 'color' && key !== 'font') return undefined
  }
  const out: Record<string, Record<string, string>> = {}
  if (raw.color !== undefined) {
    if (!isPlainRecord(raw.color)) return undefined
    const colors: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw.color)) {
      if (!ALLOWED_THEME_COLOR_KEYS.has(k)) return undefined
      if (v === undefined) continue
      if (typeof v !== 'string' || !ROLLBACK_HEX6_RE.test(v)) return undefined
      colors[k] = v
    }
    if (Object.keys(colors).length > 0) out.color = colors
  }
  if (raw.font !== undefined) {
    if (!isPlainRecord(raw.font)) return undefined
    const fonts: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw.font)) {
      if (!ALLOWED_THEME_FONT_KEYS.has(k)) return undefined
      if (v === undefined) continue
      if (typeof v !== 'string' || !ALLOWED_THEME_FONTS.has(v)) return undefined
      fonts[k] = v
    }
    if (Object.keys(fonts).length > 0) out.font = fonts
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function cleanFactKeys(raw: unknown): Record<string, unknown> {
  if (!isPlainRecord(raw)) return {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (k === '$fact' || k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    out[k] = isPlainRecord(v) ? cleanFactKeys(v) : v
  }
  return out
}

function parseRollbackVisualSnapshot(specJson: unknown, settingsSnapshot: unknown) {
  const specObj = isPlainRecord(specJson) ? specJson : null
  const settingsObj = isPlainRecord(settingsSnapshot) ? settingsSnapshot : null

  const candidateTheme = (isPlainRecord(specObj?.theme) ? specObj.theme : null) ?? (isPlainRecord(settingsObj?.theme) ? settingsObj.theme : null)

  let theme: { readonly id: string; readonly overrides?: Record<string, Record<string, string>> } | null = null
  if (candidateTheme && typeof candidateTheme.id === 'string' && BUILTIN_THEME_IDS.has(candidateTheme.id)) {
    const overrides = candidateTheme.overrides !== undefined ? parseRollbackThemeOverrides(candidateTheme.overrides) : undefined
    theme = {
      id: candidateTheme.id,
      ...(overrides ? { overrides } : {}),
    }
  }

  let brand: {
    readonly hadRow: boolean
    readonly logoAssetId: string | null
    readonly designTokens: Record<string, unknown>
    readonly tone: string | null
  } | null = null
  if (isPlainRecord(specObj?.brand)) {
    const rawBrand = specObj.brand
    const logoAssetId = typeof rawBrand.logoAssetId === 'string' && ROLLBACK_UUID_RE.test(rawBrand.logoAssetId) ? rawBrand.logoAssetId : null
    const tone = typeof rawBrand.tone === 'string' && VALID_BRAND_TONES.has(rawBrand.tone) ? rawBrand.tone : null
    const hadRow = typeof rawBrand.hadRow === 'boolean' ? rawBrand.hadRow : true
    const cleanMap = cleanFactKeys(rawBrand.designTokens)
    brand = {
      hadRow,
      logoAssetId,
      designTokens: cleanMap,
      tone,
    }
  }

  return { theme, brand }
}

async function restoreRolledBackSiteVisualStateInTx(tx: Tx, siteId: string, specJson: unknown, settingsSnapshot: unknown): Promise<void> {
  const restoredVisual = parseRollbackVisualSnapshot(specJson, settingsSnapshot)
  if (restoredVisual.theme) {
    const themePayload = JSON.stringify({
      id: restoredVisual.theme.id,
      ...(restoredVisual.theme.overrides && Object.keys(restoredVisual.theme.overrides).length > 0 ? { overrides: restoredVisual.theme.overrides } : {}),
    })
    await tx.query(
      `UPDATE site
          SET settings = coalesce(
                settings,
                jsonb_build_object('schemaVersion', 1, 'defaultLocale', default_locale, 'locales', to_jsonb(locales))
              )
              || jsonb_build_object(
                   'schemaVersion', 1,
                   'defaultLocale', default_locale,
                   'locales', to_jsonb(locales),
                   'theme', $2::jsonb
                 )
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [siteId, themePayload],
    )
  } else {
    await tx.query(
      `UPDATE site
          SET settings = CASE
                WHEN jsonb_typeof(settings -> 'theme') = 'object'
                     AND (settings -> 'theme' ->> 'id') ~ '^[a-z][a-z0-9-]{2,39}$'
                  THEN jsonb_set(settings, '{theme}', jsonb_build_object('id', settings -> 'theme' ->> 'id'))
                ELSE NULL
              END
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND settings IS NOT NULL`,
      [siteId],
    )
  }

  if (restoredVisual.brand) {
    let validLogoAssetId: string | null = null
    if (restoredVisual.brand.logoAssetId) {
      const assetCheck = await tx.query<{ id: string }>(`SELECT id FROM asset WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND kind = 'IMAGE'`, [
        restoredVisual.brand.logoAssetId,
      ])
      validLogoAssetId = assetCheck.rows[0]?.id ?? null
    }
    if (
      restoredVisual.brand.hadRow ||
      validLogoAssetId !== null ||
      Object.keys(restoredVisual.brand.designTokens).length > 0 ||
      restoredVisual.brand.tone !== null
    ) {
      await tx.query(
        `INSERT INTO brand (tenant_id, logo_asset_id, design_tokens, tone)
         VALUES (app_tenant_id(), $1::uuid, $2::jsonb, $3)
         ON CONFLICT (tenant_id) DO UPDATE
            SET logo_asset_id = EXCLUDED.logo_asset_id,
                design_tokens = EXCLUDED.design_tokens,
                tone = EXCLUDED.tone`,
        [validLogoAssetId, JSON.stringify(restoredVisual.brand.designTokens), restoredVisual.brand.tone],
      )
    } else {
      await tx.query(`UPDATE brand SET logo_asset_id = NULL, design_tokens = '{}'::jsonb, tone = NULL WHERE tenant_id = app_tenant_id()`)
    }
  }
}

export async function rollbackSiteReleaseAtomicInDb(db: Db, input: AtomicSiteRollbackInput): Promise<AtomicSiteRollbackResult> {
  const tenantId = assertUuidInput(input.tenantId, 'tenantId')
  const userId = assertUuidInput(input.userId, 'userId')
  const targetReleaseId = assertUuidInput(input.targetReleaseId, 'targetReleaseId')
  const rawStaticRoot = (input.staticRootDir ?? process.env.STOREFRONT_STATIC_ROOT ?? '').trim()

  let resolvedRootForCommitCleanup: string | null = null
  const committedDiskBackups: DiskBackupEntry[] = []

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx): Promise<AtomicSiteRollbackResult> => {
      const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'site.publish', 'write') AS allowed`)
      if (!perm.rows[0]?.allowed) {
        throw new AppError('forbidden', 'insufficient permission to roll back site release')
      }

      const targetRes = await tx.query<{
        id: string
        site_id: string
        status: string
        spec_version_id: string | null
        storage_prefix: string | null
        settings_snapshot: unknown
        current_release_id: string | null
        tenant_slug: string
      }>(
        `SELECT r.id,
                r.site_id,
                r.status,
                r.spec_version_id,
                r.storage_prefix,
                r.settings_snapshot,
                s.current_release_id,
                t.slug AS tenant_slug
           FROM site_release r
           JOIN site s ON s.tenant_id = r.tenant_id AND s.id = r.site_id
           JOIN tenant t ON t.id = r.tenant_id
          WHERE r.tenant_id = app_tenant_id() AND r.id = $1::uuid`,
        [targetReleaseId],
      )
      const target = targetRes.rows[0]
      if (!target) {
        throw new AppError('not_found', 'target release not found')
      }
      if (!target.spec_version_id || (target.status !== 'LIVE' && target.status !== 'SUPERSEDED')) {
        throw new AppError('conflict', 'only previously published releases can be rolled back')
      }
      if (target.current_release_id === target.id || target.status === 'LIVE') {
        throw new AppError('conflict', 'target release is already live')
      }

      const resolvedRoot = await assertExistingNonSymlinkStaticRoot(rawStaticRoot)
      resolvedRootForCommitCleanup = resolvedRoot

      const parsedPrefix = parseValidatedReleasePrefix(tenantId, target.storage_prefix)
      const targetManifest = await verifyTargetReleaseStaticArtifacts(resolvedRoot, tenantId, parsedPrefix.normalizedNoSlash, parsedPrefix.segment)

      const activeDomainsRes = await tx.query<{ hostname: string }>(
        `SELECT hostname
           FROM site_domain
          WHERE tenant_id = app_tenant_id()
            AND site_id = $1::uuid
            AND status = 'ACTIVE'
          ORDER BY hostname ASC`,
        [target.site_id],
      )
      const activeCustomDomains = activeDomainsRes.rows.map((r) => r.hostname)
      const manifestHostname = typeof targetManifest?.hostname === 'string' ? targetManifest.hostname : null

      const hostnames = await collectTenantStaticRouteHostnames({
        resolvedRoot,
        tenantId,
        tenantSlug: target.tenant_slug,
        activeCustomDomains,
        manifestHostname,
        platformSiteRootDomain: input.platformSiteRootDomain,
      })

      const priorRouteSnapshots = new Map<string, { readonly routeFilePath: string; readonly previousBytes: Buffer | null }>()
      for (const hostname of hostnames) {
        const routeFilePath = path.resolve(resolvedRoot, 'routes', `${encodeURIComponent(hostname)}.json`)
        const previousBytes = await readOptionalStaticFileBackup(resolvedRoot, routeFilePath)
        if (previousBytes) {
          let existingPointer: { tenantId?: unknown }
          try {
            existingPointer = JSON.parse(previousBytes.toString('utf8')) as { tenantId?: unknown }
          } catch {
            throw new AppError('precondition_failed', `Corrupted existing route pointer for ${hostname}`)
          }
          if (existingPointer.tenantId !== tenantId) {
            throw new AppError('conflict', `Route file for ${hostname} belongs to another tenant`)
          }
        }
        priorRouteSnapshots.set(hostname, { routeFilePath, previousBytes })
      }

      const specRes = await tx.query<{ schema_version: string; spec: Record<string, unknown>; version: number }>(
        `SELECT schema_version, spec, version
           FROM site_spec_version
          WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND site_id = $2::uuid`,
        [target.spec_version_id, target.site_id],
      )
      const targetSpec = specRes.rows[0]
      if (!targetSpec) {
        throw new AppError('not_found', 'target release specification not found')
      }

      const nextVerRes = await tx.query<{ next_version: number }>(
        `SELECT (coalesce(max(version), 0) + 1)::int AS next_version
           FROM site_spec_version
          WHERE tenant_id = app_tenant_id() AND site_id = $1::uuid`,
        [target.site_id],
      )
      const nextVersion = Number(nextVerRes.rows[0]?.next_version ?? 1)

      const newSpecRes = await tx.query<{ id: string }>(
        `INSERT INTO site_spec_version (tenant_id, site_id, version, schema_version, spec, author_type, author_id, status)
         VALUES (app_tenant_id(), $1::uuid, $2::int, $3, $4::jsonb, 'OWNER', app_user_id(), 'APPROVED')
         RETURNING id`,
        [target.site_id, nextVersion, targetSpec.schema_version, toJsonbParam(targetSpec.spec)],
      )
      const newSpecVersionId = newSpecRes.rows[0]?.id
      if (!newSpecVersionId) {
        throw new AppError('internal', 'failed to create rollback site_spec_version')
      }

      const newReleaseId = randomUUID()
      const isReleaseIdKeyedPrefix = parsedPrefix.segment.toLowerCase() === target.id.toLowerCase()
      const effectivePrefixNoSlash = isReleaseIdKeyedPrefix ? `releases/${tenantId}/${newReleaseId}` : parsedPrefix.normalizedNoSlash
      const effectivePrefixWithSlash = `${effectivePrefixNoSlash}/`

      const newRelRes = await tx.query<{ id: string }>(
        `INSERT INTO site_release (id, tenant_id, site_id, spec_version_id, status, storage_prefix, rollback_of_id, published_by)
         VALUES ($1::uuid, app_tenant_id(), $2::uuid, $3::uuid, 'BUILDING', $4, $5::uuid, app_user_id())
         RETURNING id`,
        [newReleaseId, target.site_id, newSpecVersionId, effectivePrefixWithSlash, target.id],
      )
      if (!newRelRes.rows[0]?.id) {
        throw new AppError('internal', 'failed to create rollback site_release candidate')
      }

      const promoteRes = await tx.query<{
        release_status: string
        qa_report_id: string
        qa_status: string
        blocking_count: number
      }>(
        `SELECT release_status, qa_report_id, qa_status, blocking_count
           FROM public.c6_member_publish_release($1::uuid, $2)`,
        [newReleaseId, C6_CHECKER_VERSION],
      )
      const promoted = promoteRes.rows[0]
      if (!promoted) {
        throw new AppError('internal', 'c6_member_publish_release returned no rows')
      }

      if (promoted.release_status === 'FAILED' || promoted.qa_status !== 'PASSED') {
        const findingsRes = await tx.query<{
          id: string
          severity: 'BLOCKER' | 'WARNING'
          code: string
          message: string
          fix_url: string | null
        }>(
          `SELECT id, severity, code, message, fix_url
             FROM qa_finding
            WHERE tenant_id = app_tenant_id() AND report_id = $1::uuid
            ORDER BY severity ASC, created_at ASC, id ASC`,
          [promoted.qa_report_id],
        )
        return {
          ok: false,
          code: 'validation_failed',
          releaseId: newReleaseId,
          qaReportId: promoted.qa_report_id,
          blockingCount: Number(promoted.blocking_count ?? findingsRes.rows.length),
          findings: findingsRes.rows.map((f) => ({
            id: f.id,
            severity: f.severity,
            code: f.code,
            message: f.message,
            fixUrl: f.fix_url,
          })),
        }
      }

      // D-22: Atomically restore rolled-back release's merchant theme overrides (site.settings) and brand logo/tokens
      await restoreRolledBackSiteVisualStateInTx(tx, target.site_id, targetSpec.spec, target.settings_snapshot)

      await insertAuditLog(tx, {
        tenantId,
        actor: { type: 'USER', id: userId },
        action: 'release.rollback',
        targetType: 'SITE_RELEASE',
        targetId: newReleaseId,
        metadata: {
          rollbackOfId: target.id,
          rollbackOfVersion: Number(targetSpec.version),
          version: nextVersion,
          storagePrefix: effectivePrefixWithSlash,
          switchedHostnames: hostnames,
          ...(input.reason ? { reason: input.reason } : {}),
        },
      })

      const localBackups: DiskBackupEntry[] = []
      const routeFilePaths: string[] = []
      try {
        if (isReleaseIdKeyedPrefix) {
          const relFiles = await collectAllRelObjectFilesUnderPrefix(resolvedRoot, parsedPrefix.normalizedNoSlash)
          for (const relFile of relFiles) {
            const srcKey = `${parsedPrefix.normalizedNoSlash}/${relFile}`
            const dstKey = `${effectivePrefixNoSlash}/${relFile}`
            const srcObjFile = path.resolve(resolvedRoot, 'objects', ...srcKey.split('/'))
            const srcMetaFile = `${srcObjFile}.__meta__.json`
            const dstObjFile = path.resolve(resolvedRoot, 'objects', ...dstKey.split('/'))
            const dstMetaFile = `${dstObjFile}.__meta__.json`

            const [srcBytes, srcMetaRaw] = await Promise.all([readFile(srcObjFile), readFile(srcMetaFile, 'utf8')])
            const srcMeta = JSON.parse(srcMetaRaw) as Record<string, unknown>
            const dstMeta = { ...srcMeta, path: dstKey, tenantId }

            const prevDstObj = await readOptionalStaticFileBackup(resolvedRoot, dstObjFile)
            await writeAtomicStaticRootFile(resolvedRoot, dstObjFile, srcBytes)
            localBackups.push({ filePath: dstObjFile, previousBytes: prevDstObj })

            const prevDstMeta = await readOptionalStaticFileBackup(resolvedRoot, dstMetaFile)
            await writeAtomicStaticRootFile(resolvedRoot, dstMetaFile, JSON.stringify(dstMeta))
            localBackups.push({ filePath: dstMetaFile, previousBytes: prevDstMeta })
          }
        }

        if (targetManifest) {
          const mirrorManifestPath = path.resolve(resolvedRoot, 'releases', tenantId, `${newReleaseId}.manifest.json`)
          const prevManifestBytes = await readOptionalStaticFileBackup(resolvedRoot, mirrorManifestPath)
          const mirroredManifest = {
            ...targetManifest,
            tenantId,
            releaseId: newReleaseId,
            storagePrefix: effectivePrefixNoSlash,
            writtenAtIso: new Date().toISOString(),
          }
          await writeAtomicStaticRootFile(resolvedRoot, mirrorManifestPath, JSON.stringify(mirroredManifest))
          localBackups.push({ filePath: mirrorManifestPath, previousBytes: prevManifestBytes })
        }

        for (const [index, hostname] of hostnames.entries()) {
          if (input.onBeforeRouteSwitch) {
            await input.onBeforeRouteSwitch({ hostname, index, total: hostnames.length })
          }
          const snap = priorRouteSnapshots.get(hostname)
          if (!snap) {
            throw new AppError('internal', `Missing route snapshot for ${hostname}`)
          }
          const nextPointer = {
            hostname,
            tenantId,
            releaseId: newReleaseId,
            storagePrefix: effectivePrefixNoSlash,
          }
          await writeAtomicStaticRootFile(resolvedRoot, snap.routeFilePath, JSON.stringify(nextPointer))
          localBackups.push({ filePath: snap.routeFilePath, previousBytes: snap.previousBytes })
          routeFilePaths.push(snap.routeFilePath)
        }
      } catch (diskErr) {
        await restoreDiskBackups(resolvedRoot, localBackups)
        throw diskErr
      }

      committedDiskBackups.push(...localBackups)

      return {
        ok: true,
        siteId: target.site_id,
        previousReleaseId: target.current_release_id,
        rolledBackToReleaseId: target.id,
        newReleaseId,
        newSpecVersionId,
        version: nextVersion,
        rollbackOfVersion: Number(targetSpec.version),
        qaReportId: promoted.qa_report_id,
        storagePrefix: effectivePrefixWithSlash,
        switchedHostnames: hostnames,
        routeFilePaths,
      }
    })
  } catch (err) {
    if (resolvedRootForCommitCleanup && committedDiskBackups.length > 0) {
      await restoreDiskBackups(resolvedRootForCommitCleanup, committedDiskBackups)
    }
    throw err
  }
}

export function createNodeDnsSiteDomainResolver(): SiteDomainDnsResolver {
  return async ({ hostname, expected }) => {
    const readRecords = async <T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; code: string; message: string }> => {
      try {
        return { ok: true, value: await fn() }
      } catch (err) {
        const code = typeof (err as NodeJS.ErrnoException)?.code === 'string' ? ((err as NodeJS.ErrnoException).code ?? '') : ''
        if (code === 'ENODATA' || code === 'ENOTFOUND') {
          return { ok: true, value: [] as unknown as T }
        }
        return { ok: false, code, message: err instanceof Error ? err.message : 'DNS lookup error' }
      }
    }

    const [txtRes, cnameRes] = await Promise.all([readRecords(() => resolveTxt(expected.txtRecordName)), readRecords(() => resolveCname(hostname))])

    if (!txtRes.ok) {
      return { probeAvailable: true, lookupError: txtRes.message }
    }
    if (!cnameRes.ok) {
      return { probeAvailable: true, lookupError: cnameRes.message }
    }

    return {
      probeAvailable: true,
      txtRecords: txtRes.value.map((chunks) => chunks.join('')),
      cnameRecords: cnameRes.value,
      // No certificate provider is connected: the records can be confirmed, but nothing is issued
      certificateStatus: 'UNAVAILABLE',
    }
  }
}
