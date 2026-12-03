// 测试证据、需求追踪、阻塞项、项目信息、数据库与 Figma 记录、环境快照、概览。
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { latestCheckpointId } from './checkpoint.mjs'
import { changedFiles, git, gitSummary, headOf, isRepo } from './git.mjs'
import { ACTIVE, FIGMA_KINDS, REQ_STATUSES } from './reducer.mjs'
import { loadState, mutate, readProject, writeProject } from './store.mjs'
import { assertId, canonical, conflict, csv, EngError, fail, intOpt, nowIso, pad, reqOpt, uniq, usage } from './util.mjs'

/** 状态里的集合都是普通对象：按用户给的 ID 取值前先确认是自己的键（constructor 之类的 ID 不会命中原型） */
const has = (obj, key) => obj != null && Object.hasOwn(obj, key)
const realOr = (p) => {
  try {
    return fs.realpathSync(p)
  } catch {
    return p
  }
}
/** p 是否严格位于 base 之内（不等于 base，也不经 .. 跑出去） */
const within = (base, p) => {
  const rel = path.relative(base, p)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

// ---------- 测试证据 ----------
const TAIL_LINES = 200
const TAIL_BYTES = 64 * 1024
/** 运行期间内存里最多留这么多 UTF-16 码元的输出，超出就只留最后 BUF_KEEP 个（远多于 64 KB 的尾部） */
const BUF_MAX = TAIL_BYTES * 4
const BUF_KEEP = TAIL_BYTES * 2
/** 超时（或 eng 自己收到 SIGINT/SIGTERM/SIGHUP）后先对整个进程组发 SIGTERM，宽限这么久仍有进程没退就发 SIGKILL */
const KILL_GRACE_MS = 3000
/** 命令（直接子进程）退出之后，最多再等这么久收尾输出，然后销毁管道，不再等仍占着管道的后台进程 */
const DRAIN_MS = 2000
/** 发出 SIGKILL 之后仍等不到直接子进程退出时的兜底，正常用不上 */
const REAP_MS = 2000
/** 实时透传按行脱敏：不完整的行攒着，这么久没有新数据就先写出去 */
const LIVE_IDLE_MS = 200
/** setTimeout 能表示的最长时间（再长 Node 会当成 1 毫秒） */
const MAX_TIMER_MS = 2 ** 31 - 1
/** 支持进程组的平台：命令放进独立的进程组，超时按组终止 */
const GROUPS = process.platform !== 'win32'
const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']

/** 证据日志只留尾部：最多 200 行，且按 UTF-8 不超过 64 KB；按字节截时落在字符边界上，不留半个字符 */
function tailOf(text) {
  let lines = text.split('\n')
  if (lines.length > TAIL_LINES) lines = lines.slice(-TAIL_LINES)
  const out = lines.join('\n')
  const bytes = Buffer.from(out, 'utf8')
  if (bytes.length <= TAIL_BYTES) return out
  let start = bytes.length - TAIL_BYTES
  while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++ // 跳过多字节字符的后续字节
  return bytes.subarray(start).toString('utf8')
}

// ---------- 证据脱敏 ----------
export const REDACTED = '[REDACTED]'
/** 名字含这些词的环境变量，其值当作密钥 */
const SENSITIVE_ENV = /PASSWORD|SECRET|TOKEN|KEY/i
/** 名字碰巧含 KEY、值却不是密钥的变量（Git 用环境变量传配置项的名字） */
const NOT_SECRET_ENV = /^GIT_CONFIG_KEY_\d+$/
/** 短于这个长度的值不按“值”替换：true、端口号之类的短值会把正常输出改得面目全非 */
const MIN_SECRET_LEN = 8
/** scheme://user:口令@host 里的口令（口令里没有 / @ 空白与引号，与 secret-scan 的规则一致）；只换口令 */
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/?#@'"`<>]*:)([^\s/@'"`<>]+)(?=@)/gi
/** key=value 形式的口令：password=…（libpq、JDBC、ADO.NET 的连接串），也包括 PGPASSWORD=…、DB_PASSWORD=… 这样的内联赋值 */
const KV_PASSWORD = /(password\s*=\s*)([^\s'"`;&]+)/gi

function collectStrings(v, out) {
  if (typeof v === 'string') out.add(v)
  else if (Array.isArray(v)) for (const x of v) collectStrings(x, out)
  else if (v && typeof v === 'object') for (const x of Object.values(v)) collectStrings(x, out)
}

/** 已经警告过“不是合法 JSON”的 secrets.json（同一个进程里只说一次） */
const warnedSecrets = new Set()

/**
 * 脱敏函数（规格 §6）：下面三类一律换成 [REDACTED]——
 * roots 里各目录（<root> 与测试所在的工作树）下 .data/secrets.json 的每个字符串值（文件存在时）；
 * 环境变量中名字含 PASSWORD、SECRET、TOKEN、KEY 的值；连接串里的口令。值也按 encodeURIComponent 之后的样子找。
 */
export function makeRedactor(roots, env = process.env) {
  const values = new Set()
  for (const root of uniq(roots.filter(Boolean))) {
    const file = path.join(root, '.data', 'secrets.json')
    let raw
    try {
      raw = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    try {
      collectStrings(JSON.parse(raw), values)
    } catch {
      if (!warnedSecrets.has(file)) {
        warnedSecrets.add(file)
        process.stderr.write(`警告：${file} 不是合法的 JSON，证据只能按环境变量与连接串脱敏\n`)
      }
    }
  }
  for (const [k, v] of Object.entries(env)) if (SENSITIVE_ENV.test(k) && !NOT_SECRET_ENV.test(k) && typeof v === 'string') values.add(v)
  for (const v of [...values]) {
    // 多行的值（PEM 之类）在实时透传里是一行一行写出的：每一行也单独当作值
    if (v.includes('\n')) for (const line of v.split(/\r?\n/)) values.add(line)
    try {
      values.add(encodeURIComponent(v))
    } catch {}
  }
  const list = uniq([...values].map((v) => v.trim()))
    .filter((v) => v.length >= MIN_SECRET_LEN)
    .sort((a, b) => b.length - a.length)
  return (text) => {
    if (typeof text !== 'string' || text === '') return text
    let out = text
    for (const v of list) if (out.includes(v)) out = out.split(v).join(REDACTED)
    return out.replace(URL_PASSWORD, `$1${REDACTED}`).replace(KV_PASSWORD, `$1${REDACTED}`)
  }
}

/**
 * 实时透传：按行脱敏后写到 target。不完整的行先攒着，等到换行（\n 或 \r）、LIVE_IDLE_MS 没有新数据或攒满 64 KB 才写，
 * 免得连接串被拆在两次写里漏过脱敏。push 收到的总是 StringDecoder 解出的完整字符，所以任何时候整段写出都不会拆开字符。
 */
function liveWriter(target, redact) {
  let pending = ''
  let timer = null
  const flush = () => {
    clearTimeout(timer)
    timer = null
    if (!pending) return
    const s = pending
    pending = ''
    target.write(redact(s))
  }
  return {
    push(s) {
      pending += s
      const cut = Math.max(pending.lastIndexOf('\n'), pending.lastIndexOf('\r'))
      if (cut >= 0) {
        const done = pending.slice(0, cut + 1)
        pending = pending.slice(cut + 1)
        target.write(redact(done))
      }
      clearTimeout(timer)
      timer = null
      if (pending.length > TAIL_BYTES) flush()
      else if (pending) timer = setTimeout(flush, LIVE_IDLE_MS)
    },
    end: flush,
  }
}

/**
 * 在独立的进程组里执行命令（规格 §6），返回 {result, exit_code, note, text}，text 是整段输出（未脱敏，只在内存里）。
 * - 结果以直接子进程的 exit 为准：exit 之后最多再等 DRAIN_MS 收尾输出（管道都关了就立刻结束），然后销毁管道，
 *   不等仍占着管道的后台进程或孙进程。
 * - 超时：对整个进程组发 SIGTERM，宽限 KILL_GRACE_MS 后（或者组里的进程看起来都已退出时立刻）发 SIGKILL；
 *   记 result=timeout、exit_code=null。eng 自己收到 SIGINT/SIGTERM/SIGHUP 时同样终止整个进程组，记 result=error。
 */
function runCommand(cmd, args, { cwd, timeoutSec, outSink, errSink, redact }) {
  return new Promise((resolve) => {
    let text = ''
    const keep = (s) => {
      text += s
      if (text.length > BUF_MAX) {
        text = text.slice(-BUF_KEEP)
        if (/^[\uDC00-\uDFFF]/.test(text)) text = text.slice(1) // 不从代理对的后半截开始
      }
    }
    // exited：直接子进程已退出；closed：它的输出管道也都关了；drained：exit（或 SIGKILL）之后的收尾时间已到
    const st = { exited: false, closed: false, drained: false, reaped: false, code: null, signal: null, stop: null, killSent: false, forced: false, settled: false }
    const timers = new Set()
    const later = (ms, fn) => {
      const t = setTimeout(() => {
        timers.delete(t)
        fn()
      }, ms)
      timers.add(t)
    }
    const pipes = []
    let child = null
    let spawnError = null
    const spawned = () => child !== null && Number.isInteger(child.pid) && child.pid > 0
    const signalGroup = (sig) => {
      if (!spawned()) return
      try {
        process.kill(GROUPS ? -child.pid : child.pid, sig)
      } catch {} // 进程组里已经没有进程（ESRCH）
    }

    const outcome = () => {
      if (st.stop === 'timeout') {
        const how = st.forced ? `；${KILL_GRACE_MS / 1000} 秒后仍有进程没退出，又发了 SIGKILL` : ''
        return { result: 'timeout', exit_code: null, note: `超过 ${timeoutSec} 秒未结束：已对整个进程组发 SIGTERM${how}` }
      }
      if (st.stop) return { result: 'error', exit_code: null, note: `eng 收到 ${st.stop}，已终止命令的整个进程组` }
      const notes = []
      if (st.signal) notes.push(`命令被信号 ${st.signal} 结束`)
      if (!st.closed) notes.push('命令退出后仍有进程占着输出管道，没有再等它们')
      const note = notes.length ? notes.join('；') : null
      return st.code === 0 ? { result: 'pass', exit_code: 0, note } : { result: 'fail', exit_code: st.code, note }
    }
    const onSignal = (sig) => {
      if (!st.stop) stop(sig)
      else if (!st.killSent) {
        kill()
        check()
      }
    }
    const settle = (res) => {
      if (st.settled) return
      st.settled = true
      for (const t of timers) clearTimeout(t)
      timers.clear()
      for (const s of FORWARDED_SIGNALS) process.removeListener(s, onSignal)
      for (const p of pipes) {
        const rest = p.decoder.end()
        if (rest) {
          keep(rest)
          p.live.push(rest)
        }
        p.live.end()
        p.stream.removeAllListeners('data')
        p.stream.destroy()
      }
      if (child) child.unref()
      resolve({ ...res, text })
    }
    const kill = () => {
      if (st.killSent) return
      st.killSent = true
      signalGroup('SIGKILL')
      st.drained = false // SIGKILL 之后重新给一段收尾时间
      later(DRAIN_MS, () => {
        st.drained = true
        check()
      })
      later(REAP_MS, () => {
        st.reaped = true
        check()
      })
    }
    const check = () => {
      if (st.settled) return
      if (!st.stop) {
        if (st.exited && (st.closed || st.drained)) settle(outcome())
        return
      }
      // 组里的进程看起来都已退出（直接子进程退出、管道全关）：立刻补一发 SIGKILL，收拾忽略 SIGTERM 又不占管道的进程
      if (!st.killSent && st.exited && st.closed) kill()
      if (st.killSent && ((st.exited && (st.closed || st.drained)) || st.reaped)) settle(outcome())
    }
    const stop = (why) => {
      if (st.stop || st.settled) return
      if (st.exited) {
        // 命令自己已经退出，结果已定：超时不改结果（收尾时间很快到）；收到信号就不再等收尾
        if (why !== 'timeout') settle(outcome())
        return
      }
      st.stop = why
      signalGroup('SIGTERM')
      later(KILL_GRACE_MS, () => {
        if (!st.killSent) {
          st.forced = true
          kill()
        }
        check()
      })
      check()
    }

    try {
      child = spawn(cmd, args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], detached: GROUPS })
    } catch (e) {
      resolve({ result: 'error', exit_code: null, note: e.message, text: '' })
      return
    }
    for (const [stream, sink] of [
      [child.stdout, outSink],
      [child.stderr, errSink],
    ]) {
      if (!stream) continue
      const p = { stream, decoder: new StringDecoder('utf8'), live: liveWriter(sink, redact) }
      pipes.push(p)
      stream.on('data', (chunk) => {
        const s = p.decoder.write(chunk) // 按流解码：多字节字符被拆在两个数据块里也不会变成 U+FFFD
        if (s) {
          keep(s)
          p.live.push(s)
        }
      })
      stream.on('error', () => {}) // 管道被销毁之类的错误不影响结果
    }
    child.on('error', (e) => {
      spawnError = e.message
      if (!spawned()) settle({ result: 'error', exit_code: null, note: e.message })
    })
    child.on('exit', (code, signal) => {
      st.exited = true
      st.code = code
      st.signal = signal
      later(DRAIN_MS, () => {
        st.drained = true
        check()
      })
      check()
    })
    child.on('close', () => {
      if (!spawned()) {
        settle({ result: 'error', exit_code: null, note: spawnError ?? '命令没能启动' })
        return
      }
      st.exited = true
      st.closed = true
      check()
    })
    for (const s of FORWARDED_SIGNALS) process.on(s, onSignal)
    later(Math.min(timeoutSec * 1000, MAX_TIMER_MS), () => stop('timeout'))
  })
}

/** 目录所在的 Git 工作树：{top（工作树根）, common（共用的 .git 目录，用来判断是不是同一个仓库）}；不是仓库时为 null */
function treeOf(dir) {
  if (!dir) return null
  const r = git(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'])
  if (r.status !== 0) return null
  const [top, common] = r.stdout.split('\n').map((s) => s.trim())
  return top && common ? { top: realOr(top), common: realOr(common) } : null
}

/**
 * 这次测试属于哪个工作树（规格 §6）。<root> 总是主工作区（§1），但证据按调用者所在的工作树记：
 * - 工作树：给了 --cwd 时取 --cwd 所在的工作树，否则取当前目录所在的工作树；须与 <root> 是同一个仓库，否则退回 <root> 所在的工作树。
 * - 默认工作目录：调用者所在工作树里与 <root> 对应的目录（通常就是工作树根）；调用者不在本仓库里时是 <root>。
 * 返回 {cwd, cwdRel, tree, worktree, git_head, dirty}；worktree 是相对主工作区根的路径，主工作区为 "."，不是 Git 仓库为 null。
 */
function locate(ctx, cwdOpt) {
  const rootReal = realOr(ctx.root)
  const home = treeOf(ctx.root) ?? (isRepo(ctx.root) ? { top: rootReal, common: null } : null)
  const sameRepo = (dir) => {
    if (!home?.common) return null
    const t = treeOf(dir)
    return t && t.common === home.common ? t.top : null
  }
  let here = null
  try {
    here = process.cwd()
  } catch {}
  const caller = sameRepo(here)
  let cwd = cwdOpt
  if (!cwd) {
    cwd = ctx.root
    if (caller && caller !== home.top) {
      const mirror = path.join(caller, path.relative(home.top, rootReal))
      cwd = fs.existsSync(mirror) ? mirror : caller
    }
  }
  const tree = (cwdOpt ? sameRepo(cwdOpt) : null) ?? caller ?? home?.top ?? null
  return {
    cwd,
    cwdRel: path.relative(rootReal, realOr(cwd)) || '.',
    tree,
    worktree: tree ? path.relative(home.top, tree) || '.' : null,
    git_head: tree ? headOf(tree) : null,
    dirty: tree ? changedFiles(tree).length > 0 : false,
  }
}

/** 新的证据编号：max(事件计数器, .eng/evidence 里已有日志的最大编号) + 1（事件日志被回滚、或旧日志被拷回来时都不复用） */
function maxEvidenceNo(dir) {
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {}
  let max = 0
  for (const n of names) {
    const m = /^TR-(\d{6,9})\.log$/.exec(n)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return max
}

/** 证据日志独占创建：文件已存在就报错（退出码 4），绝不覆盖 */
function writeEvidence(ctx, rel, text) {
  const file = path.join(ctx.p.eng, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let fd
  try {
    fd = fs.openSync(file, 'wx')
  } catch (e) {
    if (e.code === 'EEXIST') throw conflict('exists', `证据日志已存在，拒绝覆盖：.eng/${rel}`)
    throw e
  }
  try {
    fs.writeSync(fd, text)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

function recordRun(ctx, partial, logText) {
  return mutate(ctx, (state, emit) => {
    if (!has(state.tasks, partial.task)) throw fail('not_found', `任务不存在：${partial.task}`)
    const id = `TR-${pad(Math.max(state.counters.TR, maxEvidenceNo(ctx.p.evidence)) + 1, 6)}`
    const log = `evidence/${id}.log`
    writeEvidence(ctx, log, logText ?? '')
    const run = { id, ...partial, log }
    emit('test.recorded', { run })
    return { run: state.tests[id] }
  })
}

export async function testRun(ctx, o, rest) {
  const task = assertId(reqOpt(o, 'task'), '任务 ID')
  const suite = reqOpt(o, 'suite')
  if (!rest || rest.length === 0) throw usage('用法：test run --task <ID> --suite <name> -- <命令> [参数…]')
  const timeoutSec = intOpt(o, 'timeout', 1800)
  if (!has(loadState(ctx).tasks, task)) throw fail('not_found', `任务不存在：${task}`)
  const where = locate(ctx, o.cwd && o.cwd !== true ? path.resolve(o.cwd) : null)
  const redactLive = makeRedactor([ctx.root, where.tree])
  const started_at = nowIso()
  const t0 = Date.now()
  const [cmd, args] = rest.length === 1 ? ['sh', ['-c', rest[0]]] : [rest[0], rest.slice(1)]
  let cwdIsDir = false
  try {
    cwdIsDir = fs.statSync(where.cwd).isDirectory()
  } catch {}
  // 工作目录不对也算“无法启动”（记 error），但说明写清楚，不留一句让人误以为 sh 不存在的 spawn sh ENOENT
  const outcome = cwdIsDir
    ? await runCommand(cmd, args, {
      cwd: where.cwd,
      timeoutSec,
      outSink: o.json ? process.stderr : process.stdout,
      errSink: process.stderr,
      redact: redactLive,
    })
    : { result: 'error', exit_code: null, note: `工作目录不存在或不是目录：${where.cwdRel}`, text: '' }
  // 命令运行期间可能新生成或改动了 .data/secrets.json（例如第一次启动开发服务栈）：写记录之前按最新内容再建一次脱敏函数
  const redact = makeRedactor([ctx.root, where.tree])
  const display = rest.length === 1 ? rest[0] : rest.map((a) => (/[\s"'$]/.test(a) ? JSON.stringify(a) : a)).join(' ')
  const partial = {
    task, suite, cmd: redact(display), cwd: where.cwdRel, worktree: where.worktree, started_at, duration_ms: Date.now() - t0,
    exit_code: outcome.exit_code, result: outcome.result, git_head: where.git_head, dirty: where.dirty,
  }
  // 超时、信号、遗留进程之类的说明总要留在 summary 里（规格 §6）：用户给了 --summary 时附在后面
  const given = o.summary && o.summary !== true ? o.summary : null
  const summary = given && outcome.note ? `${given}（${outcome.note}）` : (given ?? outcome.note)
  if (summary) partial.summary = redact(summary)
  const out = recordRun(ctx, partial, tailOf(redact(outcome.text)))
  return { ...out, exitCode: outcome.result === 'pass' ? 0 : 1 }
}

export function testRecord(ctx, o) {
  const task = assertId(reqOpt(o, 'task'), '任务 ID')
  const suite = reqOpt(o, 'suite')
  const result = reqOpt(o, 'result')
  if (!['pass', 'fail'].includes(result)) throw usage('--result 只能是 pass | fail')
  const where = locate(ctx, null)
  const redact = makeRedactor([ctx.root, where.tree])
  let logText = ''
  if (o.log && o.log !== true) {
    let raw
    try {
      raw = fs.readFileSync(path.resolve(o.log), 'utf8')
    } catch (e) {
      throw fail('not_found', `读不到日志文件：${e.message}`)
    }
    logText = tailOf(redact(raw))
  }
  const partial = {
    task, suite, cmd: o.cmd && o.cmd !== true ? redact(o.cmd) : null, cwd: where.cwdRel, worktree: where.worktree, started_at: nowIso(), duration_ms: 0,
    exit_code: result === 'pass' ? 0 : 1, result, git_head: where.git_head, dirty: where.dirty,
  }
  const counts = {}
  for (const k of ['passed', 'failed', 'skipped']) if (o[k] !== undefined) counts[k] = intOpt(o, k, 0)
  if (Object.keys(counts).length) partial.counts = { passed: 0, failed: 0, skipped: 0, ...counts }
  if (o.summary && o.summary !== true) partial.summary = redact(o.summary)
  return recordRun(ctx, partial, logText)
}

export function testList(ctx, o) {
  const state = loadState(ctx)
  let runs = Object.values(state.tests).sort((a, b) => (a.id < b.id ? -1 : 1))
  if (o.task) runs = runs.filter((r) => r.task === o.task)
  if (o.last !== undefined) runs = runs.slice(-intOpt(o, 'last', 10))
  return { runs }
}

// ---------- 需求追踪 ----------
export function reqImport(ctx, o) {
  const file = path.resolve(reqOpt(o, 'manifest'))
  let manifest
  try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) { throw fail('manifest_unreadable', `读不了 manifest：${e.message}`) }
  if (!Array.isArray(manifest.modules)) throw fail('manifest_invalid', 'manifest 里没有 modules 数组')
  const incoming = []
  for (const m of manifest.modules) {
    for (const fp of m.function_points || []) {
      assertId(fp.id, '功能点 ID')
      incoming.push({ id: fp.id, title: fp.title, module: m.id, module_name: m.name, domain: m.domain, line: m.line ?? null, release: fp.release ?? m.release ?? null, this_round: !!fp.this_round })
    }
  }
  return mutate(ctx, (state, emit) => {
    const meta = (r) => canonical({ title: r.title, module: r.module, module_name: r.module_name, domain: r.domain, line: r.line ?? null, release: r.release ?? null, this_round: !!r.this_round })
    const upserts = incoming.filter((u) => !state.requirements[u.id] || meta(state.requirements[u.id]) !== meta(u))
    const added = upserts.filter((u) => !state.requirements[u.id]).length
    if (upserts.length) emit('req.imported', { upserts, source: path.basename(file) })
    return { total: incoming.length, added, updated: upserts.length - added }
  })
}

/** 需求关联的任务（规格 §7）：Req.task（含本次 --task 给的新值），以及 fps 里列了这个功能点的任务 */
function linkedTasks(state, req, taskOverride) {
  const out = new Set()
  const own = taskOverride ?? req.task
  if (own) out.add(own)
  for (const t of Object.values(state.tasks)) if (Array.isArray(t.fps) && t.fps.includes(req.id)) out.add(t.id)
  return out
}

/**
 * 测试路径此刻的情况（规格 §7），相对路径按 <root> 解析：
 * - 'ok'：合格，<root> 之内真实存在的普通文件；
 * - 'missing'：落在 <root> 之内，但现在不存在或读不到（还没写、还在别的工作树里没合并、后来改名或删掉了）；
 * - 'invalid'：永远不可能合格——<root> 本身、经 .. / 绝对路径 / 符号链接落到 <root> 之外、已存在却不是普通文件（目录等）。
 */
function testPathState(root, p) {
  if (typeof p !== 'string' || p === '') return 'invalid'
  const rootReal = realOr(root)
  const abs = path.resolve(root, p)
  if (!within(root, abs) && !within(rootReal, abs)) return 'invalid'
  let stat
  try {
    stat = fs.statSync(abs)
  } catch {
    return 'missing'
  }
  return stat.isFile() && within(rootReal, realOr(abs)) ? 'ok' : 'invalid'
}
const isProjectFile = (root, p) => testPathState(root, p) === 'ok'

export function reqSet(ctx, id, o) {
  assertId(id, '功能点 ID')
  if (o.status !== undefined && !REQ_STATUSES.includes(o.status)) throw usage(`--status 只能是 ${REQ_STATUSES.join(' | ')}`)
  let stale = []
  const out = mutate(ctx, (state, emit) => {
    const r = has(state.requirements, id) ? state.requirements[id] : null
    if (!r) throw fail('not_found', `功能点不存在：${id}`)
    const data = { id }
    if (o.status) data.status = o.status
    if (o.task !== undefined && o.task !== true) {
      assertId(o.task, '任务 ID')
      if (!has(state.tasks, o.task)) throw fail('not_found', `任务不存在：${o.task}`)
      data.task = o.task
    }
    if (o.note !== undefined && o.note !== true) data.note = o.note
    if (o.code) data.code = csv(o.code)
    if (o.test) {
      data.tests = uniq(csv(o.test))
      // 登记前先排除永远不可能合格的路径（规格 §7）：Req.tests[] 只增不减，放进去就再也拿不掉，所以整条命令拒绝、什么都不写。
      // 暂时不存在的文件可以登记（可能还在别的工作树里没合并），它在出现之前不算合格，audit 报 req_test_missing。
      const invalid = data.tests.filter((p) => testPathState(ctx.root, p) === 'invalid')
      if (invalid.length) {
        throw new EngError('invalid_test_path', `这些测试路径不可能合格（是项目根目录本身或目录，或者落在项目目录之外），整条命令未执行：${invalid.join('、')}`, 2, { bad_tests: invalid })
      }
    }
    if (o.evidence) {
      data.evidence = csv(o.evidence)
      for (const e of data.evidence) if (!has(state.tests, e)) throw fail('not_found', `测试记录不存在：${e}`)
    }
    if (data.status === 'verified' || data.status === 'accepted') {
      // 门槛（规格 §7）：① 至少一条 pass 证据，且属于需求关联的任务之一；② 本次 --test 给的路径此刻都合格；
      // ③ 登记的测试路径（含本次给的）里至少有一个此刻合格。以前登记、后来失效的路径不挡门槛（否则改名、删文件之后就永远标不了），交给 audit 报出。
      const linked = linkedTasks(state, r, data.task)
      const ev = uniq([...r.evidence, ...(data.evidence || [])])
      const given = data.tests || []
      const tests = uniq([...r.tests, ...given])
      const passing = ev.filter((e) => has(state.tests, e) && state.tests[e].result === 'pass' && linked.has(state.tests[e].task))
      const good = new Set(tests.filter((p) => isProjectFile(ctx.root, p)))
      const badGiven = given.filter((p) => !good.has(p))
      stale = tests.filter((p) => !good.has(p) && !given.includes(p))
      const why = []
      if (!passing.length) {
        why.push(linked.size
          ? `没有属于关联任务（${[...linked].join('、')}）的 pass 证据`
          : '需求没有关联任何任务（用 req set --task 关联，或在任务的 --fps 里列出它），别的任务的 pass 记录不算')
      }
      if (badGiven.length) why.push(`本次 --test 给的这些路径不是项目目录之内真实存在的文件：${badGiven.join('、')}`)
      if (!tests.length) why.push('还没有登记测试文件路径（用 --test 登记）')
      else if (!good.size && stale.length) why.push(`以前登记的测试路径现在都不合格：${stale.join('、')}（用 --test 登记现在的测试文件）`)
      if (why.length) {
        throw conflict('evidence_required', `标为 ${data.status} 需要：至少一条属于本需求关联任务的 pass 证据；本次 --test 给的路径都是项目目录之内真实存在的文件；登记的测试路径里至少有一个是。未满足：${why.join('；')}`, {
          linked_tasks: [...linked], bad_tests: badGiven, stale_tests: stale,
        })
      }
    }
    if (Object.keys(data).length > 1) emit('req.updated', data)
    return { requirement: state.requirements[id] }
  })
  if (stale.length) process.stderr.write(`警告：${id} 以前登记的这些测试路径现在不合格（改名或删掉了？不存在的 audit 会报 req_test_missing）：${stale.join('、')}\n`)
  return out
}

export function reqList(ctx, o) {
  const state = loadState(ctx)
  let reqs = Object.values(state.requirements)
  if (o.module) reqs = reqs.filter((r) => r.module === o.module)
  if (o.status) reqs = reqs.filter((r) => csv(o.status).includes(r.status))
  return { requirements: reqs.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })) }
}

export function reqStatsOf(state) {
  const reqs = Object.values(state.requirements)
  const by_status = {}
  const by_module = {}
  let thisRound = 0
  let good = 0
  for (const r of reqs) {
    by_status[r.status] = (by_status[r.status] || 0) + 1
    by_module[r.module] ||= { total: 0, verified: 0, accepted: 0 }
    const m = by_module[r.module]
    m.total++
    if (r.status === 'verified') m.verified++
    if (r.status === 'accepted') m.accepted++
    if (r.this_round) {
      thisRound++
      if (r.status === 'verified' || r.status === 'accepted') good++
    }
  }
  return { total: reqs.length, this_round: thisRound, by_status, by_module, coverage: thisRound ? good / thisRound : 0 }
}
export const reqStats = (ctx) => reqStatsOf(loadState(ctx))

// ---------- 阻塞项 ----------
const BLOCKER_KINDS = ['owner_approval', 'external_credential', 'external_review', 'environment', 'other']
export function blockerAdd(ctx, o) {
  const title = reqOpt(o, 'title')
  const kind = reqOpt(o, 'kind')
  if (!BLOCKER_KINDS.includes(kind)) throw usage(`--kind 只能是 ${BLOCKER_KINDS.join(' | ')}`)
  return mutate(ctx, (state, emit) => {
    // 自动编号取事件里已有的最大编号 + 1（counters.B 由重放得到，显式给过的 --id B-… 也算在内）
    const id = o.id && o.id !== true ? assertId(o.id, '阻塞项 ID') : `B-${pad(state.counters.B + 1, 3)}`
    if (has(state.blockers, id)) throw conflict('exists', `阻塞项已存在：${id}`)
    const affects = csv(o.affects)
    for (const t of affects) if (!has(state.tasks, t)) throw fail('not_found', `任务不存在：${t}`)
    emit('blocker.added', { id, title, kind, detail: o.detail && o.detail !== true ? o.detail : undefined, needs: o.needs && o.needs !== true ? o.needs : undefined, affects })
    return { blocker: state.blockers[id] }
  })
}
export function blockerResolve(ctx, id, o) {
  assertId(id, '阻塞项 ID')
  return mutate(ctx, (state, emit) => {
    const b = has(state.blockers, id) ? state.blockers[id] : null // constructor 之类的 ID 不命中原型
    if (!b) throw fail('not_found', `阻塞项不存在：${id}`)
    if (b.status !== 'resolved') emit('blocker.resolved', { id, resolution: o.resolution && o.resolution !== true ? o.resolution : undefined })
    return { blocker: state.blockers[id] }
  })
}
export function blockerList(ctx, o) {
  const state = loadState(ctx)
  let list = Object.values(state.blockers).sort((a, b) => (a.id < b.id ? -1 : 1))
  if (o.open) list = list.filter((b) => b.status === 'open')
  return { blockers: list }
}

// ---------- 项目 ----------
export function projectSet(ctx, o) {
  const p = readProject(ctx)
  if (!p) throw fail('project_missing', '还没有初始化')
  const before = canonical(p)
  if (o.phase && o.phase !== true) p.phase = o.phase
  p.baseline ||= {}
  p.architecture ||= {}
  p.backup ||= {}
  if (o['baseline-version'] && o['baseline-version'] !== true) p.baseline.version = o['baseline-version']
  if (o['baseline-file'] && o['baseline-file'] !== true) p.baseline.file = o['baseline-file']
  if (o['arch-version'] && o['arch-version'] !== true) p.architecture.version = o['arch-version']
  if (o['arch-doc'] && o['arch-doc'] !== true) p.architecture.doc = o['arch-doc']
  if (o['backup-dest'] && o['backup-dest'] !== true) p.backup.dest = o['backup-dest']
  if (o['db-dump-cmd'] && o['db-dump-cmd'] !== true) p.backup.db_dump_cmd = o['db-dump-cmd']
  if (o['backup-keep'] !== undefined) p.backup.keep = intOpt(o, 'backup-keep', 10)
  if (o['commit-trailer'] !== undefined && o['commit-trailer'] !== true) p.commit_trailer = o['commit-trailer']
  if (canonical(p) !== before) {
    writeProject(ctx, p)
    mutate(ctx, (_s, emit) => emit('project.set', { phase: p.phase, baseline: p.baseline, architecture: p.architecture }))
  }
  return { project: p }
}

// ---------- 数据库、Figma ----------
export function dbSet(ctx, o) {
  const patch = {}
  for (const [flag, key] of [['migration-version', 'migration_version'], ['migrated-at', 'migrated_at'], ['backup-at', 'backup_at'], ['note', 'note']]) {
    if (o[flag] !== undefined && o[flag] !== true) patch[key] = o[flag]
  }
  if (!Object.keys(patch).length) throw usage('至少给出一个：--migration-version、--migrated-at、--backup-at、--note')
  return mutate(ctx, (state, emit) => {
    emit('db.set', { patch })
    return { db: state.db }
  })
}
export const dbShow = (ctx) => ({ db: loadState(ctx).db })

/** 项目根相对路径的文件 SHA-256（十六进制小写）；不存在、越出项目根或读取失败返回 null */
export function sha256OfSource(root, source) {
  try {
    const abs = path.resolve(root, source)
    const rel = path.relative(root, abs)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null
    return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex')
  } catch { return null }
}

export function figmaUpsert(ctx, o) {
  const kind = reqOpt(o, 'kind')
  if (!FIGMA_KINDS[kind]) throw usage(`--kind 只能是 ${Object.keys(FIGMA_KINDS).join(' | ')}`)
  const id = reqOpt(o, 'id')
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 就是要拒绝带控制字符的编号
  if (typeof id !== 'string' || id.length > 200 || /[\0-\x1f]/.test(id)) throw usage('--id 不合法', 'invalid_id')
  let obj
  const payload = o['json-payload'] ?? (typeof o.json === 'string' ? o.json : undefined)
  if (payload === undefined) throw usage('缺少载荷：--json \'{"name":"…"}\'')
  try { obj = JSON.parse(payload) } catch { throw usage('--json 后面要跟一个 JSON 对象') }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw usage('--json 后面要跟一个 JSON 对象')
  if (kind === 'token_set' && typeof obj.source === 'string' && obj.source && obj.source_sha256 === undefined) {
    const h = sha256OfSource(ctx.root, obj.source)
    if (h) obj = { ...obj, source_sha256: h }
  }
  return mutate(ctx, (state, emit) => {
    emit('figma.upserted', { kind, id, obj })
    return { kind, item: state.figma[FIGMA_KINDS[kind]][id] }
  })
}
export function figmaRemove(ctx, o) {
  const kind = reqOpt(o, 'kind')
  if (!FIGMA_KINDS[kind]) throw usage(`--kind 只能是 ${Object.keys(FIGMA_KINDS).join(' | ')}`)
  const id = reqOpt(o, 'id')
  return mutate(ctx, (state, emit) => {
    if (has(state.figma[FIGMA_KINDS[kind]], id)) emit('figma.removed', { kind, id })
    return { removed: id }
  })
}
export function figmaSummary(state) {
  const f = state.figma || {}
  const counts = {}
  for (const k of ['pages', 'components', 'token_sets']) {
    for (const it of Object.values(f[k] || {})) {
      const key = `${k}.${it.status || 'unknown'}`
      counts[key] = (counts[key] || 0) + 1
    }
  }
  return {
    files: Object.values(f.files || {}), pages: Object.values(f.pages || {}), components: Object.values(f.components || {}), token_sets: Object.values(f.token_sets || {}),
    counts, reverify_required: true,
  }
}
export const figmaShow = (ctx) => figmaSummary(loadState(ctx))

// ---------- 环境 ----------
function version(cmd, args = ['--version']) {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 8000, env: { ...process.env, NODE_USE_SYSTEM_CA: '0' } })
    if (r.error || r.status !== 0) return null
    const m = /(\d+\.\d+(?:\.\d+)?(?:[-.\w]*)?)/.exec(`${r.stdout}\n${r.stderr}`.split('\n').filter((l) => /\d+\.\d+/.test(l) && !/ERROR|failed to/i.test(l)).pop() || '')
    return m ? m[1] : null
  } catch {
    return null
  }
}
export function collectEnv(ctx) {
  const tools = {
    node: process.version.replace(/^v/, ''), npm: version('npm'), pnpm: version('pnpm'), git: version('git'), python3: version('python3'), sqlite3: version('sqlite3'),
  }
  const pg = path.join(ctx.root, '.tools', 'pg', 'bin', 'postgres')
  const mm = path.join(ctx.root, '.tools', 'bin', 'micromamba')
  const local = {}
  if (fs.existsSync(pg)) local.postgres = version(pg)
  if (fs.existsSync(mm)) local.micromamba = version(mm)
  return { tools, local_tools: local, platform: process.platform, arch: process.arch, cpus: os.cpus().length, mem_gb: Math.round(os.totalmem() / 2 ** 30) }
}
const envCore = (e) => canonical({ tools: e?.tools || {}, local_tools: e?.local_tools || {}, platform: e?.platform, arch: e?.arch, cpus: e?.cpus, mem_gb: e?.mem_gb })

export function envSnapshot(ctx) {
  const env = collectEnv(ctx)
  return mutate(ctx, (state, emit) => {
    const changed = envCore(state.env) !== envCore(env)
    if (changed) emit('env.snapshot', { env })
    return { env: state.env, changed }
  })
}
export function envCheckOf(ctx, state) {
  const now = collectEnv(ctx)
  const was = state.env || {}
  const diffs = []
  for (const group of ['tools', 'local_tools']) {
    const keys = new Set([...Object.keys(was[group] || {}), ...Object.keys(now[group] || {})])
    for (const k of keys) {
      const a = was[group]?.[k] ?? null
      const b = now[group]?.[k] ?? null
      if (was.tools && a !== b) diffs.push({ tool: k, was: a, now: b })
    }
  }
  for (const k of ['platform', 'arch', 'cpus', 'mem_gb']) if (was[k] !== undefined && was[k] !== now[k]) diffs.push({ tool: k, was: was[k], now: now[k] })
  const missing = []
  if (fs.existsSync(path.join(ctx.root, 'package.json')) && !fs.existsSync(path.join(ctx.root, 'node_modules'))) missing.push('node_modules')
  const hadLocal = Object.values(was.local_tools || {}).some((v) => v != null)
  if (hadLocal && !fs.existsSync(path.join(ctx.root, '.tools'))) missing.push('.tools')
  return { diffs, missing, snapshot_taken_at: was.taken_at ?? null }
}
export const envCheck = (ctx) => envCheckOf(ctx, loadState(ctx))

// ---------- 概览 ----------
export function statusOf(ctx, state) {
  const tasks = Object.values(state.tasks)
  const counts = {}
  for (const t of tasks) counts[t.status] = (counts[t.status] || 0) + 1
  const brief = (t) => ({ id: t.id, title: t.title, status: t.status, claimed_by: t.claimed_by ?? null, priority: t.priority })
  const cpId = latestCheckpointId(state)
  const cp = cpId ? state.checkpoints[cpId] : null
  const g = gitSummary(ctx.root, { maxFiles: 50 })
  const rs = reqStatsOf(state)
  return {
    project: readProject(ctx),
    counts,
    in_progress: tasks.filter((t) => ACTIVE.has(t.status)).map(brief),
    interrupted: tasks.filter((t) => t.status === 'interrupted').map(brief),
    blocked: tasks.filter((t) => t.status === 'blocked').map(brief),
    blockers_open: Object.values(state.blockers).filter((b) => b.status === 'open').map((b) => ({ id: b.id, title: b.title, kind: b.kind })),
    checkpoint_latest: cp ? { id: cp.id, saved_at: cp.saved_at, note: cp.note } : null,
    git: { available: g.available, head: g.head, branch: g.branch, dirty: g.dirty, changed_count: g.changed_count },
    requirements: { this_round: rs.this_round, verified: rs.by_status.verified || 0, accepted: rs.by_status.accepted || 0, coverage: rs.coverage },
  }
}
export const status = (ctx) => statusOf(ctx, loadState(ctx))
