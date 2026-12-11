// Git facts only. This local fixture reader does not authenticate a repository, PR,
// signer, trusted main, approval, workflow, validator, or lease. Never an entry point.
// Requires a trusted, exclusively controlled checkout and Git executable. The host
// must separately bind the numeric repository ID, current remote main and effective
// GitHub PR, owner, independent review, checks and policy evidence. Local ref
// samples are not an atomic read. This does not establish safety of symlinks,
// alternates or Unicode filesystem aliases, or the freshness of remote facts.
import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const unresolved = Object.freeze({ status: 'unresolved', authorizes: false })
const fail = () => { throw new Error('unresolved') }
const hash = (alg, bytes) => createHash(alg).update(bytes).digest('hex')
const field = x => typeof x === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(x) && !/^0+$/.test(x)
const safeId = x => typeof x === 'string' && x.length <= 64 && /^FRZ09-UI-[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(x)
const mode = '100644', maxHistory = 16
const frozen = o => Object.freeze(o)

function observe(root, pins) {
  // One monotonic 8s budget across the invocation; do not restart it for each
  // object. Never pass timeout=0 to spawnSync (that would disable its timer).
  const deadline = process.hrtime.bigint() + 8_000_000_000n
  function remainingMs() {
    const ms = Number((deadline - process.hrtime.bigint()) / 1_000_000n)
    if (ms < 1) fail()
    return Math.min(3500, ms)
  }
  if (!pins || ![null, Object.prototype].includes(Object.getPrototypeOf(pins)) ||
      Reflect.ownKeys(pins).length !== 5 || !['taskId','base','head','merge','main'].every(k => {
        const d = Object.getOwnPropertyDescriptor(pins,k); return d && Object.hasOwn(d,'value') && d.enumerable
      })) fail()
  const { taskId, base, head, merge, main } = pins
  root = realpathSync(root)
  if (!safeId(taskId) || ![base, head, merge, main].every(x => field(x) && x.length === base.length) ||
      new Set([base, head, merge]).size !== 3 || [base, head].includes(main)) fail()
  const alg = base.length === 40 ? 'sha1' : 'sha256', width = base.length / 2
  const path = '.eng/task-intake/' + taskId + '.json', parts = path.split('/')
  function git(args, input, limit) {
    const r = spawnSync('git', ['--no-optional-locks', '--no-replace-objects', ...args], {
      cwd: root, input, maxBuffer: limit, timeout: remainingMs(), killSignal: 'SIGKILL',
      env: { PATH: process.env.PATH, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CEILING_DIRECTORIES: dirname(root), GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0', GIT_GRAFT_FILE: '/dev/null' },
    })
    remainingMs()
    if (r.error || r.status !== 0 || !Buffer.isBuffer(r.stdout)) fail()
    return r.stdout
  }
  const localTip = () => git(['rev-parse', '--verify', 'refs/heads/main'], undefined, 130).toString('ascii').trim()
  if (localTip() !== main || git(['rev-parse', '--is-shallow-repository'], undefined, 16).toString().trim() !== 'false') fail()
  const cache = new Map()
  function object(id, type) {
    if (!field(id) || id.length !== width * 2) fail()
    const k = type + ':' + id
    if (cache.has(k)) return cache.get(k)
    const cap = type === 'blob' ? 8192 : type === 'commit' ? 65536 : 1024 * 1024
    const meta = git(['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], id + '\n', 256).toString('ascii').trim().split(' ')
    const n = Number(meta[2])
    if (meta.length !== 3 || meta[0] !== id || meta[1] !== type || !Number.isSafeInteger(n) || n < 0 || n > cap) fail()
    const data = git(['cat-file', type, id], undefined, cap + 1)
    const header = Buffer.from(type + ' ' + n + '\0')
    if (data.length !== n || createHash(alg).update(header).update(data).digest('hex') !== id) fail()
    cache.set(k, data)
    return data
  }
  function commit(id) {
    const data = object(id, 'commit'), end = data.indexOf('\n\n')
    if (end < 0) fail()
    const headers = data.subarray(0, end).toString('latin1').split('\n')
    const tree = headers[0]?.startsWith('tree ') ? headers[0].slice(5) : null
    const parents = headers.filter(x => x.startsWith('parent ')).map(x => x.slice(7))
    if (headers.filter(x => x.startsWith('tree ')).length !== 1 || !field(tree) ||
        tree.length !== width * 2 || parents.length > 32 || new Set(parents).size !== parents.length ||
        parents.some((p, i) => !field(p) || p.length !== width * 2 || headers[i + 1] !== 'parent ' + p)) fail()
    return { tree, parents: frozen(parents) }
  }
  // Compare sibling entries by raw Git bytes. No path-limited diff, textual
  // patch, worktree checkout, or read of unrelated blobs/legacy ledger content.
  function entries(tree, name) {
    if (tree === null) return { rest: Buffer.alloc(0), selected: null }
    const buf = object(tree, 'tree'), rest = [], seen = new Set()
    let selected = null
    for (let i = 0; i < buf.length;) {
      const sp = buf.indexOf(32, i), nul = buf.indexOf(0, sp + 1)
      if (sp <= i || nul <= sp + 1 || nul + 1 + width > buf.length) fail()
      const mode = buf.subarray(i, sp).toString('latin1'), nameBytes = buf.subarray(sp + 1, nul)
      const n = nameBytes.toString('latin1'), oid = buf.subarray(nul + 1, nul + 1 + width).toString('hex')
      if (!['100644','100755','120000','160000','40000'].includes(mode) || !field(oid) ||
          n.includes('/') || n === '.' || n === '..' || seen.has(n)) fail()
      seen.add(n)
      const next = nul + 1 + width
      if (n === name) selected = { mode, oid }
      else {
        if (n.toLowerCase() === name.toLowerCase()) fail()
        rest.push(buf.subarray(i, next))
      }
      i = next
    }
    return { rest: Buffer.concat(rest), selected }
  }
  function pathBlob(newTree, compareTree) {
    let before = compareTree, after = newTree
    for (let i = 0; i < parts.length; i++) {
      const old = before === undefined ? null : entries(before, parts[i]), current = entries(after, parts[i])
      const here = current.selected
      if (!here || (old && !current.rest.equals(old.rest))) fail()
      if (i === parts.length - 1) {
        if (here.mode !== mode || old?.selected) fail()
        return here.oid
      }
      if (here.mode !== '40000' || (old?.selected && old.selected.mode !== '40000')) fail()
      after = here.oid
      if (old) before = old.selected?.oid ?? null
    }
    fail()
  }
  const b = commit(base), h = commit(head), m = commit(merge)
  if (h.parents.length !== 1 || h.parents[0] !== base || m.parents.length !== 1 || m.parents[0] !== base || h.tree !== m.tree) fail()
  const blob = pathBlob(h.tree, b.tree), sha256 = hash('sha256', object(blob, 'blob'))
  let cursor = main
  const chain = [], seen = new Set([base, head])
  // Read every intervening first-parent commit; restoration after an edit is
  // not continuity. A second-parent-only path (or missing object) never suffices.
  while (cursor !== merge) {
    if (seen.has(cursor) || chain.length >= maxHistory) fail()
    seen.add(cursor)
    const next = commit(cursor), parent = next.parents[0]
    if (!parent || pathBlob(next.tree) !== blob) fail()
    chain.push(frozen([cursor, parent, next.tree, mode, blob]))
    cursor = parent
  }
  if (localTip() !== main) fail()
  return frozen({
    status: 'git-observed-only', authorizes: false,
    intentGit: frozen({ taskId, base, head, headParents: h.parents, headTree: h.tree, path, mode, blob, sha256 }),
    observationGit: frozen({ base, head, merge, mergeParents: m.parents, mergeTree: m.tree, baseEntry: 'absent',
      mergeChange: 'single-regular-add', path, mode, mergeBlob: blob, main, mainTree: chain[0]?.[2] ?? m.tree,
      mainBlob: blob, history: frozen(chain.reverse()) }),
  })
}

export function observeTaskIntakeGitObjects(root, pins) {
  try { return observe(root, pins) } catch { return unresolved }
}
