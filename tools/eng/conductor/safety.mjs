// 无人值守的安全边界（规格第 15 节）：环境变量白名单、工位命令加固、日志遮盖、评审编号与结论、合并前路径检查。
// 全部是纯函数：不读文件、不读时钟、不起进程。

import { FAMILIES } from './defaults.mjs'

// ---------------------------------------------------------------- 15.1 环境变量

const BASE_ENV_KEYS = [
  'PATH',
  'HOME',
  'LANG',
  'LC_ALL',
  'TERM',
  'TMPDIR',
  'USER',
  'SHELL',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'no_proxy',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
]
const SAFE_EXTRA_KEYS = ['CI', 'TEST_DB', 'ENG_SESSION', 'PNPM_HOME', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME']

/** 给 pnpm install、门禁、collab.mjs、eng 用的环境：只取白名单 + 所有者配置的 extraKeys */
export function safeEnv(baseEnv = {}, extraKeys = []) {
  const env = {}
  for (const k of [...BASE_ENV_KEYS, ...SAFE_EXTRA_KEYS, ...(extraKeys ?? [])]) {
    if (baseEnv?.[k] !== undefined) env[k] = baseEnv[k]
  }
  env.GIT_TERMINAL_PROMPT = '0'
  return env
}

/** 附加到工位进程：工位里的 git push 推不出去 */
export function agentGitEnv() {
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'remote.origin.pushurl',
    GIT_CONFIG_VALUE_0: 'conductor-no-push://disabled',
    GIT_TERMINAL_PROMPT: '0',
    CONDUCTOR_WORKER_RUN: '1',
  }
}

/** 调度器自己访问 GitHub 用的机器人令牌：追加一条 http.<host>.extraheader */
export function robotGitEnv(token, existingEnv = {}, host = 'github.com') {
  if (!token) return {}
  const raw = Number.parseInt(existingEnv?.GIT_CONFIG_COUNT ?? '', 10)
  const n = Number.isInteger(raw) && raw >= 0 ? raw : 0
  const basic = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64')
  return {
    GIT_CONFIG_COUNT: String(n + 1),
    [`GIT_CONFIG_KEY_${n}`]: `http.https://${host}/.extraheader`,
    [`GIT_CONFIG_VALUE_${n}`]: `AUTHORIZATION: basic ${basic}`,
  }
}

// ---------------------------------------------------------------- 15.2 工位命令加固

const CLAUDE_ALLOW = ['Bash', 'Edit', 'Write', 'Read', 'Glob', 'Grep']
const CLAUDE_DENY = ['Bash(git push:*)', 'Bash(git remote:*)', 'Bash(curl:*)', 'Bash(wget:*)', 'Bash(ssh:*)', 'Bash(scp:*)', 'Bash(sudo:*)']

/** 传给 Claude Code --settings 的 JSON：关掉项目钩子（C1），放行编辑与命令、禁推送与外联 */
export function claudeSettings() {
  return JSON.stringify({ disableAllHooks: true, permissions: { allow: [...CLAUDE_ALLOW], deny: [...CLAUDE_DENY] } })
}

export function hardenAgentCommand({ family, cmd, args = [], env = {}, config = {} } = {}) {
  const outArgs = [...(args ?? [])]
  const custom = Array.isArray(config?.pools?.[family]?.args)
  if ((family === 'claude' || family === 'deepseek') && !custom) outArgs.push('--settings', claudeSettings())
  return { cmd, args: outArgs, env: { ...(env ?? {}), ...agentGitEnv() } }
}

// ---------------------------------------------------------------- 15.3 日志遮盖

const SECRET_NAME = /TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL/i
const MASK = '[已遮盖]'

export function secretValues(env = {}, keys = []) {
  const wanted = new Set(keys ?? [])
  const out = new Set()
  for (const [k, v] of Object.entries(env ?? {})) {
    if (typeof v !== 'string' || v.length < 8) continue
    if (wanted.has(k) || SECRET_NAME.test(k)) out.add(v)
  }
  return [...out]
}

const PATTERNS = [/sk-[A-Za-z0-9_-]{16,}/g, /gh[pousr]_[A-Za-z0-9]{20,}/g, /github_pat_[A-Za-z0-9_]{20,}/g, /AIza[0-9A-Za-z_-]{30,}/g]

export function redact(text, secrets = []) {
  if (text === null || text === undefined) return ''
  let s = String(text)
  const list = [...new Set((secrets ?? []).filter((x) => typeof x === 'string' && x.length > 0))].sort((a, b) => b.length - a.length)
  for (const v of list) s = s.split(v).join(MASK)
  for (const re of PATTERNS) s = s.replace(re, MASK)
  s = s.replace(/(authorization:[ \t]*(?:basic|bearer)[ \t]+)[^\s'"]+/gi, `$1${MASK}`)
  return s
}

// ---------------------------------------------------------------- 15.4 交叉评审编号与结论

export function reviewTaskId(taskId, existingIds = []) {
  const ids = new Set(existingIds ?? [])
  const first = `XR-${taskId}`
  if (!ids.has(first)) return first
  for (let n = 2; ; n++) {
    const id = `${first}-r${n}`
    if (!ids.has(id)) return id
  }
}

export function reviewedTaskOf(id) {
  const s = String(id ?? '')
  if (!s.startsWith('XR-')) return s
  return s.slice(3).replace(/-r\d+$/, '')
}

const VERDICT_LINE = /^[ \t]*(?:[-*][ \t]*)?评审结论[ \t]*[:：][ \t]*`?(APPROVED|CHANGES_REQUESTED)`?[ \t]*$/gm

export function parseVerdict(text) {
  const found = new Set()
  for (const m of String(text ?? '').matchAll(VERDICT_LINE)) found.add(m[1])
  return found.size === 1 ? [...found][0] : null
}

// ---------------------------------------------------------------- 15.5 合并前的路径检查

const STATE_FILES = new Set(['.eng/events.jsonl', '.eng/state.json', '.eng/project.json', '.eng/conductor-history.json', '.eng/STOP', '.eng/board.json'])
const STATE_DIRS = ['.eng/checkpoints/', '.eng/evidence/', '.eng/runtime/']
const GATE_FILES = new Set([
  'package.json',
  'pnpm-workspace.yaml',
  'turbo.json',
  'biome.json',
  '.npmrc',
  '.eng/conductor.json',
  'CLAUDE.md',
  'AGENTS.md',
  'GEMINI.md',
  'tools/eng/conductor.mjs',
  'tools/eng/collab.mjs',
  'tools/eng/cli.mjs',
])
const GATE_DIRS = ['tools/accept/', 'tools/eng/conductor/', 'tools/eng/lib/', '.github/', '.claude/', '.agents/']
const GATE_SCRIPT = /^\s*"(test|test:[^"]*|typecheck|lint|build|accept)"\s*:/

const isStateFile = (p) => STATE_FILES.has(p) || STATE_DIRS.some((d) => p.startsWith(d))
const isGateFile = (p) => GATE_FILES.has(p) || GATE_DIRS.some((d) => p.startsWith(d))
const isPackageJson = (p) => p === 'package.json' || p.endsWith('/package.json')

export function isTestPath(p) {
  const name = p.split('/').pop() ?? ''
  return (
    ['/tests/', '/test/', '/__tests__/', '/fixtures/'].some((s) => p.includes(s)) ||
    p.startsWith('tests/') ||
    p.startsWith('test/') ||
    name.includes('.test.') ||
    name.includes('.spec.') ||
    p.startsWith('.eng/test-locks/')
  )
}

/** 统一差异里，哪些 package.json 的已有门禁脚本行被删除或改写 */
function gateScriptFiles(diff) {
  const out = new Set()
  let file = null
  let inHeader = false
  for (const line of String(diff ?? '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = / b\/(.+)$/.exec(line)
      file = m ? m[1] : null
      inHeader = true
      continue
    }
    if (inHeader) {
      if (line.startsWith('+++ ')) {
        const p = line.slice(4).trim()
        if (p !== '/dev/null') file = p.replace(/^b\//, '')
        continue
      }
      if (line.startsWith('--- ')) continue
      if (line.startsWith('@@')) inHeader = false
      else continue
    }
    if (!file || !isPackageJson(file)) continue
    if (line.startsWith('-') && GATE_SCRIPT.test(line.slice(1))) out.add(file)
  }
  return out
}

export function changedPathViolations({ role, changed = [], diff = '' } = {}) {
  const out = []
  const seen = new Set()
  const add = (path, rule) => {
    const k = `${path}\u0000${rule}`
    if (seen.has(k)) return
    seen.add(k)
    out.push({ path, rule })
  }
  const scripts = gateScriptFiles(diff)
  for (const p of changed ?? []) {
    if (!p) continue
    const state = isStateFile(p)
    const gate = isGateFile(p)
    if (state) add(p, 'state-file')
    if (gate) add(p, 'gate-definition')
    if (scripts.has(p)) add(p, 'gate-script')
    if (state || gate) continue
    if (role === 'review' && !p.startsWith('docs/engineering/reviews/')) add(p, 'review-scope')
    if (role === 'test' && !isTestPath(p)) add(p, 'test-scope')
  }
  return out
}

export function violationAction(violations = []) {
  if (!violations || violations.length === 0) return 'ok'
  if (violations.some((v) => v.rule === 'gate-definition' || v.rule === 'gate-script')) return 'needs_human'
  return 'reject'
}

// ---------------------------------------------------------------- 15.8 第二轮复审之后的检查

const MANIFEST_NAMES = new Set(['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', '.pnpmfile.cjs'])
const TEST_CONFIG_NAME =
  /^(?:(?:vitest|vite|jest|playwright)\.(?:config|workspace)\.(?:js|mjs|cjs|ts|mts|cts)|tsconfig[^/]*\.json|turbo\.json|biome\.jsonc?|\.mocharc\..+|\.nvmrc|\.node-version)$/

export function manifestViolations({ changed = [] } = {}) {
  const out = []
  const seen = new Set()
  for (const p of changed ?? []) {
    if (!p || typeof p !== 'string') continue
    const name = p.split('/').pop() ?? ''
    let rule = null
    if (MANIFEST_NAMES.has(name)) rule = 'package-manifest'
    else if (TEST_CONFIG_NAME.test(name) || p.startsWith('tools/dev/')) rule = 'test-config'
    if (!rule) continue
    const k = `${p}\u0000${rule}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ path: p, rule })
  }
  return out
}

const LEASE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const LEASE_FAMILIES = FAMILIES
const LEASE_TIERS = ['strong', 'build', 'light']
const LEASE_ROLES = ['test', 'implement', 'review']
const LEASE_STATES = ['running', 'done', 'failed', 'quota']
const SHA40 = /^[0-9a-f]{40}$/

const idProblem = (label, v) => {
  if (typeof v !== 'string' || !LEASE_ID.test(v)) return `${label} 不合法：${JSON.stringify(v)}`
  if (v.includes('..')) return `${label} 含 ..：${v}`
  if (v.endsWith('.lock')) return `${label} 以 .lock 结尾：${v}`
  return null
}

export function leaseShapeProblems(lease, refTask) {
  if (!lease || typeof lease !== 'object' || Array.isArray(lease)) return ['租约不是对象']
  const out = []
  if (lease.task !== refTask) out.push(`task 与引用名不一致：${JSON.stringify(lease.task)} ≠ ${JSON.stringify(refTask)}`)
  const tp = idProblem('任务编号', lease.task)
  if (tp) out.push(tp)
  const hp = idProblem('holder', lease.holder)
  if (hp) out.push(hp)
  if (!LEASE_FAMILIES.includes(lease.family)) out.push(`未知 family：${JSON.stringify(lease.family)}`)
  if (!LEASE_TIERS.includes(lease.tier)) out.push(`未知 tier：${JSON.stringify(lease.tier)}`)
  if (!LEASE_ROLES.includes(lease.role)) out.push(`未知 role：${JSON.stringify(lease.role)}`)
  const state = lease.state === undefined ? 'running' : lease.state
  if (!LEASE_STATES.includes(state)) out.push(`未知 state：${JSON.stringify(lease.state)}`)
  const expected = `agent/${lease.holder}/${lease.task}`
  if (state === 'done') {
    if (lease.branch !== expected) out.push(`branch 必须是 ${expected}：${JSON.stringify(lease.branch)}`)
    if (typeof lease.headSha !== 'string' || !SHA40.test(lease.headSha)) out.push(`headSha 不是 40 位小写十六进制：${JSON.stringify(lease.headSha)}`)
  } else if (lease.branch !== undefined && lease.branch !== expected) {
    out.push(`branch 必须是 ${expected}：${JSON.stringify(lease.branch)}`)
  }
  return out
}

const TRUNCATED = '…（已截断）'

export function scrubModelText(text, { max = 1500, secrets = [] } = {}) {
  if (text === null || text === undefined) return ''
  let s = redact(String(text), secrets)
  s = s.replace(/\r\n/g, '\n')
  // 去掉除换行、制表以外的 C0 控制字符与 DEL（不用正则：规范检查不收控制字符范围）
  let kept = ''
  for (const ch of s) {
    const c = ch.codePointAt(0)
    if (c === 0x0a || c === 0x09 || (c > 0x1f && c !== 0x7f)) kept += ch
  }
  s = kept
  if (s.length > max) s = s.slice(0, max) + TRUNCATED
  return s
}

const STRICT_VERDICT_LINE = /^[ \t]*(?:[-*][ \t]*)?评审结论[ \t]*[:：][ \t]*`?(APPROVED|CHANGES_REQUESTED)`?[ \t]*$/

export function verdictLineProblems(text) {
  const out = []
  const lines = String(text ?? '').split('\n')
  lines.forEach((raw, i) => {
    const line = raw.replace(/\r$/, '')
    if (!line.includes('评审结论')) return
    if (!STRICT_VERDICT_LINE.test(line)) out.push(`第 ${i + 1} 行的评审结论不是严格格式：${line.trim().slice(0, 120)}`)
  })
  if (parseVerdict(text) === null) out.push('评审结论缺失或互相矛盾（必须恰好一个 APPROVED 或 CHANGES_REQUESTED）')
  return out
}

// ---------------------------------------------------------------- 15.9 第三轮复查之后的检查

// 按小写比较：macOS 默认的文件系统不区分大小写，.Claude/ 一样会被加载
const AGENT_FILES = new Set(['claude.md', 'agents.md', 'gemini.md', '.mcp.json'])
const AGENT_DIRS = new Set(['.claude', '.agents', '.gemini', '.codex'])
const GIT_META = new Set(['.gitattributes', '.gitmodules'])

function hasUnsafeChar(p) {
  for (const ch of p) {
    const c = ch.codePointAt(0)
    if (c < 0x20 || c === 0x7f || ch === '"' || ch === '\\') return true
  }
  return false
}

function collector() {
  const out = []
  const seen = new Set()
  const add = (path, rule) => {
    const k = `${path}\u0000${rule}`
    if (seen.has(k)) return
    seen.add(k)
    out.push({ path, rule })
  }
  return { out, add }
}

export function extraGateViolations({ changed = [] } = {}) {
  const { out, add } = collector()
  for (const p of changed ?? []) {
    if (!p || typeof p !== 'string') continue
    const parts = p.split('/')
    const name = parts[parts.length - 1]
    if (hasUnsafeChar(p)) add(p, 'unsafe-path')
    const lower = name.toLowerCase()
    if (AGENT_FILES.has(lower) || parts.slice(0, -1).some((s) => AGENT_DIRS.has(s.toLowerCase()))) add(p, 'agent-config')
    if (GIT_META.has(lower)) add(p, 'git-attributes')
  }
  return out
}

/** 统一差异里每个文件新增的行（删除的文件不算） */
function addedLines(diff, onAdded) {
  let file = null
  let inHeader = false
  for (const line of String(diff ?? '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = / b\/(.+)$/.exec(line)
      file = m ? m[1] : null
      inHeader = true
      continue
    }
    if (inHeader) {
      if (line.startsWith('+++ ')) {
        const p = line.slice(4).trim()
        file = p === '/dev/null' ? null : p.replace(/^b\//, '')
        continue
      }
      if (line.startsWith('--- ')) continue
      if (line.startsWith('@@')) inHeader = false
      else continue
    }
    if (file && line.startsWith('+')) onAdded(file, line.slice(1))
  }
}

const EXIT_CALL = /process\s*\.\s*(?:exit|reallyExit|abort)\s*\(/

export function exitCallViolations({ diff = '' } = {}) {
  const { out, add } = collector()
  addedLines(diff, (file, text) => {
    if (!isTestPath(file) && EXIT_CALL.test(text)) add(file, 'process-exit')
  })
  return out
}

const LOCKS_DIR = '.eng/test-locks/'

export function lockedTestViolations({ role, taskId, changed = [], lockedPaths = [], manifests = [] } = {}) {
  const { out, add } = collector()
  const locked = new Set(lockedPaths ?? [])
  const existing = new Set(manifests ?? [])
  const a = String(taskId ?? '').toLowerCase()
  const keys = [...new Set([a, a.replaceAll('-', '')])].filter(Boolean)
  const ownManifest = (p) => {
    const base = p.slice(LOCKS_DIR.length)
    return !base.includes('/') && base.endsWith('.json') && keys.some((k) => base === `locks-${k}-tests.json` || base.startsWith(`locks-${k}-`))
  }
  const seen = new Set()
  for (const p of changed ?? []) {
    if (!p || typeof p !== 'string' || seen.has(p)) continue
    seen.add(p)
    if (locked.has(p)) add(p, 'other-locked-test')
    else if (existing.has(p)) add(p, 'manifest-modified')
    else if (p.startsWith(LOCKS_DIR) && !(role === 'test' && ownManifest(p))) add(p, 'foreign-manifest')
  }
  return out
}
