// D1-11: the WhatsApp button clicks of this workspace's site, for the inbox. Clicks are events, not inquiries.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from '@/server/session'

export interface WhatsappClicksView {
  /** Clicks in the last 30 days. */
  readonly total: number
  readonly latest: ReadonlyArray<{ readonly atIso: string; readonly pagePath: string; readonly country: string | null }>
}

export async function readWhatsappClicks(db: Db, session: AdminSession): Promise<WhatsappClicksView> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const allowed = await tx.query<{ ok: boolean }>(`SELECT app_member_can(app_tenant_id(), 'inquiry.view', 'read') AS ok`)
    if (!allowed.rows[0]?.ok) throw new AppError('forbidden', 'insufficient permission to access inquiries')
    const rows = await tx.query<{ occurred_at: Date; page_path: string; country: string | null; total: number }>(
      `SELECT occurred_at, page_path, country::text AS country, count(*) OVER ()::int AS total
         FROM analytics_event
        WHERE tenant_id = app_tenant_id() AND event_type = 'WHATSAPP_CLICK' AND occurred_at >= now() - interval '30 days'
        ORDER BY occurred_at DESC
        LIMIT 20`,
    )
    return {
      total: rows.rows[0]?.total ?? 0,
      latest: rows.rows.map((r) => ({ atIso: r.occurred_at.toISOString(), pagePath: r.page_path, country: r.country })),
    }
  })
}
