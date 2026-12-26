// #124 / G4-04: the Monday report. Run by apps/admin/scripts/send-weekly-reports.ts with the worker database login
// (the admin web process cannot list workspaces). weekly_report (tenant_id, week_start) is the once-a-week record.
// Relative and package imports only: the script runs under plain node.
import type { Db } from '@platform/db'
import { isVerificationMailConfigured, sendMail } from './verification-mail.ts'

const WORKFLOW = 'g4.weekly_report'
/** Local time on Monday from which last week's report goes out; it is not sent on any other day. */
const SEND_HOUR = 8

interface Due {
  readonly id: string
  readonly name: string
  readonly tz: string
  readonly week_start: string
}

interface Metrics {
  readonly inquiries: number
  /** null: page views have never been collected for this workspace */
  readonly visitors: number | null
  readonly acceptedQuotes: number
}

const text = (name: string, week: string, m: Metrics, en: boolean) =>
  en
    ? {
        subject: `Weekly report: ${name}, week of ${week}`,
        text: `Week of ${week} (7 days)\nNew inquiries: ${m.inquiries}\nSite visitors: ${m.visitors ?? 'not collected'}\nAccepted quotes: ${m.acceptedQuotes}`,
      }
    : {
        subject: `经营周报：${name}，${week} 当周`,
        text: `${week} 起的 7 天\n新询盘：${m.inquiries}\n网站访客：${m.visitors ?? '未采集'}\n已接受报价：${m.acceptedQuotes}`,
      }

/** Claims this week's report, builds it from the workspace's own records and mails it. Without a mail service it is
 *  recorded as not sent. Returns mails accepted. */
async function sendOne(db: Db, due: Due, mail: boolean): Promise<{ sent: number; failed: number }> {
  const ctx = { workflowKey: WORKFLOW, runId: due.week_start, tenantId: due.id }
  const claim = await db.asSystem(ctx, async (tx) => {
    // already sent, or being sent by another run within the last hour: nothing to do
    const report = await tx.query<{ id: string }>(
      `INSERT INTO weekly_report (tenant_id, week_start) VALUES ($1, $2::date)
       ON CONFLICT (tenant_id, week_start) DO UPDATE SET status = 'GENERATING', error = NULL
        WHERE weekly_report.status = 'FAILED' OR (weekly_report.status = 'GENERATING' AND weekly_report.updated_at < now() - interval '1 hour')
       RETURNING id`,
      [due.id, due.week_start],
    )
    if (!report.rows[0]) return null
    const metrics = await tx.query<Metrics & Record<string, unknown>>(
      `WITH w AS (SELECT $2::date::timestamp AT TIME ZONE $3 AS lo, ($2::date + 7)::timestamp AT TIME ZONE $3 AS hi)
       SELECT (SELECT count(*)::int FROM inquiry, w WHERE tenant_id = $1 AND NOT is_test AND status <> 'SPAM'
                  AND received_at >= w.lo AND received_at < w.hi) AS inquiries,
              (SELECT CASE WHEN count(*) = 0 THEN NULL
                           ELSE count(DISTINCT visitor_hash) FILTER (WHERE occurred_at >= w.lo AND occurred_at < w.hi)::int END
                 FROM analytics_event, w WHERE tenant_id = $1 AND event_type = 'PAGE_VIEW') AS visitors,
              (SELECT count(*)::int FROM quote, w WHERE tenant_id = $1 AND accepted_at >= w.lo AND accepted_at < w.hi) AS "acceptedQuotes"`,
      [due.id, due.week_start, due.tz],
    )
    const recipients = await tx.query<{ email: string; locale: string }>(
      `SELECT u.email, u.preferred_locale AS locale
         FROM membership m JOIN user_account u ON u.id = m.user_id
        WHERE m.tenant_id = $1 AND m.status = 'ACTIVE' AND u.email IS NOT NULL
          AND (m.role = 'OWNER' OR EXISTS (SELECT 1 FROM weekly_report_recipient r WHERE r.tenant_id = m.tenant_id AND r.user_id = m.user_id))`,
      [due.id],
    )
    return { reportId: report.rows[0].id, metrics: metrics.rows[0] as Metrics, recipients: recipients.rows }
  })
  if (!claim) return { sent: 0, failed: 0 }

  const results = await Promise.all(
    (mail ? claim.recipients : []).map((r) => sendMail({ email: r.email, ...text(due.name, due.week_start, claim.metrics, r.locale !== 'zh-CN') })),
  )
  const sent = results.filter(Boolean).length
  const failed = results.length - sent
  // nothing accepted: FAILED, so the next run tries again; partly accepted: SENT (no one is mailed twice)
  await db.asSystem(ctx, (tx) =>
    tx.query(
      `UPDATE weekly_report SET metrics = $3::jsonb, generated_at = now(), status = $4, error = $5,
              sent_at = CASE WHEN $4 = 'SENT' THEN now() END
        WHERE tenant_id = $1 AND id = $2`,
      [
        due.id,
        claim.reportId,
        JSON.stringify(claim.metrics),
        sent ? 'SENT' : 'FAILED',
        !mail
          ? 'not sent: no mail service is configured'
          : failed
            ? `${failed} of ${results.length} recipients were not accepted by the mail service`
            : sent
              ? null
              : 'not sent: no recipient has an email address',
      ],
    ),
  )
  return { sent, failed }
}

/** Sends every enabled workspace the report for last week, once. Safe to run as often as you like. */
export async function sendDueWeeklyReports(db: Db, now = new Date()): Promise<{ sent: number; failed: number; mail: boolean }> {
  // I5-04：过期的个人数据文件也由这个每小时任务删掉，不依赖有人打开页面
  await db.asSystem({ workflowKey: 'dsar.export_purge', runId: 'hourly' }, (tx) => tx.query('SELECT app_purge_dsar_export_files()'))
  const mail = isVerificationMailConfigured()
  const due = await db.asSystem({ workflowKey: WORKFLOW, runId: 'scan' }, async (tx) => {
    const res = await tx.query<Due & Record<string, unknown>>(
      `SELECT t.id, t.display_name_zh AS name, t.time_zone AS tz,
              to_char(date_trunc('week', $1::timestamptz AT TIME ZONE t.time_zone) - interval '7 days', 'YYYY-MM-DD') AS week_start
         FROM tenant t
        WHERE t.status = 'ACTIVE'
          AND extract(isodow FROM $1::timestamptz AT TIME ZONE t.time_zone) = 1
          AND extract(hour FROM $1::timestamptz AT TIME ZONE t.time_zone) >= $2
          AND NOT EXISTS (SELECT 1 FROM notification_pref p
                           WHERE p.tenant_id = t.id AND p.user_id IS NULL AND p.event_type = 'weekly.report' AND p.channels = '{}'::text[])`,
      [now.toISOString(), SEND_HOUR],
    )
    return res.rows
  })
  const total = { sent: 0, failed: 0, mail }
  for (const tenant of due) {
    // one workspace failing must not stop the others
    const result = await sendOne(db, tenant, mail).catch((error: unknown) => {
      console.error(`weekly report for ${tenant.id} failed`, error)
      return { sent: 0, failed: 1 }
    })
    total.sent += result.sent
    total.failed += result.failed
  }
  return total
}
