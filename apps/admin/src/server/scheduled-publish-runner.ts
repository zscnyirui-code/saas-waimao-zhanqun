// C6-10: one pass of the scheduled publish runner. Run by apps/admin/scripts/run-scheduled-publishes.ts with the
// worker database login; the publish itself is done by the running admin app (see the internal route).
// Relative and package imports only: the script runs under plain node.
import type { Db } from '@platform/db'
import { sendMail } from './verification-mail.ts'

const WORKFLOW = 'c6.scheduled_publish'
/** Past this, a schedule is not published late any more. */
export const MISSED_AFTER_MS = 24 * 60 * 60 * 1000
/** A claimed row this old was interrupted; it is reported, never published a second time. */
const INTERRUPTED_AFTER_MS = 15 * 60 * 1000

export type PublishAttempt =
  | { readonly kind: 'published'; readonly versionNumber: number }
  | { readonly kind: 'blocked'; readonly code: 'legal' | 'quality' | 'forbidden' | 'precondition'; readonly detail: string }

export interface ScheduledPublishJob {
  readonly id: string
  readonly tenantId: string
  readonly userId: string
}

export interface RunnerResult {
  readonly published: number
  readonly notPublished: number
}

interface Row extends ScheduledPublishJob {
  readonly scheduledAt: string
  readonly timeZone: string
}

interface Outcome {
  readonly status: 'PUBLISHED' | 'BLOCKED' | 'FAILED' | 'MISSED'
  readonly code: string | null
  readonly detail: string | null
  readonly versionNumber: number | null
}

const COLUMNS = `id, tenant_id AS "tenantId", requested_by AS "userId", scheduled_at::text AS "scheduledAt", time_zone AS "timeZone"`

const REASONS: Readonly<Record<string, readonly [en: string, zh: string]>> = {
  legal: ['the current agreements have to be accepted first', '需要先确认最新协议'],
  quality: ['the quality checks did not pass', '质检未通过'],
  forbidden: ['the person who scheduled it may no longer publish', '排期人已没有发布权限'],
  precondition: ['the site is not ready to publish', '网站尚不具备发布条件'],
  frozen: ['the site is frozen by the platform', '站点已被平台冻结'],
  paused: ['publishing is paused by the stop switch', '发布已被停止开关暂停'],
  workspace_unavailable: ['the workspace is not active', '工作区当前不可用'],
  missed: ['the server could not run it within 24 hours of the chosen time', '服务器在预定时间后 24 小时内未能执行'],
  interrupted: ['the run was interrupted; check the release history before publishing again', '执行中断，请先查看发布历史再决定是否重新发布'],
  unknown: ['the run failed; check the release history before publishing again', '执行失败，请先查看发布历史再决定是否重新发布'],
}

/** Writes the outcome once, audits it and tells the owners, the admins who booked it and nobody else. */
async function finish(db: Db, row: Row, outcome: Outcome, now: Date): Promise<boolean> {
  const recipients = await db.asSystem({ workflowKey: WORKFLOW, runId: row.id, tenantId: row.tenantId }, async (tx) => {
    const done = await tx.query(
      `UPDATE scheduled_publish
          SET status = $3, reason_code = $4, reason_detail = left($5, 1000), version_number = $6, finished_at = $7, updated_at = $7
        WHERE tenant_id = $1 AND id = $2 AND status = 'RUNNING' RETURNING id`,
      [row.tenantId, row.id, outcome.status, outcome.code, outcome.detail, outcome.versionNumber, now.toISOString()],
    )
    if (!done.rows[0]) return null
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, diff)
       VALUES ($1, 'SYSTEM', $2, $3, 'scheduled_publish', $4, $5::jsonb)`,
      [
        row.tenantId,
        row.userId,
        `site.scheduled_publish.${outcome.status.toLowerCase()}`,
        row.id,
        JSON.stringify({ scheduledBy: row.userId, scheduledAt: row.scheduledAt, reason: outcome.code, version: outcome.versionNumber }),
      ],
    )
    // Success is visible on the releases page and in the audit log; only a publish that did not happen is pushed.
    if (outcome.status === 'PUBLISHED') return []
    const who = `FROM membership m JOIN user_account u ON u.id = m.user_id
      WHERE m.tenant_id = $1 AND m.status = 'ACTIVE' AND (m.role = 'OWNER' OR (m.user_id = $2 AND m.role = 'ADMIN'))`
    await tx.query(
      `INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, dedupe_key, status, event_type)
       SELECT $1, m.user_id, 'IN_APP', 'site.scheduled_publish', jsonb_build_object('scheduleId', $3::text, 'reason', $4::text),
              'scheduled_publish:' || $3::text || ':' || m.user_id::text, 'DELIVERED', 'site.scheduled_publish' ${who}
       ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
      [row.tenantId, row.userId, row.id, outcome.code],
    )
    const mails = await tx.query<{ email: string; locale: string }>(`SELECT u.email, u.preferred_locale AS locale ${who} AND u.email IS NOT NULL`, [
      row.tenantId,
      row.userId,
    ])
    return mails.rows
  })
  if (recipients === null) return false
  const reason = REASONS[outcome.code ?? 'unknown'] ?? REASONS.unknown
  await Promise.all(
    recipients.map((r) => {
      const en = r.locale !== 'zh-CN'
      const when = new Intl.DateTimeFormat(en ? 'en' : 'zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone: row.timeZone }).format(
        new Date(row.scheduledAt),
      )
      return sendMail({
        email: r.email,
        subject: en ? 'Your scheduled publish did not go out' : '定时发布未执行',
        text: en
          ? `The publish scheduled for ${when} (${row.timeZone}) was not carried out: ${reason?.[0]}.\nYour live site was not changed by it. See Site > Releases.`
          : `原定 ${when}（${row.timeZone}）的发布未执行：${reason?.[1]}。\n线上网站没有因此改变。请到“网站 > 发布”查看。`,
      }).catch(() => false)
    }),
  )
  return true
}

/** Why a claimed publish must not even be attempted, or null. */
async function blocker(db: Db, row: Row): Promise<string | null> {
  return db.asSystem({ workflowKey: WORKFLOW, runId: row.id, tenantId: row.tenantId }, async (tx) => {
    const res = await tx.query<{ status: string; siteStatus: string | null; paused: string | null; role: string | null }>(
      `SELECT t.status, t.site_status AS "siteStatus", app_automation_paused_by(t.id, 'site.publish') AS paused,
              (SELECT m.role FROM membership m WHERE m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE') AS role
         FROM tenant t WHERE t.id = $1`,
      [row.tenantId, row.userId],
    )
    const t = res.rows[0]
    if (!t || (t.status !== 'ACTIVE' && t.status !== 'ONBOARDING')) return 'workspace_unavailable'
    if (t.siteStatus === 'FROZEN') return 'frozen'
    if (t.paused) return 'paused'
    if (t.role !== 'OWNER' && t.role !== 'ADMIN') return 'forbidden'
    return null
  })
}

/**
 * One pass. Safe with any number of workers: a row is claimed by exactly one of them (PENDING -> RUNNING).
 * The caller makes sure the publisher is reachable first, so a stopped admin app leaves rows pending (published late).
 */
export async function runDueScheduledPublishes(
  db: Db,
  publish: (job: ScheduledPublishJob) => Promise<PublishAttempt>,
  clock: () => Date = () => new Date(),
): Promise<RunnerResult> {
  let published = 0
  let notPublished = 0
  const system = { workflowKey: WORKFLOW, runId: 'scan' }

  const stale = await db.asSystem(system, async (tx) => {
    const res = await tx.query<Row & Record<string, unknown>>(`SELECT ${COLUMNS} FROM scheduled_publish WHERE status = 'RUNNING' AND started_at < $1`, [
      new Date(clock().getTime() - INTERRUPTED_AFTER_MS).toISOString(),
    ])
    return res.rows
  })
  for (const row of stale) {
    if (await finish(db, row, { status: 'FAILED', code: 'interrupted', detail: null, versionNumber: null }, clock())) notPublished += 1
  }

  for (let i = 0; i < 50; i += 1) {
    const now = clock()
    const row = await db.asSystem(system, async (tx) => {
      const res = await tx.query<Row & Record<string, unknown>>(
        `UPDATE scheduled_publish SET status = 'RUNNING', started_at = $1, updated_at = $1
          WHERE id = (SELECT id FROM scheduled_publish WHERE status = 'PENDING' AND scheduled_at <= $1
                       ORDER BY scheduled_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
            AND status = 'PENDING'
          RETURNING ${COLUMNS}`,
        [now.toISOString()],
      )
      return res.rows[0] ?? null
    })
    if (!row) break

    let outcome: Outcome
    try {
      const late = now.getTime() - new Date(row.scheduledAt).getTime() > MISSED_AFTER_MS
      const stop = late ? 'missed' : await blocker(db, row)
      if (stop) {
        outcome = { status: late ? 'MISSED' : 'BLOCKED', code: stop, detail: null, versionNumber: null }
      } else {
        const attempt = await publish(row)
        outcome =
          attempt.kind === 'published'
            ? { status: 'PUBLISHED', code: null, detail: null, versionNumber: attempt.versionNumber }
            : { status: 'BLOCKED', code: attempt.code, detail: attempt.detail, versionNumber: null }
      }
    } catch (error) {
      console.error(`scheduled publish ${row.id} failed`, error instanceof Error ? error.message : error)
      outcome = { status: 'FAILED', code: 'unknown', detail: null, versionNumber: null }
    }
    await finish(db, row, outcome, clock())
    if (outcome.status === 'PUBLISHED') published += 1
    else notPublished += 1
  }
  return { published, notPublished }
}

export async function recordRunnerHeartbeat(db: Db, now = new Date()): Promise<void> {
  await db.asSystem({ workflowKey: WORKFLOW, runId: 'heartbeat' }, (tx) =>
    tx.query(
      `INSERT INTO publish_runner_heartbeat (id, last_run_at) VALUES (true, $1)
       ON CONFLICT (id) DO UPDATE SET last_run_at = EXCLUDED.last_run_at`,
      [now.toISOString()],
    ),
  )
}
