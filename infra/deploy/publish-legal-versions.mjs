#!/usr/bin/env node
// Publishes the legal versions shown on the official site (apps/www messages) so signup can open. Safe to run twice.
// Run on the server after the texts are deployed: node infra/deploy/publish-legal-versions.mjs
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const { docs } = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/www/src/components/messages/en.json'), 'utf8')).pages.legal
const rows = ['terms', 'privacy', 'dpa', 'aup'].map((slug) => {
  const { version, title } = docs[slug]
  if (!/^v\d+\.\d+$/.test(version)) throw new Error(`no publishable version for ${slug}`)
  return `('${slug.toUpperCase()}', '${version}', now(), true, '${title.replaceAll("'", "''")} ${version}')`
})
const sql = `BEGIN; SET LOCAL ROLE app_platform;
INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance, summary)
VALUES ${rows.join(', ')} ON CONFLICT (doc_type, version) DO NOTHING;
SELECT doc_type, version, effective_at FROM legal_document_version ORDER BY doc_type, effective_at;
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
