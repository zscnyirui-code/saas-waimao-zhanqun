import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { activeRef, change, checkMany, config, DEFAULT_GIT_TIMEOUT_MS, verifyBridgeReadback } from '../lib/claims-git-v2.mjs'

const gitOk = (cwd, args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } })
  assert.equal(r.status, 0, `git ${args.join(' ')} 失败: ${r.stderr}`)
  return r.stdout.trim()
}

function setupBareAndWork() {
  const root = mkdtempSync(join(tmpdir(), 'fix-git-v2-timeout-'))
  const remote = join(root, 'remote.git')
  const work = join(root, 'work')
  gitOk(root, ['init', '--bare', remote])
  gitOk(root, ['clone', remote, work])
  gitOk(work, ['config', 'user.name', 'Test'])
  gitOk(work, ['config', 'user.email', 'test@example.invalid'])
  writeFileSync(join(work, 'README.md'), 'init\n')
  gitOk(work, ['add', 'README.md'])
  gitOk(work, ['commit', '-m', 'init'])
  gitOk(work, ['push', '-u', 'origin', 'HEAD:refs/heads/main'])
  gitOk(work, ['push', 'origin', `HEAD:${activeRef}`])
  gitOk(work, ['checkout', '-b', 'agent/test-timeout'])
  return { root, remote, work }
}

test('FIX-CLAIMS-GIT-V2-TIMEOUT: 默认网络超时提升至 >= 30s 且 verifyBridgeReadback 容忍写后复制延迟并保持失败关闭', () => {
  assert.ok(DEFAULT_GIT_TIMEOUT_MS >= 30_000, `默认超时应 >= 30000ms，实际 ${DEFAULT_GIT_TIMEOUT_MS}`)

  const commit = 'a'.repeat(40)
  const parent = 'b'.repeat(40)
  const other = 'c'.repeat(40)

  // 1) 前两次回读看到旧 parent（GitHub REST -> Git HTTPS 同步延迟），第 3 次读到新 commit → 成功
  let calls = 0
  const ok = verifyBridgeReadback({
    readActual: () => {
      calls++
      return calls < 3 ? parent : commit
    },
    expectedCommit: commit,
    parent,
    delaysMs: [0, 1, 1, 1],
  })
  assert.equal(ok, 'matched')
  assert.equal(calls, 3)

  // 2) 并发写者抢先写入其他 commit → 立刻返回 changed 触发 CAS 重试，不空等
  let raceCalls = 0
  const race = verifyBridgeReadback({
    readActual: () => {
      raceCalls++
      return other
    },
    expectedCommit: commit,
    parent,
    delaysMs: [0, 1, 1, 1],
  })
  assert.equal(race, 'changed')
  assert.equal(raceCalls, 1)

  // 3) 全部回读仍只看到旧 parent → 失败关闭（stale），绝不放行
  let staleCalls = 0
  const stale = verifyBridgeReadback({
    readActual: () => {
      staleCalls++
      return parent
    },
    expectedCommit: commit,
    parent,
    delaysMs: [0, 1, 1],
  })
  assert.equal(stale, 'stale')
  assert.equal(staleCalls, 3)
})

test('FIX-CLAIMS-GIT-V2-TIMEOUT: 瞬时 ls-remote 失败自动重试恢复；持续不可达仍严格报 claims_unreachable', () => {
  const { root, work } = setupBareAndWork()
  const binDir = join(root, 'fake-bin')
  const counterFile = join(root, 'ls-count.txt')
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()
  const oldEnv = { ...process.env }
  try {
    spawnSync('mkdir', ['-p', binDir])
    writeFileSync(counterFile, '0')
    const wrapper = join(binDir, 'git')
    writeFileSync(
      wrapper,
      `#!/usr/bin/env bash
if [ "$1" = "ls-remote" ]; then
  n=$(cat "${counterFile}")
  n=$((n + 1))
  echo "$n" > "${counterFile}"
  if [ "$n" -le "\${FAIL_LS_REMOTE_FIRST:-0}" ]; then
    echo "fatal: simulated transient timeout" >&2
    exit 128
  fi
fi
exec "${realGit}" "$@"
`,
    )
    chmodSync(wrapper, 0o755)

    process.env.PATH = `${binDir}:${oldEnv.PATH}`
    process.env.ENG_CLAIMS_MODE = 'git-v2'
    process.env.ENG_CLAIMS_GIT_TOKEN = 'a'.repeat(43)
    process.env.ENG_CLAIMS_GIT_RETRY_MS = '5,10'
    process.env.FAIL_LS_REMOTE_FIRST = '2'

    // 前 2 次 ls-remote 失败，第 3 次成功 → config() 自动恢复
    const cfg = config({ root: work })
    assert.equal(cfg.remote, 'origin')
    assert.equal(Number(readFileSync(counterFile, 'utf8').trim()), 3)

    // 超过重试次数持续失败 → 必须失败关闭抛出 claims_unreachable
    writeFileSync(counterFile, '0')
    process.env.FAIL_LS_REMOTE_FIRST = '10'
    assert.throws(() => config({ root: work }), { code: 'claims_unreachable' })
    assert.equal(Number(readFileSync(counterFile, 'utf8').trim()), 3)
  } finally {
    for (const k of ['PATH', 'ENG_CLAIMS_MODE', 'ENG_CLAIMS_GIT_TOKEN', 'ENG_CLAIMS_GIT_RETRY_MS', 'FAIL_LS_REMOTE_FIRST']) {
      if (oldEnv[k] === undefined) delete process.env[k]
      else process.env[k] = oldEnv[k]
    }
    rmSync(root, { recursive: true, force: true })
  }
})

test('FIX-CLAIMS-GIT-V2-TIMEOUT: checkMany 批量单次 fetch 并复用本地已拉取的不可变提交', () => {
  const { root, remote, work } = setupBareAndWork()
  const work2 = join(root, 'work2')
  const binDir = join(root, 'fake-bin2')
  const fetchLog = join(root, 'fetch-count.txt')
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()
  const oldEnv = { ...process.env }
  try {
    process.env.ENG_CLAIMS_MODE = 'git-v2'
    process.env.ENG_CLAIMS_GIT_TOKEN = 'b'.repeat(43)
    const cfg1 = config({ root: work })
    const ids = ['TASK-BATCH-1', 'TASK-BATCH-2', 'TASK-BATCH-3', 'TASK-BATCH-4']
    for (const id of ids) change({ root: work }, cfg1, id, 'acquire')

    // 另一份 --no-local 单分支全新克隆（走真实 upload-pack，不硬链裸库对象），不含上述 4 个租约提交对象
    gitOk(root, ['clone', '--no-local', '--single-branch', '--branch', 'main', remote, work2])
    gitOk(work2, ['checkout', '-b', 'agent/reader-2'])

    spawnSync('mkdir', ['-p', binDir])
    writeFileSync(fetchLog, '0')
    const wrapper = join(binDir, 'git')
    writeFileSync(
      wrapper,
      `#!/usr/bin/env bash
if [ "$1" = "fetch" ]; then
  n=$(cat "${fetchLog}")
  echo $((n + 1)) > "${fetchLog}"
fi
exec "${realGit}" "$@"
`,
    )
    chmodSync(wrapper, 0o755)
    process.env.PATH = `${binDir}:${oldEnv.PATH}`
    process.env.ENG_CLAIMS_GIT_TOKEN = 'c'.repeat(43)

    const cfg2 = config({ root: work2 })
    // 第一次查 4 个已领取任务：应合并为 1 次批量 git fetch，而不是 4 次串行 fetch
    const first = checkMany({ root: work2 }, cfg2, ids)
    for (const id of ids) assert.equal(first.get(id)?.mine, false)
    assert.equal(Number(readFileSync(fetchLog, 'utf8').trim()), 1, '4 个远端租约应合并为 1 次批量 fetch')

    // 第二次再查相同 4 个未变化提交：本地对象已存在，应为 0 次额外网络 fetch
    const second = checkMany({ root: work2 }, cfg2, ids)
    for (const id of ids) assert.equal(second.get(id)?.mine, false)
    assert.equal(Number(readFileSync(fetchLog, 'utf8').trim()), 1, '已缓存的不可变提交不应重复网络 fetch')
  } finally {
    for (const k of ['PATH', 'ENG_CLAIMS_MODE', 'ENG_CLAIMS_GIT_TOKEN']) {
      if (oldEnv[k] === undefined) delete process.env[k]
      else process.env[k] = oldEnv[k]
    }
    rmSync(root, { recursive: true, force: true })
  }
})
