import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { effectiveMainIntakeProtection, inspectIntakeDiff, previewIntake, readIntakeTree } from '../lib/task-intake-git.mjs'
import { bootId } from '../lib/util.mjs'

const fixture = { id: 'FRZ09-UI-EXAMPLE', title: 'Synthetic scope', kind: 'feature', priority: 'P1', deps: ['FRZ-09'], accept: 'Check the fixture' }
const path = '.eng/task-intake/FRZ09-UI-EXAMPLE.json'
function repo(t) {
  const root = mkdtempSync(join(tmpdir(), 'intake-git-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
  git('init', '-q')
  git('config', 'user.name', 'Fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  mkdirSync(join(root, '.eng/task-intake'), { recursive: true })
  writeFileSync(join(root, '.eng/state.json'), '{"fixture":"unchanged legacy state"}\n')
  git('add', '.eng/state.json'); git('commit', '-qm', 'base')
  return { root, git, base: git('rev-parse', 'HEAD') }
}

test('read by immutable tree, never use working files or publish the legacy snapshot', (t) => {
  const { root, git, base } = repo(t)
  writeFileSync(join(root, path), JSON.stringify(fixture))
  assert.equal(readIntakeTree(root, base).length, 0)
  git('add', path); git('commit', '-qm', 'add one')
  const head = git('rev-parse', 'HEAD')
  assert.deepEqual(readIntakeTree(root, head).map(r => r.task), [fixture])
  const changes = inspectIntakeDiff(root, base, head)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].status, 'A')
  assert.equal(changes[0].path, path)
  assert.deepEqual(changes[0].task, fixture)
  assert.equal(git('rev-parse', `${base}:.eng/state.json`), git('rev-parse', `${head}:.eng/state.json`))
  writeFileSync(join(root, path), 'tampered worktree')
  assert.deepEqual(readIntakeTree(root, head).map(r => r.task), [fixture])
})

test('official CLI preview emits only new candidate rows and cannot register the task', (t) => {
  const { root, git } = repo(t)
  const cli = new URL('../cli.mjs', import.meta.url)
  writeFileSync(join(root, '.eng/state.json'), JSON.stringify({ seq: 7, tasks: { 'FRZ-09': { id: 'FRZ-09', status: 'completed', privateFixture: 'old row not for output' } } }))
  git('add', '.eng/state.json'); git('commit', '-qm', 'synthetic canonical task')
  const base = git('rev-parse', 'HEAD')
  writeFileSync(join(root, path), JSON.stringify(fixture))
  git('add', path); git('commit', '-qm', 'synthetic add only')
  const head = git('rev-parse', 'HEAD')
  // An ordinary CLI command renews eligible same-session locks. This command
  // must not renew them, even when the preview fails.
  const lockDir = join(root, '.eng/locks')
  mkdirSync(lockDir, { recursive: true })
  appendFileSync(join(root, '.git/info/exclude'), '\n.eng/locks/\n')
  const lockPath = join(lockDir, 'task-FRZ09-UI-OTHER.lock')
  const sentinel = JSON.stringify({session:'preview-fixture',agent:'fixture',boot:bootId(),acquired_at:'2020-01-01T00:00:00Z',heartbeat_at:'2020-01-01T00:00:00Z'})
  writeFileSync(lockPath, sentinel)
  const run = (target = head) => execFileSync(process.execPath, [decodeURIComponent(cli.pathname), 'intake-preview', '--root', root, '--base', base, '--head', target, '--json'], { encoding: 'utf8', env:{...process.env,ENG_SESSION:'preview-fixture'} })
  const output = run()
  assert.equal(output.includes('old row not for output'), false)
  assert.deepEqual(JSON.parse(output).data.tasks.map(t => ({id:t.id,status:t.status})), [{ id:fixture.id, status:'candidate' }])
  assert.equal(JSON.parse(output).data.registered, false)
  assert.equal(readFileSync(lockPath,'utf8'), sentinel)
  assert.throws(() => run('f'.repeat(40)))
  assert.equal(readFileSync(lockPath,'utf8'), sentinel)
  assert.equal(git('status', '--porcelain'), '')
})

test('ref syntax, symlink objects and edits to other files fail closed', (t) => {
  const { root, git, base } = repo(t)
  assert.throws(() => readIntakeTree(root, '--help'))
  symlinkSync('../state.json', join(root, path)); git('add', path); git('commit', '-qm', 'a symlink is not a manifest')
  const symlink = git('rev-parse', 'HEAD')
  assert.throws(() => readIntakeTree(root, symlink))
  assert.throws(() => inspectIntakeDiff(root, base, symlink))
  rmSync(join(root, path)); git('add', path); git('commit', '-qm', 'remove')
  writeFileSync(join(root, '.eng/state.json'), '{"fixture":"must not be mixed"}\n')
  git('add', '.eng/state.json'); git('commit', '-qm', 'edit another path')
  assert.throws(() => inspectIntakeDiff(root, base, git('rev-parse', 'HEAD')))
})

test('preview rejects case-colliding existing directories on the full base tree', (t) => {
  const { root, git } = repo(t)
  mkdirSync(join(root, '.eng/TASK-INTAKE'), { recursive: true })
  writeFileSync(join(root, '.eng/TASK-INTAKE/README'), 'a legacy file that must not collide')
  writeFileSync(join(root, '.eng/state.json'), JSON.stringify({ tasks: { 'FRZ-09': { id:'FRZ-09',status:'completed' } } }))
  git('add', '.eng'); git('commit', '-qm', 'synthetic baseline')
  const base = git('rev-parse', 'HEAD')
  writeFileSync(join(root, path), JSON.stringify(fixture))
  git('add', path); git('commit', '-qm', 'synthetic addition')
  assert.throws(() => previewIntake(root, base, git('rev-parse', 'HEAD')))
})

test('main admission is disabled unless exact effective PR and check enforcement are both proven', () => {
  const sha = 'a'.repeat(40)
  const branch = { name: 'main', protected: true, commit: { sha } }
  const pull = { type: 'pull_request', parameters: { required_approving_review_count: 0 } }
  const required = { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: true, required_status_checks: [{ context: 'agents-policy' }, { context: 'agents-ci' }] } }
  assert.equal(effectiveMainIntakeProtection({head:sha, branch, rules:[pull, required]}), true)
  assert.equal(effectiveMainIntakeProtection({head:sha, branch: {...branch, protected: false}, rules:[pull, required]}), false)
  assert.equal(effectiveMainIntakeProtection({head:'b'.repeat(40), branch, rules:[pull, required]}), false)
  assert.equal(effectiveMainIntakeProtection({head:sha, branch, rules:[required]}), false)
  assert.equal(effectiveMainIntakeProtection({head:sha, branch, rules:[pull,{type:'required_status_checks'}]}), false)
  assert.equal(effectiveMainIntakeProtection({head:sha, branch, rules:null}), false)
})
