// On the server systemd only restarts waimao-stack if the process exits: with a database that cannot start
// (disk full, out of memory) "node tools/dev/stack.mjs --no-apps" must exit non-zero, not sit there looking healthy.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })

test('--no-apps exits non-zero when PostgreSQL keeps dying', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-down-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.cpSync(path.join(ROOT, 'tools', 'dev'), path.join(root, 'tools', 'dev'), { recursive: true })
  // an existing cluster whose postgres binary exits at once
  fs.mkdirSync(path.join(root, '.data', 'pg'), { recursive: true })
  fs.writeFileSync(path.join(root, '.data', 'pg', 'PG_VERSION'), '18\n')
  fs.writeFileSync(path.join(root, '.data', 'secrets.json'), JSON.stringify({ pg_superuser_password: 'x', field_encryption_key: 'x' }), { mode: 0o600 })
  fs.mkdirSync(path.join(root, '.tools', 'pg', 'bin'), { recursive: true })
  fs.writeFileSync(path.join(root, '.tools', 'pg', 'bin', 'postgres'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })

  const child = spawn(process.execPath, [path.join(root, 'tools', 'dev', 'stack.mjs'), '--no-apps', '--port', String(await freePort())], {
    cwd: root,
    env: { PATH: process.env.PATH, PGPORT: String(await freePort()) },
    stdio: 'ignore',
  })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  const still = new Promise((resolve) => setTimeout(resolve, 80_000, 'still running').unref())
  const code = await Promise.race([exited, still])
  if (code === 'still running') {
    child.kill('SIGTERM')
    await exited
  }
  assert.equal(code, 1)
})
