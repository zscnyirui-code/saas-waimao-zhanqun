// The live pages are compiled with noindex below T1 and keep it until they are compiled again.
import type { Tx } from '@platform/db'

/** True while the business is verified but the live version was published before that: publishing again opens it. */
export async function liveNoindexSinceVerification(tx: Pick<Tx, 'query'>): Promise<boolean> {
  const res = await tx.query<{ stale: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM tenant t
         JOIN site s ON s.tenant_id = t.id
         JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = s.current_release_id AND r.status = 'LIVE'
        WHERE t.id = app_tenant_id() AND t.trust_level <> 'T0' AND r.created_at < t.kyc_verified_at
     ) AS stale`,
  )
  return Boolean(res.rows[0]?.stale)
}
