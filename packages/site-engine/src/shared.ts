// C7/C8/C9 共用状态模型与输入校验工具函数。

import { AppError, type TrustLevel } from '@platform/core'
import type { BoundDomainRecord, StorefrontServingState } from './types.ts'

export interface PublishedReleaseRecord {
  readonly tenantId: string
  readonly releaseId: string
  readonly trustLevel: TrustLevel
  readonly storagePrefix: string
  readonly redirectMap: ReadonlyMap<string, string>
}

export interface TenantRuntimeState {
  trustLevel: TrustLevel
  servingState: StorefrontServingState
  liveReleaseId: string | null
  readonly platformSubdomains: Set<string>
  readonly releases: Map<string, PublishedReleaseRecord>
}

export interface SiteEngineState {
  readonly tenants: Map<string, TenantRuntimeState>
  readonly subdomainOwnerByHost: Map<string, string>
  readonly customDomainsByHost: Map<string, BoundDomainRecord>
}

export function createSiteEngineState(): SiteEngineState {
  return {
    tenants: new Map(),
    subdomainOwnerByHost: new Map(),
    customDomainsByHost: new Map(),
  }
}

export function getOrCreateTenantState(state: SiteEngineState, tenantId: string): TenantRuntimeState {
  const existing = state.tenants.get(tenantId)
  if (existing) return existing
  const created: TenantRuntimeState = {
    trustLevel: 'T0',
    servingState: 'NORMAL',
    liveReleaseId: null,
    platformSubdomains: new Set(),
    releases: new Map(),
  }
  state.tenants.set(tenantId, created)
  return created
}

/** 校验租户或发布版本标识，防止空值或路径穿越字符 */
export function assertSafeIdentifier(value: string, label: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..') || trimmed.includes('\0')) {
    throw new AppError('invalid_input', `${label} contains invalid characters`)
  }
  return trimmed
}

/** 规范化主机名（转小写、去首尾空白与末尾点号） */
export function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.+$/, '')
}

/** 校验并规范化自定义域名主机名 */
export function assertValidCustomHostname(hostname: string): string {
  const normalized = normalizeHostname(hostname)
  if (
    normalized.length < 3 ||
    normalized.length > 253 ||
    normalized.includes('/') ||
    normalized.includes('\\') ||
    normalized.includes('..') ||
    /\s/.test(normalized)
  ) {
    throw new AppError('invalid_input', `invalid hostname: ${hostname}`)
  }
  const labels = normalized.split('.')
  if (labels.length < 2 || labels.some((part) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) {
    throw new AppError('invalid_input', `invalid hostname labels: ${hostname}`)
  }
  return normalized
}

/** 将 JSON 值序列化为键顺序稳定的规范串，用于精确比较补丁前后是否发生实质变更 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, val: unknown) => {
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      const entries = Object.entries(val as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      return Object.fromEntries(entries)
    }
    return val
  })
}
