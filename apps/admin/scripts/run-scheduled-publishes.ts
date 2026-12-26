#!/usr/bin/env node
// Publishes the sites whose scheduled time has come. systemd user timer waimao-scheduled-publish, once a minute;
// a oneshot unit never overlaps itself. The admin app does the publishing: while it is down nothing is claimed.
//   node apps/admin/scripts/run-scheduled-publishes.ts
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectFromEnv } from '@platform/db'
import { type PublishAttempt, recordRunnerHeartbeat, runDueScheduledPublishes, type ScheduledPublishJob } from '../src/server/scheduled-publish-runner.ts'
import { RUNNER_TOKEN_HEADER, scheduledPublishRunnerToken } from '../src/server/scheduled-publish-token.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const secrets = JSON.parse(fs.readFileSync(path.join(root, '.data/secrets.json'), 'utf8')) as Record<string, string>
process.env.RESEND_API_KEY ||= secrets.resend_api_key ?? ''
process.env.DATABASE_URL ||= `postgres://app_login_worker:${encodeURIComponent(secrets.pg_worker_password ?? '')}@127.0.0.1:${process.env.PGPORT || '54329'}/${process.env.PGDATABASE || 'platform'}`

const endpoint = `${process.env.ADMIN_INTERNAL_URL || 'http://127.0.0.1:3100'}/api/internal/scheduled-publish`
const call = (body: object): Promise<Response> =>
  fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', [RUNNER_TOKEN_HEADER]: scheduledPublishRunnerToken(secrets.session_secret ?? '') },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  })

const ping = await call({ ping: true }).catch(() => null)
if (!ping?.ok) {
  console.error(`scheduled publish: the admin app did not accept the runner (${ping ? `HTTP ${ping.status}` : 'unreachable'})`)
  process.exit(1)
}

const db = await connectFromEnv({ entry: 'worker', env: process.env })
try {
  await recordRunnerHeartbeat(db)
  const result = await runDueScheduledPublishes(db, async (job: ScheduledPublishJob) => {
    const res = await call({ tenantId: job.tenantId, userId: job.userId, scheduleId: job.id })
    if (!res.ok) throw new Error(`the admin app answered HTTP ${res.status}`)
    return (await res.json()) as PublishAttempt
  })
  if (result.published || result.notPublished) console.log(`scheduled publish: ${result.published} published, ${result.notPublished} not published`)
} finally {
  await db.close()
}
