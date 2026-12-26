// C8-02 / C8-06 / C8-08: the server-side certificate run. It uses the platform role (never the admin app),
// checks DNS, asks the server's certificate helper and writes what really happened.
import { randomUUID } from 'node:crypto'
import { readFile, unlink } from 'node:fs/promises'
import path from 'node:path'
import type { Db, Tx } from '@platform/db'
import {
  assertValidCustomDomainHostname,
  buildSiteDomainVerificationRecords,
  persistSiteDomainDnsObservation,
  type SiteDomainDnsObservation,
  type SiteDomainDnsResolver,
} from './site-domain-rollback.ts'

export interface CertificateHelperResult {
  readonly ok: boolean
  /** CERTIFICATE_FAILED, CAA_RESTRICTED, RATE_LIMITED, SERVER_CONFIG, BUSY, NOT_INSTALLED, INVALID_HOSTNAME */
  readonly reason?: string
  /** expiry of the certificate that is installed now, if any */
  readonly notAfter?: string
}

export interface CertificateHelper {
  issue(hostname: string): Promise<CertificateHelperResult>
  remove(hostname: string): Promise<CertificateHelperResult>
}

export interface RunSiteDomainCertificatesInput {
  readonly db: Db
  readonly helper: CertificateHelper
  readonly resolver: SiteDomainDnsResolver
  readonly staticRootDir: string
  readonly now?: () => Date
  /** certificate requests per run (Let's Encrypt limits) */
  readonly maxRequests?: number
}

export interface SiteDomainCertificateOutcome {
  readonly hostname: string
  readonly outcome: 'issued' | 'renewed' | 'failed' | 'deferred' | 'removed'
  readonly reason?: string
}

/** provider_ref of a domain whose nginx site and certificate were set up by this run */
const MANAGED = 'waimao-cert'
const RETRY_AFTER_MS = 60 * 60 * 1000
const RENEW_CHECK_EVERY_MS = 24 * 60 * 60 * 1000

interface DomainRow {
  id: string
  tenant_id: string
  site_id: string
  hostname: string
  verification: unknown
}

const COLUMNS = 'd.id, d.tenant_id, d.site_id, d.hostname, d.verification'

export async function runSiteDomainCertificates(input: RunSiteDomainCertificatesInput): Promise<SiteDomainCertificateOutcome[]> {
  const { db, helper, resolver, staticRootDir } = input
  const now = input.now ?? (() => new Date())
  const maxRequests = input.maxRequests ?? 3
  const results: SiteDomainCertificateOutcome[] = []
  const system = <T>(tenantId: string | undefined, fn: (tx: Tx) => Promise<T>): Promise<T> =>
    db.asSystem({ tenantId, workflowKey: 'site.domain.certificate', runId: randomUUID() }, fn)

  const select = (where: string, params: unknown[] = []) =>
    system<DomainRow[]>(
      undefined,
      async (tx) =>
        (
          await tx.query<DomainRow>(
            `SELECT ${COLUMNS} FROM site_domain d JOIN tenant t ON t.id = d.tenant_id WHERE ${where} ORDER BY d.updated_at, d.id LIMIT 100`,
            params,
          )
        ).rows,
    )

  const addCheck = (row: DomainRow, result: 'PASS' | 'FAIL' | 'ERROR', reason: string | null, observed: object) =>
    system<void>(row.tenant_id, async (tx) => {
      await tx.query(
        `INSERT INTO domain_check (tenant_id, domain_id, kind, result, failure_reason, observed, checked_at)
         VALUES ($1::uuid, $2::uuid, 'CERTIFICATE', $3, $4, $5::jsonb, $6::timestamptz)`,
        [row.tenant_id, row.id, result, reason, JSON.stringify(observed), now().toISOString()],
      )
    })

  const update = (row: DomainRow, set: string, params: unknown[] = []) =>
    system<void>(row.tenant_id, async (tx) => {
      await tx.query(`UPDATE site_domain SET ${set} WHERE tenant_id = $1::uuid AND id = $2::uuid AND status <> 'REMOVED'`, [row.tenant_id, row.id, ...params])
    })

  const dropRoute = async (row: DomainRow): Promise<void> => {
    await system<void>(row.tenant_id, async (tx) => {
      await tx.query(`DELETE FROM edge_route WHERE tenant_id = $1::uuid AND domain_id = $2::uuid`, [row.tenant_id, row.id])
    })
    const file = path.join(staticRootDir, 'routes', `${encodeURIComponent(row.hostname)}.json`)
    const content = await readFile(file, 'utf8').catch(() => '')
    if (content && (JSON.parse(content) as { tenantId?: string }).tenantId === row.tenant_id) await unlink(file).catch(() => {})
  }

  // C8-08: unbound domains lose their route, nginx site and certificate
  for (const row of await select(`d.status = 'REMOVED' AND d.provider_ref = $1`, [MANAGED])) {
    await dropRoute(row)
    const taken = await select(`d.hostname = $1 AND d.status <> 'REMOVED'`, [row.hostname])
    if (taken.length === 0) {
      const removed = await helper.remove(row.hostname)
      if (!removed.ok) {
        results.push({ hostname: row.hostname, outcome: 'deferred', reason: removed.reason })
        continue
      }
    }
    await system<void>(row.tenant_id, async (tx) => {
      await tx.query(`UPDATE site_domain SET provider_ref = NULL WHERE tenant_id = $1::uuid AND id = $2::uuid`, [row.tenant_id, row.id])
    })
    results.push({ hostname: row.hostname, outcome: 'removed' })
  }

  // A site that is frozen, offline or limited to the platform subdomain gets no certificate
  const eligible = `t.status = 'ACTIVE' AND t.site_status NOT IN ('FROZEN', 'OFFLINE')
    AND (t.site_status <> 'SUBDOMAIN_ONLY' OR t.trust_level IN ('T1', 'T2'))`
  let requests = 0

  const waiting = await select(
    `d.status IN ('PENDING_DNS', 'VERIFYING') AND ${eligible}
     AND NOT EXISTS (SELECT 1 FROM domain_check c WHERE c.tenant_id = d.tenant_id AND c.domain_id = d.id
                        AND c.kind = 'CERTIFICATE' AND c.result <> 'PASS' AND c.checked_at > $1::timestamptz)`,
    [new Date(now().getTime() - RETRY_AFTER_MS).toISOString()],
  )
  for (const row of waiting) {
    if (requests >= maxRequests) break
    // Oldest lookup first: move this row to the back, so domains that never pass cannot keep others out of the page of 100
    await update(row, 'updated_at = now()')
    let expected: ReturnType<typeof buildSiteDomainVerificationRecords>
    try {
      assertValidCustomDomainHostname(row.hostname)
      const stored = row.verification as { txtRecordName?: string; txtRecordValue?: string; cnameTarget?: string } | null
      expected =
        stored?.txtRecordName && stored.txtRecordValue && stored.cnameTarget
          ? { txtRecordName: stored.txtRecordName, txtRecordValue: stored.txtRecordValue, cnameTarget: stored.cnameTarget }
          : buildSiteDomainVerificationRecords(row.tenant_id, row.hostname)
    } catch {
      continue
    }
    const seen = await resolver({ tenantId: row.tenant_id, siteId: row.site_id, domainId: row.id, hostname: row.hostname, expected })
    const txt = (seen.txtRecords ?? []).map((v) => v.trim().replace(/^"+|"+$/g, ''))
    const cname = (seen.cnameRecords ?? []).map((v) => v.trim().toLowerCase().replace(/\.+$/, ''))
    // Records that are not there yet change nothing: the merchant may still be adding them
    if (!seen.probeAvailable || seen.lookupError || !txt.includes(expected.txtRecordValue) || !cname.includes(expected.cnameTarget)) continue

    const persist = (observation: SiteDomainDnsObservation) =>
      persistSiteDomainDnsObservation(db, {
        tenantId: row.tenant_id,
        domainId: row.id,
        hostname: row.hostname,
        observation,
        actor: { type: 'SYSTEM', id: null },
        staticRootDir,
        now,
      })

    if (seen.caaRestricted) {
      await persist(seen)
      results.push({ hostname: row.hostname, outcome: 'failed', reason: 'CAA_RESTRICTED' })
      continue
    }

    await persist({ ...seen, certificateStatus: 'ISSUING' })
    await update(row, 'provider_ref = $3', [MANAGED])
    requests += 1
    const issued = await helper.issue(row.hostname)
    if (issued.ok) {
      await persist({ ...seen, certificateStatus: 'ACTIVE' })
      if (issued.notAfter) await addCheck(row, 'PASS', null, { hostname: row.hostname, notAfter: issued.notAfter })
      results.push({ hostname: row.hostname, outcome: 'issued' })
    } else if (issued.reason === 'CERTIFICATE_FAILED' || issued.reason === 'CAA_RESTRICTED') {
      // The check row written here also starts the retry pause
      await persist(issued.reason === 'CAA_RESTRICTED' ? { ...seen, caaRestricted: true } : { ...seen, certificateStatus: 'FAILED' })
      results.push({ hostname: row.hostname, outcome: 'failed', reason: issued.reason })
    } else {
      // Not the domain's fault: stay honestly pending
      await persist({ ...seen, certificateStatus: 'UNAVAILABLE' })
      results.push({ hostname: row.hostname, outcome: 'deferred', reason: issued.reason })
      if (issued.reason === 'NOT_INSTALLED') return results
      await addCheck(row, 'ERROR', null, { hostname: row.hostname, reason: issued.reason ?? 'UNKNOWN' })
    }
  }

  const due = await select(
    `d.status = 'ACTIVE' AND d.provider_ref = $1
     AND NOT EXISTS (SELECT 1 FROM domain_check c WHERE c.tenant_id = d.tenant_id AND c.domain_id = d.id
                        AND c.kind = 'CERTIFICATE' AND c.checked_at > $2::timestamptz)`,
    [MANAGED, new Date(now().getTime() - RENEW_CHECK_EVERY_MS).toISOString()],
  )
  for (const row of due) {
    if (requests >= maxRequests) break
    requests += 1
    const renewed = await helper.issue(row.hostname)
    if (renewed.ok) {
      await addCheck(row, 'PASS', null, { hostname: row.hostname, notAfter: renewed.notAfter ?? null })
      results.push({ hostname: row.hostname, outcome: 'renewed' })
    } else if (renewed.reason === 'CERTIFICATE_FAILED' || renewed.reason === 'CAA_RESTRICTED') {
      await addCheck(row, 'FAIL', renewed.reason, { hostname: row.hostname, notAfter: renewed.notAfter ?? null })
      // The old certificate keeps serving until it really expires
      if (renewed.notAfter && Date.parse(renewed.notAfter) <= now().getTime()) {
        await update(row, `status = 'FAILED', failure_reason = $3, ssl_status = 'EXPIRED'`, [renewed.reason])
        await dropRoute(row)
      }
      results.push({ hostname: row.hostname, outcome: 'failed', reason: renewed.reason })
    } else {
      results.push({ hostname: row.hostname, outcome: 'deferred', reason: renewed.reason })
      if (renewed.reason !== 'NOT_INSTALLED') await addCheck(row, 'ERROR', null, { hostname: row.hostname, reason: renewed.reason ?? 'UNKNOWN' })
    }
  }

  return results
}
