// verify-storefront.sh compares the served storefront.local page with the file on disk byte for byte, so the server must not
// have to add anything to it, also when the human check is configured.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const COMMIT = 'a'.repeat(40)

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
const page = (port) =>
  new Promise((resolve) => {
    request({ host: '127.0.0.1', port, path: '/', headers: { host: 'storefront.local' } }, (res) => {
      const parts = []
      res.on('data', (d) => parts.push(d)).on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts) }))
    })
      .on('error', () => resolve(null))
      .end()
  })

for (const siteKey of ['0x4AAAAAAATestKey001', '']) {
  test(`boot page is served exactly as stored, site key ${siteKey ? 'set' : 'not set'}`, async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'boot-page-'))
    const port = await freePort()
    const child = spawn(process.execPath, ['infra/deploy/storefront-entry.mjs', String(port)], {
      cwd: ROOT,
      stdio: 'ignore',
      env: {
        PATH: process.env.PATH,
        APP_PROFILE: 'local',
        NODE_ENV: 'production',
        STOREFRONT_SERVER_MODE: 'live',
        STOREFRONT_STATIC_ROOT: root,
        APP_COMMIT: COMMIT,
        TURNSTILE_SITE_KEY: siteKey,
      },
    })
    try {
      let served = null
      for (let i = 0; i < 240 && served === null; i++) {
        served = await page(port)
        if (served === null) await new Promise((r) => setTimeout(r, 250))
      }
      assert.equal(served?.status, 200)
      assert.ok(served.body.includes(`commit:${COMMIT}`))
      assert.equal(served.body.includes(`data-sitekey="${siteKey}"`), Boolean(siteKey))
      const route = JSON.parse(await readFile(path.join(root, 'routes/storefront.local.json'), 'utf8'))
      const stored = await readFile(path.join(root, 'objects', route.storagePrefix, 'index.html'))
      assert.equal(createHash('sha256').update(served.body).digest('hex'), createHash('sha256').update(stored).digest('hex'))
    } finally {
      const gone = new Promise((r) => child.once('exit', r))
      child.kill('SIGKILL')
      await gone
      await rm(root, { recursive: true, force: true })
    }
  })
}
