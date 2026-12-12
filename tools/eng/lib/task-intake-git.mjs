// Only immutable Git data are read. This module never writes, executes PR files,
// trusts worktree copies, or copies old engineering state into an intake payload.
import { spawnSync } from 'node:child_process'
import { pathProblems } from '../github/plan.mjs'
import { isTaskIntakePath, parseTaskIntakeManifest } from './task-intake-manifest.mjs'
import { projectTaskIntakeCatalog } from './task-intake-catalog.mjs'

const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const directory = '.eng/task-intake'
const maximumBlobSize = 8192
const maximumBatch = 6
const maximumCatalogSize = 512
const requiredChecks = new Set(['agents-policy', 'agents-ci'])
const own = (value, key) => Object.hasOwn(value, key)

function bad() {
  return new Error('增量登记：Git 数据无效或无法核对；未写入任何任务')
}

function requireObjectId(id) {
  if (typeof id !== 'string' || !objectId.test(id)) throw bad()
}

function git(root, args, limit = 512 * 1024) {
  const r = spawnSync('git', args, {
    cwd: root, env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', LC_ALL: 'C' },
    maxBuffer: limit, timeout: 10_000,
  })
  if (r.status !== 0 || r.error || !Buffer.isBuffer(r.stdout)) throw bad()
  return r.stdout
}

function gitZ(root, args) {
  const raw = git(root, args).toString('utf8')
  if (!raw) return []
  if (!raw.endsWith('\0')) throw bad()
  return raw.slice(0, -1).split('\0')
}

function manifestAt(root, path, oid) {
  if (!isTaskIntakePath(path)) throw bad()
  requireObjectId(oid)
  const s = git(root, ['cat-file', '-s', oid], 128).toString().trim()
  if (!/^\d{1,5}$/.test(s) || Number(s) > maximumBlobSize) throw bad()
  // Explicit blob lookup is a data read; the caller has checked raw file mode.
  const task = parseTaskIntakeManifest(path, git(root, ['cat-file', 'blob', oid], maximumBlobSize))
  return { task, path, oid }
}

export function readIntakeTree(root, base) {
  requireObjectId(base)
  const rows = gitZ(root, ['ls-tree', '-r', '-z', '--full-tree', base, '--', directory])
  if (rows.length > maximumCatalogSize) throw bad()
  const ids = new Set()
  return rows.map(row => {
    const m = /^100644 blob ([a-f0-9]+)\t([^\t]+)$/.exec(row)
    if (!m) throw bad()
    const out = manifestAt(root, m[2], m[1])
    if (ids.has(out.task.id)) throw bad()
    ids.add(out.task.id)
    return out
  })
}

export function inspectIntakeDiff(root, base, mergedTree) {
  requireObjectId(base)
  requireObjectId(mergedTree)
  // Diff the *entire* merge result with no renames/copies, not a path-filtered PR diff.
  const row = gitZ(root, ['diff', '--raw', '--no-renames', '--no-abbrev', '--no-ext-diff', '--no-textconv', '-z', base, mergedTree, '--'])
  if (!row.length || row.length % 2 || row.length > 2 * maximumBatch) throw bad()
  const paths = new Set()
  const out = []
  for (let i = 0; i < row.length; i += 2) {
    const m = /^:000000 100644 (0{40}|0{64}) ([a-f0-9]+) A$/.exec(row[i])
    const path = row[i + 1]
    if (!m || !isTaskIntakePath(path) || paths.has(path)) throw bad()
    paths.add(path)
    out.push({ ...manifestAt(root, path, m[2]), status: 'A', oldMode: '000000', newMode: '100644' })
  }
  return out
}

// A deliberate read-only preflight, not an attestation that base is live main.
// A CLI caller cannot grant itself trusted proof or transition a candidate to ready.
export function previewIntake(root, base, head) {
  requireObjectId(base)
  requireObjectId(head)
  git(root, ['merge-base', '--is-ancestor', base, head], 1024)
  const proposed = inspectIntakeDiff(root, base, head)
  const basePaths = gitZ(root, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', base])
  if (pathProblems({ basePaths, files: proposed.map(({path}) => ({ path, status: 'added' })) }).length) throw bad()
  const existing = readIntakeTree(root, base)
  let tasks
  try {
    const legacy = JSON.parse(git(root, ['show', base + ':.eng/state.json'], 8 * 1024 * 1024).toString('utf8'))
    tasks = legacy.tasks
  } catch { throw bad() }
  const scopes = projectTaskIntakeCatalog({
    mainSha: base, legacy: { mainSha: base, tasks },
    manifests: [...existing, ...proposed].map(({task, path}) => ({
      mainSha: base, path, type: 'blob', mode: '100644', source: JSON.stringify(task),
    })),
  })
  const ids = new Set(proposed.map(d => d.task.id))
  return { base, head, registered: false, tasks: scopes.filter(row => ids.has(row.id)) }
}

// Use GitHub's effective branch rules, not a PR's body or a repository settings guess.
// A bare "protected: true" may only mean deletion is blocked, so it is not enough.
// This is a necessary configuration check only. It does not attest a check run,
// trusted check producers, approval identity, or the catalog's independent review proof.
export function effectiveMainIntakeProtection({ head, branch, rules } = {}) {
  if (typeof head !== 'string' || !objectId.test(head) || branch?.name !== 'main' ||
      branch.protected !== true || branch.commit?.sha !== head || !Array.isArray(rules)) return false
  const requiresPr = rules.some(rule => rule?.type === 'pull_request' &&
    typeof rule.parameters === 'object' && rule.parameters !== null && own(rule.parameters, 'required_approving_review_count') &&
    Number.isInteger(rule.parameters.required_approving_review_count) && rule.parameters.required_approving_review_count >= 0)
  const statuses = new Set()
  for (const rule of rules) {
    if (rule?.type !== 'required_status_checks' || rule.parameters?.strict_required_status_checks_policy !== true ||
        !Array.isArray(rule.parameters.required_status_checks)) continue
    for (const entry of rule.parameters.required_status_checks) {
      if (typeof entry?.context === 'string') statuses.add(entry.context)
    }
  }
  return requiresPr && [...requiredChecks].every(name => statuses.has(name))
}
