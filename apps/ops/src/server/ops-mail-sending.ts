// D3-10 / R-116: a merchant paused for bounce or complaint rate stays paused until platform staff lift it here.
// Merchants have no column grant on the pause (0510), so this platform write is the only way. The database stamps
// sending_resumed_at, after which earlier mails no longer count (1400).

import { AppError, type StaffRole } from '@platform/core'
import type { getOpsDb } from '@/server/db'
import { isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>
type OpsTx = Parameters<Parameters<OpsDb['asPlatform']>[1]>[0]

/** The same roles that warn, freeze and lift on /enforcement. */
const RESUME_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS']

export interface OpsPausedSender {
  readonly tenantId: string
  readonly tenantName: string
  readonly pauseReason: string
  readonly pausedAt: string
  readonly sent: number
  readonly bounced: number
  readonly complained: number
}

/** Counted as d3_record_delivery_event counts: replies of the 30 days before the pause and after the last lift, once per address. */
export async function readPausedSendersInTx(tx: OpsTx): Promise<OpsPausedSender[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT t.id, coalesce(nullif(t.display_name_zh, ''), t.legal_name) AS name, s.sending_pause_reason, s.sending_paused_at,
            c.sent, c.bounced, c.complained
       FROM inquiry_setting s
       JOIN tenant t ON t.id = s.tenant_id
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS sent,
               count(DISTINCT lower(o.to_email)) FILTER (WHERE o.status = 'BOUNCED' AND o.failure_reason = 'bounce:permanent')::int AS bounced,
               count(DISTINCT lower(o.to_email)) FILTER (WHERE o.status = 'COMPLAINED')::int AS complained
          FROM outbound_message o
         WHERE o.tenant_id = s.tenant_id AND o.kind = 'REPLY' AND o.status IN ('SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED')
           AND o.sent_at > greatest(s.sending_paused_at - interval '30 days', s.sending_resumed_at)
      ) c
      WHERE s.sending_paused_at IS NOT NULL AND t.status <> 'CLOSED'
      ORDER BY s.sending_paused_at
      LIMIT 200`,
  )
  return rows.map((r) => ({
    tenantId: String(r.id),
    tenantName: String(r.name),
    pauseReason: String(r.sending_pause_reason),
    pausedAt: new Date(r.sending_paused_at as string | Date).toISOString(),
    sent: Number(r.sent),
    bounced: Number(r.bounced),
    complained: Number(r.complained),
  }))
}

export async function resumeMailSendingInDb(
  db: OpsDb,
  staffId: string,
  body: Readonly<Record<string, unknown>>,
): Promise<{ readonly alreadyResumed: boolean }> {
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (reason.length < 4 || reason.length > 500) throw new AppError('invalid_input', 'reason must be 4 to 500 characters')
  if (typeof body.tenantId !== 'string' || !isValidOpsUuid(body.tenantId)) throw new AppError('invalid_input', 'Invalid tenantId')
  const tenantId = body.tenantId.toLowerCase()
  const staff = await verifyOpsPlatformStaffInDb(db, { staffId, reason, allowedRoles: RESUME_ROLES })

  return db.asPlatform({ staffId: staff.staffId, reason, tenantId }, async (tx) => {
    const tenant = await tx.query('SELECT 1 FROM tenant WHERE id = $1::uuid', [tenantId])
    if (tenant.rows.length === 0) throw new AppError('not_found', 'Tenant not found')
    // the lock d3_record_delivery_event counts under, so an event in flight cannot pause again from the old counts
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('d3_delivery_rate:' || $1::uuid::text, 0))`, [tenantId])
    const found = await tx.query<{ sending_paused_at: Date | string | null; sending_pause_reason: string | null }>(
      'SELECT sending_paused_at, sending_pause_reason FROM inquiry_setting WHERE tenant_id = $1::uuid FOR UPDATE',
      [tenantId],
    )
    const paused = found.rows[0]
    if (!paused?.sending_paused_at) return { alreadyResumed: true }
    await tx.query('UPDATE inquiry_setting SET sending_paused_at = NULL, sending_pause_reason = NULL WHERE tenant_id = $1::uuid', [tenantId])
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata)
       VALUES ($1::uuid, 'STAFF', $2::uuid, 'inquiry.sending_resumed', 'tenant', $1::uuid, $3, $4::jsonb)`,
      [
        tenantId,
        staff.staffId,
        reason,
        JSON.stringify({ pauseReason: paused.sending_pause_reason, pausedAt: new Date(paused.sending_paused_at).toISOString() }),
      ],
    )
    return { alreadyResumed: false }
  })
}
