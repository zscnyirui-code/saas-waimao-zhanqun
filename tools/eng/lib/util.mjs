// 通用工具：错误类型、参数解析、规范化 JSON、哈希、时钟、同步休眠。只用 node: 内置模块。
import crypto from 'node:crypto'
import os from 'node:os'

export class EngError extends Error {
  constructor(code, message, exitCode = 1, extra) {
    super(message)
    this.code = code
    this.exitCode = exitCode
    this.extra = extra
  }
}
export const usage = (msg, code = 'usage') => new EngError(code, msg, 2)
export const conflict = (code, msg, extra) => new EngError(code, msg, 4, extra)
export const fail = (code, msg) => new EngError(code, msg, 1)

export const ZERO_HASH = '0'.repeat(64)
const ID_RE = /^[A-Za-z0-9._-]+$/

export function assertId(v, what = 'ID') {
  if (typeof v !== 'string' || !ID_RE.test(v)) throw usage(`${what} 不合法：只能包含字母、数字、点、下划线、连字符`, 'invalid_id')
  // __proto__ 赋值到普通对象上会改掉它的原型，不能当 ID（constructor、toString 之类按普通 ID 处理，取值一律走 getOwn）
  if (v === '__proto__') throw usage(`${what} 不合法：__proto__ 是保留名`, 'invalid_id')
  return v
}

/**
 * 按键取对象自己的属性；键不存在（含原型链上的 constructor、toString 等）返回 undefined。
 * 状态里的 tasks、agents、tests、checkpoints、requirements 都是普通对象，凡是按用户给的 ID 取值都要用它。
 */
export const getOwn = (obj, key) => (obj != null && key != null && Object.hasOwn(obj, key) ? obj[key] : undefined)

/** 随机令牌（锁文件里用来认人） */
export const randomToken = () => crypto.randomBytes(16).toString('hex')

/** 键递归排序后序列化，不加空白 */
export function canonical(x) {
  return JSON.stringify(sortKeys(x))
}
export function pretty(x) {
  return `${JSON.stringify(sortKeys(x), null, 2)}\n`
}
function sortKeys(x) {
  if (Array.isArray(x)) return x.map(sortKeys)
  if (x && typeof x === 'object') {
    const out = {}
    for (const k of Object.keys(x).sort()) if (x[k] !== undefined) out[k] = sortKeys(x[k])
    return out
  }
  return x
}
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex')

export function nowIso() {
  const forced = process.env.ENG_NOW
  if (forced) {
    const d = new Date(forced)
    if (!Number.isNaN(d.getTime())) return d.toISOString()
  }
  return new Date().toISOString()
}
export const nowMs = () => Date.parse(nowIso())

export function sessionId() {
  return process.env.ENG_SESSION || process.env.CLAUDE_CODE_SESSION_ID || 'nosession'
}
function cleanActor(v) {
  if (typeof v !== 'string') return ''
  let out = ''
  for (const ch of v) {
    const code = ch.charCodeAt(0)
    out += code < 0x20 || code === 0x7f ? ' ' : ch
  }
  return out.replace(/\s+/g, ' ').trim()
}

export function actorId(opts = {}) {
  const optActor = cleanActor(opts?.actor)
  if (optActor) return optActor
  const envActor = cleanActor(process.env.ENG_ACTOR)
  if (envActor) return envActor
  // ENG-11：Antigravity（Gemini）的终端带这两个变量；以前它不带 actor 的命令都署名成了 cli
  if (process.env.ANTIGRAVITY_LS_ADDRESS || process.env.ANTIGRAVITY_PROJECT_ID) return 'gemini'
  const claudeSid = cleanActor(process.env.CLAUDE_CODE_SESSION_ID)
  if (claudeSid) return `session:${claudeSid.slice(0, 8)}`
  return 'cli'
}
export function bootId() {
  if (process.env.ENG_BOOT) return process.env.ENG_BOOT
  let uptimeSec
  try {
    uptimeSec = os.uptime()
  } catch {
    // 沙盒里 os.uptime() 会被拒绝（EPERM）。退而用单调时钟：macOS 上它从开机起算、包含休眠时间，
    // 与 os.uptime() 的结果相差在一分钟以内，落在 sameBoot 的容差里。
    uptimeSec = Number(process.hrtime.bigint() / 1_000_000_000n)
  }
  return String(Math.round((Date.now() / 1000 - uptimeSec) / 60))
}
export function sameBoot(a, b) {
  if (a == null || b == null) return false
  const na = Number(a)
  const nb = Number(b)
  if (/^-?\d+$/.test(String(a)) && /^-?\d+$/.test(String(b))) return Math.abs(na - nb) <= 2
  return String(a) === String(b)
}

export function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

const BOOL_FLAGS = new Set([
  'json',
  'force',
  'steal',
  'commit',
  'wip',
  'no-git',
  'dry-run',
  'no-wip',
  'active',
  'open',
  'latest',
  'help',
  'if-changed',
  'no-db',
  'local',
  'no-remote-claim',
  'all',
])
const MULTI_FLAGS = new Set(['todo'])

/** 解析命令行：位置参数、选项（--k v、--k=v、布尔开关）、“--”之后的原样参数 */
export function parseArgs(argv) {
  const pos = []
  const opts = {}
  let rest = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--') {
      rest = argv.slice(i + 1)
      break
    }
    if (a.startsWith('--') && a.length > 2) {
      let key = a.slice(2)
      let val
      const eq = key.indexOf('=')
      if (eq >= 0) {
        val = key.slice(eq + 1)
        key = key.slice(0, eq)
      } else if (key === 'json' && i + 1 < argv.length && /^\s*[{[]/.test(argv[i + 1])) {
        // --json 有两个意思：单独出现是“输出 JSON”；后面跟一个 JSON 对象时是 figma upsert 的载荷（规格 §12）
        key = 'json-payload'
        val = argv[++i]
      } else if (BOOL_FLAGS.has(key)) {
        val = true
      } else {
        if (i + 1 >= argv.length) throw usage(`选项 --${key} 缺少取值`)
        val = argv[++i]
      }
      if (MULTI_FLAGS.has(key)) {
        opts[key] ||= []
        opts[key].push(val)
      } else opts[key] = val
    } else pos.push(a)
  }
  return { pos, opts, rest }
}
export const csv = (v) =>
  typeof v === 'string'
    ? v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : []
export function reqOpt(opts, key) {
  const v = opts[key]
  if (v === undefined || v === true || v === '') throw usage(`缺少必填选项 --${key}`)
  return v
}
export function intOpt(opts, key, dflt) {
  if (opts[key] === undefined) return dflt
  const n = Number(opts[key])
  if (!Number.isFinite(n) || n < 0) throw usage(`选项 --${key} 需要非负数字`)
  return n
}
export const pad = (n, w) => String(n).padStart(w, '0')
export const uniq = (arr) => [...new Set(arr)]
