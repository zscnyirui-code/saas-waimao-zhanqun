#!/usr/bin/env node
// #321：只在可信 main 的一次性检出里生成登记增量。此进程既不写远端，也不领取任务。
// 不能把 issue_comment 的正文、PR 分支脚本、工作流令牌或引发异常的原始输入交给 shell / 日志。
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { devNull } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const repository = 'zscnyirui-code/saas-waimao-zhanqun'
const owner = 'zscnyirui-code'
const prefix = '/eng-register '
const ledger = ['.eng/events.jsonl', '.eng/state.json']
const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
const actor = 'codex:dot5'
const plain = (x) => x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype
const isOwner = (x) => x?.login === owner && x.id === 257799537 && x.type === 'User'
const validId = (id) => typeof id === 'string' && id.length <= 64 && /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/.test(id)

function check(ok, reason) {
  if (!ok) throw new Error(reason)
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('Invalid registration JSON')
  }
}

function normalize(input) {
  const keys = ['id', 'title', 'kind', 'base']
  check(plain(input) && keys.every((key) => Object.hasOwn(input, key)), 'Missing registration fields')
  check(Object.keys(input).every((key) => [...keys, 'priority', 'deps'].includes(key)), 'Unexpected registration field')
  const { id, title, kind, base, priority = 'P2', deps = [] } = input
  check(validId(id) && !id.startsWith('XR-'), 'Invalid registration ID')
  check(typeof base === 'string' && /^[a-f0-9]{40}$/.test(base) && !/^0+$/.test(base), 'Invalid registration base')
  check(['feature', 'fix', 'infra', 'ops'].includes(kind) && ['P0', 'P1', 'P2', 'P3'].includes(priority), 'Invalid task kind or priority')
  check(
    typeof title === 'string' && title.length > 0 && title.length <= 120 && title === title.trim() && !title.startsWith('-') &&
      /^[\p{L}\p{M}\p{N} _.,:+/()=，。；：、（）·-]+$/u.test(title) && !title.includes('::'),
    'Invalid task title',
  )
  check(Array.isArray(deps) && deps.length <= 16 && new Set(deps).size === deps.length && deps.every(validId) && !deps.includes(id), 'Invalid dependencies')
  return { id, title, kind, base, priority, deps: [...deps], branch: 'agent/dot5-register-' + id.toLowerCase() }
}

export function parseRegistrationEvent(event) {
  const repo = event?.repository
  const issue = event?.issue
  check(repo?.full_name === repository && repo.id === 1475959695 && isOwner(repo.owner), 'Wrong registration repository')
  check(issue?.number === 321 && issue.state === 'closed' && plain(issue.pull_request), 'Wrong control PR')
  check(event.action === 'created' && isOwner(event.sender) && isOwner(event.comment?.user), 'Untrusted registration event')
  const body = event.comment.body
  check(
    typeof body === 'string' && Buffer.byteLength(body) <= 2048 && body.startsWith(prefix + '{') && body.endsWith('}') && !/[\r\n\u2028\u2029]/u.test(body),
    'Expected one registration command',
  )
  const raw = body.slice(prefix.length)
  const data = parseJson(raw)
  // JSON.parse 会覆盖同名字段。唯一允许的集合是字符串数组，去掉字符串后每个冒号应恰好对应一个键。
  const separators = raw.replace(/"(?:[^"\\]|\\.)*"/gu, '').split(':').length - 1
  check(plain(data) && Object.keys(data).length === separators, 'Ambiguous registration fields')
  return normalize(data)
}

function run(root, command, args) {
  // 显式 git-v2 禁用 task 系列命令的自动探测。子进程不继承身份、工作流密钥或可改写 Git/Node 行为的环境变量。
  const env = {
    PATH: process.env.PATH, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: '', ENG_CLAIMS_MODE: 'git-v2', ENG_SESSION: 'nosession',
  }
  try {
    return execFileSync(command, args, { cwd: root, env, timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
  } catch {
    throw new Error('Registration command failed')
  }
}

function verifyLedger(root) {
  const file = (name) => {
    const path = join(root, name)
    const stat = lstatSync(path)
    check(stat.isFile() && stat.nlink === 1 && realpathSync(path) === path, 'Unsafe ledger path')
    return readFileSync(path)
  }
  const events = file(ledger[0])
  const state = parseJson(file(ledger[1]).toString('utf8'))
  const verified = parseJson(run(root, process.execPath, [cli, 'verify', '--actor', actor, '--json', '--root', root]))
  check(verified.ok === true && verified.data?.ok === true && verified.data.warnings?.length === 0, 'Ledger does not verify')
  check(verified.data.events === state.seq && verified.data.head === state.head && events.at(-1) === 10, 'Stale ledger projection')
  return { events, state }
}

function verifyDelta(before, after, fields) {
  const expectedSeq = before.state.seq + 1
  check(after.events.subarray(0, before.events.length).equals(before.events), 'Ledger history changed')
  const appended = after.events.subarray(before.events.length).toString('utf8')
  check(appended.endsWith('\n') && appended.indexOf('\n') === appended.length - 1, 'Expected a single event')
  const event = parseJson(appended)
  const { id, deps } = fields
  const expected = {
    seq: expectedSeq, ts: event.ts, type: 'task.added', actor, session: 'nosession', data: fields,
    prev: before.state.head, hash: after.state.head,
  }
  check(isDeepStrictEqual(event, expected), 'Unexpected registration event')
  const ready = deps.every((dep) => ['passed', 'completed'].includes(before.state.tasks[dep].status))
  const task = {
    ...fields, status: ready ? 'ready' : 'pending', created_at: event.ts, updated_at: event.ts, attempts: 0, notes: [], evidence: [],
  }
  const state = { ...before.state, seq: expectedSeq, head: event.hash, tasks: { ...before.state.tasks, [id]: task } }
  check(isDeepStrictEqual(after.state, state), 'Unexpected ledger projection')
}

export function prepareRegistration({ root, request }) {
  const { branch: requestedBranch, ...input } = request
  const { branch, base, id, title, kind, priority, deps } = normalize(input)
  check(requestedBranch === branch, 'Unexpected registration branch')
  const cwd = realpathSync(root)
  const git = (...args) => run(cwd, 'git', args)
  const status = () => git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none')
  check(git('rev-parse', '--show-toplevel').trimEnd() === cwd && git('rev-parse', 'HEAD').trimEnd() === base, 'Stale checkout')
  check(status() === '', 'Dirty checkout')
  git('ls-files', '--error-unmatch', '--', ...ledger)
  const before = verifyLedger(cwd)
  check(!Object.keys(before.state.tasks).some((key) => key.toUpperCase() === id), 'Task already registered')
  check(deps.every((dep) => Object.hasOwn(before.state.tasks, dep)), 'Unknown dependency')
  const args = [cli, 'task', 'add', '--id', id, '--title', title, '--kind', kind, '--priority', priority, '--actor', actor, '--json', '--root', cwd]
  if (deps.length) args.push('--deps', deps.join(','))
  const added = parseJson(run(cwd, process.execPath, args))
  check(added.ok === true && added.data?.task?.id === id, 'Task registration failed')
  const after = verifyLedger(cwd)
  check(git('rev-parse', 'HEAD').trimEnd() === base && status() === ledger.map((name) => ' M ' + name + '\0').join(''), 'Unexpected checkout change')
  verifyDelta(before, after, { id, title, kind, priority, deps, fps: [] })
  return { id, base, branch, events: after.state.seq }
}

function main(env) {
  check(env.GITHUB_EVENT_NAME === 'issue_comment' && env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_RUN_ATTEMPT === '1', 'Wrong invocation')
  check(env.GITHUB_REPOSITORY === repository && process.argv.length === 2, 'Wrong workflow')
  const root = realpathSync(env.GITHUB_WORKSPACE)
  check(root === resolve(import.meta.dirname, '../../..'), 'Wrong workspace')
  const request = parseRegistrationEvent(parseJson(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')))
  check(request.base === env.GITHUB_SHA, 'Stale request')
  const receipt = prepareRegistration({ root, request })
  process.stdout.write(JSON.stringify(receipt) + '\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.env)
  } catch {
    process.stderr.write('Registration rejected. Verify the owner command, main SHA and clean ledger.\n')
    process.exitCode = 1
  }
}
