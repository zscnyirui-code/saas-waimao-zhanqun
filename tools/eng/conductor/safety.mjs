// 无人值守的安全边界（规格第 15 节）：环境变量白名单、工位命令加固、日志遮盖、评审编号与结论、合并前路径检查。
// 全部是纯函数：不读文件、不读时钟、不起进程。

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

const STATE_FILES = new Set(['.eng/events.jsonl', '.eng/state.json', '.eng/project.json', '.eng/conductor-history.json', '.eng/STOP'])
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
