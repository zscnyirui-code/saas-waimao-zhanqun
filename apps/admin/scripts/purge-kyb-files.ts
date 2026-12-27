#!/usr/bin/env node
// Deletes verification files whose retention has ended (A4-11). Run daily on the server; safe to run again.
// Periods: "kyb_file_retention_days" in .data/secrets.json, e.g. {"default": 1825, "VN": 3650} (days after a workspace closes).
//   node apps/admin/scripts/purge-kyb-files.ts
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectFromEnv } from '@platform/db'
import { parseKybRetentionDays, purgeExpiredKybFiles } from '../src/server/kyb-file-retention.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const secrets = JSON.parse(fs.readFileSync(path.join(root, '.data/secrets.json'), 'utf8')) as Record<string, unknown>
process.env.DATABASE_URL ||= `postgres://app_login_worker:${encodeURIComponent(String(secrets.pg_worker_password ?? ''))}@127.0.0.1:${process.env.PGPORT || '54329'}/${process.env.PGDATABASE || 'platform'}`
const days = parseKybRetentionDays(secrets.kyb_file_retention_days)
// the same directory the admin writes to (infra/deploy/run-admin.mjs)
const staticRoot = (process.env.STOREFRONT_STATIC_ROOT || '/srv/waimao/storefront-static').trim()

const db = await connectFromEnv({ entry: 'worker', env: process.env })
try {
  const result = await purgeExpiredKybFiles(db, { staticRoot, days })
  console.log(`kyb file retention: ${result.purged} files deleted, ${result.failed} failed`)
  if (Object.keys(days).length === 0) console.log('kyb file retention: no periods configured, only files with a deletion date are removed')
  if (result.failed) process.exitCode = 1
} finally {
  await db.close()
}
