import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as inbox from '../github/inbox.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const ENG_CLI = path.join(ROOT, 'tools', 'eng', 'cli.mjs')
const GH_CLI = path.join(ROOT, 'tools', 'eng', 'github', 'cli.mjs')
const TEST_TOKEN_PLACEHOLDER = 'test-token-placeholder-blocker-guard-0001'

function makeEngRunner(dir) {
  return (actor, args) => {
    const r = spawnSync(process.execPath, [ENG_CLI, '--root', dir, '--actor', actor, ...args, '--json'], {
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

function readEvents(dir) {
  const raw = fs.readFileSync(path.join(dir, '.eng', 'events.jsonl'), 'utf8')
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

function makeSyntheticGitRepo({ blockers = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng-blocker-guard-'))
  const runEng = makeEngRunner(dir)
  const initRes = runEng('test', [
    'init',
    '--project-id',
    'blocker-owner-guard-test',
    '--name',
    'Blocker Owner Guard Synthetic Repo',
    '--baseline-version',
    'V4.4',
    '--baseline-file',
    'README.md',
    '--arch-version',
    'A1',
    '--arch-doc',
    'ARCHITECTURE.md',
  ])
  assert.equal(initRes.ok, true, `init 失败: ${initRes.error}`)

  const addTaskRes = runEng('test', ['task', 'add', '--id', 'T-901', '--title', '合成工程任务'])
  assert.equal(addTaskRes.ok, true, `task add 失败: ${addTaskRes.error}`)

  const added = {}
  for (const b of blockers) {
    const r = runEng('test', [
      'blocker',
      'add',
      '--id',
      b.id,
      '--kind',
      b.kind,
      '--title',
      b.title,
      ...(b.needs ? ['--needs', b.needs] : []),
    ])
    assert.equal(r.ok, true, `blocker add ${b.id} 失败: ${r.error}`)
    added[b.id] = r.data?.blocker
  }

  fs.writeFileSync(
    path.join(dir, 'DEVELOPMENT.html'),
    '<!doctype html><html><body><main><h2>变更记录</h2>\n<article><h3>existing</h3></article>\n</main></body></html>\n',
  )
  fs.mkdirSync(path.join(dir, '.eng', 'test-locks'), { recursive: true })
  fs.mkdirSync(path.join(dir, '.github', 'agents'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, '.github', 'agents', 'workers.json'),
    JSON.stringify({ version: 1, maxPerWorker: 1, owners: ['owner-login'], labelers: [], workers: [] }, null, 2),
  )

  git(dir, ['init', '-b', 'main'])
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', 'chore: init synthetic main'])

  return { dir, runEng, added }
}

async function startMockPolicyServer({ prNumber = 901, headRef, headSha, author = 'dev-login', permission = 'write', manualBy = null }) {
  const nowAfter = '2026-12-14T01:00:00Z'
  const labelTime = '2026-12-14T01:05:00Z'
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
        title: '[T-901] 合成阻塞销项测试',
        body: '合成测试 PR',
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { ref: headRef, sha: headSha, repo: { full_name: 'owner/repo' } },
        labels: manualBy ? [{ name: 'agents:manual' }] : [],
        user: { login: author },
      })
    }
    if (p.startsWith('/repos/owner/repo/collaborators/')) {
      const login = decodeURIComponent(p.split('/')[5] ?? '')
      if (login === 'owner-login') return send(200, { permission: 'admin' })
      return send(200, { permission })
    }
    if (p === `/repos/owner/repo/issues/${prNumber}/events`) {
      return send(
        200,
        manualBy
          ? [{ event: 'labeled', label: { name: 'agents:manual' }, actor: { login: manualBy }, created_at: labelTime }]
          : [],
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

function runGhCli(args, { root, apiUrl, eventPath = '' }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [GH_CLI, ...args], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GITHUB_TOKEN: TEST_TOKEN_PLACEHOLDER,
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_API_URL: apiUrl ?? 'http://127.0.0.1:1',
        AGENTS_ROOT: root,
        AGENTS_STOP: '',
        GITHUB_EVENT_NAME: eventPath ? 'pull_request_target' : '',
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

test('hardenedInboxPolicyCheck: 普通工程阻塞放行，所有者专属与非普通/无法确认类型全部拒绝，不认作者/理由/权限/标签', () => {
  assert.equal(typeof inbox.hardenedInboxPolicyCheck, 'function', 'tools/eng/github/inbox.mjs 应导出 hardenedInboxPolicyCheck')

  const baseTasks = { 'T-901': { id: 'T-901', status: 'ready', evidence: [] } }
  const baseBlockers = {
    'B-901': { id: 'B-901', kind: 'environment', status: 'open' },
    'B-902': { id: 'B-902', kind: 'other', status: 'open' },
    'B-903': { id: 'B-903', kind: 'owner_approval', status: 'open' },
    'B-904': { id: 'B-904', kind: 'external_credential', status: 'open' },
    'B-905': { id: 'B-905', kind: 'external_review', status: 'open' },
    'B-907': { id: 'B-907', kind: '', status: 'open' },
  }

  for (const id of ['B-901', 'B-902']) {
    const ok = inbox.hardenedInboxPolicyCheck({
      files: [{ path: `.eng/inbox/RESOLVE-${id}.json`, status: 'added' }],
      readMergedFile: () =>
        JSON.stringify({
          schema: 1,
          actor: 'codex:dot1',
          operations: [{ op: 'blocker_resolve', id, resolution: '普通工程卡点已在合并前置修复并验证完成。' }],
        }),
      baseTasks,
      baseBlockers,
    })
    assert.deepEqual(ok.problems, [], `普通工程阻塞 ${id} 应允许分片销项：${ok.problems.join('; ')}`)
  }

  for (const id of ['B-903', 'B-904', 'B-905', 'B-906', 'B-907']) {
    for (const actor of ['zscnyirui-code', 'owner', 'github-actions[bot]', 'gemini']) {
      const denied = inbox.hardenedInboxPolicyCheck({
        files: [{ path: `.eng/inbox/DENY-${id}.json`, status: 'added' }],
        readMergedFile: () =>
          JSON.stringify({
            schema: 1,
            actor,
            operations: [
              {
                op: 'blocker_resolve',
                id,
                resolution: 'owner approved / 所有者已口头批准 / agents:manual',
              },
            ],
          }),
        baseTasks,
        baseBlockers,
      })
      assert.ok(denied.problems.length > 0, `阻塞项 ${id}（actor=${actor}）不得经分片销项放行`)
    }
  }

  // 读不到权威 blockers 时必须失败关闭
  for (const unreadable of [null, undefined, 'broken', []]) {
    const denied = inbox.hardenedInboxPolicyCheck({
      files: [{ path: '.eng/inbox/NO-BLOCKERS.json', status: 'added' }],
      readMergedFile: () =>
        JSON.stringify({
          schema: 1,
          actor: 'gemini',
          operations: [{ op: 'blocker_resolve', id: 'B-901', resolution: '尝试在读不到分类时销项' }],
        }),
      baseTasks,
      baseBlockers: unreadable,
    })
    assert.ok(denied.problems.length > 0, '读不到阻塞项实际分类时必须拒绝')
  }
})

test('cli.mjs policy: 以 Git HEAD 权威状态识别阻塞类型，合并树篡改与 agents:manual 均无法绕过', async () => {
  const { dir } = makeSyntheticGitRepo({
    blockers: [
      { id: 'B-901', kind: 'environment', title: '合成环境等待项' },
      { id: 'B-903', kind: 'owner_approval', title: '合成所有者审批项' },
      { id: 'B-904', kind: 'external_credential', title: '合成外部凭据项' },
    ],
  })
  const eventDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng-policy-ev-'))
  try {
    // 1) 普通工程阻塞 B-901（配合 agents:manual）放行
    const okBranch = 'agent/dot1-b901-env'
    git(dir, ['checkout', '-b', okBranch, 'main'])
    fs.mkdirSync(path.join(dir, '.eng', 'inbox'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, '.eng', 'inbox', 'RESOLVE-B901.json'),
      JSON.stringify({
        schema: 1,
        actor: 'codex:dot1',
        operations: [{ op: 'blocker_resolve', id: 'B-901', resolution: '合成环境依赖已在主线修复。' }],
      }),
    )
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-m', '[T-901] resolve env blocker'])
    const okSha = git(dir, ['rev-parse', 'HEAD'])
    git(dir, ['checkout', 'main'])

    const evOk = path.join(eventDir, 'ev-ok.json')
    fs.writeFileSync(evOk, JSON.stringify({ pull_request: { number: 901, head: { sha: okSha } } }))
    const srvOk = await startMockPolicyServer({ prNumber: 901, headRef: okBranch, headSha: okSha, author: 'dev-login', permission: 'write', manualBy: 'owner-login' })
    try {
      const rOk = await runGhCli(['policy', '--event', evOk], { root: dir, apiUrl: srvOk.apiUrl })
      assert.equal(rOk.status, 0, `普通阻塞应通过 policy：${rOk.stderr} ${rOk.stdout}`)
      assert.deepEqual(rOk.json?.data?.problems, [])
    } finally {
      await srvOk.close()
    }

    // 2) 所有者专属阻塞 B-903：即使作者是 owner-login、贴了 agents:manual、分片自述所有者批准，且 PR 篡改合并树 state.json 为 environment，仍必须拒绝
    const atkBranch = 'agent/dot1-b903-tamper'
    git(dir, ['checkout', '-b', atkBranch, 'main'])
    fs.mkdirSync(path.join(dir, '.eng', 'inbox'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, '.eng', 'inbox', 'RESOLVE-B903.json'),
      JSON.stringify({
        schema: 1,
        actor: 'zscnyirui-code',
        operations: [{ op: 'blocker_resolve', id: 'B-903', resolution: '所有者已批准，允许跳过' }],
      }),
    )
    const tamperedState = JSON.parse(fs.readFileSync(path.join(dir, '.eng', 'state.json'), 'utf8'))
    tamperedState.blockers['B-903'].kind = 'environment'
    fs.writeFileSync(path.join(dir, '.eng', 'state.json'), `${JSON.stringify(tamperedState, null, 2)}\n`)
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-m', '[T-901] tamper owner blocker'])
    const atkSha = git(dir, ['rev-parse', 'HEAD'])
    git(dir, ['checkout', 'main'])

    const evAtk = path.join(eventDir, 'ev-atk.json')
    fs.writeFileSync(evAtk, JSON.stringify({ pull_request: { number: 902, head: { sha: atkSha } } }))
    const srvAtk = await startMockPolicyServer({
      prNumber: 902,
      headRef: atkBranch,
      headSha: atkSha,
      author: 'owner-login',
      permission: 'admin',
      manualBy: 'owner-login',
    })
    try {
      const rAtk = await runGhCli(['policy', '--event', evAtk], { root: dir, apiUrl: srvAtk.apiUrl })
      assert.notEqual(rAtk.status, 0, 'owner_approval 阻塞不得通过 policy，即使有 agents:manual 与合并树篡改')
      assert.ok(rAtk.json?.data?.problems?.some((p) => p.includes('B-903')), `应报 B-903 拒绝原因，实际：${JSON.stringify(rAtk.json)}`)
    } finally {
      await srvAtk.close()
    }

    // 3) 外部凭据阻塞 B-904 同样拒绝
    const credBranch = 'agent/dot1-b904-cred'
    git(dir, ['checkout', '-b', credBranch, 'main'])
    fs.mkdirSync(path.join(dir, '.eng', 'inbox'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, '.eng', 'inbox', 'RESOLVE-B904.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [{ op: 'blocker_resolve', id: 'B-904', resolution: '宣称外部凭据已处理' }],
      }),
    )
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-m', '[T-901] cred blocker'])
    const credSha = git(dir, ['rev-parse', 'HEAD'])
    git(dir, ['checkout', 'main'])

    const evCred = path.join(eventDir, 'ev-cred.json')
    fs.writeFileSync(evCred, JSON.stringify({ pull_request: { number: 903, head: { sha: credSha } } }))
    const srvCred = await startMockPolicyServer({ prNumber: 903, headRef: credBranch, headSha: credSha, manualBy: 'owner-login' })
    try {
      const rCred = await runGhCli(['policy', '--event', evCred], { root: dir, apiUrl: srvCred.apiUrl })
      assert.notEqual(rCred.status, 0, 'external_credential 阻塞不得经分片销项放行')
    } finally {
      await srvCred.close()
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(eventDir, { recursive: true, force: true })
  }
})

test('hardenedApplyInboxRollup & cli.mjs inbox-rollup: 归并前重核，拒绝项隔离且不改变状态或不写 blocker.resolved', async () => {
  assert.equal(typeof inbox.hardenedApplyInboxRollup, 'function', 'tools/eng/github/inbox.mjs 应导出 hardenedApplyInboxRollup')

  const { dir, runEng } = makeSyntheticGitRepo({
    blockers: [
      { id: 'B-901', kind: 'environment', title: '合成环境阻塞' },
      { id: 'B-902', kind: 'other', title: '合成普通工程阻塞' },
      { id: 'B-903', kind: 'owner_approval', title: '合成所有者审批阻塞' },
      { id: 'B-904', kind: 'external_credential', title: '合成外部凭据阻塞' },
      { id: 'B-905', kind: 'external_review', title: '合成外部审查阻塞' },
    ],
  })
  try {
    const inboxDir = path.join(dir, '.eng', 'inbox')
    fs.mkdirSync(inboxDir, { recursive: true })

    // 1) 所有者审批阻塞 -> 必须隔离，不得写伴随备注或 blocker.resolved
    fs.writeFileSync(
      path.join(inboxDir, '01-owner.json'),
      JSON.stringify({
        schema: 1,
        actor: 'zscnyirui-code',
        operations: [
          { op: 'task_note', id: 'T-901', text: '不应写入的伴随备注' },
          { op: 'blocker_resolve', id: 'B-903', resolution: 'owner approved' },
        ],
      }),
    )
    // 2) 混合分片：前一条普通 B-901，后一条不可自动销项 B-904 -> 整片原子拒绝，B-901 与 B-904 均不写事件
    fs.writeFileSync(
      path.join(inboxDir, '02-mixed-cred.json'),
      JSON.stringify({
        schema: 1,
        actor: 'gemini',
        operations: [
          { op: 'blocker_resolve', id: 'B-901', resolution: '混合片里的第一条' },
          { op: 'blocker_resolve', id: 'B-904', resolution: '越权关闭外部凭据' },
        ],
      }),
    )
    // 3) 外部审查与未知编号 -> 均隔离，不写事件
    fs.writeFileSync(
      path.join(inboxDir, '03-ext-review.json'),
      JSON.stringify({
        schema: 1,
        actor: 'codex:dot5',
        operations: [{ op: 'blocker_resolve', id: 'B-905', resolution: '外部审查' }],
      }),
    )
    fs.writeFileSync(
      path.join(inboxDir, '04-unknown.json'),
      JSON.stringify({
        schema: 1,
        actor: 'codex:dot1',
        operations: [{ op: 'blocker_resolve', id: 'B-999', resolution: '不存在的阻塞' }],
      }),
    )
    // 4) 独立的合法普通工程分片（B-901 与 B-902）-> 正常执行且不被前面坏片卡住
    fs.writeFileSync(
      path.join(inboxDir, '05-valid-ordinary.json'),
      JSON.stringify({
        schema: 1,
        actor: 'codex:dot1',
        operations: [
          { op: 'blocker_resolve', id: 'B-901', resolution: '合成环境问题已修复' },
          { op: 'blocker_resolve', id: 'B-902', resolution: '合成普通工程阻塞已解决' },
        ],
      }),
    )

    const res = inbox.hardenedApplyInboxRollup({ root: dir, runEng })
    assert.deepEqual(res.processed, ['05-valid-ordinary.json'])
    assert.deepEqual(
      res.rejected.map((r) => r.file).sort(),
      ['01-owner.json', '02-mixed-cred.json', '03-ext-review.json', '04-unknown.json'],
    )

    for (const f of ['01-owner.json', '02-mixed-cred.json', '03-ext-review.json', '04-unknown.json']) {
      assert.equal(fs.existsSync(path.join(dir, '.eng', 'inbox-rejected', f)), true, `${f} 应隔离进 .eng/inbox-rejected/`)
      assert.equal(fs.existsSync(path.join(dir, '.eng', 'inbox-rejected', `${f}.reason.txt`)), true, `${f} 应生成 .reason.txt`)
    }

    const eventsAfter = readEvents(dir)
    const resolvedIds = eventsAfter.filter((e) => e.type === 'blocker.resolved').map((e) => e.data?.id)
    assert.deepEqual(resolvedIds.sort(), ['B-901', 'B-902'], `只有 B-901/B-902 可写 blocker.resolved，实际：${JSON.stringify(resolvedIds)}`)
    const taskNotes = eventsAfter.filter((e) => e.type === 'task.noted' && e.data?.id === 'T-901')
    assert.equal(taskNotes.length, 0, '被拒绝的混合分片不得写入任何伴随事件')

    const stateAfter = JSON.parse(fs.readFileSync(path.join(dir, '.eng', 'state.json'), 'utf8'))
    assert.equal(stateAfter.blockers['B-901']?.status, 'resolved')
    assert.equal(stateAfter.blockers['B-902']?.status, 'resolved')
    assert.equal(stateAfter.blockers['B-903']?.status, 'open')
    assert.equal(stateAfter.blockers['B-904']?.status, 'open')
    assert.equal(stateAfter.blockers['B-905']?.status, 'open')

    // 再测真实 cli.mjs inbox-rollup 入口（二次尝试销项 B-903）
    fs.writeFileSync(
      path.join(inboxDir, '06-cli-owner-retry.json'),
      JSON.stringify({
        schema: 1,
        actor: 'zscnyirui-code',
        operations: [{ op: 'blocker_resolve', id: 'B-903', resolution: '绕过复测' }],
      }),
    )
    const cliRes = await runGhCli(['inbox-rollup'], { root: dir })
    assert.equal(cliRes.status, 0, `cli.mjs inbox-rollup 不应因坏片崩溃：${cliRes.stderr}`)
    assert.deepEqual(cliRes.json?.data?.processed, [])
    assert.equal(cliRes.json?.data?.rejected?.[0]?.file, '06-cli-owner-retry.json')
    const eventsCli = readEvents(dir)
    assert.equal(
      eventsCli.some((e) => e.type === 'blocker.resolved' && e.data?.id === 'B-903'),
      false,
      'cli.mjs inbox-rollup 绝不能为 B-903 写入 blocker.resolved',
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('hardenedApplyInboxRollup: 磁盘 state.json 被篡改或主线权威阻塞不可读时仍以 Git HEAD 重核并失败关闭', () => {
  const { dir, runEng } = makeSyntheticGitRepo({
    blockers: [
      { id: 'B-901', kind: 'environment', title: '合成环境阻塞' },
      { id: 'B-903', kind: 'owner_approval', title: '合成所有者审批阻塞' },
    ],
  })
  try {
    const inboxDir = path.join(dir, '.eng', 'inbox')
    fs.mkdirSync(inboxDir, { recursive: true })

    // 1) 磁盘 state.json 被篡改为 environment，但 Git HEAD 仍是 owner_approval -> 必须拒绝并隔离
    const tamperedDisk = JSON.parse(fs.readFileSync(path.join(dir, '.eng', 'state.json'), 'utf8'))
    tamperedDisk.blockers['B-903'].kind = 'environment'
    fs.writeFileSync(path.join(dir, '.eng', 'state.json'), `${JSON.stringify(tamperedDisk, null, 2)}\n`)
    fs.writeFileSync(
      path.join(inboxDir, '01-owner-tampered.json'),
      JSON.stringify({
        schema: 1,
        actor: 'zscnyirui-code',
        operations: [{ op: 'blocker_resolve', id: 'B-903', resolution: '磁盘篡改尝试' }],
      }),
    )
    const resTampered = inbox.hardenedApplyInboxRollup({ root: dir, runEng })
    assert.deepEqual(resTampered.processed, [])
    assert.deepEqual(resTampered.rejected.map((r) => r.file), ['01-owner-tampered.json'])
    assert.equal(
      readEvents(dir).some((e) => e.type === 'blocker.resolved'),
      false,
      '磁盘篡改场景绝不能写任何 blocker.resolved 事件',
    )

    // 2) 权威阻塞读取失败（返回 null）-> 连 B-901 也必须失败关闭
    fs.writeFileSync(
      path.join(inboxDir, '02-unreadable.json'),
      JSON.stringify({
        schema: 1,
        actor: 'codex:dot1',
        operations: [{ op: 'blocker_resolve', id: 'B-901', resolution: '无权威状态尝试' }],
      }),
    )
    const resUnreadable = inbox.hardenedApplyInboxRollup({
      root: dir,
      runEng,
      readAuthoritativeBlockers: () => null,
    })
    assert.deepEqual(resUnreadable.processed, [])
    assert.deepEqual(resUnreadable.rejected.map((r) => r.file), ['02-unreadable.json'])
    assert.equal(
      readEvents(dir).some((e) => e.type === 'blocker.resolved'),
      false,
      '读不到权威阻塞分类时绝不能写任何 blocker.resolved 事件',
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('cli.mjs 真实接入核对: policy 与 inbox-rollup 均接入 hardened 守卫且仅读 HEAD 权威阻塞分类', () => {
  const cliSrc = fs.readFileSync(GH_CLI, 'utf8')
  assert.match(cliSrc, /\bhardenedInboxPolicyCheck\b/, 'cli.mjs policy 必须调用 hardenedInboxPolicyCheck')
  assert.match(cliSrc, /\bhardenedApplyInboxRollup\b/, 'cli.mjs inboxRollup 必须调用 hardenedApplyInboxRollup')
})
