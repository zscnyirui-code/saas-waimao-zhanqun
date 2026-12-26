// C6-10: booking, moving, cancelling and listing scheduled publishes (the run itself is scheduled-publish-runner.ts).
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { z } from 'zod'
import { type ScheduleValidationReason, validateScheduledWindow } from '@/app/site/releases/release-schedule'
import type { AdminSession } from '@/server/session'

/** The runner beats once a minute; older than this and no new schedule is accepted. */
export const RUNNER_STALE_AFTER_MS = 10 * 60 * 1000
const MAX_PENDING = 5

const day = z.string().max(10)
const time = z.string().max(5)

export const scheduledPublishBodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), date: day, time, locale: z.enum(['en', 'zh-CN']), note: z.string().trim().max(200).optional() }).strict(),
  z.object({ action: z.literal('move'), id: z.uuid(), date: day, time }).strict(),
  z.object({ action: z.literal('cancel'), id: z.uuid() }).strict(),
])

export type ScheduledPublishInput = z.infer<typeof scheduledPublishBodySchema>

export interface ScheduledPublishItem {
  readonly id: string
  readonly scheduledAt: string
  readonly status: 'PENDING' | 'RUNNING' | 'PUBLISHED' | 'CANCELLED' | 'BLOCKED' | 'FAILED' | 'MISSED'
  readonly reasonCode: string | null
  readonly reasonDetail: string | null
  readonly note: string | null
  readonly versionNumber: number | null
  readonly scheduledBy: string
}

export interface ScheduledPublishView {
  readonly timeZone: string
  readonly runnerAlive: boolean
  readonly runnerLastRunAt: string | null
  readonly canManage: boolean
  readonly items: readonly ScheduledPublishItem[]
}

export type ScheduledPublishOutcome =
  | { readonly ok: true; readonly view: ScheduledPublishView }
  | { readonly ok: false; readonly code: ScheduleValidationReason | 'runner_unavailable' | 'too_many' | 'not_pending' }

async function workspace(tx: Tx, userId: string): Promise<{ timeZone: string; role: string; lastRunAt: Date | null }> {
  const res = await tx.query<{ timeZone: string; role: string; lastRunAt: Date | null }>(
    `SELECT t.time_zone AS "timeZone", app_member_role(t.id, $1::uuid) AS role,
            (SELECT h.last_run_at FROM publish_runner_heartbeat h) AS "lastRunAt"
       FROM tenant t WHERE t.id = app_tenant_id()`,
    [userId],
  )
  const row = res.rows[0]
  if (!row?.role) throw new AppError('forbidden', 'not a member of this workspace')
  return row
}

const alive = (lastRunAt: Date | null, now: Date) => lastRunAt !== null && now.getTime() - new Date(lastRunAt).getTime() <= RUNNER_STALE_AFTER_MS

async function view(tx: Tx, userId: string, now: Date): Promise<ScheduledPublishView> {
  const ws = await workspace(tx, userId)
  const rows = await tx.query<ScheduledPublishItem & { scheduledAt: Date } & Record<string, unknown>>(
    `SELECT s.id, s.scheduled_at AS "scheduledAt", s.status, s.reason_code AS "reasonCode", s.reason_detail AS "reasonDetail",
            s.note, s.version_number AS "versionNumber",
            coalesce(nullif(u.display_name, ''), u.email, u.phone, '') AS "scheduledBy"
       FROM scheduled_publish s LEFT JOIN user_account u ON u.id = s.requested_by
      WHERE s.tenant_id = app_tenant_id()
      ORDER BY (s.status IN ('PENDING', 'RUNNING')) DESC, s.scheduled_at DESC, s.id
      LIMIT 20`,
  )
  return {
    timeZone: ws.timeZone,
    runnerAlive: alive(ws.lastRunAt, now),
    runnerLastRunAt: ws.lastRunAt ? new Date(ws.lastRunAt).toISOString() : null,
    canManage: ws.role === 'OWNER' || ws.role === 'ADMIN',
    items: rows.rows.map((row) => ({ ...row, scheduledAt: new Date(row.scheduledAt).toISOString() })),
  }
}

export async function readScheduledPublishes(db: Db, session: AdminSession, now = new Date()): Promise<ScheduledPublishView> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) => view(tx, session.userId, now))
}

async function audit(tx: Tx, userId: string, action: string, id: string, diff: Record<string, unknown>): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES (app_tenant_id(), 'USER', $1, $2, 'scheduled_publish', $3, $4::jsonb)`,
    [userId, action, id, JSON.stringify(diff)],
  )
}

export async function changeScheduledPublish(db: Db, session: AdminSession, input: ScheduledPublishInput, now = new Date()): Promise<ScheduledPublishOutcome> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx): Promise<ScheduledPublishOutcome> => {
    const ws = await workspace(tx, session.userId)
    const allowed = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'site.publish', 'write') AS allowed`)
    if ((ws.role !== 'OWNER' && ws.role !== 'ADMIN') || allowed.rows[0]?.allowed !== true) {
      throw new AppError('forbidden', 'only an owner or admin can schedule a publish')
    }

    if (input.action === 'cancel') {
      const res = await tx.query(
        `UPDATE scheduled_publish SET status = 'CANCELLED', changed_by = $2, updated_at = $3
          WHERE tenant_id = app_tenant_id() AND id = $1 AND status = 'PENDING' RETURNING id`,
        [input.id, session.userId, now.toISOString()],
      )
      if (!res.rows[0]) return { ok: false, code: 'not_pending' }
      await audit(tx, session.userId, 'site.scheduled_publish.cancel', input.id, {})
      return { ok: true, view: await view(tx, session.userId, now) }
    }

    if (!alive(ws.lastRunAt, now)) return { ok: false, code: 'runner_unavailable' }
    const window = validateScheduledWindow({ date: input.date, time: input.time, timeZone: ws.timeZone, nowMs: now.getTime() })
    if (!window.ok) return { ok: false, code: window.reasonCode }

    if (input.action === 'move') {
      const res = await tx.query(
        `UPDATE scheduled_publish SET scheduled_at = $2, time_zone = $3, changed_by = $4, updated_at = $5
          WHERE tenant_id = app_tenant_id() AND id = $1 AND status = 'PENDING' RETURNING id`,
        [input.id, window.scheduledAtIso, window.timeZone, session.userId, now.toISOString()],
      )
      if (!res.rows[0]) return { ok: false, code: 'not_pending' }
      await audit(tx, session.userId, 'site.scheduled_publish.move', input.id, { scheduledAt: window.scheduledAtIso })
    } else {
      // one booking at a time per workspace, so the cap holds under concurrent requests
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('scheduled_publish:' || app_tenant_id()::text, 0))`)
      const count = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM scheduled_publish WHERE tenant_id = app_tenant_id() AND status = 'PENDING'`)
      if ((count.rows[0]?.n ?? 0) >= MAX_PENDING) return { ok: false, code: 'too_many' }
      const res = await tx.query<{ id: string }>(
        `INSERT INTO scheduled_publish (tenant_id, requested_by, scheduled_at, time_zone, locale, note, created_at, updated_at)
         VALUES (app_tenant_id(), $1, $2, $3, $4, $5, $6, $6) RETURNING id`,
        [session.userId, window.scheduledAtIso, window.timeZone, input.locale, input.note || null, now.toISOString()],
      )
      await audit(tx, session.userId, 'site.scheduled_publish.create', res.rows[0]?.id ?? '', { scheduledAt: window.scheduledAtIso })
    }
    return { ok: true, view: await view(tx, session.userId, now) }
  })
}
