// Deploy launchers hand the Turnstile key pair to their processes under every documented spelling.
// Uses Cloudflare's public always-pass test keys; runs each real launcher in a temp copy with a stub child.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SITE = '1x00000000000000000000AA'
const SECRET = '1x0000000000000000000000000000000AA'
const BASE = {
  session_secret: 's'.repeat(43),
  field_encryption_key: 'f'.repeat(43),
  pg_edge_password: 'p',
  pg_admin_password: 'p',
}
const DUMP = `require('node:fs').writeFileSync(process.env.DUMP_FILE, JSON.stringify(process.env))`

function launch(app, extra, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turnstile-launch-'))
  try {
    const write = (rel, body) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
      fs.writeFileSync(path.join(dir, rel), body)
    }
    for (const rel of [`infra/deploy/run-${app}.mjs`, 'tools/dev/app-env.mjs']) write(rel, fs.readFileSync(path.join(ROOT, rel)))
    write('.data/secrets.json', JSON.stringify({ ...BASE, ...extra }))
    if (app === 'storefront') {
      write('infra/deploy/storefront-entry.mjs', `import fs from 'node:fs'\nfs.writeFileSync(process.env.DUMP_FILE, JSON.stringify(process.env))\n`)
      write('apps/storefront-worker/src/serve.ts', '')
    } else {
      write(`apps/${app}/.next/BUILD_ID`, 'x')
      write(`apps/${app}/node_modules/next/dist/bin/next`, DUMP)
      if (app === 'www') write('apps/www/src/components/messages/en.json', JSON.stringify({ pages: { legal: { docs: {} } } }))
    }
    const dump = path.join(dir, 'env.json')
    const r = spawnSync(process.execPath, [`infra/deploy/run-${app}.mjs`], {
      cwd: dir,
      env: { PATH: '', HOME: dir, APP_PROFILE: 'local', SITE_PASSWORD_FILE: path.join(dir, 'none'), DUMP_FILE: dump, ...env },
      encoding: 'utf8',
      timeout: 20_000,
    })
    assert.equal(r.status, 0, r.stderr)
    return { env: JSON.parse(fs.readFileSync(dump, 'utf8')), log: `${r.stdout}${r.stderr}` }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const SPELLINGS = [
  ['turnstile_site_key', 'turnstile_secret_key'],
  ['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY'],
  ['NEXT_PUBLIC_TURNSTILE_SITE_KEY', 'turnstile_secret'],
]
// admin only compiles pages, so it never receives the secret key
const APPS = { storefront: true, www: true, admin: false }

for (const [app, wantsSecret] of Object.entries(APPS)) {
  for (const [siteName, secretName] of SPELLINGS) {
    test(`run-${app}.mjs loads ${siteName} and ${secretName}`, () => {
      const { env, log } = launch(app, { [siteName]: SITE, [secretName]: SECRET })
      assert.equal(env.TURNSTILE_SITE_KEY, SITE)
      assert.equal(env.TURNSTILE_SECRET_KEY, wantsSecret ? SECRET : undefined)
      assert.ok(!log.includes(SITE) && !log.includes(SECRET), 'key values must never be logged')
    })
  }
  test(`run-${app}.mjs names the half of the pair that is not there`, () => {
    const siteOnly = launch(app, { turnstile_site_key: SITE }).log
    assert.match(siteOnly, /Turnstile.*turnstile_secret_key/)
    const secretOnly = launch(app, { turnstile_secret_key: SECRET }).log
    assert.match(secretOnly, /Turnstile.*turnstile_site_key/)
    assert.ok(!`${siteOnly}${secretOnly}`.includes(SITE) && !`${siteOnly}${secretOnly}`.includes(SECRET))
  })
}
