// D1-PUBLIC-INQUIRY-TARGET-READ-PG: public read-only storefront site ownership & LIVE release verification.
// Runs strictly under DB_ENTRY=edge (app_public) inside an explicit READ ONLY transaction to cross-verify
// edge_route (0460) and LIVE site_release against the server-normalized hostname and trusted edge pointer.
// Never trusts buyer request bodies, never guesses missing/frozen/offline sites, and never reads inquiry rows.
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { isValidUuid } from './helpers.ts'

const MAX_HOSTNAME_LEN = 253
const VALID_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

export interface PublicInquiryEdgePointerInput {
  readonly tenantId: string
  readonly releaseId: string
  readonly hostname?: string | null
  readonly storagePrefix?: string | null
}

export interface ReadPublicInquirySiteTargetInput {
  readonly hostname: string
  readonly pointer: PublicInquiryEdgePointerInput
  readonly platformSiteRootDomain?: string | null
}

export interface PublicInquirySiteTarget {
  readonly tenantId: string
  readonly siteId: string
  readonly releaseId: string
  readonly canonicalSiteUrl: string
}

interface EdgeRouteSqlRow {
  readonly hostname: string
  readonly tenant_id: string
  readonly site_id: string
  readonly release_id: string | null
  readonly site_status: string
  readonly canonical_hostname: string | null
}

interface SiteReleaseSqlRow {
  readonly id: string
  readonly tenant_id: string
  readonly site_id: string
  readonly status: string
  readonly storage_prefix: string | null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeValidHostname(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const normalized = raw.trim().toLowerCase().replace(/\.+$/, '')
  if (normalized.length < 3 || normalized.length > MAX_HOSTNAME_LEN || !VALID_HOSTNAME_RE.test(normalized)) {
    return null
  }
  return normalized
}

function normalizeStoragePrefix(raw: string): string {
  return raw.trim().replace(/^\/+|\/+$/g, '')
}

export async function readPublicInquirySiteTargetInDb(db: Db, input: ReadPublicInquirySiteTargetInput): Promise<PublicInquirySiteTarget | null> {
  if (db.roles.length !== 1 || db.roles[0] !== 'app_public') {
    throw new AppError('forbidden', 'Edge entry required')
  }
  if (!isPlainObject(input) || !isPlainObject(input.pointer)) {
    throw new AppError('invalid_input', 'Invalid public inquiry site target input')
  }

  const normalizedHost = normalizeValidHostname(input.hostname)
  if (!normalizedHost) return null

  if (input.pointer.hostname !== undefined && input.pointer.hostname !== null) {
    const pointerHost = normalizeValidHostname(input.pointer.hostname)
    if (!pointerHost || pointerHost !== normalizedHost) return null
  }

  if (!isValidUuid(input.pointer.tenantId) || !isValidUuid(input.pointer.releaseId)) {
    return null
  }
  const pointerTenantId = input.pointer.tenantId.toLowerCase()
  const pointerReleaseId = input.pointer.releaseId.toLowerCase()

  let cleanPointerPrefix: string | null = null
  if (input.pointer.storagePrefix !== undefined && input.pointer.storagePrefix !== null) {
    if (typeof input.pointer.storagePrefix !== 'string') return null
    const trimmedPrefix = normalizeStoragePrefix(input.pointer.storagePrefix)
    if (trimmedPrefix.length > 0) {
      if (!trimmedPrefix.startsWith(`releases/${pointerTenantId}/`)) {
        return null
      }
      cleanPointerPrefix = trimmedPrefix
    }
  }

  let normalizedRootDomain: string | null = null
  if (input.platformSiteRootDomain !== undefined && input.platformSiteRootDomain !== null) {
    if (typeof input.platformSiteRootDomain !== 'string') return null
    const cleanedRoot = input.platformSiteRootDomain
      .trim()
      .toLowerCase()
      .replace(/^\.+|\.+$/g, '')
    if (cleanedRoot.length > 0) {
      normalizedRootDomain = cleanedRoot
    }
  }

  try {
    return await db.asPublic({ tenantId: pointerTenantId }, async (tx) => {
      await tx.query('SET TRANSACTION READ ONLY')

      const routeRes = await tx.query<EdgeRouteSqlRow>(
        `SELECT hostname, tenant_id, site_id, release_id, site_status, canonical_hostname
           FROM public.edge_route
          WHERE hostname = $1`,
        [normalizedHost],
      )
      const routeRow = routeRes.rows[0]
      if (!routeRow) return null

      if (routeRow.tenant_id.toLowerCase() !== pointerTenantId) return null
      if (!routeRow.release_id || routeRow.release_id.toLowerCase() !== pointerReleaseId) return null
      if (routeRow.site_status !== 'NORMAL' && routeRow.site_status !== 'SUBDOMAIN_ONLY') return null

      if (routeRow.site_status === 'SUBDOMAIN_ONLY' && normalizedRootDomain !== null) {
        if (!normalizedHost.endsWith(`.${normalizedRootDomain}`)) {
          return null
        }
      }

      const siteId = routeRow.site_id.toLowerCase()
      const relRes = await tx.query<SiteReleaseSqlRow>(
        `SELECT id, tenant_id, site_id, status, storage_prefix
           FROM public.site_release
          WHERE tenant_id = $1::uuid
            AND id = $2::uuid
            AND site_id = $3::uuid
            AND status = 'LIVE'`,
        [pointerTenantId, pointerReleaseId, siteId],
      )
      const relRow = relRes.rows[0]
      if (!relRow || relRow.status !== 'LIVE') return null

      if (cleanPointerPrefix !== null) {
        const cleanRelPrefix = normalizeStoragePrefix(relRow.storage_prefix ?? '')
        if (!cleanRelPrefix || cleanPointerPrefix !== cleanRelPrefix) {
          return null
        }
      }

      const canonicalHost = normalizeValidHostname(routeRow.canonical_hostname) ?? normalizedHost
      return {
        tenantId: pointerTenantId,
        siteId,
        releaseId: pointerReleaseId,
        canonicalSiteUrl: `https://${canonicalHost}/`,
      }
    })
  } catch (err) {
    throw toAppError(err)
  }
}

export async function requirePublicInquirySiteTargetInDb(db: Db, input: ReadPublicInquirySiteTargetInput): Promise<PublicInquirySiteTarget> {
  const resolved = await readPublicInquirySiteTargetInDb(db, input)
  if (!resolved) {
    throw new AppError('not_found', 'Published storefront inquiry target not found')
  }
  return resolved
}

/** C8-07: the current tenant's preferred hostname, or null when `hostname` serves itself (buyer role, function from 1219). */
export async function readPublicPreferredHostname(
  db: Db,
  input: { readonly tenantId: string; readonly hostname: string; readonly platformSiteRootDomain?: string },
): Promise<string | null> {
  const root = (input.platformSiteRootDomain ?? '').trim().toLowerCase()
  return db.asPublic({ tenantId: input.tenantId }, async (tx) => {
    const res = await tx.query<{ preferred: string | null }>('SELECT c8_public_preferred_host($1, $2) AS preferred', [input.hostname, root])
    return res.rows[0]?.preferred ?? null
  })
}
