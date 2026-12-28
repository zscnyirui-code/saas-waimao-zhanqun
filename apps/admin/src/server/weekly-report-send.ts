// #124 / G4-04: the Monday report. Run by apps/admin/scripts/send-weekly-reports.ts with the worker database login
// (the admin web process cannot list workspaces). weekly_report (tenant_id, week_start) is the once-a-week record.
// Relative and package imports only: the script runs under plain node.
import type { Db, Tx } from '@platform/db'
import en from '../app/analytics/weekly/messages.en.json' with { type: 'json' }
import zhCN from '../app/analytics/weekly/messages.zh-CN.json' with { type: 'json' }
import { visibleInquirySql } from './own-inquiry-sql.ts'
import { isVerificationMailConfigured, sendMail } from './verification-mail.ts'
import { type WeeklySuggestion, weeklySuggestionsIn } from './weekly-suggestion-rules.ts'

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
  /** most viewed first; empty when no product view is recorded for that week */
  readonly topProducts: readonly { readonly name: string; readonly views: number }[]
  /** null: no page view from social media is recorded for that week */
  readonly socialViews: number | null
}

/** What depends on who is reading: only inquiries the recipient may open. */
interface Own {
  /** null: the recipient cannot open inquiries */
  readonly inquiries: { readonly total: number; readonly replied: number; readonly medianSeconds: number | null } | null
  /** social views and top products are for the owner only */
  readonly owner: boolean
  /** may open the quotes list */
  readonly quotes: boolean
  readonly suggestions: readonly WeeklySuggestion[]
}

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`

function duration(seconds: number, english: boolean): string {
  if (seconds >= 3600) {
    const hours = Math.round(seconds / 360) / 10
    return english ? count(hours, 'hour') : `${hours} 小时`
  }
  const minutes = Math.max(1, Math.ceil(seconds / 60))
  return english ? count(minutes, 'minute') : `${minutes} 分钟`
}

/** The lines that are left out when there is nothing recorded for them. */
function details(m: Metrics, own: Own, english: boolean): string {
  const lines: string[] = []
  const q = own.inquiries
  if (q && q.medianSeconds !== null) {
    const time = duration(q.medianSeconds, english)
    lines.push(
      english
        ? `First response time (median): ${time}, ${q.replied} of ${q.total} replied`
        : `首次响应时间（中位数）：${time}（${q.total} 条中已回复 ${q.replied} 条）`,
    )
  }
  // social views and top products: owner only, like /api/analytics/traffic-sources and /top-products
  if (own.owner && m.socialViews !== null) lines.push(english ? `Page views from social media: ${m.socialViews}` : `来自社媒的浏览：${m.socialViews}`)
  if (own.owner && m.topProducts.length) {
    lines.push(english ? 'Most viewed products' : '热门产品')
    for (const p of m.topProducts) lines.push(english ? `- ${p.name}: ${count(p.views, 'view')}` : `- ${p.name}：${p.views} 次浏览`)
  }
  if (own.suggestions.length) {
    const copy = (english ? en : zhCN).suggestions
    lines.push(copy.title)
    for (const s of own.suggestions) {
      const item = copy.items[s.key]
      lines.push(`- ${item.advice}`, `  ${item.basis.replace('{value}', String(s.value)).replace('{total}', String(s.total))}`)
    }
  }
  return lines.map((line) => `\n${line}`).join('')
}

const text = (name: string, week: string, m: Metrics, own: Own, english: boolean) => {
  const quotes = own.quotes ? `\n${english ? 'Accepted quotes: ' : '已接受报价：'}${m.acceptedQuotes}` : ''
  const inquiries = own.inquiries ? `\n${english ? 'New inquiries: ' : '新询盘：'}${own.inquiries.total}` : ''
  return english
    ? {
        subject: `Weekly report: ${name}, week of ${week}`,
        text: `Week of ${week} (7 days)${inquiries}\nSite visitors: ${m.visitors ?? 'not collected'}${quotes}${details(m, own, english)}`,
      }
    : {
        subject: `经营周报：${name}，${week} 当周`,
        text: `${week} 起的 7 天${inquiries}\n网站访客：${m.visitors ?? '未采集'}${quotes}${details(m, own, english)}`,
      }
}

/** Read in the recipient's own member transaction, so they get only what they may open. */
async function readOwn(tx: Tx, due: Due, now: Date): Promise<Own> {
  const can = await tx.query<{ ok: boolean; quotes: boolean; owner: boolean }>(
    `SELECT app_member_can($1::uuid, 'inquiry.view', 'read') AS ok, app_member_can($1::uuid, 'quote.create', 'read') AS quotes,
            coalesce(app_member_role($1::uuid, app_user_id()) = 'OWNER', false) AS owner`,
    [due.id],
  )
  const inquiries = can.rows[0]?.ok
    ? await tx.query<NonNullable<Own['inquiries']> & Record<string, unknown>>(
        `WITH w AS (SELECT $2::date::timestamp AT TIME ZONE $3 AS lo, ($2::date + 7)::timestamp AT TIME ZONE $3 AS hi)
         SELECT count(*)::int AS total, count(first_replied_at)::int AS replied,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_replied_at - received_at)::float8) AS "medianSeconds"
           FROM inquiry i, w
          WHERE tenant_id = $1 AND NOT is_test AND status <> 'SPAM' AND received_at >= w.lo AND received_at < w.hi
            AND ${visibleInquirySql('i')}`,
        [due.id, due.week_start, due.tz],
      )
    : null
  return {
    inquiries: inquiries?.rows[0] ?? null,
    owner: can.rows[0]?.owner === true,
    quotes: can.rows[0]?.quotes === true,
    suggestions: await weeklySuggestionsIn(tx, due.id, now),
  }
}

/** Claims this week's report, builds it from the workspace's own records and mails it. Without a mail service it is
 *  recorded as not sent. Returns mails accepted. */
async function sendOne(db: Db, due: Due, mail: boolean, now: Date): Promise<{ sent: number; failed: number }> {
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
              (SELECT count(*)::int FROM quote, w WHERE tenant_id = $1 AND accepted_at >= w.lo AND accepted_at < w.hi) AS "acceptedQuotes",
              (SELECT coalesce(json_agg(json_build_object('name', t.name, 'views', t.views) ORDER BY t.views DESC, t.name), '[]'::json)
                 FROM (SELECT p.name_zh AS name, count(*)::int AS views
                         FROM analytics_event e
                         JOIN product p ON p.tenant_id = e.tenant_id AND p.id = e.product_id, w
                        WHERE e.tenant_id = $1 AND e.event_type = 'PRODUCT_VIEW' AND e.occurred_at >= w.lo AND e.occurred_at < w.hi
                        GROUP BY p.id, p.name_zh
                        ORDER BY views DESC, p.name_zh
                        LIMIT 3) t) AS "topProducts",
              (SELECT NULLIF(count(*)::int, 0) FROM analytics_event, w WHERE tenant_id = $1 AND event_type = 'PAGE_VIEW'
                  AND channel = 'SOCIAL' AND occurred_at >= w.lo AND occurred_at < w.hi) AS "socialViews"`,
      [due.id, due.week_start, due.tz],
    )
    const recipients = await tx.query<{ userId: string; email: string; locale: string }>(
      `SELECT u.id AS "userId", u.email, u.preferred_locale AS locale
         FROM membership m JOIN user_account u ON u.id = m.user_id
        WHERE m.tenant_id = $1 AND m.status = 'ACTIVE' AND u.email IS NOT NULL
          AND (m.role = 'OWNER' OR EXISTS (SELECT 1 FROM weekly_report_recipient r WHERE r.tenant_id = m.tenant_id AND r.user_id = m.user_id))`,
      [due.id],
    )
    return { reportId: report.rows[0].id, metrics: metrics.rows[0] as Metrics, recipients: recipients.rows }
  })
  if (!claim) return { sent: 0, failed: 0 }

  // all read before the first mail goes out; one recipient whose read fails is skipped, the others still get theirs
  const messages: { email: string; subject: string; text: string }[] = []
  let unread = 0
  for (const r of mail ? claim.recipients : []) {
    try {
      const own = await db.asTenant({ tenantId: due.id, userId: r.userId, actor: 'MEMBER', readOnly: true }, (tx) => readOwn(tx, due, now))
      messages.push({ email: r.email, ...text(due.name, due.week_start, claim.metrics, own, r.locale !== 'zh-CN') })
    } catch (error) {
      unread++
      console.error(`weekly report for ${due.id}: reading for a recipient failed`, error)
    }
  }
  const results = await Promise.all(messages.map((message) => sendMail(message)))
  const sent = results.filter(Boolean).length
  const failed = results.length - sent + unread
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
            ? `${failed} of ${results.length + unread} recipients did not get the mail`
            : sent
              ? null
              : 'not sent: no recipient has an email address',
      ],
    ),
  )
  return { sent, failed }
}

/** G1-06: analytics_event is partitioned by month and only this job keeps the coming months ready. */
async function prepareEventMonths(db: Db): Promise<void> {
  try {
    await db.asSystem({ workflowKey: WORKFLOW, runId: 'partitions' }, (tx) => tx.query('SELECT analytics_event_ensure_partitions(2)'))
  } catch (error) {
    console.error('preparing page view storage for the coming months failed', error)
  }
}

/** Sends every enabled workspace the report for last week, once. Safe to run as often as you like. */
export async function sendDueWeeklyReports(db: Db, now = new Date()): Promise<{ sent: number; failed: number; mail: boolean }> {
  // I5-04：过期的个人数据文件也由这个每小时任务删掉，不依赖有人打开页面
  await db.asSystem({ workflowKey: 'dsar.export_purge', runId: 'hourly' }, (tx) => tx.query('SELECT app_purge_dsar_export_files()'))
  await prepareEventMonths(db)
  const mail = isVerificationMailConfigured()
  const due = await db.asSystem({ workflowKey: WORKFLOW, runId: 'scan' }, async (tx) => {
    const res = await tx.query<Due & Record<string, unknown>>(
      `SELECT t.id, t.display_name_zh AS name, t.time_zone AS tz,
              to_char(date_trunc('week', $1::timestamptz AT TIME ZONE t.time_zone) - interval '7 days', 'YYYY-MM-DD') AS week_start
         FROM tenant t
        WHERE t.status = 'ACTIVE'
          AND extract(isodow FROM $1::timestamptz AT TIME ZONE t.time_zone) = 1
          AND extract(hour FROM $1::timestamptz AT TIME ZONE t.time_zone) >= $2
          -- a workspace created since this week began did not exist in the reported week
          AND NOT (t.created_at >= date_trunc('week', $1::timestamptz AT TIME ZONE t.time_zone) AT TIME ZONE t.time_zone
                   AND t.created_at <= $1::timestamptz)
          AND NOT EXISTS (SELECT 1 FROM notification_pref p
                           WHERE p.tenant_id = t.id AND p.user_id IS NULL AND p.event_type = 'weekly.report' AND p.channels = '{}'::text[])`,
      [now.toISOString(), SEND_HOUR],
    )
    return res.rows
  })
  const total = { sent: 0, failed: 0, mail }
  for (const tenant of due) {
    // one workspace failing must not stop the others
    const result = await sendOne(db, tenant, mail, now).catch((error: unknown) => {
      console.error(`weekly report for ${tenant.id} failed`, error)
      return { sent: 0, failed: 1 }
    })
    total.sent += result.sent
    total.failed += result.failed
  }
  return total
}
