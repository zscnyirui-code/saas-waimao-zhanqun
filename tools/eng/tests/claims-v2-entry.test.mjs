import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const entry = fileURLToPath(new URL('../cli.mjs', import.meta.url))
const server = fileURLToPath(new URL('../claims-v2-server.mjs', import.meta.url))
const keyFor = () => randomBytes(32).toString('base64url')

test('cloud TLS entry: independent workers, durable restart, version checks and fail closed', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'eng-tls-'))
  const pem = join(dir, 'cert.pem')
  const keyFile = join(dir, 'key.pem')
  const config = join(dir, 'grants.json')
  let service
  t.after(async () => {
    if (service && service.exitCode === null && service.signalCode === null) {
      const stopped = once(service, 'exit')
      service.kill()
      await stopped
    }
    rmSync(dir, { recursive: true, force: true })
  })
  await exec('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyFile,
    '-out', pem, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1'])
  const [a, b, reader] = [keyFor(), keyFor(), keyFor()]
  const grants = [[a, 'a', 'write'], [b, 'b', 'write'], [reader, 'read', 'read']].map(([key, branch, access]) => ({
    digest: createHash('sha256').update(key).digest('hex'), repositoryId: '101', branch, subject: branch, access,
  }))
  writeFileSync(config, JSON.stringify(grants), { mode: 0o600 })
  let url
  async function start() {
    service = spawn(process.execPath, [server], { stdio: ['ignore', 'pipe', 'pipe'], env: {
      ...process.env, ENG_CLAIM_DB: join(dir, 'claims.sqlite'), ENG_CLAIM_GRANTS: config,
      ENG_CLAIM_CERT: pem, ENG_CLAIM_KEY: keyFile, ENG_CLAIM_PORT: '0',
    } })
    const rl = createInterface({ input: service.stdout })
    try {
      const [line] = await Promise.race([once(rl, 'line'), once(service, 'exit').then(([code]) => { throw new Error(`coordinator exited ${code}`) })])
      url = `https://127.0.0.1:${JSON.parse(line).port}/v1/claim`
    } finally { rl.close() }
  }
  async function run(key, ...args) {
    const env = { ...process.env, NODE_EXTRA_CA_CERTS: pem, ENG_CLAIM_URL: url, ENG_CLAIM_TOKEN: key }
    const out = await exec(process.execPath, [entry, 'claim-v2', ...args], { env, timeout: 10_000 }).catch(e => ({ stdout: e.stdout }))
    return JSON.parse(out.stdout)
  }
  await start()
  assert.deepEqual(await run(keyFor(), 'claim', 'T1'), { ok: false, code: 'unauthorized' })
  assert.deepEqual(await run(reader, 'claim', 'T1'), { ok: false, code: 'unauthorized' })
  assert.deepEqual(await run(reader, 'availability', 'T1'), { ok: true, available: true })
  const raced = await Promise.all([run(a, 'claim', 'T1'), run(b, 'claim', 'T1')])
  assert.deepEqual(raced.map(x => x.ok).sort(), [false, true])
  assert.deepEqual(raced.find(x => !x.ok), { ok: false, code: 'claimed_elsewhere' })
  const idx = raced.findIndex(x => x.ok)
  const winner = [a, b][idx]
  const loser = [a, b][1 - idx]
  const lease = raced[idx]
  assert.deepEqual(await run(winner, 'claim', 'T1'), lease)
  const stopped = once(service, 'exit')
  service.kill()
  await stopped
  assert.deepEqual(await run(winner, 'claim', 'T3'), { ok: false, code: 'claims_unavailable' })
  await start()
  assert.deepEqual(await run(reader, 'availability', 'T1'), { ok: true, available: false })
  assert.deepEqual(await run(loser, 'release', 'T1', lease.version), { ok: false, code: 'not_current' })
  const renewed = await run(winner, 'renew', 'T1', lease.version)
  assert(renewed.ok)
  assert.notEqual(renewed.version, lease.version)
  assert.deepEqual(await run(winner, 'release', 'T1', lease.version), { ok: false, code: 'not_current' })
  assert.deepEqual(await run(winner, 'release', 'T1', renewed.version), { ok: true })
  assert((await Promise.all([run(a, 'claim', 'T1'), run(b, 'claim', 'T2')])).every(x => x.ok))
})
