// ENG-22：分片台账（.eng/inbox/<name>.json）校验、策略对接与 main 串行归并。
// 目标：连接器工位与并发云端工位无需直接修改 2.3MB 的 .eng/events.jsonl / 1.4MB 的 .eng/state.json 或抢写 DEVELOPMENT.html，
// 只需在 PR 中新增一个 <= 64KB 的分片 JSON，由 agents-policy 严格校验，合并进 main 后由串行工作流回放、渲染并核验。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DONE, TRANSITIONS } from '../lib/reducer.mjs'

export const INBOX_DIR = '.eng/inbox'
export const INBOX_REJECTED_DIR = '.eng/inbox-rejected'
export const INBOX_MAX_BYTES = 64 * 1024
export const INBOX_MAX_OPS = 50
export const INBOX_FILE_RE = /^\.eng\/inbox\/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.json$/

const TASK_ID_RE = /^[A-Z][A-Z0-9]*(?:-[A-Za-z0-9]+)+$/
const BLOCKER_ID_RE = /^B-[A-Za-z0-9][A-Za-z0-9._-]{0,61}$/
const ACTOR_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const KINDS = new Set(['infra', 'freeze', 'module', 'chain', 'feature', 'fix', 'review', 'ops'])
const PRIORITIES = new Set(['P0', 'P1', 'P2', 'P3'])
const BLOCKER_KINDS = new Set(['owner_approval', 'external_credential', 'external_review', 'environment', 'other'])
export const AUTO_RESOLVABLE_BLOCKER_KINDS = new Set(['environment', 'other'])
const ALLOWED_TASK_STATUSES = new Set(['ready', 'in_progress', 'testing', 'under_review', 'passed', 'blocked', 'interrupted'])

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const isNonEmptyStr = (v, maxLen) => typeof v === 'string' && v.trim().length > 0 && v.length <= maxLen

export function isInboxPath(p) {
  if (typeof p !== 'string') return false
  if (p.includes('..') || p.includes('\\')) return false
  return INBOX_FILE_RE.test(p)
}

function validateTaskId(id, label, problems) {
  if (typeof id !== 'string' || id.length > 64 || !TASK_ID_RE.test(id)) {
    problems.push(`${label} 不合法：${String(id ?? '')}`)
    return false
  }
  return true
}

function validateBlockerId(id, label, problems) {
  if (typeof id !== 'string' || id.length > 64 || !BLOCKER_ID_RE.test(id)) {
    problems.push(`${label} 不合法：${String(id ?? '')}`)
    return false
  }
  return true
}

function checkBlockerResolveGuard(id, prefix, baseBlockers, problems) {
  if (!isObj(baseBlockers)) {
    problems.push(`${prefix}：无法读取 Git 主线权威阻塞项分类，拒绝经分片台账自动销项 ${id}`)
    return false
  }
  const blocker = Object.hasOwn(baseBlockers, id) ? baseBlockers[id] : null
  if (!isObj(blocker) || typeof blocker.kind !== 'string' || !BLOCKER_KINDS.has(blocker.kind)) {
    problems.push(`${prefix}：权威台账中不存在阻塞项 ${id} 或无法确认其分类，拒绝经分片台账自动销项`)
    return false
  }
  if (!AUTO_RESOLVABLE_BLOCKER_KINDS.has(blocker.kind)) {
    problems.push(
      `${prefix}：阻塞项 ${id} 分类为 ${blocker.kind}，仅普通工程阻塞（environment / other）允许分片自动销项；所有者专属或外部阻塞须走原有可核验授权流程`,
    )
    return false
  }
  return true
}

/**
 * 校验单个 .eng/inbox/<name>.json 文件（纯函数，失败关闭）。
 * baseTasks 若提供，会检查 task_add 是否与既有台账重号；
 * enforceBlockerOwnerGuard 为真（或显式提供 baseBlockers）时，仅放行普通工程阻塞（environment / other）。
 */
export function validateInboxFile(filePath, rawText, baseTasks = null, options = {}) {
  const problems = []
  const addedTasks = {}
  const enforceBlockerOwnerGuard = Boolean(options?.enforceBlockerOwnerGuard)
  const baseBlockers = options?.baseBlockers
  if (!isInboxPath(filePath)) {
    return { ok: false, problems: [`分片台账路径不合法：${String(filePath ?? '')}`], entry: null, addedTasks }
  }
  if (typeof rawText !== 'string' || Buffer.byteLength(rawText, 'utf8') === 0) {
    return { ok: false, problems: [`分片台账 ${filePath} 内容为空或不可读`], entry: null, addedTasks }
  }
  if (Buffer.byteLength(rawText, 'utf8') > INBOX_MAX_BYTES) {
    return { ok: false, problems: [`分片台账 ${filePath} 超过 ${INBOX_MAX_BYTES} 字节上限`], entry: null, addedTasks }
  }
  let parsed
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { ok: false, problems: [`分片台账 ${filePath} 不是合法 JSON`], entry: null, addedTasks }
  }
  if (!isObj(parsed)) {
    return { ok: false, problems: [`分片台账 ${filePath} 根节点必须是对象`], entry: null, addedTasks }
  }
  if (parsed.schema !== 1) problems.push(`${filePath} 的 schema 必须为 1`)
  if (typeof parsed.actor !== 'string' || !ACTOR_RE.test(parsed.actor)) {
    problems.push(`${filePath} 的 actor 不合法`)
  }
  if (!Array.isArray(parsed.operations) || parsed.operations.length === 0 || parsed.operations.length > INBOX_MAX_OPS) {
    problems.push(`${filePath} 的 operations 必须是 1..${INBOX_MAX_OPS} 条的非空数组`)
    return { ok: false, problems, entry: null, addedTasks }
  }

  const simStatus = Object.create(null)

  for (let i = 0; i < parsed.operations.length; i++) {
    const op = parsed.operations[i]
    const prefix = `${filePath}#operations[${i}]`
    if (!isObj(op) || typeof op.op !== 'string') {
      problems.push(`${prefix} 必须是带 op 字段的对象`)
      continue
    }
    switch (op.op) {
      case 'task_add': {
        const okId = validateTaskId(op.id, `${prefix}.id`, problems)
        if (!isNonEmptyStr(op.title, 240)) problems.push(`${prefix}.title 必须为 1..240 字符的非空字符串`)
        const kind = op.kind ?? 'feature'
        const priority = op.priority ?? 'P2'
        if (!KINDS.has(kind)) problems.push(`${prefix}.kind 不合法：${String(kind)}`)
        if (!PRIORITIES.has(priority)) problems.push(`${prefix}.priority 不合法：${String(priority)}`)
        if (op.deps !== undefined) {
          if (!Array.isArray(op.deps) || op.deps.length > 30) problems.push(`${prefix}.deps 必须是最多 30 项的数组`)
          else for (const d of op.deps) validateTaskId(d, `${prefix}.deps`, problems)
        }
        if (op.module !== undefined && !isNonEmptyStr(op.module, 32)) problems.push(`${prefix}.module 不合法`)
        if (op.fps !== undefined) {
          if (!Array.isArray(op.fps) || op.fps.length > 50 || op.fps.some((f) => !isNonEmptyStr(f, 32))) {
            problems.push(`${prefix}.fps 不合法`)
          }
        }
        if (op.accept !== undefined && !isNonEmptyStr(op.accept, 2000)) problems.push(`${prefix}.accept 不合法`)
        if (op.parent !== undefined) validateTaskId(op.parent, `${prefix}.parent`, problems)
        if (okId) {
          if (isObj(baseTasks) && Object.hasOwn(baseTasks, op.id)) {
            problems.push(`${prefix}：任务 ${op.id} 已存在于台账中，禁止重复登记`)
          } else if (Object.hasOwn(addedTasks, op.id)) {
            problems.push(`${prefix}：任务 ${op.id} 在同一分片中重复登记`)
          } else {
            const deps = Array.isArray(op.deps) ? op.deps : []
            let initialStatus = 'ready'
            if (isObj(baseTasks) && deps.length > 0) {
              const allDone = deps.every((d) => {
                const st = Object.hasOwn(simStatus, d) ? simStatus[d] : Object.hasOwn(baseTasks, d) ? baseTasks[d]?.status : undefined
                return DONE.has(st)
              })
              if (!allDone) initialStatus = 'pending'
            }
            simStatus[op.id] = initialStatus
            addedTasks[op.id] = {
              id: op.id,
              title: typeof op.title === 'string' ? op.title : '',
              kind,
              priority,
              status: initialStatus,
              addedInInbox: true,
            }
          }
        }
        break
      }
      case 'task_note': {
        validateTaskId(op.id, `${prefix}.id`, problems)
        if (!isNonEmptyStr(op.text, 4000)) problems.push(`${prefix}.text 必须为 1..4000 字符的非空字符串`)
        break
      }
      case 'task_set': {
        const okId = validateTaskId(op.id, `${prefix}.id`, problems)
        const status = op.status
        const isXr = okId && op.id.startsWith('XR-')
        let statusValid = false
        if (status === 'completed') {
          if (!isXr) problems.push(`${prefix}：非评审任务 ${String(op.id ?? '')} 禁止通过分片台账直接标 completed（需走独立交叉评审）`)
          else statusValid = true
        } else if (!ALLOWED_TASK_STATUSES.has(status)) {
          problems.push(`${prefix}.status 不允许通过分片台账设置：${String(status ?? '')}`)
        } else if (status === 'passed' && okId) {
          if (Object.hasOwn(addedTasks, op.id)) {
            problems.push(
              `${prefix}：任务 ${op.id} 同分片新增后不能直接标为 passed（须先处于 testing 且具备 test run 证据；分片请仅保留 task_add / task_note / changelog）`,
            )
          } else if (isObj(baseTasks)) {
            const baseTask = Object.hasOwn(baseTasks, op.id) ? baseTasks[op.id] : null
            const hasEvidence = Array.isArray(baseTask?.evidence) && baseTask.evidence.length > 0
            if (baseTask?.status !== 'testing' || !hasEvidence) {
              problems.push(
                `${prefix}：任务 ${op.id} 当前状态不允许通过分片台账直接标为 passed（须先处于 testing 且具备 test run 证据；分片请仅保留 task_add / task_note / changelog）`,
              )
            } else {
              statusValid = true
            }
          } else {
            statusValid = true
          }
        } else {
          statusValid = true
        }
        if (okId && statusValid) {
          const curStatus = Object.hasOwn(simStatus, op.id)
            ? simStatus[op.id]
            : isObj(baseTasks) && Object.hasOwn(baseTasks, op.id) && typeof baseTasks[op.id]?.status === 'string'
              ? baseTasks[op.id].status
              : null
          if (curStatus === null) {
            if (isObj(baseTasks) && Object.keys(baseTasks).length > 0) {
              problems.push(`${prefix}：任务 ${op.id} 在台账中不存在，无法设置状态为 ${status}`)
            }
          } else if (!Object.hasOwn(TRANSITIONS, curStatus) || !TRANSITIONS[curStatus].includes(status)) {
            problems.push(`${prefix}：任务 ${op.id} 当前状态为 ${curStatus}，不允许流转到 ${status}（分片请仅保留 task_add / task_note / changelog）`)
          } else {
            simStatus[op.id] = status
          }
        }
        if (op.reason !== undefined && !isNonEmptyStr(op.reason, 2000)) problems.push(`${prefix}.reason 不合法`)
        if (op.note !== undefined && !isNonEmptyStr(op.note, 2000)) problems.push(`${prefix}.note 不合法`)
        break
      }
      case 'blocker_add': {
        if (!BLOCKER_KINDS.has(op.kind)) problems.push(`${prefix}.kind 不合法：${String(op.kind ?? '')}`)
        if (!isNonEmptyStr(op.title, 240)) problems.push(`${prefix}.title 必须为 1..240 字符的非空字符串`)
        if (op.detail !== undefined && !isNonEmptyStr(op.detail, 2000)) problems.push(`${prefix}.detail 不合法`)
        if (op.needs !== undefined && !isNonEmptyStr(op.needs, 2000)) problems.push(`${prefix}.needs 不合法`)
        if (op.affects !== undefined) {
          if (!Array.isArray(op.affects) || op.affects.length > 30) problems.push(`${prefix}.affects 不合法`)
          else for (const a of op.affects) validateTaskId(a, `${prefix}.affects`, problems)
        }
        break
      }
      case 'blocker_resolve': {
        const okId = validateBlockerId(op.id, `${prefix}.id`, problems)
        if (!isNonEmptyStr(op.resolution, 2000)) {
          problems.push(`${prefix}.resolution 必须为 1..2000 字符的非空字符串`)
        }
        if (okId && (enforceBlockerOwnerGuard || baseBlockers !== undefined)) {
          checkBlockerResolveGuard(op.id, prefix, baseBlockers, problems)
        }
        break
      }
      case 'changelog': {
        if (!isNonEmptyStr(op.title, 240)) problems.push(`${prefix}.title 必须为 1..240 字符的非空字符串`)
        if (!isNonEmptyStr(op.summary, 2000)) problems.push(`${prefix}.summary 必须为 1..2000 字符的非空字符串`)
        if (op.date !== undefined && (typeof op.date !== 'string' || !DATE_RE.test(op.date))) {
          problems.push(`${prefix}.date 必须为 YYYY-MM-DD`)
        }
        if (op.task !== undefined) validateTaskId(op.task, `${prefix}.task`, problems)
        break
      }
      default:
        problems.push(`${prefix}：不支持的操作类型 ${op.op}`)
    }
  }

  return { ok: problems.length === 0, problems, entry: problems.length === 0 ? parsed : null, addedTasks }
}

/**
 * PR 策略检查（agents-policy）：校验 PR 中所有 .eng/inbox/ 改动。
 * - PR 只允许新增 .eng/inbox/<name>.json，禁止修改或删除已有分片；
 * - 任何读取失败、格式错误或跨文件重号一律失败关闭；
 * - 返回 addedTasks 供 effectiveStateTasks 合并，使纯分片登记的新任务可直接被策略认可。
 */
export function inboxPolicyCheck({
  files = [],
  readMergedFile,
  baseTasks = null,
  baseBlockers = undefined,
  enforceBlockerOwnerGuard = false,
} = {}) {
  const problems = []
  const addedTasks = {}
  const list = Array.isArray(files) ? files : []
  for (const f of list) {
    const p = f?.path
    const prev = f?.status === 'renamed' ? f.previous : null
    if (typeof prev === 'string' && prev.startsWith(`${INBOX_DIR}/`)) {
      problems.push(`PR 禁止重命名或删除已有分片台账 ${prev}`)
    }
    if (typeof p !== 'string' || !p.startsWith(`${INBOX_DIR}/`)) continue
    if (f?.status !== 'added') {
      problems.push(`PR 只允许新增分片台账，禁止修改或删除已有文件 ${p}（状态：${String(f?.status ?? 'unknown')}）`)
      continue
    }
    if (!isInboxPath(p)) {
      problems.push(`分片台账路径不合法：${p}（仅允许 .eng/inbox/<名称>.json）`)
      continue
    }
    let raw = null
    try {
      raw = typeof readMergedFile === 'function' ? readMergedFile(p) : null
    } catch {
      raw = null
    }
    if (typeof raw !== 'string') {
      problems.push(`无法读取合并树中的分片台账 ${p}，禁止自动放行`)
      continue
    }
    const check = validateInboxFile(p, raw, baseTasks, { enforceBlockerOwnerGuard, baseBlockers })
    if (!check.ok) {
      problems.push(...check.problems)
      continue
    }
    for (const [id, task] of Object.entries(check.addedTasks)) {
      if (Object.hasOwn(addedTasks, id)) {
        problems.push(`同一 PR 的多个分片台账重复登记任务 ${id}`)
      } else {
        addedTasks[id] = task
      }
    }
  }
  return { problems, addedTasks }
}

/** 加固版 PR 分片策略检查：强制校验 blocker_resolve 的 Git 主线权威阻塞分类，读不到分类或非普通工程阻塞一律拒绝 */
export function hardenedInboxPolicyCheck({ files = [], readMergedFile, baseTasks = null, baseBlockers = null } = {}) {
  return inboxPolicyCheck({
    files,
    readMergedFile,
    baseTasks,
    baseBlockers,
    enforceBlockerOwnerGuard: true,
  })
}

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function prependDevelopmentHtml(htmlPath, actor, op) {
  if (!fs.existsSync(htmlPath)) return false
  const raw = fs.readFileSync(htmlPath, 'utf8')
  const marker = '<h2>变更记录</h2>'
  const idx = raw.indexOf(marker)
  if (idx < 0) return false
  const date = op.date || new Date().toISOString().slice(0, 10)
  const taskSuffix = op.task ? `（${escapeHtml(op.task)}）` : ''
  const article = [
    '    <article>',
    `      <h3><time datetime="${escapeHtml(date)}">${escapeHtml(date)}</time> · ${escapeHtml(actor)}：${escapeHtml(op.title)}${taskSuffix}</h3>`,
    `      <p>${escapeHtml(op.summary)}</p>`,
    '    </article>',
  ].join('\n')
  const insertAt = idx + marker.length
  const next = `${raw.slice(0, insertAt)}\n${article}${raw.slice(insertAt)}`
  fs.writeFileSync(htmlPath, next, 'utf8')
  return true
}

function isolateRejected(root, filename, reason) {
  const src = path.join(root, INBOX_DIR, filename)
  const rejDir = path.join(root, INBOX_REJECTED_DIR)
  fs.mkdirSync(rejDir, { recursive: true })
  const dst = path.join(rejDir, filename)
  fs.renameSync(src, dst)
  fs.writeFileSync(`${dst}.reason.txt`, `${String(reason)}\n`, 'utf8')
}

function readAuthoritativeBlockersFromRepo(root) {
  const isGitRoot = fs.existsSync(path.join(root, '.git'))
  if (isGitRoot) {
    const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'show', 'HEAD:.eng/state.json'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
    if (r.status !== 0 || r.error) return null
    try {
      const parsed = JSON.parse(r.stdout ?? '')
      return isObj(parsed?.blockers) ? parsed.blockers : null
    } catch {
      return null
    }
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, '.eng', 'state.json'), 'utf8'))
    return isObj(parsed?.blockers) ? parsed.blockers : null
  } catch {
    return null
  }
}

function runOp(runEng, root, htmlPath, actor, op, { enforceBlockerOwnerGuard = false, getAuthoritativeBlockers = null } = {}) {
  switch (op.op) {
    case 'task_add': {
      const args = ['task', 'add', '--id', op.id, '--title', op.title, '--kind', op.kind ?? 'feature', '--priority', op.priority ?? 'P2']
      if (Array.isArray(op.deps) && op.deps.length) args.push('--deps', op.deps.join(','))
      if (op.module) args.push('--module', op.module)
      if (Array.isArray(op.fps) && op.fps.length) args.push('--fps', op.fps.join(','))
      if (op.accept) args.push('--accept', op.accept)
      if (op.parent) args.push('--parent', op.parent)
      return runEng(actor, args)
    }
    case 'task_note':
      return runEng(actor, ['task', 'note', op.id, '--text', op.text])
    case 'task_set': {
      const args = ['task', 'set', op.id, '--status', op.status]
      if (op.reason) args.push('--reason', op.reason)
      else if (op.note) args.push('--reason', op.note)
      const r = runEng(actor, args)
      if (!r.ok) return r
      if (op.note) return runEng(actor, ['task', 'note', op.id, '--text', op.note])
      return r
    }
    case 'blocker_add': {
      const args = ['blocker', 'add', '--kind', op.kind, '--title', op.title]
      if (op.detail) args.push('--detail', op.detail)
      if (op.needs) args.push('--needs', op.needs)
      if (Array.isArray(op.affects) && op.affects.length) args.push('--affects', op.affects.join(','))
      return runEng(actor, args)
    }
    case 'blocker_resolve': {
      if (enforceBlockerOwnerGuard) {
        const authBlockers = typeof getAuthoritativeBlockers === 'function' ? getAuthoritativeBlockers() : null
        const guardProblems = []
        checkBlockerResolveGuard(op.id, '.eng/inbox', authBlockers, guardProblems)
        if (guardProblems.length > 0) return { ok: false, error: guardProblems.join('；') }
      }
      return runEng(actor, ['blocker', 'resolve', op.id, '--resolution', op.resolution])
    }
    case 'changelog': {
      prependDevelopmentHtml(htmlPath ?? path.join(root, 'DEVELOPMENT.html'), actor, op)
      return { ok: true }
    }
    default:
      return { ok: false, error: `未知操作：${String(op.op)}` }
  }
}

const ROLLUP_SNAPSHOT_FILES = [
  '.eng/events.jsonl',
  '.eng/state.json',
  '.eng/project.json',
  'TASKS.md',
  'PROGRESS.md',
  'HANDOVER.md',
  'BLOCKERS.md',
  'docs/TRACEABILITY.md',
]

function snapshotRollupTargets(root, htmlPath) {
  const htmlTarget = htmlPath ? path.resolve(root, htmlPath) : path.join(root, 'DEVELOPMENT.html')
  const targets = [...new Set([...ROLLUP_SNAPSHOT_FILES.map((rel) => path.join(root, rel)), htmlTarget])]
  return targets.map((absPath) => {
    if (!fs.existsSync(absPath)) return { absPath, existed: false, content: null }
    return { absPath, existed: true, content: fs.readFileSync(absPath) }
  })
}

function restoreRollupTargets(snapshot) {
  for (const item of snapshot) {
    if (!item.existed) {
      fs.rmSync(item.absPath, { force: true })
      continue
    }
    fs.mkdirSync(path.dirname(item.absPath), { recursive: true })
    fs.writeFileSync(item.absPath, item.content)
  }
}

/**
 * 在 main 上串行回放 .eng/inbox/*.json：
 * - 按文件名排序逐个校验并调用 eng CLI 写入 .eng/events.jsonl + .eng/state.json；
 * - 按分片整体快照与核验：任意操作、render 或 verify 失败时整片字节级回滚（不留半写入事件或 HTML）；
 * - 若基线健康且本分片导致失败，移入 .eng/inbox-rejected/ 并写 .reason.txt，绝不卡住后续分片；
 * - 若基线或全局 verify 持续失败，回滚当前分片、保留原分片于 .eng/inbox/ 并抛错阻断推送。
 */
export function applyInboxRollup({ root, runEng, htmlPath = null, enforceBlockerOwnerGuard = false, readAuthoritativeBlockers = null } = {}) {
  const inboxDir = path.join(root, INBOX_DIR)
  if (!fs.existsSync(inboxDir)) return { processed: [], rejected: [], changed: false }
  const names = fs
    .readdirSync(inboxDir)
    .filter((n) => n.endsWith('.json'))
    .sort()
  if (names.length === 0) return { processed: [], rejected: [], changed: false }

  const processed = []
  const rejected = []
  const statePath = path.join(root, '.eng', 'state.json')
  const readBaseTasks = () => {
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'))
      return isObj(parsed?.tasks) ? parsed.tasks : {}
    } catch {
      return {}
    }
  }
  const getAuthoritativeBlockers = () =>
    typeof readAuthoritativeBlockers === 'function' ? readAuthoritativeBlockers(root) : readAuthoritativeBlockersFromRepo(root)

  for (const name of names) {
    const rel = `${INBOX_DIR}/${name}`
    const full = path.join(inboxDir, name)
    let raw = ''
    try {
      if (!fs.lstatSync(full).isFile()) {
        isolateRejected(root, name, '不是普通文件')
        rejected.push({ file: name, reason: '不是普通文件' })
        continue
      }
      raw = fs.readFileSync(full, 'utf8')
    } catch (e) {
      isolateRejected(root, name, `读取失败：${e?.message ?? e}`)
      rejected.push({ file: name, reason: `读取失败：${e?.message ?? e}` })
      continue
    }

    const check = validateInboxFile(rel, raw, readBaseTasks(), {
      enforceBlockerOwnerGuard,
      baseBlockers: enforceBlockerOwnerGuard ? getAuthoritativeBlockers() : undefined,
    })
    if (!check.ok || !check.entry) {
      const reason = check.problems.join('；')
      isolateRejected(root, name, reason)
      rejected.push({ file: name, reason })
      continue
    }

    const preShard = snapshotRollupTargets(root, htmlPath)
    let failedReason = null
    for (let i = 0; i < check.entry.operations.length; i++) {
      const op = check.entry.operations[i]
      try {
        const r = runOp(runEng, root, htmlPath, check.entry.actor, op, { enforceBlockerOwnerGuard, getAuthoritativeBlockers })
        if (!r?.ok) {
          failedReason = `operations[${i}] (${op.op}) 失败：${r?.error ?? '未知错误'}`
          break
        }
      } catch (e) {
        failedReason = `operations[${i}] (${op.op}) 失败：${e?.message ?? e}`
        break
      }
    }
    if (failedReason) {
      restoreRollupTargets(preShard)
      isolateRejected(root, name, failedReason)
      rejected.push({ file: name, reason: failedReason })
      continue
    }

    const ren = runEng('github', ['render'])
    const ver = ren?.ok ? runEng('github', ['verify']) : null
    if (!ren?.ok || !ver?.ok) {
      const errKind = !ren?.ok ? 'render' : 'verify'
      const errMsg = (!ren?.ok ? ren?.error : ver?.error) ?? '未知错误'
      restoreRollupTargets(preShard)
      const preVer = runEng('github', ['verify'])
      const preRen = errKind === 'render' && preVer?.ok ? runEng('github', ['render']) : { ok: true }
      restoreRollupTargets(preShard)
      if (preVer?.ok && preRen?.ok) {
        const reason = `post-op ${errKind} 失败：${errMsg}`
        isolateRejected(root, name, reason)
        rejected.push({ file: name, reason })
        continue
      }
      throw new Error(`inbox-rollup ${errKind} 失败：${errMsg}`)
    }

    fs.rmSync(full, { force: true })
    processed.push(name)
  }

  return { processed, rejected, changed: processed.length > 0 || rejected.length > 0 }
}

/** 加固版分片归并：执行前重新以 Git 主线权威状态核查 blocker_resolve，拒绝项隔离且绝不写入事件或改变状态 */
export function hardenedApplyInboxRollup({ root, runEng, htmlPath = null, readAuthoritativeBlockers = null } = {}) {
  return applyInboxRollup({
    root,
    runEng,
    htmlPath,
    enforceBlockerOwnerGuard: true,
    readAuthoritativeBlockers,
  })
}
