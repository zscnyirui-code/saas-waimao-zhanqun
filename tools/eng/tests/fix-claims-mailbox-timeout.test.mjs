import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { DEFAULT_MAILBOX_TIMEOUT_MS, resolveMailboxTimeoutMs } from '../github/claims-connector-mailbox.mjs'
import { bridgeWrite, DEFAULT_BRIDGE_WRITE_TIMEOUT_MS } from '../lib/claims-git-v2-bridge.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MAILBOX_SCRIPT = path.resolve(HERE, '..', 'github', 'claims-connector-mailbox.mjs')

function runMailboxAsync(env, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MAILBOX_SCRIPT], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    child.stdin.end(input)
  })
}

test('FIX-CLAIMS-MAILBOX-TIMEOUT: 默认 mailbox 与 bridgeWrite 超时窗口充足且层级匹配', () => {
  assert.ok(DEFAULT_MAILBOX_TIMEOUT_MS >= 115_000, `mailbox 默认超时应 >= 115000ms，实际 ${DEFAULT_MAILBOX_TIMEOUT_MS}`)
  assert.ok(DEFAULT_BRIDGE_WRITE_TIMEOUT_MS >= 120_000, `bridgeWrite 默认超时应 >= 120000ms，实际 ${DEFAULT_BRIDGE_WRITE_TIMEOUT_MS}`)
  assert.ok(
    DEFAULT_BRIDGE_WRITE_TIMEOUT_MS > DEFAULT_MAILBOX_TIMEOUT_MS,
    `bridgeWrite (${DEFAULT_BRIDGE_WRITE_TIMEOUT_MS}ms) 必须大于 mailbox (${DEFAULT_MAILBOX_TIMEOUT_MS}ms)，避免子进程被强杀前未清理临时文件`,
  )
  assert.equal(resolveMailboxTimeoutMs({}), DEFAULT_MAILBOX_TIMEOUT_MS)
  assert.equal(resolveMailboxTimeoutMs({ ENG_CLAIMS_MAILBOX_TIMEOUT_MS: '0' }), DEFAULT_MAILBOX_TIMEOUT_MS)
  assert.equal(resolveMailboxTimeoutMs({ ENG_CLAIMS_MAILBOX_TIMEOUT_MS: '-100' }), DEFAULT_MAILBOX_TIMEOUT_MS)
  assert.equal(resolveMailboxTimeoutMs({ ENG_CLAIMS_MAILBOX_TIMEOUT_MS: 'abc' }), DEFAULT_MAILBOX_TIMEOUT_MS)
  assert.equal(resolveMailboxTimeoutMs({ ENG_CLAIMS_MAILBOX_TIMEOUT_MS: '250' }), 250)
  assert.equal(resolveMailboxTimeoutMs({ ENG_CLAIMS_MAILBOX_TIMEOUT_MS: '10' }), 50)
  assert.equal(resolveMailboxTimeoutMs({ ENG_CLAIMS_MAILBOX_TIMEOUT_MS: '9999999' }), 300_000)
})

test('FIX-CLAIMS-MAILBOX-TIMEOUT: mailbox 慢响应正常回传并清理；超时与异常权限均失败关闭', async () => {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'fix-mailbox-timeout-'))
  const dir = path.join(root, 'mb')
  fs.mkdirSync(dir, { mode: 0o700 })
  try {
    const reqJson = JSON.stringify({ version: 1, repository: 'example/repo', ref: 'refs/heads/eng-claim-v2/' + 'a'.repeat(64) })
    const expectedCommit = 'a'.repeat(40)
    const cleanEnv = { ...process.env, ENG_CLAIMS_CONNECTOR_MAILBOX: dir }
    delete cleanEnv.ENG_CLAIMS_MAILBOX_TIMEOUT_MS

    // 1) 慢响应（180ms 后返回）正常回传并清理 request / response 文件
    const pending = runMailboxAsync(cleanEnv, reqJson)
    let reqName = null
    for (let i = 0; i < 60; i++) {
      const files = fs.readdirSync(dir)
      reqName = files.find((f) => f.endsWith('.request.json')) ?? null
      if (reqName) break
      await new Promise((r) => setTimeout(r, 15))
    }
    assert.ok(reqName, '应在 mailbox 目录生成 *.request.json')
    const id = reqName.slice(0, -'.request.json'.length)
    await new Promise((r) => setTimeout(r, 180))
    const respPath = path.join(dir, `${id}.response.json`)
    const tmpResp = `${respPath}.tmp`
    fs.writeFileSync(tmpResp, JSON.stringify({ status: 'written', commit: expectedCommit }), { mode: 0o600 })
    fs.renameSync(tmpResp, respPath)

    const ok = await pending
    assert.equal(ok.code, 0, `预期退出码 0，实际 ${ok.code}，stderr=${ok.stderr}`)
    assert.deepEqual(JSON.parse(ok.stdout), { status: 'written', commit: expectedCommit })
    assert.deepEqual(fs.readdirSync(dir), [], '完成后应清理 request 与 response 文件')

    // 2) 有界超时失败关闭并清理残余 request 文件
    const timedOut = await runMailboxAsync({ ...cleanEnv, ENG_CLAIMS_MAILBOX_TIMEOUT_MS: '120' }, reqJson)
    assert.equal(timedOut.code, 1)
    assert.equal(timedOut.stdout, '')
    assert.match(timedOut.stderr, /GitHub connector mailbox unavailable/)
    assert.deepEqual(fs.readdirSync(dir), [], '超时后应清理残余 request 文件')

    // 3) 权限过宽（0755）与缺环境变量必须失败关闭
    fs.chmodSync(dir, 0o755)
    const insecure = spawnSync(process.execPath, [MAILBOX_SCRIPT], { input: reqJson, env: cleanEnv, encoding: 'utf8' })
    assert.equal(insecure.status, 1)
    assert.deepEqual(fs.readdirSync(dir), [])

    const missingEnv = { ...process.env }
    delete missingEnv.ENG_CLAIMS_CONNECTOR_MAILBOX
    const missing = spawnSync(process.execPath, [MAILBOX_SCRIPT], { input: reqJson, env: missingEnv, encoding: 'utf8' })
    assert.equal(missing.status, 1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('FIX-CLAIMS-MAILBOX-TIMEOUT: bridgeWrite 剥离 GitHub 令牌、容忍慢写并严格失败关闭', () => {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'fix-bridge-write-'))
  const old = {
    GH_TOKEN: process.env.GH_TOKEN,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    ENG_CLAIMS_GIT_TOKEN: process.env.ENG_CLAIMS_GIT_TOKEN,
  }
  try {
    const okExe = path.join(root, 'mock-ok.mjs')
    const changedExe = path.join(root, 'mock-changed.mjs')
    const badExe = path.join(root, 'mock-bad.mjs')
    const commit = 'b'.repeat(40)

    fs.writeFileSync(
      okExe,
      `#!${process.execPath}
import fs from 'node:fs'
if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || process.env.ENG_CLAIMS_GIT_TOKEN) process.exit(2)
const req = JSON.parse(fs.readFileSync(0, 'utf8'))
if (req.version !== 1) process.exit(3)
setTimeout(() => {
  process.stdout.write(JSON.stringify({ status: 'written', commit: '${commit}' }))
}, 120)
`,
      { mode: 0o755 },
    )
    fs.writeFileSync(
      changedExe,
      `#!${process.execPath}
process.stdout.write(JSON.stringify({ status: 'changed' }))
`,
      { mode: 0o755 },
    )
    fs.writeFileSync(
      badExe,
      `#!${process.execPath}
process.stdout.write('not-json')
`,
      { mode: 0o755 },
    )

    process.env.GH_TOKEN = 'secret-gh'
    process.env.GITHUB_TOKEN = 'secret-github'
    process.env.ENG_CLAIMS_GIT_TOKEN = 'secret-claim'

    const baseCfg = { anchor: '1'.repeat(40), owner: '2'.repeat(64), branch: '3'.repeat(64) }
    const ref = `refs/heads/eng-claim-v2/${'4'.repeat(64)}`

    const written = bridgeWrite({ root }, { ...baseCfg, bridge: { executable: okExe, repository: 'example/repo' } }, ref, null, 987654321)
    assert.deepEqual(written, { commit, expiry: 987654321 })

    const changed = bridgeWrite({ root }, { ...baseCfg, bridge: { executable: changedExe, repository: 'example/repo' } }, ref, null, 987654321)
    assert.equal(changed, null)

    assert.throws(() => bridgeWrite({ root }, { ...baseCfg, bridge: { executable: badExe, repository: 'example/repo' } }, ref, null, 987654321), {
      code: 'claims_unreachable',
    })
  } finally {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})
