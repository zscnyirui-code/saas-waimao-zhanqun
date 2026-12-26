#!/usr/bin/env node
// One certificate run (systemd user timer waimao-site-certificates). Does nothing until the root helper is
// installed (install-certificates.sh); the admin pages then keep saying no certificate has been issued.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTlsCertificateHelper } from '../../packages/adapters/src/tls-certificate-helper.ts'
import { connectFromEnv } from '../../packages/db/src/index.ts'
import { runSiteDomainCertificates } from '../../packages/db-repositories/src/site-domain-certificates.ts'
import { createNodeDnsSiteDomainResolver } from '../../packages/db-repositories/src/site-domain-rollback.ts'

const HELPER = '/usr/local/sbin/waimao-cert'
if (!fs.existsSync(HELPER)) {
  console.log('certificates: the helper is not installed on this server, nothing to do')
  process.exit(0)
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const secrets = JSON.parse(fs.readFileSync(path.join(root, '.data/secrets.json'), 'utf8'))
process.env.PLATFORM_SITE_ROOT_DOMAIN ||= 'residential-agent.com'
process.env.DATABASE_URL ||= `postgres://app_login_worker:${encodeURIComponent(secrets.pg_worker_password ?? '')}@127.0.0.1:${process.env.PGPORT || '54329'}/${process.env.PGDATABASE || 'platform'}`

const db = await connectFromEnv({ entry: 'worker', env: process.env })
try {
  const results = await runSiteDomainCertificates({
    db,
    helper: createTlsCertificateHelper(['/usr/bin/sudo', '-n', HELPER]),
    resolver: createNodeDnsSiteDomainResolver(),
    staticRootDir: (process.env.STOREFRONT_STATIC_ROOT || '/srv/waimao/storefront-static').trim(),
  })
  for (const r of results) console.log(`certificates: ${r.hostname} ${r.outcome}${r.reason ? ` (${r.reason})` : ''}`)
  if (results.length === 0) console.log('certificates: nothing to do')
} finally {
  await db.close()
}
