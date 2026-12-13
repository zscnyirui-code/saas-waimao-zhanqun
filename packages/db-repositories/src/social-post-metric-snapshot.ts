// G3-01/G3-05: persist one observation already obtained by the trusted worker. No provider or scheduler here.
import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { type Db, DB_ENTRIES } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

export interface SocialPostMetricSnapshot {
  readonly tenantId: string
  readonly postId: string
  readonly day: string
  readonly fetchedAt: string
  readonly reach: string | null
  readonly engagements: string | null
  readonly clicks: string | null
}
type Status = 'stored' | 'unchanged' | 'not_found'
const max = '9223372036854775807'
function invalid(): never {
  throw new AppError('invalid_input', 'Invalid social metric observation')
}
function count(value: unknown) {
  if (value === null) return null
  if (typeof value !== 'string' || value.length > max.length || !/^(0|[1-9][0-9]*)$/.test(value) || (value.length === max.length && value > max)) invalid()
  return value
}
function utcTimestamp(value: string) {
  if (
    typeof value !== 'string' ||
    value.length !== 24 ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/.test(value) ||
    value.startsWith('0000')
  )
    invalid()
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) invalid()
  return value
}

export async function storeSocialPostMetricSnapshot(db: Db, input: SocialPostMetricSnapshot): Promise<{ status: Status }> {
  const workerRoles = DB_ENTRIES.worker.roles
  if (db.roles.length !== workerRoles.length || !workerRoles.every((role) => db.roles.includes(role))) throw new AppError('forbidden', 'Worker entry required')
  if (!input || typeof input !== 'object') invalid()
  const tenantId = assertUuidInput(input.tenantId, 'tenantId')
  const postId = assertUuidInput(input.postId, 'postId')
  const fetchedAt = utcTimestamp(input.fetchedAt)
  const day = input.day
  if (typeof day !== 'string' || day.length !== 10 || day > fetchedAt.slice(0, 10)) invalid()
  utcTimestamp(`${day}T00:00:00.000Z`)
  const values = [count(input.reach), count(input.engagements), count(input.clicks)]
  return db.asSystem({ tenantId, workflowKey: 'social.metric.snapshot', runId: randomUUID() }, async (tx) => {
    // Lock both existing source rows during this write: no gap between eligibility and insert.
    const check = await tx.query<{ future: boolean }>(
      `SELECT $3::timestamptz > statement_timestamp() AS future
         FROM tenant t JOIN social_post p ON p.tenant_id=t.id
        WHERE t.id=$1::uuid AND t.status='ACTIVE' AND p.id=$2::uuid AND p.status='PUBLISHED'
        FOR SHARE OF t,p`,
      [tenantId, postId, fetchedAt],
    )
    if (!check.rows[0]) return { status: 'not_found' }
    if (check.rows[0].future) invalid()
    const write = await tx.query(
      `INSERT INTO social_post_metric (tenant_id,social_post_id,as_of_date,fetched_at,reach,engagements,clicks)
       VALUES ($1::uuid,$2::uuid,$3::date,$4::timestamptz,$5::bigint,$6::bigint,$7::bigint)
       ON CONFLICT (tenant_id,social_post_id,as_of_date) DO UPDATE
       SET fetched_at=excluded.fetched_at, reach=excluded.reach, engagements=excluded.engagements,
           clicks=excluded.clicks, source_ref=NULL
       WHERE social_post_metric.fetched_at < excluded.fetched_at
       RETURNING id`,
      [tenantId, postId, day, fetchedAt, ...values],
    )
    if (!write.rowCount) return { status: 'unchanged' }
    await insertAuditLog(tx, {
      tenantId,
      actor: { type: 'SYSTEM', id: null },
      action: 'social.metric.store',
      targetType: 'SOCIAL_POST',
      targetId: postId,
      metadata: { day },
    })
    return { status: 'stored' }
  })
}
