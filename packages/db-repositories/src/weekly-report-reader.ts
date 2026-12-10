// G4-04 经营周报的后台副本。调用方只传已经验证的成员会话；不从请求参数指定收件人。
import type { Db } from '@platform/db'

export interface PublishedWeeklyReport {
  readonly id: string
  readonly weekStart: string
  readonly status: 'READY' | 'SENT'
  readonly metrics: Readonly<Record<string, unknown>>
  readonly todos: readonly unknown[]
  readonly suggestions: readonly unknown[]
  readonly generatedAt: string
}

type ReportRow = Omit<PublishedWeeklyReport, 'weekStart' | 'generatedAt'> & {
  week_start: string
  generated_at: Date | string
}

export function createWeeklyReportReader(db: Pick<Db, 'asTenant'>) {
  return {
    /** 只读本租户最新一期已生成的周报。未订阅或没有可读周报时同样返回 null。 */
    async latestForMember(session: { readonly tenantId: string; readonly userId: string }): Promise<PublishedWeeklyReport | null> {
      const { tenantId, userId } = session
      return db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const { rows } = await tx.query<ReportRow>(
          `SELECT r.id, to_char(r.week_start, 'YYYY-MM-DD') AS week_start, r.status,
                  r.metrics, r.todos, r.suggestions, r.generated_at
             FROM weekly_report r
            WHERE r.tenant_id = $1::uuid AND r.status IN ('READY', 'SENT')
              AND EXISTS (
                SELECT 1 FROM membership m
                 WHERE m.tenant_id = r.tenant_id AND m.user_id = $2::uuid AND m.status = 'ACTIVE'
                   AND (m.role = 'OWNER' OR EXISTS (
                     SELECT 1 FROM weekly_report_recipient sub
                      WHERE sub.tenant_id = m.tenant_id AND sub.user_id = m.user_id
                   ))
              )
            ORDER BY r.week_start DESC
            LIMIT 1`,
          [tenantId, userId],
        )
        const row = rows[0]
        if (!row) return null
        return {
          id: row.id,
          weekStart: row.week_start,
          status: row.status,
          metrics: row.metrics,
          todos: row.todos,
          suggestions: row.suggestions,
          generatedAt: new Date(row.generated_at).toISOString(),
        }
      })
    },
  }
}
