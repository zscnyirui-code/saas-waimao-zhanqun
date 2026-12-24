// infra/deploy/server-init.sh starts waimao-stack.service with "node tools/dev/stack.mjs --no-apps --port 4000".
// The stack must then start no app process (the dev admin took port 3100 from waimao-admin) and listen on that port.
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

async function runStack(t, args, env) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.cpSync(path.join(ROOT, 'tools', 'dev'), path.join(root, 'tools', 'dev'), { recursive: true })
  // 一个不连库的假应用：只要被拉起就会出现在状态页里。没有 .tools/pg，数据库一步直接跳过。
  fs.mkdirSync(path.join(root, 'app'))
  fs.writeFileSync(path.join(root, 'app', 'package.json'), '{}')
  fs.writeFileSync(
    path.join(root, 'tools', 'dev', 'stack.config.json'),
    JSON.stringify({ apps: [{ name: 'admin', cwd: 'app', cmd: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], port: await freePort() }] }),
  )
  const port = await freePort()
  const child = spawn(process.execPath, [path.join(root, 'tools', 'dev', 'stack.mjs'), ...args(port)], {
    cwd: root,
    env: { PATH: process.env.PATH, PGPORT: String(await freePort()), ...env(port) },
    stdio: 'ignore',
  })
  t.after(async () => {
    if (child.exitCode !== null) return
    const gone = new Promise((resolve) => child.once('exit', resolve))
    child.kill('SIGTERM')
    await gone
  })
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 100))
    const body = await fetch(`http://127.0.0.1:${port}/health`).then(
      (r) => r.json(),
      () => null,
    )
    if (body?.services.some((s) => s.name === 'postgres' && s.status === 'not_installed')) return body.services.map((s) => s.name)
  }
  assert.fail(`no status page on port ${port}`)
}

test('--no-apps starts no app process and --port sets the status page port', async (t) => {
  assert.deepEqual(
    await runStack(
      t,
      (port) => ['--no-apps', '--port', String(port)],
      () => ({}),
    ),
    ['postgres'],
  )
})

test('the STACK_ONLY=none drop-in already on the test server keeps working', async (t) => {
  assert.deepEqual(
    await runStack(
      t,
      () => ['--no-apps'],
      (port) => ({ STACK_ONLY: 'none', PORT: String(port) }),
    ),
    ['postgres'],
  )
})

test('without the flag the configured app still starts', async (t) => {
  assert.deepEqual(
    await runStack(
      t,
      () => [],
      (port) => ({ PORT: String(port) }),
    ),
    ['postgres', 'admin'],
  )
})
