#!/usr/bin/env node
// Scans uploaded files that are still "not virus-scanned". Run by the waimao-virus-rescan timer (install-clamav.sh).
//   node apps/admin/scripts/rescan-uploads.ts
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanForViruses } from '@platform/adapters/clamav-scan'
import { connectFromEnv } from '@platform/db'
import { rescanPendingUploads } from '../src/server/virus-rescan.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const secrets = JSON.parse(fs.readFileSync(path.join(root, '.data/secrets.json'), 'utf8')) as Record<string, string>
process.env.DATABASE_URL ||= `postgres://app_login_worker:${encodeURIComponent(secrets.pg_worker_password ?? '')}@127.0.0.1:${process.env.PGPORT || '54329'}/${process.env.PGDATABASE || 'platform'}`
process.env.CLAMD_ADDRESS ||= path.join(root, '.tools/clamav/run/clamd.sock')
const objects = path.resolve(process.env.STOREFRONT_STATIC_ROOT || '/srv/waimao/storefront-static', 'objects')

const db = await connectFromEnv({ entry: 'worker', env: process.env })
try {
  const result = await rescanPendingUploads(
    db,
    async (key) => {
      const file = path.resolve(objects, ...key.split('/').filter(Boolean))
      return file.startsWith(objects + path.sep) ? fs.promises.readFile(file) : null
    },
    async () => (await scanForViruses(Buffer.from('ping'))).status === 'clean',
  )
  console.log(`virus rescan: ${result.clean} clean, ${result.rejected} rejected, ${result.left} still not scanned`)
} finally {
  await db.close()
}
