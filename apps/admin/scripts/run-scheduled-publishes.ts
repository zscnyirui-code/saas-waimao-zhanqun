#!/usr/bin/env node
// Publishes the sites whose scheduled time has come. systemd user timer waimao-scheduled-publish, once a minute;
// a oneshot unit never overlaps itself. The admin app does the publishing: while it is down nothing is claimed.
//   node apps/admin/scripts/run-scheduled-publishes.ts
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectFromEnv } from '@platform/db'
import { retryDueWebhookDeliveries } from '../../../packages/db-repositories/src/tenant-webhook-dispatch.ts'
import { MINUTE_EVENTS, sendDueNotificationMails } from '../src/server/notification-sweep.ts'
import { type PublishAttempt, recordRunnerHeartbeat, runDueScheduledPublishes, type ScheduledPublishJob } from '../src/server/scheduled-publish-runner.ts'
import { RUNNER_TOKEN_HEADER, scheduledPublishRunnerToken } from '../src/server/scheduled-publish-token.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const secrets = JSON.parse(fs.readFileSync(path.join(root, '.data/secrets.json'), 'utf8')) as Record<string, string>
process.env.RESEND_API_KEY ||= secrets.resend_api_key ?? ''
// links in the mails; the timers start this without the admin's own settings
process.env.ADMIN_PUBLIC_ORIGIN ||= 'https://admin.residential-agent.com'
process.env.FIELD_ENCRYPTION_KEY ||= secrets.field_encryption_key ?? ''
process.env.DATABASE_URL ||= `postgres://app_login_worker:${encodeURIComponent(secrets.pg_worker_password ?? '')}@127.0.0.1:${process.env.PGPORT || '54329'}/${process.env.PGDATABASE || 'platform'}`

const endpoint = `${process.env.ADMIN_INTERNAL_URL || 'http://127.0.0.1:3100'}/api/internal/scheduled-publish`
const call = (body: object): Promise<Response> =>
  fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', [RUNNER_TOKEN_HEADER]: scheduledPublishRunnerToken(secrets.session_secret ?? '') },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  })

// G6-03: this minute job also sends the webhook deliveries that are due again. They come after the publishing, so that a
// slow endpoint delays nobody's publish, and they run even when publishing could not: they do not need the admin app
async function retryWebhooks(): Promise<void> {
  const hooks = await connectFromEnv({ entry: 'worker', env: process.env })
  try {
    const retried = await retryDueWebhookDeliveries(hooks)
    if (retried.delivered || retried.failed) console.log(`webhook retries: ${retried.delivered} delivered, ${retried.failed} failed`)
  } catch (error) {
    console.error('webhook retries failed', error instanceof Error ? error.message : error)
  } finally {
    await hooks.close()
  }
}

// A6-03: an accepted quote, a buyer's message, a bank slip and a security alert are mailed within about a minute
async function mailPromptNotices(): Promise<void> {
  const db = await connectFromEnv({ entry: 'worker', env: process.env })
  try {
    const mails = await sendDueNotificationMails(db, MINUTE_EVENTS)
    if (mails.sent || mails.failed) console.log(`notifications: ${mails.sent} mails sent, ${mails.failed} failed`)
  } catch (error) {
    console.error('notification mails failed', error instanceof Error ? error.message : error)
  } finally {
    await db.close()
  }
}

async function publishDue(): Promise<void> {
  const ping = await call({ ping: true }).catch(() => null)
  if (!ping?.ok) {
    console.error(`scheduled publish: the admin app did not accept the runner (${ping ? `HTTP ${ping.status}` : 'unreachable'})`)
    process.exitCode = 1
    return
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
}

try {
  await publishDue()
} finally {
  await retryWebhooks()
  await mailPromptNotices()
}
