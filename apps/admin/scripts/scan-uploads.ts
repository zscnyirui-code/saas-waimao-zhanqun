#!/usr/bin/env node
// Virus scan of uploaded files. Run it every five minutes on the server; a run ends by itself. It needs
// STOREFRONT_STATIC_ROOT (where the uploads are) and, to scan anything, CLAMD_HOST and CLAMD_PORT.
//   node apps/admin/scripts/scan-uploads.ts
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createFileScannerFromEnv } from '@platform/adapters/file-scan-clamd'
import { connectFromEnv } from '@platform/db'
import { runUploadScan } from '../src/server/file-scan.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
if (!process.env.DATABASE_URL) {
  const secrets = JSON.parse(fs.readFileSync(path.join(root, '.data/secrets.json'), 'utf8')) as Record<string, string>
  process.env.DATABASE_URL = `postgres://app_login_worker:${encodeURIComponent(secrets.pg_worker_password ?? '')}@127.0.0.1:${process.env.PGPORT || '54329'}/${process.env.PGDATABASE || 'platform'}`
}
const storageRoot = process.env.STOREFRONT_STATIC_ROOT?.trim()

if (!storageRoot) {
  console.log('file scan: STOREFRONT_STATIC_ROOT is not set, nothing scanned')
  process.exitCode = 1
} else {
  const db = await connectFromEnv({ entry: 'worker', env: process.env })
  try {
    process.exitCode = await runUploadScan(db, { scanner: createFileScannerFromEnv(), storageRoot: path.resolve(storageRoot) })
  } finally {
    await db.close()
  }
}
