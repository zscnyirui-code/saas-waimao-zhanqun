// C6-10: one pass of the scheduled publish runner. Run by apps/admin/scripts/run-scheduled-publishes.ts with the
// worker database login; the publish itself is done by the running admin app (see the internal route).
// Relative and package imports only: the script runs under plain node.
import type { Db } from '@platform/db'
import { sweepNotifications } from './notification-sweep.ts'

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

/** Writes the outcome once and audits it. A publish that did not happen is announced by the database (1353). */
async function finish(db: Db, row: Row, outcome: Outcome, now: Date): Promise<boolean> {
  return db.asSystem({ workflowKey: WORKFLOW, runId: row.id, tenantId: row.tenantId }, async (tx) => {
    const done = await tx.query(
      `UPDATE scheduled_publish
          SET status = $3, reason_code = $4, reason_detail = left($5, 1000), version_number = $6, finished_at = $7, updated_at = $7
        WHERE tenant_id = $1 AND id = $2 AND status = 'RUNNING' RETURNING id`,
      [row.tenantId, row.id, outcome.status, outcome.code, outcome.detail, outcome.versionNumber, now.toISOString()],
    )
    if (!done.rows[0]) return false
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1, 'SYSTEM', NULL, $2, 'scheduled_publish', $3, $4::jsonb)`,
      [
        row.tenantId,
        `site.scheduled_publish.${outcome.status.toLowerCase()}`,
        row.id,
        JSON.stringify({ scheduledBy: row.userId, scheduledAt: row.scheduledAt, reason: outcome.code, version: outcome.versionNumber }),
      ],
    )
    return true
  })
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
  // the merchant should hear about it now, not at the next hourly run
  if (notPublished) await sweepNotifications(db).catch((error) => console.error('notification sweep failed', error instanceof Error ? error.message : error))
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
