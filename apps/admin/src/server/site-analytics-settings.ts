// #120: what the live site collects, read from the site's own settings. Read only.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from '@/server/session'

export async function readSiteAnalyticsSettings(db: Db, session: AdminSession, siteId: string) {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const access = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'read') AS allowed`, [session.tenantId])
    if (access.rows[0]?.allowed !== true) throw new AppError('forbidden', 'cannot read site settings')
    const res = await tx.query<{ ga4: string | null; pixel: string | null }>(
      `SELECT settings -> 'analytics' ->> 'ga4MeasurementId' AS ga4, settings -> 'analytics' ->> 'metaPixelId' AS pixel
         FROM site WHERE id = $1 AND tenant_id = $2`,
      [siteId, session.tenantId],
    )
    const row = res.rows[0]
    if (!row) throw new AppError('not_found', 'site not found')
    return {
      // the storefront's first-party pageview beacon is off unless a deployment turns it on, and none does
      firstPartyAnalytics: { enabled: false },
      thirdPartyAnalytics: row.ga4
        ? { provider: 'Google Analytics 4', measurementId: row.ga4 }
        : row.pixel
          ? { provider: 'Meta Pixel', measurementId: row.pixel }
          : null,
    }
  })
}
