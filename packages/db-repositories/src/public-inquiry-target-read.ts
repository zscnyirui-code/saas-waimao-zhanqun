// D1-PUBLIC-INQUIRY-TARGET-READ-PG: internal read-only site attribution check for public inquiry requests.
// Uses only the minimal edge entry (app_public) within a public transaction to reconcile a server-normalized
// hostname and a trusted release pointer against public.edge_route and the same-tenant, same-site LIVE
// public.site_release row. Never trusts buyer payload fields, never guesses a site, and never reads inquiries.

import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

// Matches 0460_c7_edge_route.sql: char_length(hostname) <= 253 AND hostname = lower(hostname) AND hostname ~ '^[a-z0-9.-]+\.[a-z]{2,}$'
const CANONICAL_HOSTNAME_RE = /^[a-z0-9.-]+\.[a-z]{2,}$/
const ALLOWED_TOP_FIELDS = new Set(['hostname', 'pointer'])
const ALLOWED_POINTER_FIELDS = new Set(['tenantId', 'releaseId', 'hostname', 'storagePrefix'])

export interface TrustedPublicReleasePointer {
  readonly tenantId: string
  readonly releaseId: string
  readonly hostname?: string
  readonly storagePrefix?: string
}

export interface ResolvePublicInquiryTargetInput {
  readonly hostname: string
  readonly pointer: TrustedPublicReleasePointer
}

export interface VerifiedPublicInquiryTarget {
  readonly tenantId: string
  readonly siteId: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertCanonicalHostname(raw: unknown, fieldName: string): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 253) {
    throw new AppError('invalid_input', `Invalid ${fieldName}`)
  }
  if (raw !== raw.toLowerCase() || !CANONICAL_HOSTNAME_RE.test(raw) || raw.includes('..') || raw.startsWith('.') || raw.startsWith('-')) {
    throw new AppError('invalid_input', `Unnormalized ${fieldName}`)
  }
  return raw
}

function trimTrailingSlashes(prefix: string): string {
  return prefix.replace(/\/+$/, '')
}

/**
 * Verifies in an `app_public` transaction that `hostname` and the trusted `pointer`
 * resolve to an active, directly-servable (`NORMAL` canonical or `SUBDOMAIN_ONLY`) `edge_route`
 * and a `LIVE` `site_release` belonging to the exact same `(tenant_id, site_id)`.
 * Returns only `{ tenantId, siteId }`. Fails closed on any mismatch, freeze, offline, or DB error.
 */
export async function resolvePublicInquiryTargetInDb(db: Db, input: ResolvePublicInquiryTargetInput): Promise<VerifiedPublicInquiryTarget> {
  if (db.roles.length !== 1 || db.roles[0] !== 'app_public') {
    throw new AppError('forbidden', 'Edge entry required')
  }

  if (!isPlainObject(input) || Object.keys(input).some((field) => !ALLOWED_TOP_FIELDS.has(field))) {
    throw new AppError('invalid_input', 'Invalid public inquiry target input')
  }

  const hostname = assertCanonicalHostname(input.hostname, 'hostname')
  const rawPointer = input.pointer
  if (!isPlainObject(rawPointer) || Object.keys(rawPointer).some((field) => !ALLOWED_POINTER_FIELDS.has(field))) {
    throw new AppError('invalid_input', 'Invalid trusted release pointer')
  }

  const tenantId = assertUuidInput(rawPointer.tenantId, 'tenantId').toLowerCase()
  const releaseId = assertUuidInput(rawPointer.releaseId, 'releaseId').toLowerCase()

  if (rawPointer.hostname !== undefined) {
    const pointerHost = assertCanonicalHostname(rawPointer.hostname, 'pointer.hostname')
    if (pointerHost !== hostname) {
      throw new AppError('forbidden', 'Release pointer hostname mismatch')
    }
  }

  let expectedPrefix: string | null = null
  if (rawPointer.storagePrefix !== undefined) {
    if (typeof rawPointer.storagePrefix !== 'string' || rawPointer.storagePrefix.trim().length === 0 || rawPointer.storagePrefix.length > 512) {
      throw new AppError('invalid_input', 'Invalid pointer.storagePrefix')
    }
    expectedPrefix = trimTrailingSlashes(rawPointer.storagePrefix.trim())
  }

  interface RouteAndReleaseRow {
    readonly route_tenant_id: string
    readonly route_site_id: string
    readonly route_release_id: string | null
    readonly site_status: string
    readonly canonical_hostname: string | null
    readonly live_release_id: string | null
    readonly live_storage_prefix: string | null
  }

  let row: RouteAndReleaseRow | undefined
  try {
    row = await db.asPublic({ tenantId }, async (tx) => {
      // 0460_c7_edge_route.sql grants app_public SELECT on:
      //   edge_route(hostname, tenant_id, site_id, release_id, site_status, canonical_hostname)
      //   site_release(id, tenant_id, site_id, status, storage_prefix, content_hash, published_at) with RLS (tenant_id = app_tenant_id() AND status = 'LIVE')
      const res = await tx.query<RouteAndReleaseRow>(
        `SELECT er.tenant_id::text AS route_tenant_id,
                er.site_id::text AS route_site_id,
                er.release_id::text AS route_release_id,
                er.site_status,
                er.canonical_hostname,
                sr.id::text AS live_release_id,
                sr.storage_prefix AS live_storage_prefix
           FROM public.edge_route er
           LEFT JOIN public.site_release sr
             ON sr.id = er.release_id
            AND sr.tenant_id = er.tenant_id
            AND sr.site_id = er.site_id
            AND sr.status = 'LIVE'
          WHERE er.hostname = $1`,
        [hostname],
      )
      return res.rows[0]
    })
  } catch (err) {
    throw toAppError(err)
  }

  if (!row) {
    throw new AppError('not_found', 'Public inquiry target route not found')
  }

  if (row.route_tenant_id.toLowerCase() !== tenantId) {
    throw new AppError('forbidden', 'Public inquiry target tenant mismatch')
  }

  // Serving policy (C7-09 / C8-07 / 0460_c7_edge_route.sql):
  // - FROZEN and OFFLINE routes do not serve storefront traffic or accept inquiries.
  // - NORMAL routes with non-null canonical_hostname are 301 redirect aliases, not direct serving hosts.
  const directlyServable =
    row.site_status === 'SUBDOMAIN_ONLY' || (row.site_status === 'NORMAL' && (row.canonical_hostname === null || row.canonical_hostname === undefined))
  if (!directlyServable) {
    throw new AppError('forbidden', 'Public inquiry target is not servable')
  }

  if (!row.route_release_id || row.route_release_id.toLowerCase() !== releaseId || !row.live_release_id || row.live_release_id.toLowerCase() !== releaseId) {
    throw new AppError('forbidden', 'Public inquiry target release mismatch')
  }

  if (expectedPrefix !== null) {
    const dbPrefix = typeof row.live_storage_prefix === 'string' ? trimTrailingSlashes(row.live_storage_prefix.trim()) : ''
    if (!dbPrefix || dbPrefix !== expectedPrefix) {
      throw new AppError('forbidden', 'Public inquiry target storage prefix mismatch')
    }
  }

  return {
    tenantId: row.route_tenant_id.toLowerCase(),
    siteId: row.route_site_id.toLowerCase(),
  }
}
