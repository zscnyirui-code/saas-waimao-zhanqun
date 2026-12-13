// #321：用真实 Git 的 pre-push 协议验证只新建分支。唯一远端是测试临时目录里的裸仓库。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync } from 'node:fs'
import { devNull } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { makeProject, okData } from './helpers.mjs'

const target = 'refs/heads/agent/dot5-register-test-publish'
const other = 'refs/heads/agent/dot5-register-test-second'
const main = 'refs/heads/main'

function fixture(t) {
  const p = makeProject()
  t.after(p.cleanup)
  const remote = p.scratch('local.git')
  const hooks = p.scratch('hooks')
  mkdirSync(hooks)
  const hook = join(hooks, 'pre-push')
  copyFileSync(new URL('../github/task-registration-create-only.sh', import.meta.url), hook)
  chmodSync(hook, 0o700)

  function git(args, vars = {}, expected = 0) {
    const result = spawnSync('git', args, {
      cwd: p.root, encoding: 'utf8', timeout: 15_000,
      env: {
        PATH: process.env.PATH, HOME: p.base, GIT_ALLOW_PROTOCOL: 'file',
        GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
        ...vars,
      },
    })
    assert.ifError(result.error)
    assert.equal(result.status, expected, args.join(' ') + '\n' + result.stderr)
    return result.stdout.trimEnd()
  }

  const base = p.commitAll('synthetic baseline')
  git(['clone', '--bare', '--no-local', '.', remote])
  okData(p.run(['task', 'add', '--id', 'TEST-PUBLISH', '--title', '登记分支验收']))
  git(['add', '--', '.eng/events.jsonl', '.eng/state.json'])
  assert.equal(git(['diff', '--cached', '--name-only']), '.eng/events.jsonl\n.eng/state.json')
  git(['commit', '-qm', '[TEST-PUBLISH] register fixture'])
  const commit = git(['rev-parse', 'HEAD'])
  assert.equal(git(['rev-parse', 'HEAD^']), base)

  const refs = () => git(['-C', remote, 'for-each-ref', '--format=%(refname) %(objectname)'])
  assert.equal(refs(), main + ' ' + base)
  function push(refs, expected, vars = {}) {
    git(['-c', 'core.hooksPath=' + hooks, 'push', '--porcelain', '--no-force', remote, ...refs], {
      INTAKE_CREATE_REF: target, INTAKE_CREATE_COMMIT: commit, INTAKE_CREATE_REMOTE: remote, ...vars,
    }, expected)
  }
  function reject(specs, vars) {
    const before = refs()
    push(specs, 1, vars)
    assert.equal(refs(), before)
  }
  return { git, remote, base, commit, push, reject, refs }
}

test('321: publish creates precisely the requested registration branch at the staged commit', (t) => {
  const { base, commit, push, refs } = fixture(t)
  push(['HEAD:' + target], 0)
  assert.equal(refs(), target + ' ' + commit + '\n' + main + ' ' + base)
})

test('321: refuse a competing branch created at the base even when ordinary Git would fast-forward', (t) => {
  const { git, remote, base, reject, refs } = fixture(t)
  git(['-C', remote, 'update-ref', target, base])
  assert.equal(refs(), target + ' ' + base + '\n' + main + ' ' + base)
  const spec = 'HEAD:' + target
  const ordinary = git(['push', '--dry-run', '--no-force', '--porcelain', remote, spec])
  assert.ok(ordinary.split('\n').some((line) => line.startsWith(' \t') && line.includes(':' + target + '\t')))
  reject([spec])
})

test('321: refuse main, a different task, an out-of-scope branch, wrong source or wrong remote', (t) => {
  const { reject, base } = fixture(t)
  reject(['HEAD:' + main])
  reject(['HEAD:' + other])
  const invalid = 'refs/heads/unrelated'
  reject(['HEAD:' + invalid], { INTAKE_CREATE_REF: invalid })
  reject([base + ':' + target])
  reject(['HEAD:' + target], { INTAKE_CREATE_REMOTE: 'different-local-path' })
})

test('321: reject all updates when a second new ref accompanies the allowed ref', (t) => {
  const { reject } = fixture(t)
  reject(['HEAD:' + target, 'HEAD:' + other])
})
