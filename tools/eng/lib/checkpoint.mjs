// 检查点：清单文件 + 事件；可选的 Git 提交与标签（--commit），或不动索引与工作区的隐藏快照（--wip）。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { git, gitSummary, headOf, identityEnv, isRepo, resolveCommit } from './git.mjs'
import { ACTIVE, DONE } from './reducer.mjs'
import { loadState, mutate, readProject, writeAtomic } from './store.mjs'
import { assertId, canonical, conflict, fail, nowIso, pad, pretty, sha256, usage } from './util.mjs'

export const cpFile = (ctx, id) => path.join(ctx.p.checkpoints, `${id}.json`)
export const cpTag = (id) => `cp/${id}`
export const cpWipRef = (id) => `refs/eng/wip/${id}`
const manifestHash = (m) => {
  const { sha256: _omit, ...rest } = m
  return sha256(canonical(rest))
}

const PRIO = { P0: 0, P1: 1, P2: 2, P3: 3 }
export const byPriority = (a, b) => (PRIO[a.priority] ?? 9) - (PRIO[b.priority] ?? 9) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export function readServices(ctx, { freshMs = 15_000 } = {}) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(ctx.p.runtime, 'services.json'), 'utf8'))
    const age = Date.parse(nowIso()) - Date.parse(s.updated_at)
    return { fresh: Number.isFinite(age) && age >= -5000 && age <= freshMs, updated_at: s.updated_at ?? null, services: Array.isArray(s.services) ? s.services : [] }
  } catch {
    return { fresh: false, updated_at: null, services: [] }
  }
}

function buildManifest(ctx, state, project, id, o, gitInfo) {
  const tasks = Object.values(state.tasks)
  const counts = {}
  for (const t of tasks) counts[t.status] = (counts[t.status] || 0) + 1
  const brief = (t) => ({ id: t.id, title: t.title, claimed_by: t.claimed_by ?? null })
  const prev = Object.values(state.checkpoints).filter((c) => c.id !== id).sort((a, b) => (a.id < b.id ? 1 : -1))[0]
  const doneSince = tasks
    .filter((t) => DONE.has(t.status) && (!prev || (t.passed_at || t.completed_at || '') >= prev.saved_at))
    .map((t) => t.id).sort()
  const tests = Object.values(state.tests).sort((a, b) => (a.id < b.id ? 1 : -1))
  const ready = tasks.filter((t) => t.status === 'ready').sort(byPriority)
  const resumable = tasks.filter((t) => t.status === 'interrupted' || t.status === 'failed').sort(byPriority)
  const svc = readServices(ctx, { freshMs: 60_000 })
  const m = {
    schema: 1, id, saved_at: o.ts, trigger: o.trigger || 'manual', note: o.note, actor: ctx.actor, session: ctx.session, task: o.task ?? null,
    baseline_version: project?.baseline?.version ?? null, architecture_version: project?.architecture?.version ?? null, phase: project?.phase ?? null,
    git: {
      available: gitInfo.available, base_head: gitInfo.head, branch: gitInfo.branch, dirty: gitInfo.dirty,
      changed_files: gitInfo.changed_files, worktrees: gitInfo.worktrees, in_progress_op: gitInfo.in_progress_op,
      commit_requested: !!o.commit, tag: o.commit ? cpTag(id) : null,
      wip_requested: !!o.wip, wip_ref: o.wip ? cpWipRef(id) : null, write_error: null,
    },
    tasks: {
      counts, in_progress: tasks.filter((t) => ACTIVE.has(t.status)).map(brief), interrupted: tasks.filter((t) => t.status === 'interrupted').map(brief),
      blocked: tasks.filter((t) => t.status === 'blocked').map(brief), next: ready.slice(0, 10).map((t) => t.id),
    },
    done_since_last: doneSince, pending_ops: o.todo || [],
    tests: {
      last: tests.slice(0, 10).map((r) => ({ id: r.id, task: r.task, suite: r.suite, result: r.result })),
      failing: tests.filter((r) => r.result !== 'pass').slice(0, 10).map((r) => ({ id: r.id, task: r.task, suite: r.suite, result: r.result })),
    },
    blockers_open: Object.values(state.blockers).filter((b) => b.status === 'open').map((b) => b.id).sort(),
    env: state.env || {}, db: state.db || {}, services: svc.fresh ? { updated_at: svc.updated_at, services: svc.services } : { status: 'unknown' },
    resume: {
      preconditions: [
        ...(gitInfo.dirty ? ['工作区有未提交改动：先确认归属，不要丢弃'] : []),
        ...(svc.fresh ? [] : ['开发服务栈没有心跳：需要时按 environment-recovery 技能启动']),
      ],
      recommended_next: [...resumable, ...ready].slice(0, 10).map((t) => t.id),
      instructions: 'node tools/eng/cli.mjs recover',
    },
  }
  m.sha256 = manifestHash(m)
  return m
}

function gitWrites(ctx, id, m) {
  const root = ctx.root
  const idEnv = identityEnv(root)
  const project = readProject(ctx)
  const trailer = process.env.ENG_COMMIT_TRAILER ?? project?.commit_trailer ?? ''
  const out = { commit: null, wip_commit: null, error: null }
  const run = (args, env) => {
    const r = git(root, args, { env: { ...idEnv, ...env } })
    if (r.status !== 0) throw new Error(`git ${args[0]} 失败：${r.stderr || r.error?.message || `退出码 ${r.status}`}`)
    return r.stdout.trim()
  }
  try {
    if (m.git.commit_requested) {
      run(['add', '-A'])
      const staged = git(root, ['diff', '--cached', '--quiet'])
      const hasHead = !!headOf(root)
      if (staged.status !== 0 || !hasHead) {
        const args = ['commit', '-q', '-m', `checkpoint(${id}): ${m.note}`]
        if (trailer) args.push('-m', trailer)
        if (staged.status === 0 && !hasHead) args.push('--allow-empty')
        run(args)
      }
      run(['tag', '-f', cpTag(id)])
      out.commit = resolveCommit(root, cpTag(id))
    }
    if (m.git.wip_requested) {
      const tmpIndex = path.join(os.tmpdir(), `eng-wip-index-${process.pid}-${Date.now()}`)
      try {
        const env = { GIT_INDEX_FILE: tmpIndex }
        const head = headOf(root)
        if (head) run(['read-tree', 'HEAD'], env)
        run(['add', '-A'], env)
        const tree = run(['write-tree'], env)
        const args = ['commit-tree', tree, '-m', `wip(${id}): ${m.note}`]
        if (head) args.push('-p', head)
        const commit = run(args)
        run(['update-ref', cpWipRef(id), commit])
        out.wip_commit = commit
      } finally {
        fs.rmSync(tmpIndex, { force: true })
        fs.rmSync(`${tmpIndex}.lock`, { force: true })
      }
    }
  } catch (e) {
    out.error = e.message
  }
  return out
}

function setWriteError(ctx, id, m, error) {
  m.git.write_error = error
  m.sha256 = manifestHash(m)
  writeAtomic(cpFile(ctx, id), pretty(m))
  mutate(ctx, (_s, emit) => emit('checkpoint.updated', { id, sha256: m.sha256, write_error: error }))
}

export function checkpointSave(ctx, o) {
  if (!o.note || o.note === true) throw usage('缺少必填选项 --note')
  const useGit = !o.noGit && isRepo(ctx.root)
  const gitInfo = useGit ? gitSummary(ctx.root) : { available: false, head: null, branch: null, dirty: false, changed_files: [], worktrees: [], in_progress_op: null }
  const project = readProject(ctx)
  if (o.ifChanged) {
    const state = loadState(ctx)
    const last = Object.values(state.checkpoints).sort((a, b) => (a.id < b.id ? 1 : -1))[0]
    if (last && state.seq === last.seq) {
      let prev = null
      try { prev = JSON.parse(fs.readFileSync(cpFile(ctx, last.id), 'utf8')) } catch {}
      const sig = (g) => canonical({ h: g?.base_head ?? g?.head ?? null, f: (g?.changed_files || []).map((f) => `${f.status} ${f.path}`).filter((s) => !s.includes('.eng/')) })
      if (prev && sig(prev.git) === sig({ base_head: gitInfo.head, changed_files: gitInfo.changed_files })) {
        return { skipped: true, checkpoint: prev, git_written: false, commit: null, wip_commit: null }
      }
    }
  }
  let manifest
  const id = mutate(ctx, (state, emit, ts) => {
    if (o.task) {
      assertId(o.task, '任务 ID')
      if (!state.tasks[o.task]) throw fail('not_found', `任务不存在：${o.task}`)
    }
    const newId = `CP-${pad(state.counters.CP + 1, 6)}`
    manifest = buildManifest(ctx, state, project, newId, { ...o, commit: o.commit && useGit, wip: o.wip && useGit, ts }, gitInfo)
    writeAtomic(cpFile(ctx, newId), pretty(manifest))
    emit('checkpoint.saved', { id: newId, note: o.note, trigger: manifest.trigger, task: manifest.task, sha256: manifest.sha256, commit_requested: manifest.git.commit_requested, wip_requested: manifest.git.wip_requested })
    return newId
  })
  let res = { commit: null, wip_commit: null, error: null }
  const wantsGit = manifest.git.commit_requested || manifest.git.wip_requested
  if (wantsGit) {
    res = gitWrites(ctx, id, manifest)
    if (res.error) setWriteError(ctx, id, manifest, res.error)
  }
  return { skipped: false, checkpoint: manifest, git_written: wantsGit && !res.error, commit: res.commit, wip_commit: res.wip_commit }
}

/** 给之前 Git 写入失败的检查点补上提交 / 标签 / 隐藏快照 */
export function checkpointCommit(ctx, id) {
  assertId(id, '检查点 ID')
  const m = readManifest(ctx, id)
  if (!isRepo(ctx.root)) throw fail('git_unavailable', '这里不是 Git 仓库')
  if (!m.git.commit_requested && !m.git.wip_requested) {
    m.git.commit_requested = true
    m.git.tag = cpTag(id)
  }
  // 先把 write_error 清掉再提交，这样提交进去的清单就是最终状态
  m.git.available = true
  m.git.write_error = null
  m.sha256 = manifestHash(m)
  writeAtomic(cpFile(ctx, id), pretty(m))
  mutate(ctx, (_s, emit) => emit('checkpoint.updated', { id, sha256: m.sha256, write_error: null, commit_requested: m.git.commit_requested, wip_requested: m.git.wip_requested }))
  const res = gitWrites(ctx, id, m)
  if (res.error) setWriteError(ctx, id, m, res.error)
  return { checkpoint: m, git_written: !res.error, commit: res.commit, wip_commit: res.wip_commit }
}

export function readManifest(ctx, id) {
  try {
    return JSON.parse(fs.readFileSync(cpFile(ctx, id), 'utf8'))
  } catch (e) {
    throw fail(e.code === 'ENOENT' ? 'not_found' : 'checkpoint_unparseable', e.code === 'ENOENT' ? `检查点清单不存在：${id}` : `检查点清单无法解析：${id}`)
  }
}

export function latestCheckpointId(state) {
  const ids = Object.keys(state.checkpoints).sort()
  return ids.length ? ids[ids.length - 1] : null
}

export function checkpointVerify(ctx, id) {
  const problems = []
  let m = null
  try {
    m = JSON.parse(fs.readFileSync(cpFile(ctx, id), 'utf8'))
  } catch (e) {
    problems.push({ code: e.code === 'ENOENT' ? 'checkpoint_file_missing' : 'checkpoint_hash_mismatch', detail: e.code === 'ENOENT' ? `找不到 ${id}.json` : `${id}.json 无法解析` })
    return { id, ok: false, problems, drift: null }
  }
  if (m.sha256 !== manifestHash(m)) problems.push({ code: 'checkpoint_hash_mismatch', detail: `${id} 的清单内容与它记录的 sha256 不一致` })
  let drift = null
  const repo = isRepo(ctx.root)
  if (m.git?.commit_requested && !m.git.write_error) {
    if (!repo || !resolveCommit(ctx.root, cpTag(id))) problems.push({ code: 'checkpoint_tag_missing', detail: `标签 ${cpTag(id)} 不存在或解析不到提交` })
  }
  if (m.git?.wip_requested && !m.git.write_error) {
    if (!repo || !resolveCommit(ctx.root, cpWipRef(id))) problems.push({ code: 'checkpoint_wip_missing', detail: `引用 ${cpWipRef(id)} 不存在或解析不到提交` })
  }
  if (repo) {
    const base = resolveCommit(ctx.root, cpTag(id)) || resolveCommit(ctx.root, cpWipRef(id)) || m.git?.base_head
    let commitsSince = null
    if (base && headOf(ctx.root)) {
      const r = git(ctx.root, ['rev-list', '--count', `${base}..HEAD`])
      if (r.status === 0) commitsSince = Number(r.stdout.trim())
    }
    drift = { commits_since: commitsSince, dirty_files: gitSummary(ctx.root).changed_count }
  }
  return { id, ok: problems.length === 0, problems, drift }
}

function isEmptyDir(dir) {
  try {
    return fs.readdirSync(dir).length === 0
  } catch (e) {
    if (e.code === 'ENOENT') return true
    throw e
  }
}

export function assertFreshTarget(ctx, to) {
  if (!to || to === true) throw usage('缺少必填选项 --to')
  // 先解析符号链接再比较（macOS 上 /tmp 是 /private/tmp 的链接）；目标还不存在时取它已存在的最近一级上级
  const real = (x) => {
    let cur = path.resolve(x)
    const tail = []
    for (;;) {
      try { return path.join(fs.realpathSync(cur), ...tail) } catch {}
      const up = path.dirname(cur)
      if (up === cur) return path.resolve(x)
      tail.unshift(path.basename(cur))
      cur = up
    }
  }
  const target = real(to)
  const root = real(ctx.root)
  if (target === root || root.startsWith(target + path.sep)) throw conflict('unsafe_target', '--to 不能是原项目目录或它的上级目录')
  if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) throw conflict('unsafe_target', '--to 指向的不是目录')
  if (!isEmptyDir(target)) throw conflict('target_not_empty', '--to 必须不存在或是空目录')
  if (target.startsWith(root + path.sep) && isRepo(root)) {
    const rel = path.relative(root, target)
    const r = git(root, ['ls-files', '--', rel])
    if (r.stdout.trim()) throw conflict('unsafe_target', '--to 落在项目里已被 Git 跟踪的路径上')
  }
  return target
}

export function checkpointRestore(ctx, id, to) {
  assertId(id, '检查点 ID')
  if (!fs.existsSync(cpFile(ctx, id))) throw fail('not_found', `检查点不存在：${id}`)
  if (!isRepo(ctx.root)) throw fail('git_unavailable', '这里不是 Git 仓库，无法按检查点取回内容')
  const commit = resolveCommit(ctx.root, cpWipRef(id)) || resolveCommit(ctx.root, cpTag(id))
  if (!commit) throw fail('checkpoint_no_snapshot', `检查点 ${id} 没有可取回的 Git 快照（既没有 ${cpWipRef(id)}，也没有 ${cpTag(id)}）`)
  const target = assertFreshTarget(ctx, to)
  fs.mkdirSync(target, { recursive: true })
  const tar = path.join(os.tmpdir(), `eng-restore-${process.pid}-${Date.now()}.tar`)
  try {
    const a = git(ctx.root, ['archive', '--format=tar', '-o', tar, commit])
    if (a.status !== 0) throw fail('git_failed', `git archive 失败：${a.stderr}`)
    const x = spawnSync('tar', ['-xf', tar, '-C', target], { encoding: 'utf8', env: { ...process.env, COPYFILE_DISABLE: '1' } })
    if (x.status !== 0) throw fail('tar_failed', `解包失败：${(x.stderr || '').trim()}`)
  } finally {
    fs.rmSync(tar, { force: true })
  }
  return { id, restored_to: target, commit, source: resolveCommit(ctx.root, cpWipRef(id)) === commit ? 'wip' : 'tag' }
}
