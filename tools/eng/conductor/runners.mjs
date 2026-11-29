// 模型驱动（规格第 6 节）：把任务提示转成各家无头命令行的调用；每个进程只带本家凭据。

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

const CLAUDE_ARGS = ['-p', '{prompt}', '--output-format', 'json', '--model', '{model}', '--permission-mode', 'acceptEdits']

const DEFAULT_COMMANDS = {
  claude: { command: 'claude', args: CLAUDE_ARGS },
  codex: { command: 'codex', args: ['exec', '-m', '{model}', '--sandbox', 'workspace-write', '{prompt}'] },
  gemini: { command: 'gemini', args: ['-p', '{prompt}', '-m', '{model}', '--approval-mode', 'auto_edit'] },
  deepseek: { command: 'claude', args: CLAUDE_ARGS },
}

const DEEPSEEK_FORBIDDEN = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']

export function buildCommand({ family, model, prompt, baseEnv = {}, config = {} } = {}) {
  const def = DEFAULT_COMMANDS[family]
  if (!def) throw new Error(`未知的模型家族：${family}`)
  const poolCfg = config.pools?.[family] ?? {}
  const cmd = poolCfg.command ?? def.command
  const template = Array.isArray(poolCfg.args) ? poolCfg.args : def.args
  // 逐项替换；prompt 作为单个参数原样传入，不经 shell
  const args = template.map((a) =>
    a === '{prompt}'
      ? String(prompt ?? '')
      : String(a)
          .replaceAll('{model}', String(model ?? ''))
          .replaceAll('{prompt}', String(prompt ?? '')),
  )

  // 别家的凭据名：本家 keys 里没列的、其他家族 keys 里列了的，一律不带
  const ownKeys = new Set(poolCfg.keys ?? [])
  const foreign = new Set()
  for (const [f, p] of Object.entries(config.pools ?? {})) {
    if (f === family) continue
    for (const k of p?.keys ?? []) if (!ownKeys.has(k)) foreign.add(k)
  }

  const env = {}
  for (const k of BASE_ENV_KEYS) if (baseEnv[k] !== undefined && !foreign.has(k)) env[k] = baseEnv[k]
  for (const k of ownKeys) if (baseEnv[k] !== undefined) env[k] = baseEnv[k]

  if (family === 'deepseek') {
    for (const k of DEEPSEEK_FORBIDDEN) delete env[k]
    if (poolCfg.baseUrl !== undefined) env.ANTHROPIC_BASE_URL = poolCfg.baseUrl
    if (baseEnv.DEEPSEEK_API_KEY !== undefined) env.ANTHROPIC_AUTH_TOKEN = baseEnv.DEEPSEEK_API_KEY
    env.ANTHROPIC_MODEL = model
  }
  return { cmd, args, env }
}
