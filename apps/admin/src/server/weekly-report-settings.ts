// #124 / G4-04: who receives the weekly report and whether it is switched on, plus a test email built from the last
// seven days of the workspace's own records. Recipients are workspace members only; owners always receive it.
import { AppError } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import { z } from 'zod'
import type { AdminSession } from '@/server/session'
import { sendMail } from '@/server/verification-mail'

export const weeklyReportSchema = z.strictObject({
  enabled: z.boolean(),
  locale: z.enum(['zh-CN', 'en']),
  recipients: z.array(z.email().max(254)).max(20),
})
export type WeeklyReportInput = z.infer<typeof weeklyReportSchema>

const EVENT = 'weekly.report'

async function assertManager(tx: Queryable, { tenantId }: AdminSession): Promise<void> {
  const res = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'member.manage', 'write') AS allowed`, [tenantId])
  if (res.rows[0]?.allowed !== true) throw new AppError('forbidden', 'only owners and admins manage the weekly report')
}

type Member = { user_id: string; email: string; role: string; added: boolean }

async function members(tx: Queryable, tenantId: string): Promise<readonly Member[]> {
  const res = await tx.query<Member>(
    `SELECT m.user_id, lower(u.email) AS email, m.role, r.id IS NOT NULL AS added
       FROM membership m JOIN user_account u ON u.id = m.user_id
       LEFT JOIN weekly_report_recipient r ON r.tenant_id = m.tenant_id AND r.user_id = m.user_id
      WHERE m.tenant_id = $1 AND m.status = 'ACTIVE'
      ORDER BY (m.role = 'OWNER') DESC, lower(u.email)`,
    [tenantId],
  )
  return res.rows
}

/** Members matching the given addresses; refuses any address that is not a member's. */
function pick(all: readonly Member[], emails: readonly string[]): readonly Member[] {
  return emails.map((email) => {
    const member = all.find((m) => m.email === email.toLowerCase())
    if (!member) throw new AppError('validation_failed', 'recipients must be members of this workspace')
    return member
  })
}

async function readConfig(tx: Queryable, tenantId: string) {
  const pref = await tx.query<{ off: boolean }>(
    `SELECT channels = '{}'::text[] AS off FROM notification_pref WHERE tenant_id = $1 AND user_id IS NULL AND event_type = $2`,
    [tenantId, EVENT],
  )
  return {
    enabled: pref.rows[0]?.off !== true,
    recipients: (await members(tx, tenantId)).filter((m) => m.role === 'OWNER' || m.added).map((m) => m.email),
  }
}

const ctx = (s: AdminSession) => ({ tenantId: s.tenantId, userId: s.userId, actor: 'MEMBER' as const })

export async function readWeeklyReportConfig(db: Db, session: AdminSession) {
  return db.asTenant(ctx(session), async (tx) => {
    await assertManager(tx, session)
    return readConfig(tx, session.tenantId)
  })
}

export async function saveWeeklyReportConfig(db: Db, session: AdminSession, input: WeeklyReportInput) {
  return db.asTenant(ctx(session), async (tx) => {
    await assertManager(tx, session)
    const { tenantId, userId } = session
    const extra = pick(await members(tx, tenantId), input.recipients)
      .filter((m) => m.role !== 'OWNER')
      .map((m) => m.user_id)
    await tx.query('DELETE FROM weekly_report_recipient WHERE tenant_id = $1 AND NOT (user_id = ANY ($2::uuid[]))', [tenantId, extra])
    await tx.query(
      `INSERT INTO weekly_report_recipient (tenant_id, user_id, added_by) SELECT $1, x, $3 FROM unnest($2::uuid[]) x
       ON CONFLICT (tenant_id, user_id) DO NOTHING`,
      [tenantId, extra, userId],
    )
    await tx.query(
      `INSERT INTO notification_pref (tenant_id, event_type, channels, updated_by) VALUES ($1, $2, $3::text[], $4)
       ON CONFLICT (tenant_id, user_id, event_type) DO UPDATE SET channels = EXCLUDED.channels, updated_by = EXCLUDED.updated_by`,
      [tenantId, EVENT, input.enabled ? ['EMAIL'] : [], userId],
    )
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES ($1, 'USER', $2, 'weekly_report.settings_saved', 'tenant', $1)`,
      [tenantId, userId],
    )
    return readConfig(tx, tenantId)
  })
}

export async function sendTestWeeklyReport(db: Db, session: AdminSession, input: WeeklyReportInput) {
  const { summary, to } = await db.asTenant(ctx(session), async (tx) => {
    await assertManager(tx, session)
    const chosen = pick(await members(tx, session.tenantId), input.recipients)
    const res = await tx.query<{ from: string; to: string; inquiries: number; visitors: number | null; quotes: number }>(
      `SELECT to_char((now() AT TIME ZONE 'UTC') - interval '7 days', 'YYYY-MM-DD') AS "from",
              to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "to",
              (SELECT count(*)::int FROM inquiry WHERE tenant_id = $1 AND created_at >= now() - interval '7 days') AS inquiries,
              (SELECT CASE WHEN count(*) = 0 THEN NULL
                           ELSE count(DISTINCT visitor_hash) FILTER (WHERE occurred_at >= now() - interval '7 days')::int END
                 FROM analytics_event WHERE tenant_id = $1 AND event_type = 'PAGE_VIEW') AS visitors,
              (SELECT count(*)::int FROM quote WHERE tenant_id = $1 AND accepted_at >= now() - interval '7 days') AS quotes`,
      [session.tenantId],
    )
    const row = res.rows[0]
    return {
      to: [...new Set(chosen.map((m) => m.email))],
      summary: {
        periodLabel: `${row?.from} ~ ${row?.to}`,
        inquiriesCount: row?.inquiries ?? 0,
        visitorsCount: row?.visitors ?? null,
        quoteConversionsCount: row?.quotes ?? 0,
      },
    }
  })
  if (to.length === 0) throw new AppError('validation_failed', 'add a recipient first')

  const en = input.locale === 'en'
  const visitors = summary.visitorsCount ?? (en ? 'not collected' : '未采集')
  const text = en
    ? `Test weekly report ${summary.periodLabel}\nNew inquiries: ${summary.inquiriesCount}\nSite visitors: ${visitors}\nAccepted quotes: ${summary.quoteConversionsCount}`
    : `周报测试 ${summary.periodLabel}\n新询盘：${summary.inquiriesCount}\n网站访客：${visitors}\n已接受报价：${summary.quoteConversionsCount}`
  const sent = await Promise.all(to.map((email) => sendMail({ email, subject: en ? 'Test weekly report' : '周报测试邮件', text })))
  const deliveredCount = sent.filter(Boolean).length
  return deliveredCount === 0
    ? { delivered: false, mailChannelConnected: false, summary }
    : { delivered: true, deliveredCount, sentAt: new Date().toISOString(), summary }
}
