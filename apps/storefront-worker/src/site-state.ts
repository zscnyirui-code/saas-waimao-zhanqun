// C7-09: the stored state of the site behind a hostname, read on every request. A release manifest only records the state at
// publish time, so this answer overrides it in both directions.

import type { EdgeKvAdapter } from '@platform/adapters'
import type { CertificateState } from '@platform/renderer/certificate-marks'
import type { Db } from '../../../packages/db/src/client.ts'
import { jsonResponse } from './http.ts'

export type StoredSiteState = 'SERVING' | 'FROZEN' | 'OFFLINE'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Null when there is nothing to ask: no database, or a hostname that belongs to no stored tenant. */
export function createSiteStateReader(edgeDb: Db | undefined, edgeKv: () => EdgeKvAdapter): (hostname: string) => Promise<StoredSiteState | null> {
  // a site last seen as blocked stays blocked while the database cannot answer
  const lastSeen = new Map<string, StoredSiteState>()
  return async (hostname) => {
    if (!edgeDb) return null
    const tenantId = (await edgeKv().resolveHost(hostname))?.tenantId?.toLowerCase()
    if (!tenantId || !UUID_RE.test(tenantId)) return null
    try {
      const res = await edgeDb.asPublic({ tenantId }, (tx) => tx.query<{ state: StoredSiteState | null }>('SELECT c7_public_site_state() AS state'))
      const state = res.rows[0]?.state ?? null
      if (state) lastSeen.set(tenantId, state)
      return state
    } catch (err) {
      console.error('[storefront-worker] site state lookup failed:', err instanceof Error ? err.message : err)
      return lastSeen.get(tenantId) ?? null
    }
  }
}

/**
 * What the certificates of the site behind a hostname are now. Null when that cannot be asked: the expiry dates written
 * in the page then decide alone.
 */
export function createCertificateReader(
  edgeDb: Db | undefined,
  edgeKv: () => EdgeKvAdapter,
): (hostname: string) => Promise<ReadonlyMap<string, CertificateState> | null> {
  return async (hostname) => {
    if (!edgeDb) return null
    const tenantId = (await edgeKv().resolveHost(hostname))?.tenantId?.toLowerCase()
    if (!tenantId || !UUID_RE.test(tenantId)) return null
    try {
      const res = await edgeDb.asPublic({ tenantId }, (tx) =>
        tx.query<{ id: string; passed: boolean; own: boolean }>('SELECT id, passed, own FROM b2_public_certificate_states()'),
      )
      return new Map(res.rows.map((row) => [row.id, { passed: row.passed, own: row.own }]))
    } catch (err) {
      console.error('[storefront-worker] certificate lookup failed:', err instanceof Error ? err.message : err)
      return null
    }
  }
}

/** The answer of every endpoint of a site that is not being served. */
export function siteUnavailableResponse(state: 'FROZEN' | 'OFFLINE'): Response {
  return jsonResponse(state === 'FROZEN' ? 451 : 503, { code: 'site_unavailable', message: 'This site is currently unavailable' }, { noindex: true })
}
