import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const ENG_CLI = path.join(ROOT, 'tools', 'eng', 'cli.mjs')
const GH_CLI = path.join(ROOT, 'tools', 'eng', 'github', 'cli.mjs')
const DIRECTIVE_SRC = path.join(ROOT, 'docs', 'engineering', 'agents', 'launch-directive.json')
const TEST_TOKEN_PLACEHOLDER = 'test-token-placeholder-eng25-gate-0001'

const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex')

function makeEngRunner(dir) {
  return (actor, args) => {
    const sep = args.indexOf('--')
    const cliArgs = sep >= 0 ? [...args.slice(0, sep), '--json', ...args.slice(sep)] : [...args, '--json']
    const r = spawnSync(process.execPath, [ENG_CLI, '--root', dir, '--actor', actor, ...cliArgs], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, ENG_CLAIMS: 'off' },
    })
    let parsed = null
    try {
      parsed = JSON.parse((r.stdout ?? '').trim().split('\n').filter(Boolean).pop() || 'null')
    } catch {}
    return {
      ok: r.status === 0 && parsed?.ok !== false,
      data: parsed?.data,
      error: parsed?.error?.message ?? (r.stderr ?? '').slice(-500),
    }
  }
}

function git(cwd, args) {
  return execFileSync('git', ['-c', 'user.name=Test Bot', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function makeSyntheticPolicyRepo({ withDirective = true, agyP0Completed = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng25-policy-wire-'))
  const runEng = makeEngRunner(dir)
  assert.equal(
    runEng('test', [
      'init',
      '--project-id',
      'eng25-policy-wire-test',
      '--name',
      'ENG-25 Policy Gate Wiring Test',
      '--baseline-version',
      'V4.4',
      '--baseline-file',
      'README.md',
      '--arch-version',
      'A1',
      '--arch-doc',
      'ARCHITECTURE.md',
    ]).ok,
    true,
  )

  const tasks = [
    ['LAUNCH-P0-ADMIN-CORE-WIRING', '商户后台核心操作页接真库 API', 'P0'],
    ['LAUNCH-P0-INQUIRY-WORKER-PG', '买家站询盘直连真库闭环', 'P0'],
    ['LAUNCH-P0-PUBLISH-ATOMIC-EDGE', '发布事务与边缘上传原子性闭环', 'P0'],
    ['LAUNCH-P0-TESTSERVER-STOREFRONT', '测试服买家站运行入口', 'P0'],
    ['LAUNCH-REAL-PG-E2E', '真库双主链路端到端验收', 'P0'],
    ['CORE-P1-TASK', '阻塞上线的核心 P1 任务', 'P1'],
    ['MINOR-P2-TASK', '低优先级边角文案修复', 'P2'],
    ['TRIVIAL-P3-TASK', '低优先级样式微调', 'P3'],
  ]
  for (const [id, title, priority] of tasks) {
    assert.equal(runEng('test', ['task', 'add', '--id', id, '--title', title, '--priority', priority]).ok, true)
  }

  if (agyP0Completed) {
    assert.equal(runEng('test', ['task', 'claim', 'LAUNCH-P0-ADMIN-CORE-WIRING', '--agent', 'agy1', '--no-remote-claim']).ok, true)
    assert.equal(runEng('test', ['task', 'set', 'LAUNCH-P0-ADMIN-CORE-WIRING', '--status', 'testing']).ok, true)
    const ev = runEng('test', ['test', 'run', '--task', 'LAUNCH-P0-ADMIN-CORE-WIRING', '--suite', 'gate', '--', process.execPath, '-e', 'process.exit(0)'])
    assert.equal(ev.ok, true, ev.error)
    assert.equal(runEng('test', ['task', 'set', 'LAUNCH-P0-ADMIN-CORE-WIRING', '--status', 'passed', '--evidence', ev.data.run.id]).ok, true)
    assert.equal(runEng('test', ['checkpoint', 'save', '--note', 'p0 done']).ok, true)
    assert.equal(runEng('test', ['task', 'set', 'LAUNCH-P0-ADMIN-CORE-WIRING', '--status', 'completed']).ok, true)
  }

  fs.mkdirSync(path.join(dir, '.eng', 'test-locks'), { recursive: true })
  fs.mkdirSync(path.join(dir, '.github', 'agents'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, '.github', 'agents', 'workers.json'),
    JSON.stringify({ version: 1, maxPerWorker: 1, owners: ['owner-login'], labelers: [], workers: [] }, null, 2),
  )
  fs.writeFileSync(path.join(dir, 'README.md'), '# test repo\n', 'utf8')
  if (withDirective) {
    fs.mkdirSync(path.join(dir, 'docs', 'engineering', 'agents'), { recursive: true })
    fs.copyFileSync(DIRECTIVE_SRC, path.join(dir, 'docs', 'engineering', 'agents', 'launch-directive.json'))
  }

  git(dir, ['init', '-b', 'main'])
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', 'chore: init synthetic main'])
  return dir
}

function commitPrBranch(dir, branch, writeFilesFn, commitMsg = 'feat: synthetic pr') {
  git(dir, ['checkout', '-b', branch, 'main'])
  writeFilesFn(dir)
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', commitMsg])
  const sha = git(dir, ['rev-parse', 'HEAD'])
  git(dir, ['checkout', 'main'])
  return sha
}

async function startMockPolicyServer({ prNumber = 950, title, headRef, headSha, taskIds = [], author = 'dev-login', manualBy = null }) {
  const nowAfter = '2026-12-14T13:00:00Z'
  const labelTime = '2026-12-14T13:05:00Z'
  const leaseCommitSha = 'd'.repeat(40)
  const claimRefMap = new Map(taskIds.map((id) => [`/repos/owner/repo/git/ref/heads/eng-claim-v2/${sha256(id)}`, id]))

  const server = http.createServer((req, res) => {
    req.resume()
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    const p = parsedUrl.pathname
    if (p === `/repos/owner/repo/pulls/${prNumber}`) {
      return send(200, {
        number: prNumber,
        state: 'open',
        title,
        body: '合成 ENG-25 门禁测试 PR',
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { ref: headRef, sha: headSha, repo: { full_name: 'owner/repo' } },
        labels: manualBy ? [{ name: 'agents:manual' }] : [],
        user: { login: author },
      })
    }
    if (p.startsWith('/repos/owner/repo/collaborators/')) {
      const login = decodeURIComponent(p.split('/')[5] ?? '')
      if (login === 'owner-login') return send(200, { permission: 'admin' })
      return send(200, { permission: 'write' })
    }
    if (p === `/repos/owner/repo/issues/${prNumber}/events`) {
      return send(
        200,
        manualBy ? [{ event: 'labeled', label: { name: 'agents:manual' }, actor: { login: manualBy }, created_at: labelTime }] : [],
      )
    }
    if (p === '/repos/owner/repo/activity') {
      return send(200, [{ ref: `refs/heads/${headRef}`, after: headSha, timestamp: nowAfter }])
    }
    if (p === '/repos/owner/repo/git/ref/heads/eng-claim-v2-active') {
      return send(200, { object: { type: 'commit', sha: 'c'.repeat(40) } })
    }
    if (p === '/repos/owner/repo/git/ref/heads/eng-claims') {
      return send(404, { message: 'Not Found' })
    }
    if (claimRefMap.has(p)) {
      return send(200, { object: { type: 'commit', sha: leaseCommitSha } })
    }
    if (p === '/repos/owner/repo/contents/lease.json' && parsedUrl.searchParams.get('ref') === leaseCommitSha) {
      const lease = {
        schema: 1,
        owner: sha256('owner'),
        branch: sha256(`eng-claim-branch-v2:${headRef}`),
        expiry: Date.now() + 3600_000,
      }
      return send(200, {
        encoding: 'base64',
        content: Buffer.from(JSON.stringify(lease), 'utf8').toString('base64'),
      })
    }
    if (p.startsWith('/repos/owner/repo/git/ref/heads/eng-claim-v2/')) {
      return send(404, { message: 'Not Found' })
    }
    return send(404, { message: `unexpected ${p}` })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  return {
    apiUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

function runPolicyCli({ dir, apiUrl, prNumber, headSha }) {
  const eventPath = path.join(dir, '.eng', 'runtime', `event-${prNumber}.json`)
  fs.mkdirSync(path.dirname(eventPath), { recursive: true })
  fs.writeFileSync(eventPath, JSON.stringify({ pull_request: { number: prNumber, head: { sha: headSha } } }))
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [GH_CLI, 'policy', '--event', eventPath], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GITHUB_TOKEN: TEST_TOKEN_PLACEHOLDER,
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_API_URL: apiUrl,
        AGENTS_ROOT: dir,
        AGENTS_STOP: '',
        GITHUB_EVENT_NAME: 'pull_request_target',
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_STEP_SUMMARY: '',
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d) => {
      stdout += d
    })
    child.stderr.on('data', (d) => {
      stderr += d
    })
    child.on('error', reject)
    child.on('close', (status) => {
      let json = null
      try {
        const last = stdout.trim().split('\n').filter(Boolean).pop()
        if (last) json = JSON.parse(last)
      } catch {}
      resolve({ status, stdout, stderr, json })
    })
  })
}

test('ENG-25 cli.mjs policy() 端到端接线：在 P0 白名单未清零前硬拦截 agy1/swarm 的 P2/P3（含分片新增与 PR 篡改作战令）', async () => {
  const dir = makeSyntheticPolicyRepo({ withDirective: true, agyP0Completed: false })
  try {
    // 1) agy1 提交 P2 任务 -> cli.mjs policy 必须实际拒绝并输出 [P0 硬门禁]
    const shaAgyP2 = commitPrBranch(dir, 'agent/agy1-minor-p2-task', (d) => {
      fs.writeFileSync(path.join(d, 'README.md'), '# minor p2 edit\n', 'utf8')
    })
    const srv1 = await startMockPolicyServer({
      prNumber: 951,
      title: '[MINOR-P2-TASK] 边角修复',
      headRef: 'agent/agy1-minor-p2-task',
      headSha: shaAgyP2,
      taskIds: ['MINOR-P2-TASK'],
    })
    try {
      const res = await runPolicyCli({ dir, apiUrl: srv1.apiUrl, prNumber: 951, headSha: shaAgyP2 })
      assert.notEqual(res.status, 0, `agy1 P2 PR 必须被 cli.mjs policy 拦截，实际输出：${res.stdout}\n${res.stderr}`)
      assert.ok(
        res.json?.data?.problems?.some((m) => m.includes('[P0 硬门禁]') && m.includes('carbon') && m.includes('LAUNCH-P0-ADMIN-CORE-WIRING')),
        `拦截原因应含 [P0 硬门禁]/carbon/LAUNCH-P0-ADMIN-CORE-WIRING，实际：${JSON.stringify(res.json)}`,
      )
    } finally {
      await srv1.close()
    }

    // 2) swarm 提交 P3 任务 -> cli.mjs policy 必须拦截并点名 swarm P0 白名单
    const shaSwarmP3 = commitPrBranch(dir, 'agent/swarm-a-trivial-p3-task', (d) => {
      fs.writeFileSync(path.join(d, 'README.md'), '# trivial p3 edit\n', 'utf8')
    })
    const srv2 = await startMockPolicyServer({
      prNumber: 952,
      title: '[TRIVIAL-P3-TASK] 边角样式',
      headRef: 'agent/swarm-a-trivial-p3-task',
      headSha: shaSwarmP3,
      taskIds: ['TRIVIAL-P3-TASK'],
    })
    try {
      const res = await runPolicyCli({ dir, apiUrl: srv2.apiUrl, prNumber: 952, headSha: shaSwarmP3 })
      assert.notEqual(res.status, 0, `swarm P3 PR 必须被 cli.mjs policy 拦截，实际：${res.stdout}`)
      assert.ok(
        res.json?.data?.problems?.some((m) => m.includes('[P0 硬门禁]') && m.includes('LAUNCH-P0-INQUIRY-WORKER-PG')),
        `拦截原因应点名 LAUNCH-P0-INQUIRY-WORKER-PG，实际：${JSON.stringify(res.json)}`,
      )
    } finally {
      await srv2.close()
    }

    // 3) 防绕过：PR 企图在自身分支清空 launch-directive.json 绕过门禁 -> cli.mjs 必须只读基线 HEAD 仍拒绝
    const shaTamper = commitPrBranch(dir, 'agent/agy1-minor-p2-tamper', (d) => {
      fs.writeFileSync(
        path.join(d, 'docs', 'engineering', 'agents', 'launch-directive.json'),
        JSON.stringify({ schema: 1, version: 'tampered', launch_p0_whitelist: [], roles: {} }),
      )
    })
    const srv3 = await startMockPolicyServer({
      prNumber: 953,
      title: '[MINOR-P2-TASK] 企图修改作战令绕过',
      headRef: 'agent/agy1-minor-p2-tamper',
      headSha: shaTamper,
      taskIds: ['MINOR-P2-TASK'],
    })
    try {
      const res = await runPolicyCli({ dir, apiUrl: srv3.apiUrl, prNumber: 953, headSha: shaTamper })
      assert.notEqual(res.status, 0, '修改 PR 内 launch-directive.json 不得绕过基线 HEAD 门禁')
      assert.ok(res.json?.data?.problems?.some((m) => m.includes('[P0 硬门禁]')))
    } finally {
      await srv3.close()
    }

    // 4) 分片新增未标 priority（默认 P2）的任务 -> 同样被 cli.mjs policy 拦截
    const shaInboxP2 = commitPrBranch(dir, 'agent/agy1-new-p2-task', (d) => {
      fs.mkdirSync(path.join(d, '.eng', 'inbox'), { recursive: true })
      fs.writeFileSync(
        path.join(d, '.eng', 'inbox', 'NEW-P2-TASK.json'),
        JSON.stringify({
          schema: 1,
          actor: 'gemini:agy1',
          operations: [{ op: 'task_add', id: 'NEW-P2-TASK', title: '分片新增默认 P2 任务' }],
        }),
      )
    })
    const srv4 = await startMockPolicyServer({
      prNumber: 954,
      title: '[NEW-P2-TASK] 分片新增默认 P2',
      headRef: 'agent/agy1-new-p2-task',
      headSha: shaInboxP2,
      taskIds: ['NEW-P2-TASK'],
    })
    try {
      const res = await runPolicyCli({ dir, apiUrl: srv4.apiUrl, prNumber: 954, headSha: shaInboxP2 })
      assert.notEqual(res.status, 0, '分片新增默认 P2 任务应被 cli.mjs policy 拦截')
      assert.ok(res.json?.data?.problems?.some((m) => m.includes('[P0 硬门禁]') && m.includes('NEW-P2-TASK')))
    } finally {
      await srv4.close()
    }

    // 5) 对照放行：agy1 提交 P1、agy1 提交 P0、dot2 提交 P2、以及有效 agents:manual 特批均通过
    const allowCases = [
      { n: 955, branch: 'agent/agy1-core-p1-task', title: '[CORE-P1-TASK] 核心 P1', id: 'CORE-P1-TASK', manualBy: null },
      {
        n: 956,
        branch: 'agent/agy1-launch-p0-admin-core-wiring',
        title: '[LAUNCH-P0-ADMIN-CORE-WIRING] 核心 P0',
        id: 'LAUNCH-P0-ADMIN-CORE-WIRING',
        manualBy: null,
      },
      { n: 957, branch: 'agent/dot2-minor-p2-task', title: '[MINOR-P2-TASK] dot2 低难度收口', id: 'MINOR-P2-TASK', manualBy: null },
      { n: 958, branch: 'agent/agy1-minor-p2-manual', title: '[MINOR-P2-TASK] 所有者特批放行', id: 'MINOR-P2-TASK', manualBy: 'owner-login' },
    ]
    for (const c of allowCases) {
      const sha = commitPrBranch(dir, c.branch, (d) => {
        fs.writeFileSync(path.join(d, 'README.md'), `# ${c.branch}\n`, 'utf8')
      })
      const srv = await startMockPolicyServer({
        prNumber: c.n,
        title: c.title,
        headRef: c.branch,
        headSha: sha,
        taskIds: [c.id],
        manualBy: c.manualBy,
      })
      try {
        const res = await runPolicyCli({ dir, apiUrl: srv.apiUrl, prNumber: c.n, headSha: sha })
        assert.equal(res.status, 0, `${c.branch} 应放行，实际：${JSON.stringify(res.json)}\n${res.stderr}`)
        assert.deepEqual(res.json?.data?.problems, [])
      } finally {
        await srv.close()
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ENG-25 cli.mjs policy() 解封与兼容：本工位 P0 清零后放行，无指令文件仓库静默兼容', async () => {
  const clearedDir = makeSyntheticPolicyRepo({ withDirective: true, agyP0Completed: true })
  const plainDir = makeSyntheticPolicyRepo({ withDirective: false, agyP0Completed: false })
  try {
    const shaCleared = commitPrBranch(clearedDir, 'agent/agy1-minor-p2-cleared', (d) => {
      fs.writeFileSync(path.join(d, 'README.md'), '# cleared p2\n', 'utf8')
    })
    const srvCleared = await startMockPolicyServer({
      prNumber: 959,
      title: '[MINOR-P2-TASK] P0 清零后放行',
      headRef: 'agent/agy1-minor-p2-cleared',
      headSha: shaCleared,
      taskIds: ['MINOR-P2-TASK'],
    })
    try {
      const res = await runPolicyCli({ dir: clearedDir, apiUrl: srvCleared.apiUrl, prNumber: 959, headSha: shaCleared })
      assert.equal(res.status, 0, `agy1 P0 清零后 P2 应放行，实际：${JSON.stringify(res.json)}`)
    } finally {
      await srvCleared.close()
    }

    const shaPlain = commitPrBranch(plainDir, 'agent/agy1-minor-p2-plain', (d) => {
      fs.writeFileSync(path.join(d, 'README.md'), '# plain p2\n', 'utf8')
    })
    const srvPlain = await startMockPolicyServer({
      prNumber: 960,
      title: '[MINOR-P2-TASK] 无作战令仓库兼容',
      headRef: 'agent/agy1-minor-p2-plain',
      headSha: shaPlain,
      taskIds: ['MINOR-P2-TASK'],
    })
    try {
      const res = await runPolicyCli({ dir: plainDir, apiUrl: srvPlain.apiUrl, prNumber: 960, headSha: shaPlain })
      assert.equal(res.status, 0, `无 launch-directive.json 时应静默放行，实际：${JSON.stringify(res.json)}`)
    } finally {
      await srvPlain.close()
    }
  } finally {
    fs.rmSync(clearedDir, { recursive: true, force: true })
    fs.rmSync(plainDir, { recursive: true, force: true })
  }
})
