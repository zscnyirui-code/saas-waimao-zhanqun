// 检查点：清单文件 + 事件；可选的 Git 提交与标签（--commit），或不动索引与工作区的隐藏快照（--wip）。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  changedFiles,
  git,
  gitSummary,
  hasUnmerged,
  headOf,
  identityEnv,
  inProgressOp,
  isRepo,
  maxRefNumber,
  resolveCommit,
  stagedPaths,
  statusEntries,
  worktreeOf,
} from './git.mjs'
import { ACTIVE, DONE } from './reducer.mjs'
import { isSecretPath } from './secret-paths.mjs'
import { loadState, mutate, readProject, warn, writeAtomic } from './store.mjs'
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
    return {
      fresh: Number.isFinite(age) && age >= -5000 && age <= freshMs,
      updated_at: s.updated_at ?? null,
      services: Array.isArray(s.services) ? s.services : [],
    }
  } catch {
    return { fresh: false, updated_at: null, services: [] }
  }
}

function buildManifest(ctx, state, project, id, o, gitInfo) {
  const tasks = Object.values(state.tasks)
  const counts = {}
  for (const t of tasks) counts[t.status] = (counts[t.status] || 0) + 1
  const brief = (t) => ({ id: t.id, title: t.title, claimed_by: t.claimed_by ?? null })
  const prev = Object.values(state.checkpoints)
    .filter((c) => c.id !== id)
    .sort((a, b) => (a.id < b.id ? 1 : -1))[0]
  const doneSince = tasks
    .filter((t) => DONE.has(t.status) && (!prev || (t.passed_at || t.completed_at || '') >= prev.saved_at))
    .map((t) => t.id)
    .sort()
  const tests = Object.values(state.tests).sort((a, b) => (a.id < b.id ? 1 : -1))
  const ready = tasks.filter((t) => t.status === 'ready').sort(byPriority)
  const resumable = tasks.filter((t) => t.status === 'interrupted' || t.status === 'failed').sort(byPriority)
  const svc = readServices(ctx, { freshMs: 60_000 })
  const m = {
    schema: 1,
    id,
    saved_at: o.ts,
    trigger: o.trigger || 'manual',
    note: o.note,
    actor: ctx.actor,
    session: ctx.session,
    task: o.task ?? null,
    baseline_version: project?.baseline?.version ?? null,
    architecture_version: project?.architecture?.version ?? null,
    phase: project?.phase ?? null,
    git: {
      available: gitInfo.available,
      base_head: gitInfo.head,
      branch: gitInfo.branch,
      dirty: gitInfo.dirty,
      changed_files: gitInfo.changed_files,
      worktrees: gitInfo.worktrees,
      in_progress_op: gitInfo.in_progress_op,
      // 上面这些 Git 信息描述的、Git 写入落在的那个工作树（在 linked worktree 里运行命令行的 --wip 时就是那个 worktree）
      worktree: gitInfo.worktree ?? null,
      commit_requested: !!o.commit,
      tag: o.commit ? cpTag(id) : null,
      wip_requested: !!o.wip,
      wip_ref: o.wip ? cpWipRef(id) : null,
      // 有未提交改动、但没有写进这次 Git 提交或快照的密钥类路径（规格 §9；清单见 secret-paths.mjs）
      excluded_secrets: o.commit || o.wip ? o.excludedSecrets || [] : [],
      write_error: null,
    },
    tasks: {
      counts,
      in_progress: tasks.filter((t) => ACTIVE.has(t.status)).map(brief),
      interrupted: tasks.filter((t) => t.status === 'interrupted').map(brief),
      blocked: tasks.filter((t) => t.status === 'blocked').map(brief),
      next: ready.slice(0, 10).map((t) => t.id),
    },
    done_since_last: doneSince,
    pending_ops: o.todo || [],
    tests: {
      last: tests.slice(0, 10).map((r) => ({ id: r.id, task: r.task, suite: r.suite, result: r.result })),
      failing: tests
        .filter((r) => r.result !== 'pass')
        .slice(0, 10)
        .map((r) => ({ id: r.id, task: r.task, suite: r.suite, result: r.result })),
    },
    blockers_open: Object.values(state.blockers)
      .filter((b) => b.status === 'open')
      .map((b) => b.id)
      .sort(),
    env: state.env || {},
    db: state.db || {},
    services: svc.fresh ? { updated_at: svc.updated_at, services: svc.services } : { status: 'unknown' },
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

// ---------- 编号与清单文件 ----------

/** 清单目录里已有的最大检查点编号（事件回滚后留下的旧清单也算） */
function maxManifestNumber(ctx) {
  let names = []
  try {
    names = fs.readdirSync(ctx.p.checkpoints)
  } catch {}
  let max = 0
  for (const n of names) {
    const m = /^CP-(\d+)\.json$/.exec(n)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return max
}

function fsyncDir(dir) {
  try {
    const fd = fs.openSync(dir, 'r')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  } catch {}
}

/** 独占创建清单：先写同目录的临时文件，再 link 到目标名。目标已存在时 link 失败，绝不覆盖（决定 2） */
function createManifestFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const exists = () => conflict('checkpoint_exists', `检查点清单 ${path.basename(file)} 已经存在，不覆盖它`)
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const fd = fs.openSync(tmp, 'wx')
  try {
    fs.writeSync(fd, text)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  try {
    fs.linkSync(tmp, file)
  } catch (e) {
    if (e.code === 'EEXIST') throw exists()
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK'].includes(e.code)) throw e
    // 文件系统不支持硬链接：退而用 O_EXCL 直接创建
    let fd2
    try {
      fd2 = fs.openSync(file, 'wx')
    } catch (e2) {
      if (e2.code === 'EEXIST') throw exists()
      throw e2
    }
    try {
      fs.writeSync(fd2, text)
      fs.fsyncSync(fd2)
    } finally {
      fs.closeSync(fd2)
    }
  } finally {
    fs.rmSync(tmp, { force: true })
  }
  fsyncDir(path.dirname(file))
}

/** 改写已有的清单并记一条 checkpoint.updated（Git 写入失败、实际排除的密钥路径有变化时） */
function rewriteManifest(ctx, id, m, extra = {}) {
  m.sha256 = manifestHash(m)
  writeAtomic(cpFile(ctx, id), pretty(m))
  mutate(ctx, (_s, emit) => emit('checkpoint.updated', { id, sha256: m.sha256, write_error: m.git.write_error ?? null, ...extra }))
}

// ---------- Git 写入落在哪个工作树、什么时候拒绝 ----------

/**
 * 决定 4：状态目录始终是 <root>/.eng。
 * - root：状态目录所在的工作树。正式检查点（--commit）只在这里做，而且它必须是主工作区。
 * - caller：调用者（当前目录）所在的工作树；只认与 root 同一个仓库的，否则为 null。
 * 命令行的 --wip 快照 caller（有的话），否则快照 root；程序内的 --wip 调用（recover）快照 root，见 checkpointSave。
 */
function gitPlaces(ctx, { caller: wantCaller = true } = {}) {
  const root = worktreeOf(ctx.root)
  if (!wantCaller) return { root, caller: null }
  let cwd = null
  try {
    cwd = process.cwd()
  } catch {}
  const here = cwd ? worktreeOf(cwd) : null
  const caller = root && here && here.commonDir === root.commonDir ? here : null
  return { root, caller }
}

const OP_HINT = {
  merge: 'git merge --continue 或 git merge --abort',
  rebase: 'git rebase --continue 或 git rebase --abort',
  'cherry-pick': 'git cherry-pick --continue 或 git cherry-pick --abort',
  revert: 'git revert --continue 或 git revert --abort',
  bisect: 'git bisect reset',
}

/** 正式检查点的前置条件：只在主工作区做（决定 4）；Git 没有做到一半的操作、索引里没有未解决的冲突（决定 3） */
function assertCommitAllowed(ctx, places, op) {
  const { root, caller } = places
  if (root?.linked || (caller && caller.top !== root.top)) {
    const wt = root?.linked ? root.top : caller.top
    throw conflict(
      'linked_worktree',
      `当前在 linked worktree（${wt}）里：正式检查点（--commit）只在主工作区做，不在 worktree 里提交。请在 worktree 里用 git 自己提交，合并回主分支之后再到主工作区运行 checkpoint save --commit；只想保全 worktree 里的未提交改动，用 checkpoint save --wip。`,
    )
  }
  const dir = root?.top ?? ctx.root
  const opNow = op ?? inProgressOp(dir)
  if (opNow) {
    throw conflict(
      'git_op_in_progress',
      `Git 有做到一半的 ${opNow}：正式检查点会把冲突文件当成已解决、替你把它做完，所以拒绝。先弄清楚再决定继续还是中止（${OP_HINT[opNow] ?? '继续或中止它'}），之后再做正式检查点；要先保全现场，用 checkpoint save --wip（不动 HEAD 与索引）。`,
    )
  }
  if (hasUnmerged(dir)) {
    throw conflict(
      'git_op_in_progress',
      '索引里有未解决的冲突：正式检查点会把带冲突标记的文件当成已解决提交进去，所以拒绝。先解决冲突（或放弃这些改动）再做正式检查点；要先保全现场，用 checkpoint save --wip（不动 HEAD 与索引）。',
    )
  }
}

/**
 * 一条 status 条目（相对某个索引，见 git.mjs 的 statusEntries）会不会把新的内容写进 Git：
 * - 工作区里删掉了（y='D'）：add -A 只记下删除，不往 Git 里写任何内容 → 不会；
 * - 工作区与索引一致（y=' '）：看索引相对 HEAD——没变或删除（x=' '、'D'）不会；新增、修改、类型变化会（提交时要撤回）；
 * - 其余（工作区里改了、类型变了、未跟踪且没被忽略 '??'、冲突）：add -A 会把工作区的内容收进去 → 会（要排除）。
 * 删除已入库的密钥（git rm、git rm --cached、直接删掉）因此照常写进提交与快照，不被撤销。
 */
const writesContent = ({ x, y }) => (y === 'D' ? false : y === ' ' ? !(x === ' ' || x === 'D') : true)

/**
 * 这些工作树里有未提交的内容、不能写进 Git 的密钥类路径（决定 1）。env 可带 GIT_INDEX_FILE：按那个索引比较
 * （--wip 用内容是 HEAD 的临时索引）。结果里的路径要么已在那个索引里，要么是没被忽略的未跟踪文件，
 * 所以 add 的 exclude pathspec 点名它们不会触发 “paths are ignored”；被忽略又不在索引里的路径 add -A 本来就不收，不点名。
 */
function secretChanges(dirs, { env } = {}) {
  const out = new Set()
  for (const d of new Set(dirs)) for (const e of statusEntries(d, { env })) if (isSecretPath(e.path) && writesContent(e)) out.add(e.path)
  return [...out].sort()
}

/** 让 add 的 pathspec 魔法生效：外面带进来的 GIT_*_PATHSPECS 会把 :/ 和 :(exclude) 当成普通路径 */
const PATHSPEC_MAGIC = { GIT_LITERAL_PATHSPECS: '0', GIT_GLOB_PATHSPECS: '0', GIT_NOGLOB_PATHSPECS: '0', GIT_ICASE_PATHSPECS: '0' }
const nulList = (list) => list.map((s) => `${s}\0`).join('')

function gitWrites(ctx, id, m, { retry = false } = {}) {
  // git status / diff 输出的路径都相对工作树顶层：命令一律在顶层执行，pathspec 一律带 top
  const commitDir = worktreeOf(ctx.root)?.top ?? ctx.root
  const wipDir = m.git.worktree || commitDir
  const idEnv = identityEnv(ctx.root)
  const project = readProject(ctx)
  // ENG-11：提交署名随执行者走。总带一行 Eng-Actor；AI 合著尾注优先用 ENG_COMMIT_TRAILER（空串或纯空白表示不加），
  // 否则只在 Claude 提交时（--actor claude 或 Claude Code 会话 session:…）加项目配置的 commit_trailer，Gemini、Codex 等的提交不再署 Claude 的名
  const actor =
    String(ctx.actor || 'cli')
      .replace(/[\r\n]+/g, ' ')
      .trim() || 'cli'
  const isClaude = actor === 'claude' || actor.startsWith('session:')
  const rawCoauthor = process.env.ENG_COMMIT_TRAILER !== undefined ? process.env.ENG_COMMIT_TRAILER : isClaude ? (project?.commit_trailer ?? '') : ''
  const coauthor = String(rawCoauthor).trim()
  const trailer = [`Eng-Actor: ${actor}`, coauthor].filter(Boolean).join('\n')
  const out = { commit: null, wip_commit: null, error: null, excluded: [...(m.git.excluded_secrets || [])] }
  const run = (dir, args, { env, input } = {}) => {
    const r = git(dir, args, { env: { ...idEnv, ...env }, input })
    if (r.status !== 0) throw new Error(`git ${args[0]} 失败：${r.stderr || r.error?.message || `退出码 ${r.status}`}`)
    return r.stdout.trim()
  }
  /**
   * 相当于 git add -A，但不收密钥类内容（决定 1）：用 pathspec 把有新内容的密钥类路径排除在外，内容根本不进对象库；
   * 再查一遍暂存区，残留的密钥新增或修改（例如用户自己 git add 过的）撤回 HEAD 的样子——已跟踪的保持 HEAD 的版本，未跟踪的移出索引。
   * 删除不排除、不撤回（见 writesContent）。要排除的路径只按这次 add 用的那个索引算（env 里的 GIT_INDEX_FILE），
   * 不沿用清单里预先记下的列表：那份是按真实索引算的，可能点名临时索引里被忽略的路径，让 add 报 “paths are ignored” 而失败。
   */
  const stageAll = (dir, env = {}) => {
    const withheld = secretChanges([dir], { env })
    const specs = [':/', ...withheld.map((p) => `:(top,exclude,literal)${p}`)]
    run(dir, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { env: { ...env, ...PATHSPEC_MAGIC }, input: nulList(specs) })
    const staged = stagedPaths(dir, { env, deletions: false }).filter(isSecretPath)
    if (staged.length) {
      run(dir, ['reset', '-q', '--pathspec-from-file=-', '--pathspec-file-nul'], {
        env: { ...env, ...PATHSPEC_MAGIC },
        input: nulList(staged.map((p) => `:(top,literal)${p}`)),
      })
      const left = stagedPaths(dir, { env, deletions: false }).filter(isSecretPath)
      if (left.length) throw new Error(`没能把密钥类文件撤出暂存区：${left.join('、')}`)
    }
    out.excluded = [...new Set([...out.excluded, ...withheld, ...staged])].sort()
  }
  try {
    if (m.git.commit_requested) {
      const tagRef = `refs/tags/${cpTag(id)}`
      const tagged = resolveCommit(commitDir, tagRef)
      if (tagged && retry) {
        out.commit = tagged // 上一次已经提交并打好标签：不重做、不移动
      } else {
        if (tagged) throw new Error(`标签 ${cpTag(id)} 已经存在，不移动它`)
        stageAll(commitDir)
        const staged = git(commitDir, ['diff', '--cached', '--quiet'])
        const hasHead = !!headOf(commitDir)
        if (staged.status !== 0 || !hasHead) {
          const args = ['commit', '-q', '-m', `checkpoint(${id}): ${m.note}`]
          if (trailer) args.push('-m', trailer)
          if (staged.status === 0 && !hasHead) args.push('--allow-empty')
          run(commitDir, args)
        }
        // 不带 -f：标签已存在就失败，绝不把旧标签挪走（决定 2）
        run(commitDir, ['tag', cpTag(id)])
        out.commit = resolveCommit(commitDir, tagRef)
      }
    }
    if (m.git.wip_requested) {
      const ref = cpWipRef(id)
      const snapped = resolveCommit(wipDir, ref)
      if (snapped && retry) {
        out.wip_commit = snapped // 上一次已经做好快照：不重做、不改指
      } else {
        if (snapped) throw new Error(`引用 ${ref} 已经存在，不改指它`)
        if (!worktreeOf(wipDir)) throw new Error(`要快照的工作树不存在或已不是 Git 工作树：${wipDir}`)
        const tmpIndex = path.join(os.tmpdir(), `eng-wip-index-${process.pid}-${Date.now()}`)
        try {
          const env = { GIT_INDEX_FILE: tmpIndex }
          const head = headOf(wipDir)
          if (head) run(wipDir, ['read-tree', 'HEAD'], { env })
          stageAll(wipDir, env)
          const tree = run(wipDir, ['write-tree'], { env })
          const args = ['commit-tree', tree, '-m', `wip(${id}): ${m.note}`]
          if (head) args.push('-p', head)
          const commit = run(wipDir, args)
          // 只许新建：引用已存在就失败，绝不改指（决定 2）
          run(wipDir, ['update-ref', '--stdin'], { input: `create ${ref} ${commit}\n` })
          out.wip_commit = commit
        } finally {
          fs.rmSync(tmpIndex, { force: true })
          fs.rmSync(`${tmpIndex}.lock`, { force: true })
        }
      }
    }
  } catch (e) {
    out.error = e.message
  }
  return out
}

/** Git 写入之后：失败原因、实际排除的密钥路径比清单里记的多时，更新清单并记事件（§9：Git 写入失败不算命令失败） */
function finishGitWrites(ctx, id, m, res) {
  const before = m.git.excluded_secrets || []
  const extra = (res.excluded || []).filter((p) => !before.includes(p))
  if (extra.length) m.git.excluded_secrets = [...before, ...extra].sort()
  if (res.error) m.git.write_error = res.error
  if (extra.length || res.error) rewriteManifest(ctx, id, m)
  const ex = m.git.excluded_secrets || []
  if (!res.error && ex.length) {
    const shown = ex.length > 20 ? `${ex.slice(0, 20).join('、')} 等 ${ex.length} 个` : ex.join('、')
    warn(
      ctx,
      `检查点 ${id} 没有把这些密钥类文件（或它们未提交的改动）写进 Git：${shown}。未跟踪的请写进 .gitignore；已入库的在提交与快照里保持 HEAD 的版本，要停止跟踪就用 git rm --cached 并写进 .gitignore（删除会照常写进检查点）。`,
    )
  }
}

export function checkpointSave(ctx, o) {
  if (!o.note || o.note === true) throw usage('缺少必填选项 --note')
  const repo = isRepo(ctx.root)
  const useGit = !o.noGit && repo
  const commit = !!o.commit && useGit
  const wip = !!o.wip && useGit
  // --wip 快照哪个工作树（决定 4）：
  // - 命令行的 checkpoint save --wip：调用者（当前目录）所在的工作树。ctx.opts 是命令行解析出来的选项，带 --wip
  //   说明这次保存就是那条命令本身；cli 也可以显式传 o.callerWorktree:true。
  // - 程序内的调用（例如 recover 第 3 步的自动保全）不看当前目录，默认快照 <root> 所在的工作树：recover 判断
  //   “有没有未提交改动”看的就是它，在 linked worktree 里运行 recover 也一样。
  // - o.worktree 明确指定快照哪个工作树（要与 <root> 属于同一个仓库），优先于上面两条。
  const callerWip = wip && !o.worktree && (o.callerWorktree ?? ctx.opts?.wip === true)
  // 调用者所在的工作树只在要写 Git 时才用得上（普通检查点每个回合都由 Hook 做，少跑几条 git）
  const places = useGit ? gitPlaces(ctx, { caller: commit || callerWip }) : null
  // 不快照调用者所在的工作树时，Git 信息描述状态目录所在的工作树（<root>）
  let wipDir = callerWip && places.caller ? places.caller.top : null
  if (wip && o.worktree) {
    const w = worktreeOf(String(o.worktree))
    if (!w || !places.root || w.commonDir !== places.root.commonDir) throw fail('worktree_unavailable', `要快照的工作树不存在或不属于这个仓库：${o.worktree}`)
    wipDir = w.top
  }
  const gitInfo = useGit
    ? { ...gitSummary(wipDir ?? ctx.root), worktree: wipDir ?? places.root?.top ?? ctx.root }
    : { available: false, head: null, branch: null, dirty: false, changed_files: [], worktrees: [], in_progress_op: null, worktree: null }
  if (commit) assertCommitAllowed(ctx, places, gitInfo.in_progress_op)
  const project = readProject(ctx)
  if (o.ifChanged) {
    const state = loadState(ctx)
    const last = Object.values(state.checkpoints).sort((a, b) => (a.id < b.id ? 1 : -1))[0]
    if (last && state.seq === last.seq) {
      let prev = null
      try {
        prev = JSON.parse(fs.readFileSync(cpFile(ctx, last.id), 'utf8'))
      } catch {}
      const sig = (g) =>
        canonical({ h: g?.base_head ?? g?.head ?? null, f: (g?.changed_files || []).map((f) => `${f.status} ${f.path}`).filter((s) => !s.includes('.eng/')) })
      if (prev && sig(prev.git) === sig({ base_head: gitInfo.head, changed_files: gitInfo.changed_files })) {
        return { skipped: true, checkpoint: prev, git_written: false, commit: null, wip_commit: null }
      }
    }
  }
  // 要写 Git 时先找出要排除的密钥类路径，随清单一起记下；拿不到也不挡保存，Git 写入时会再查一次
  let excludedSecrets = []
  if (commit || wip) {
    try {
      excludedSecrets = secretChanges([...(commit ? [ctx.root] : []), ...(wip ? [gitInfo.worktree] : [])])
    } catch {}
  }
  // 编号取 max(事件计数器, 已有清单, cp/ 标签, refs/eng/wip/ 引用) + 1（决定 2）。引用在锁外读：
  // 新分配的编号都先记进事件再建引用，所以并发保存时计数器已经覆盖它们，这里补的只是事件回滚前留下的旧引用。
  const refMax = repo ? maxRefNumber(ctx.root, ['refs/tags/cp', 'refs/eng/wip'], 'CP') : 0
  let manifest
  const id = mutate(ctx, (state, emit, ts) => {
    if (o.task) {
      assertId(o.task, '任务 ID')
      if (!state.tasks[o.task]) throw fail('not_found', `任务不存在：${o.task}`)
    }
    const newId = `CP-${pad(Math.max(state.counters.CP, maxManifestNumber(ctx), refMax) + 1, 6)}`
    manifest = buildManifest(ctx, state, project, newId, { ...o, commit, wip, ts, excludedSecrets }, gitInfo)
    createManifestFile(cpFile(ctx, newId), pretty(manifest))
    emit('checkpoint.saved', {
      id: newId,
      note: o.note,
      trigger: manifest.trigger,
      task: manifest.task,
      sha256: manifest.sha256,
      commit_requested: manifest.git.commit_requested,
      wip_requested: manifest.git.wip_requested,
    })
    return newId
  })
  let res = { commit: null, wip_commit: null, error: null }
  const wantsGit = manifest.git.commit_requested || manifest.git.wip_requested
  if (wantsGit) {
    res = gitWrites(ctx, id, manifest)
    finishGitWrites(ctx, id, manifest, res)
  }
  return { skipped: false, checkpoint: manifest, git_written: wantsGit && !res.error, commit: res.commit, wip_commit: res.wip_commit }
}

/** 给之前 Git 写入失败的检查点补上提交 / 标签 / 隐藏快照。已经写成的部分不重做、不移动 */
export function checkpointCommit(ctx, id) {
  assertId(id, '检查点 ID')
  const m = readManifest(ctx, id)
  if (!isRepo(ctx.root)) throw fail('git_unavailable', '这里不是 Git 仓库')
  const places = gitPlaces(ctx)
  if (m.git.commit_requested || !m.git.wip_requested) assertCommitAllowed(ctx, places, null)
  if (!m.git.commit_requested && !m.git.wip_requested) {
    m.git.commit_requested = true
    m.git.tag = cpTag(id)
  }
  // 旧清单没有记工作树：快照状态目录所在的工作树
  if (!m.git.worktree) m.git.worktree = places.root?.top ?? ctx.root
  // 先把 write_error 清掉、按现在的工作区重算要排除的密钥路径，再写 Git，这样提交进去的清单就是最终状态
  m.git.available = true
  m.git.write_error = null
  try {
    m.git.excluded_secrets = secretChanges([...(m.git.commit_requested ? [ctx.root] : []), ...(m.git.wip_requested ? [m.git.worktree] : [])])
  } catch {
    m.git.excluded_secrets = m.git.excluded_secrets || []
  }
  rewriteManifest(ctx, id, m, { commit_requested: m.git.commit_requested, wip_requested: m.git.wip_requested })
  const res = gitWrites(ctx, id, m, { retry: true })
  finishGitWrites(ctx, id, m, res)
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

/**
 * 一份清单自身的问题（决定 7），checkpoint verify 与 verify 共用：
 * 文件缺失或无法解析；内容与它记录的 sha256 不符；里面的 id 与文件名不符；
 * 传了 recorded 时，再与事件（checkpoint.saved / checkpoint.updated）里记录的 sha256 比对——recorded 为 null 表示状态里没有这个检查点。
 * 返回 {manifest, problems}；文件缺失或无法解析时 manifest 为 null。
 */
export function manifestProblems(ctx, id, opts = {}) {
  const problems = []
  let m
  try {
    m = JSON.parse(fs.readFileSync(cpFile(ctx, id), 'utf8'))
  } catch (e) {
    if (e.code === 'ENOENT') problems.push({ code: 'checkpoint_file_missing', detail: `找不到 ${id}.json` })
    else problems.push({ code: 'checkpoint_hash_mismatch', detail: `${id}.json 无法解析` })
    return { manifest: null, problems }
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) {
    problems.push({ code: 'checkpoint_hash_mismatch', detail: `${id}.json 不是检查点清单` })
    return { manifest: null, problems }
  }
  if (m.sha256 !== manifestHash(m)) problems.push({ code: 'checkpoint_hash_mismatch', detail: `${id} 的清单内容与它记录的 sha256 不一致` })
  if (m.id !== id)
    problems.push({
      code: 'checkpoint_hash_mismatch',
      detail: `${id}.json 里的 id 是 ${JSON.stringify(m.id ?? null)}，与文件名不符（清单被改动，或被别的检查点的清单顶替）`,
    })
  if (Object.hasOwn(opts, 'recorded')) {
    const rec = opts.recorded
    if (!rec) problems.push({ code: 'checkpoint_hash_mismatch', detail: `事件日志里没有 ${id} 的保存记录，无从核对这份清单（可能是事件回滚之前留下的旧清单）` })
    else if (rec.sha256 !== m.sha256)
      problems.push({
        code: 'checkpoint_hash_mismatch',
        detail: `${id} 的清单 sha256 与事件里记录的不一致（事件记录 ${String(rec.sha256).slice(0, 12)}…，清单 ${String(m.sha256).slice(0, 12)}…）：清单在保存之后被改动或顶替`,
      })
  }
  return { manifest: m, problems }
}

/** state 可省略：省略时只读地取一次状态（不重建快照） */
export function checkpointVerify(ctx, id, state = null) {
  const st = state ?? loadState(ctx, { heal: false })
  const recorded = Object.hasOwn(st.checkpoints, id) ? st.checkpoints[id] : null
  const { manifest: m, problems } = manifestProblems(ctx, id, { recorded })
  if (!m) return { id, ok: false, problems, drift: null }
  let drift = null
  const repo = isRepo(ctx.root)
  if (m.git?.commit_requested && !m.git.write_error) {
    if (!repo || !resolveCommit(ctx.root, cpTag(id))) problems.push({ code: 'checkpoint_tag_missing', detail: `标签 ${cpTag(id)} 不存在或解析不到提交` })
  }
  if (m.git?.wip_requested && !m.git.write_error) {
    if (!repo || !resolveCommit(ctx.root, cpWipRef(id))) problems.push({ code: 'checkpoint_wip_missing', detail: `引用 ${cpWipRef(id)} 不存在或解析不到提交` })
  }
  if (repo) {
    // 漂移按清单记下的那个工作树算（在 linked worktree 里做的 WIP 要和那个 worktree 比）；它已不在了就按 <root> 算
    let dir = ctx.root
    const wt = m.git?.worktree
    if (typeof wt === 'string' && wt && fs.existsSync(wt)) {
      const a = worktreeOf(wt)
      const b = worktreeOf(ctx.root)
      if (a && b && a.commonDir === b.commonDir) dir = a.top
    }
    const base = resolveCommit(ctx.root, cpTag(id)) || resolveCommit(ctx.root, cpWipRef(id)) || m.git?.base_head
    let commitsSince = null
    if (base && headOf(dir)) {
      const r = git(dir, ['rev-list', '--count', `${base}..HEAD`])
      if (r.status === 0) commitsSince = Number(r.stdout.trim())
    }
    drift = { commits_since: commitsSince, dirty_files: changedFiles(dir).length }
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
      try {
        return path.join(fs.realpathSync(cur), ...tail)
      } catch {}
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
