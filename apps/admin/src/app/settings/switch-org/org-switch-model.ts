// 工作区切换与账号菜单纯同构领域模型（RSC-safe，零硬编码色值，全量 36 位 UUID 脱敏）。
import type zhMessages from './messages.zh-CN.json'

export type OrgSwitchMessages = typeof zhMessages

export type OrgRole = 'owner' | 'admin' | 'member' | 'sales' | 'finance' | 'viewer'
export type OrgSiteStatus = 'live' | 'draft' | 'frozen'
export type SwitchOrgFailureReason = 'member_removed_403' | 'tenant_frozen_423' | 'unconnected_501' | 'network_or_server_500'

export interface RoleCapabilities {
  readonly canManageMembers: boolean
  readonly canManageWorkspaceSettings: boolean
  readonly canEditSiteAndCatalog: boolean
  readonly isReadOnlyViewer: boolean
}

export interface WorkspaceOrgRecord {
  readonly orgCode: string
  readonly name: string
  readonly slug: string
  readonly role: OrgRole
  readonly siteStatus: OrgSiteStatus
  readonly isCurrent: boolean
}

export interface TenantResidualState {
  readonly unreadNotificationsCount: number | null
  readonly selectedSiteAvatar: string | null
  readonly hasUnsavedDraft: boolean
  readonly unsavedDraftLabel: string | null
  readonly activeTempFilter: string | null
  readonly cachedInquiryCodes: readonly string[]
}

export interface CrossTenantPurgeResult {
  readonly removedLocalStorageKeys: readonly string[]
  readonly removedSessionStorageKeys: readonly string[]
  readonly nextResidualState: TenantResidualState
  readonly purgedAtIso: string
}

export interface OrgSwitchSnapshot {
  readonly accountRef: string
  readonly accountName: string
  readonly accountEmail: string
  readonly backendConnected: boolean
  readonly activeOrgCode: string
  readonly organizations: readonly WorkspaceOrgRecord[]
}

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SHORT_ORG_CODE_RE = /^ORG-[A-Z0-9]{6}$/i

const PRESERVED_GLOBAL_STORAGE_KEYS = new Set(['admin_locale', 'next_locale', 'theme'])
const CROSS_TENANT_KEY_PREFIX_RE =
  /^(?:adm|admin|tenant|workspace|org|merchant|kyb|inquiry|inquiries|quote|quotes|site|editor|notify|notification|unread|avatar|filter|draft)[:._-]/i
const DRAFT_KEY_TOKEN_RE = /(?:^|[:._-])draft(?:[:._-]|$)/i

function shortDeterministicHash(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash.toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

function makeShortCode(seed: string, prefix: string): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  return `${safePrefix}-${shortDeterministicHash(seed || safePrefix)}`
}

export function containsRawUuid(value: string): boolean {
  if (typeof value !== 'string') return false
  return UUID_SINGLE_RE.test(value)
}

export function redactRawUuid(value: string, fallbackPrefix = 'REF'): string {
  const safePrefix = fallbackPrefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  if (typeof value !== 'string' || value.trim().length === 0) {
    return `${safePrefix}-000000`
  }
  return value.replace(UUID_GLOBAL_RE, (matched) => makeShortCode(matched.toLowerCase(), safePrefix))
}

export function toOrgShortCode(rawIdOrCode: string): string {
  const trimmed = typeof rawIdOrCode === 'string' ? rawIdOrCode.trim() : ''
  if (!trimmed) return 'ORG-000000'
  if (SHORT_ORG_CODE_RE.test(trimmed) && !containsRawUuid(trimmed)) {
    return trimmed.toUpperCase()
  }
  return makeShortCode(trimmed.toLowerCase(), 'ORG')
}

export function normalizeOrgRole(raw: unknown, fallback: OrgRole = 'viewer'): OrgRole {
  if (typeof raw !== 'string') return fallback
  const lower = raw.trim().toLowerCase()
  if (lower === 'owner') return 'owner'
  if (lower === 'admin') return 'admin'
  if (lower === 'member' || lower === 'editor' || lower === 'operator') return 'member'
  if (lower === 'sales' || lower === 'finance') return lower
  if (lower === 'viewer' || lower === 'readonly' || lower === 'read_only') return 'viewer'
  return fallback
}

export function normalizeOrgSiteStatus(raw: unknown, fallback: OrgSiteStatus = 'live'): OrgSiteStatus {
  if (typeof raw !== 'string') return fallback
  const lower = raw.trim().toLowerCase()
  if (lower === 'live' || lower === 'active' || lower === 'published') return 'live'
  if (lower === 'draft' || lower === 'setup' || lower === 'building') return 'draft'
  if (lower === 'frozen' || lower === 'suspended' || lower === 'locked') return 'frozen'
  return fallback
}

export function deriveRoleCapabilities(role: OrgRole): RoleCapabilities {
  if (role === 'owner' || role === 'admin') {
    return {
      canManageMembers: true,
      canManageWorkspaceSettings: true,
      canEditSiteAndCatalog: true,
      isReadOnlyViewer: false,
    }
  }
  if (role === 'member') {
    return {
      canManageMembers: false,
      canManageWorkspaceSettings: false,
      canEditSiteAndCatalog: true,
      isReadOnlyViewer: false,
    }
  }
  return {
    canManageMembers: false,
    canManageWorkspaceSettings: false,
    canEditSiteAndCatalog: false,
    isReadOnlyViewer: role === 'viewer',
  }
}

export function shouldRenderOrgSwitchList(organizations: readonly WorkspaceOrgRecord[]): boolean {
  return Array.isArray(organizations) && organizations.length >= 2
}

export function classifySwitchOrgError(status: number): SwitchOrgFailureReason {
  if (status === 403) return 'member_removed_403'
  if (status === 423) return 'tenant_frozen_423'
  if (status === 404 || status === 501) return 'unconnected_501'
  return 'network_or_server_500'
}

export function isCrossTenantResidualKey(storageKey: string): boolean {
  if (typeof storageKey !== 'string') return false
  const trimmed = storageKey.trim()
  if (!trimmed) return false
  if (PRESERVED_GLOBAL_STORAGE_KEYS.has(trimmed.toLowerCase())) return false
  return CROSS_TENANT_KEY_PREFIX_RE.test(trimmed)
}

function collectStorageKeys(storage: Storage | null | undefined, predicate: (key: string) => boolean): string[] {
  if (!storage) return []
  const matched: string[] = []
  try {
    const count = storage.length
    for (let i = 0; i < count; i++) {
      const key = storage.key(i)
      if (typeof key === 'string' && predicate(key)) {
        matched.push(key)
      }
    }
  } catch {
    return []
  }
  return matched
}

export function detectStoredUnsavedDrafts(options?: { readonly localStorage?: Storage | null; readonly sessionStorage?: Storage | null }): readonly string[] {
  const isDraftKey = (key: string) => isCrossTenantResidualKey(key) && DRAFT_KEY_TOKEN_RE.test(key)
  const localDrafts = collectStorageKeys(options?.localStorage, isDraftKey)
  const sessionDrafts = collectStorageKeys(options?.sessionStorage, isDraftKey)
  return [...new Set([...localDrafts, ...sessionDrafts])].map((k) => redactRawUuid(k, 'DRF'))
}

export function createCleanTenantResidualState(overrides?: Partial<TenantResidualState>): TenantResidualState {
  const rawAvatar = overrides?.selectedSiteAvatar
  const rawDraftLabel = overrides?.unsavedDraftLabel
  const rawFilter = overrides?.activeTempFilter
  const rawInquiries = overrides?.cachedInquiryCodes

  return {
    unreadNotificationsCount:
      typeof overrides?.unreadNotificationsCount === 'number' && Number.isFinite(overrides.unreadNotificationsCount)
        ? Math.max(0, Math.floor(overrides.unreadNotificationsCount))
        : overrides?.unreadNotificationsCount === null
          ? null
          : 0,
    selectedSiteAvatar: typeof rawAvatar === 'string' && rawAvatar.trim() ? redactRawUuid(rawAvatar.trim(), 'SIT') : null,
    hasUnsavedDraft: Boolean(overrides?.hasUnsavedDraft),
    unsavedDraftLabel: typeof rawDraftLabel === 'string' && rawDraftLabel.trim() ? redactRawUuid(rawDraftLabel.trim(), 'DRF') : null,
    activeTempFilter: typeof rawFilter === 'string' && rawFilter.trim() ? redactRawUuid(rawFilter.trim(), 'FLT') : null,
    cachedInquiryCodes: Array.isArray(rawInquiries)
      ? rawInquiries.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => redactRawUuid(item.trim(), 'INQ'))
      : [],
  }
}

export function executeCrossTenantResidualPurge(options?: {
  readonly localStorage?: Storage | null
  readonly sessionStorage?: Storage | null
  readonly nextUnreadCount?: number | null
  readonly nextSiteAvatar?: string | null
  readonly nextInquiryCodes?: readonly string[]
  readonly nowIso?: string
}): CrossTenantPurgeResult {
  const purgedAtIso = typeof options?.nowIso === 'string' && options.nowIso.trim() ? options.nowIso : new Date().toISOString()
  const removedLocal = collectStorageKeys(options?.localStorage, isCrossTenantResidualKey)
  const removedSession = collectStorageKeys(options?.sessionStorage, isCrossTenantResidualKey)

  for (const key of removedLocal) {
    try {
      options?.localStorage?.removeItem(key)
    } catch {
      // 忽略受限存储写异常
    }
  }
  for (const key of removedSession) {
    try {
      options?.sessionStorage?.removeItem(key)
    } catch {
      // 忽略受限存储写异常
    }
  }

  const nextResidualState = createCleanTenantResidualState({
    unreadNotificationsCount: options?.nextUnreadCount ?? 0,
    selectedSiteAvatar: options?.nextSiteAvatar ?? null,
    hasUnsavedDraft: false,
    unsavedDraftLabel: null,
    activeTempFilter: null,
    cachedInquiryCodes: options?.nextInquiryCodes ?? [],
  })

  return {
    removedLocalStorageKeys: removedLocal,
    removedSessionStorageKeys: removedSession,
    nextResidualState,
    purgedAtIso,
  }
}

export function buildDefaultOrgSwitchSnapshot(input?: {
  readonly rawTenantId?: string
  readonly rawUserId?: string
  readonly accountName?: string
  readonly accountEmail?: string
  readonly currentWorkspaceName?: string
  readonly currentRole?: OrgRole
}): OrgSwitchSnapshot {
  const accountRef = makeShortCode(input?.rawUserId ?? 'current-account', 'ACT')
  const activeOrgCode = toOrgShortCode(input?.rawTenantId ?? 'current-workspace')
  const safeAccountName = input?.accountName?.trim() ? redactRawUuid(input.accountName.trim(), 'ACT') : ''
  const safeAccountEmail = input?.accountEmail?.trim() ? redactRawUuid(input.accountEmail.trim(), 'EML') : ''
  const safeWorkspaceName = input?.currentWorkspaceName?.trim() ? redactRawUuid(input.currentWorkspaceName.trim(), 'ORG') : ''

  const currentOrg: WorkspaceOrgRecord = {
    orgCode: activeOrgCode,
    name: safeWorkspaceName,
    slug: activeOrgCode.toLowerCase(),
    role: input?.currentRole ?? 'owner',
    siteStatus: 'live',
    isCurrent: true,
  }

  return {
    accountRef,
    accountName: safeAccountName,
    accountEmail: safeAccountEmail,
    backendConnected: false,
    activeOrgCode,
    organizations: [currentOrg],
  }
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

export function normalizeOrgsListPayload(
  raw: unknown,
  fallback?: OrgSwitchSnapshot,
): { ok: true; snapshot: OrgSwitchSnapshot; residualPatch?: Partial<TenantResidualState> } | { ok: false } {
  if (!isPlainObject(raw)) return { ok: false }
  const listCandidate = Array.isArray(raw.organizations)
    ? raw.organizations
    : Array.isArray(raw.workspaces)
      ? raw.workspaces
      : Array.isArray(raw.tenants)
        ? raw.tenants
        : null
  if (!listCandidate || listCandidate.length === 0) return { ok: false }

  const baseSnap = fallback ?? buildDefaultOrgSwitchSnapshot()
  const rawRequestedActive =
    typeof raw.activeOrgCode === 'string' && raw.activeOrgCode.trim()
      ? toOrgShortCode(raw.activeOrgCode)
      : typeof raw.currentTenantId === 'string' && raw.currentTenantId.trim()
        ? toOrgShortCode(raw.currentTenantId)
        : null

  const normalizedOrgs: WorkspaceOrgRecord[] = []
  const usedCodes = new Set<string>()

  for (let idx = 0; idx < listCandidate.length; idx++) {
    const item = listCandidate[idx]
    if (!isPlainObject(item)) return { ok: false }

    const rawId =
      typeof item.orgCode === 'string' && item.orgCode.trim()
        ? item.orgCode.trim()
        : typeof item.id === 'string' && item.id.trim()
          ? item.id.trim()
          : typeof item.tenantId === 'string' && item.tenantId.trim()
            ? item.tenantId.trim()
            : ''
    if (!rawId) return { ok: false }

    let orgCode = toOrgShortCode(rawId)
    if (usedCodes.has(orgCode)) {
      orgCode = toOrgShortCode(`${rawId}:${idx}`)
    }
    usedCodes.add(orgCode)

    const rawName =
      typeof item.name === 'string' && item.name.trim()
        ? item.name.trim()
        : typeof item.workspaceName === 'string' && item.workspaceName.trim()
          ? item.workspaceName.trim()
          : orgCode
    const rawSlug =
      typeof item.slug === 'string' && item.slug.trim()
        ? item.slug.trim()
        : typeof item.subdomain === 'string' && item.subdomain.trim()
          ? item.subdomain.trim()
          : orgCode.toLowerCase()

    const explicitCurrent = item.isCurrent === true || item.current === true || (rawRequestedActive !== null && orgCode === rawRequestedActive)

    normalizedOrgs.push({
      orgCode,
      name: redactRawUuid(rawName, 'ORG'),
      slug: redactRawUuid(rawSlug, 'SLG'),
      role: normalizeOrgRole(item.role, 'viewer'),
      siteStatus: normalizeOrgSiteStatus(item.siteStatus ?? item.status, 'live'),
      isCurrent: explicitCurrent,
    })
  }

  const firstCurrentIdx = normalizedOrgs.findIndex((item) => item.isCurrent)
  const resolvedActiveIdx = Math.max(firstCurrentIdx, 0)
  const alignedOrgs = normalizedOrgs.map((item, idx) => ({
    ...item,
    isCurrent: idx === resolvedActiveIdx,
  }))
  const activeOrgCode = alignedOrgs[resolvedActiveIdx]?.orgCode ?? baseSnap.activeOrgCode

  const rawAccountName =
    typeof raw.accountName === 'string' && raw.accountName.trim()
      ? redactRawUuid(raw.accountName.trim(), 'ACT')
      : typeof raw.displayName === 'string' && raw.displayName.trim()
        ? redactRawUuid(raw.displayName.trim(), 'ACT')
        : baseSnap.accountName
  const rawAccountEmail =
    typeof raw.accountEmail === 'string' && raw.accountEmail.trim()
      ? redactRawUuid(raw.accountEmail.trim(), 'EML')
      : typeof raw.email === 'string' && raw.email.trim()
        ? redactRawUuid(raw.email.trim(), 'EML')
        : baseSnap.accountEmail
  const rawAccountRef = typeof raw.userId === 'string' && raw.userId.trim() ? makeShortCode(raw.userId.trim(), 'ACT') : baseSnap.accountRef

  let residualPatch: Partial<TenantResidualState> | undefined
  if (isPlainObject(raw.clientContext)) {
    const ctx = raw.clientContext
    residualPatch = createCleanTenantResidualState({
      unreadNotificationsCount: typeof ctx.unreadNotificationsCount === 'number' ? ctx.unreadNotificationsCount : undefined,
      selectedSiteAvatar: typeof ctx.selectedSiteAvatar === 'string' ? ctx.selectedSiteAvatar : undefined,
      hasUnsavedDraft: typeof ctx.hasUnsavedDraft === 'boolean' ? ctx.hasUnsavedDraft : undefined,
      unsavedDraftLabel: typeof ctx.unsavedDraftLabel === 'string' ? ctx.unsavedDraftLabel : undefined,
      activeTempFilter: typeof ctx.activeTempFilter === 'string' ? ctx.activeTempFilter : undefined,
      cachedInquiryCodes: Array.isArray(ctx.cachedInquiryCodes) ? (ctx.cachedInquiryCodes as string[]) : undefined,
    })
  }

  return {
    ok: true,
    snapshot: {
      accountRef: rawAccountRef,
      accountName: rawAccountName,
      accountEmail: rawAccountEmail,
      backendConnected: true,
      activeOrgCode,
      organizations: alignedOrgs,
    },
    ...(residualPatch ? { residualPatch } : {}),
  }
}

export function applyOrgSwitchSuccess(prev: OrgSwitchSnapshot, targetOrgCode: string, responsePayload?: unknown): OrgSwitchSnapshot {
  const normalizedTarget = toOrgShortCode(targetOrgCode)
  const payloadObj = isPlainObject(responsePayload) ? responsePayload : null
  const updatedRole = payloadObj && payloadObj.role !== undefined ? normalizeOrgRole(payloadObj.role) : undefined
  const updatedSiteStatus = payloadObj && payloadObj.siteStatus !== undefined ? normalizeOrgSiteStatus(payloadObj.siteStatus) : undefined
  const updatedName =
    payloadObj && typeof payloadObj.workspaceName === 'string' && payloadObj.workspaceName.trim()
      ? redactRawUuid(payloadObj.workspaceName.trim(), 'ORG')
      : undefined

  const hasTarget = prev.organizations.some((org) => org.orgCode === normalizedTarget)
  if (!hasTarget) return prev

  const nextOrgs = prev.organizations.map((org) => {
    if (org.orgCode !== normalizedTarget) {
      return { ...org, isCurrent: false }
    }
    return {
      ...org,
      isCurrent: true,
      role: updatedRole ?? org.role,
      siteStatus: updatedSiteStatus ?? org.siteStatus,
      name: updatedName ?? org.name,
    }
  })

  return {
    ...prev,
    backendConnected: true,
    activeOrgCode: normalizedTarget,
    organizations: nextOrgs,
  }
}
