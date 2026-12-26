#!/usr/bin/env node
// Idempotently rolls up completed UTC days (past 7 days: [today-7, today-1]) of real PAGE_VIEW events
// and real non-test/non-spam inquiries into analytics_daily (dimension='TOTAL', dimension_value='')
// for active tenants that recorded real events or inquiries on those days. Never fabricates rows.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

const sql = `BEGIN;
SET LOCAL ROLE app_platform;

WITH bounds AS (
  SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date AS today
),
pageview_counts AS (
  SELECT e.tenant_id,
         (e.occurred_at AT TIME ZONE 'UTC')::date AS day,
         count(*)::bigint AS total
    FROM public.analytics_event e
    JOIN public.tenant t ON t.id = e.tenant_id AND t.status = 'ACTIVE'
    CROSS JOIN bounds b
   WHERE e.event_type = 'PAGE_VIEW'
     AND e.occurred_at >= ((b.today - 7)::timestamp AT TIME ZONE 'UTC')
     AND e.occurred_at < (b.today::timestamp AT TIME ZONE 'UTC')
   GROUP BY e.tenant_id, (e.occurred_at AT TIME ZONE 'UTC')::date
)
INSERT INTO public.analytics_daily AS dest (tenant_id, day, metric, dimension, dimension_value, value)
SELECT tenant_id, day, 'PAGEVIEWS', 'TOTAL', '', total
  FROM pageview_counts
ON CONFLICT (tenant_id, day, metric, dimension, dimension_value)
DO UPDATE SET value = EXCLUDED.value
 WHERE dest.value IS DISTINCT FROM EXCLUDED.value;

WITH bounds AS (
  SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date AS today
),
inquiry_counts AS (
  SELECT i.tenant_id,
         (i.received_at AT TIME ZONE 'UTC')::date AS day,
         count(*)::bigint AS total
    FROM public.inquiry i
    JOIN public.tenant t ON t.id = i.tenant_id AND t.status = 'ACTIVE'
    CROSS JOIN bounds b
   WHERE i.is_test = false
     AND i.status <> 'SPAM'
     AND i.received_at >= ((b.today - 7)::timestamp AT TIME ZONE 'UTC')
     AND i.received_at < (b.today::timestamp AT TIME ZONE 'UTC')
   GROUP BY i.tenant_id, (i.received_at AT TIME ZONE 'UTC')::date
)
INSERT INTO public.analytics_daily AS dest (tenant_id, day, metric, dimension, dimension_value, value)
SELECT tenant_id, day, 'VALID_INQUIRIES', 'TOTAL', '', total
  FROM inquiry_counts
ON CONFLICT (tenant_id, day, metric, dimension, dimension_value)
DO UPDATE SET value = EXCLUDED.value
 WHERE dest.value IS DISTINCT FROM EXCLUDED.value;

COMMIT;`

const secrets = JSON.parse(fs.readFileSync(path.join(ROOT, '.data/secrets.json'), 'utf8'))
const bundled = path.join(ROOT, '.tools/pg/bin/psql')
const args = ['-X', '-h', '127.0.0.1', '-p', process.env.PGPORT || '54329', '-U', 'app_login_ops', '-d', process.env.PGDATABASE || 'platform']
const run = spawnSync(fs.existsSync(bundled) ? bundled : 'psql', [...args, '-v', 'ON_ERROR_STOP=1', '-c', sql], {
  env: { ...process.env, PGPASSWORD: secrets.pg_ops_password },
  stdio: 'inherit',
})
if (run.error) console.error(run.error.message)
process.exit(run.status ?? 1)
