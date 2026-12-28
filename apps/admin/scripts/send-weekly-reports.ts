#!/usr/bin/env node
// Sends the Monday weekly report to every workspace that has it switched on. Run it hourly on the server; the
// weekly_report record makes sure each workspace gets one report a week. The same hourly run sends due notifications (A6).
//   node apps/admin/scripts/send-weekly-reports.ts
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectFromEnv } from '@platform/db'
import { sweepNotifications } from '../src/server/notification-sweep.ts'
import { purgeExpiredChats } from '../src/server/web-chat-pg.ts'
import { sendDueWeeklyReports } from '../src/server/weekly-report-send.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const secrets = JSON.parse(fs.readFileSync(path.join(root, '.data/secrets.json'), 'utf8')) as Record<string, string>
process.env.RESEND_API_KEY ||= secrets.resend_api_key ?? ''
// links in the mails; the timers start this without the admin's own settings
process.env.ADMIN_PUBLIC_ORIGIN ||= 'https://admin.residential-agent.com'
process.env.DATABASE_URL ||= `postgres://app_login_worker:${encodeURIComponent(secrets.pg_worker_password ?? '')}@127.0.0.1:${process.env.PGPORT || '54329'}/${process.env.PGDATABASE || 'platform'}`

const db = await connectFromEnv({ entry: 'worker', env: process.env })
try {
  // the hourly job also applies website chat retention
  const purged = await purgeExpiredChats(db)
  if (purged) console.log(`chat retention: ${purged} expired website chats deleted`)
  const result = await sendDueWeeklyReports(db)
  console.log(
    result.mail
      ? `weekly report: ${result.sent} mails sent, ${result.failed} failed`
      : 'weekly report: no mail service configured, nothing sent (due reports are recorded as not sent)',
  )
  if (result.failed) process.exitCode = 1
  const notices = await sweepNotifications(db)
  console.log(`notifications: ${notices.sent} mails sent, ${notices.failed} failed${notices.mail ? '' : ' (no mail service configured)'}`)
  if (notices.failed) process.exitCode = 1
} finally {
  await db.close()
}
