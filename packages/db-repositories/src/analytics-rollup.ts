// G1：只把已落库的 PAGE_VIEW 重算为单租户、单 UTC 日的总数。没有采集、定时或分区维护入口。
import { AppError, isoDateSchema } from '@platform/core'
import { DB_ENTRIES, type Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

const WORKFLOW = 'analytics.pageviews_daily'

export async function rollupStoredPageviewsForUtcDay(db: Db, input: { tenantId: string; utcDay: string; runId: string }): Promise<{ pageviews: string }> {
  // connectFromEnv 的可用角色来自已核对的登录身份；不要把运营台或本机全功能入口当成 worker。
  const workerRoles = DB_ENTRIES.worker.roles
  if (db.roles.length !== workerRoles.length || !workerRoles.every((role) => db.roles.includes(role))) {
    throw new AppError('forbidden', '统计汇总只能使用 worker 数据库入口')
  }
  const tenantId = assertUuidInput(input.tenantId, 'tenantId')
  const day = isoDateSchema.safeParse(input.utcDay)
  if (!day.success || day.data.startsWith('0000')) throw new AppError('invalid_input', 'utcDay 必须是有效的 YYYY-MM-DD 日期')
  if (typeof input.runId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.runId)) throw new AppError('invalid_input', 'runId 格式不正确')

  return db.asSystem({ tenantId, workflowKey: WORKFLOW, runId: input.runId }, async (tx) => {
    // 锁和读取必须分两条语句：等待同租户同日的前次汇总提交后，再取 READ COMMITTED 快照。
    await tx.query('SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1::text, 0))', [`${WORKFLOW}:${tenantId}:${day.data}`])
    // 与 0800 的 DROP 分区互斥，但不锁住其他租户的汇总或事件写入。只锁父表，不直接读取未授权的子表。
    await tx.query('LOCK TABLE ONLY public.analytics_event IN ACCESS SHARE MODE')
    const result = await tx.query<{ pageviews: string }>(
      `WITH eligible AS (
         SELECT $2::date AS day
          WHERE $2::date < (statement_timestamp() AT TIME ZONE 'UTC')::date
            AND $2::date >= (date_trunc('month', statement_timestamp() AT TIME ZONE 'UTC') - interval '13 months')::date
            AND EXISTS (
              SELECT 1 FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
               WHERE i.inhparent = 'public.analytics_event'::regclass AND NOT i.inhdetachpending
                 AND c.relnamespace = 'public'::regnamespace AND c.relispartition
                 AND c.relname = 'analytics_event_' || to_char($2::date, 'YYYY_MM')
            )
       ), measured AS (
         SELECT day, (SELECT count(*) FROM public.analytics_event
                       WHERE tenant_id = $1::uuid AND event_type = 'PAGE_VIEW'
                         AND occurred_at >= (day::timestamp AT TIME ZONE 'UTC')
                         AND occurred_at < ((day + 1)::timestamp AT TIME ZONE 'UTC')) AS pageviews
           FROM eligible
       ), stored AS (
         INSERT INTO public.analytics_daily AS dest (tenant_id, day, metric, dimension, dimension_value, value)
         SELECT $1::uuid, day, 'PAGEVIEWS', 'TOTAL', '', pageviews FROM measured
         ON CONFLICT (tenant_id, day, metric, dimension, dimension_value)
         DO UPDATE SET value = EXCLUDED.value WHERE dest.value IS DISTINCT FROM EXCLUDED.value
       )
       SELECT pageviews::text FROM measured`,
      [tenantId, day.data],
    )
    const row = result.rows[0]
    if (!row) throw new AppError('precondition_failed', '仅可汇总已结束、在明细保留期内且源分区仍在的 UTC 日期')
    return { pageviews: row.pageviews }
  })
}
