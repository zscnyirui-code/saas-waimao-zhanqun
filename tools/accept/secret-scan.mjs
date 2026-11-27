#!/usr/bin/env node
// 密钥扫描：在进仓库的文件里找疑似密钥、口令、令牌、私钥。门禁用它拦下“提交进来的密钥”。
//   node tools/accept/secret-scan.mjs [--dir <目录>] [--json]
// 不带 --dir 时扫 Git 管着的文件（已跟踪、已暂存的，加上没被忽略的新文件）；带 --dir 时扫那个目录下的全部文件。
// 确认是误报的那一行，在行尾加注释 secret-scan:allow 并写明原因；整个目录（如第三方研究资料）写进
// tools/accept/secret-scan.allow.json 的 paths（只在 Git 模式下生效）。
// 输出里的密钥是打了码的。退出码：0 干净，5 发现疑似密钥，2 用法错误。
//
// 判定规则（第一轮审查 #20 L8 L26，总控决定 2；第一轮复核后收紧了第 2 条）：
//   1. 各类有固定格式的密钥（私钥、AWS、GitHub、Slack、Stripe、Anthropic、OpenAI、Google、JWT）、连接串里的口令、
//      请求头里的 Bearer 令牌；
//   2. 名字明确的口令、密钥赋值（键名以 password、passwd、pass、pwd、secret、token、api_key、access_key 等结尾；
//      existingSecret、from_secret 这类指向现成密钥对象的键除外，值是对象的名字，走下面的高熵规则）：
//      不看长短和熵，admin、root、12345、password、dev_password 都报；带引号的值可以有空白和非 ASCII 字符，照样报。
//      源代码文件里只认引号里的字面量（不带引号的是变量或表达式），配置类文件里不带引号的值也算。放过的只有：
//      a. 明显的占位值：空串、xxx、****、...、changeme 一类的词（PLACEHOLDER_WORDS）、example…、your…、<…>；
//      b. 引用：${…}、$(…)、{{…}}、$大写环境变量名、%NAME%、%(name)s，不论带不带引号；$小写名字只在不带引号时算；
//         以小写字母开头的带点路径（secrets.x、config.db.password），不带引号时大写开头的也算；process.env…；
//      c. 类型名（string、number…，类型标注、字段说明、接口文档的示例值）；
//      d. 说明文字：只有中文等非 ASCII 文字、没有一个 ASCII 字母或数字（password=口令）；
//      e. 不带引号时的结构写法：空值后面的注释（password: # …）、/ 开头的路径或正则、{ [ 开头的对象与数组、带括号的
//         函数调用、YAML 的布尔值与空值（yes、no、on、off、~）、块标量开头（| >，值在下面几行，看不到）、别名（*name）、
//         后面跟着参数的标签（!vault |、!Ref Name）；
//      f. 只在测试路径（tests/、__tests__/、fixtures/、*.test.*）里：以 test 开头的、带标记词的（secret、token、fake、
//         口令、密钥……）、纯小写单词的、短于 6 个字符的、同一字符连写 5 次以上的、值就是 password 一类字样的、
//         值是某个密钥名字的（pg_edge_password）。
//      其余名字像密钥的赋值（如 passwordPolicy、tokenType）沿用高熵规则（12 个字符以上、熵不低于 3.5）；
//   3. .env 与 .env.*（.env.example 除外）里任何非空的值都算，注释和空值不算；.env.example 照常按上面的规则扫；
//   4. 超过 4000 个字符的长行分块扫描（块与块之间有重叠），不整行跳过；
//   5. 二进制文件和超过 2MB 的文件读不了内容，按文件名判断：是密钥类文件（tools/eng/lib/secret-paths.mjs 的
//      isSecretPath：.env*、*.pem、*.key、*.p12、id_rsa*、id_ed25519*）就报，其余跳过。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isSecretPath } from '../eng/lib/secret-paths.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** 单块的长度；超过它的行分块扫描，相邻两块重叠 CHUNK_OVERLAP 个字符，跨块的密钥总能完整落在某一块里 */
const CHUNK = 4000
const CHUNK_OVERLAP = 2000
const MAX_FILE_BYTES = 2 * 1024 * 1024

function entropy(s) {
  const freq = new Map()
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1)
  let h = 0
  for (const n of freq.values()) h -= (n / s.length) * Math.log2(n / s.length)
  return h
}
const mask = (s) => (s.length <= 8 ? '****' : `${s.slice(0, 4)}…${'*'.repeat(6)}（共 ${s.length} 个字符）`)

// ---------------------------------------------------------------- 文件分类

/** 源代码：不带引号的值是变量或表达式，只认引号里的字面量 */
const CODE_EXT = new Set([
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '.vue', '.svelte', '.py', '.rb', '.go', '.java', '.kt', '.kts',
  '.rs', '.php', '.cs', '.swift', '.scala', '.dart', '.lua', '.c', '.h', '.cc', '.cpp', '.hpp', '.sql', '.json', '.jsonc', '.json5', '.jsonl',
])
const isCodeFile = (rel) => CODE_EXT.has(path.extname(String(rel)).toLowerCase())
/** 测试路径：以 test 开头的值在这里算占位 */
const isTestPath = (rel) => /(?:^|[\\/])(?:tests|__tests__|fixtures)[\\/]/.test(String(rel)) || /\.test\./i.test(path.basename(String(rel)))
/** .env 与 .env.*（.env.example 除外）：任何非空的值都算 */
const isEnvFile = (rel) => /^\.env(?:\..+)?$/.test(path.basename(String(rel))) && isSecretPath(rel)

// ---------------------------------------------------------------- 占位与引用

const PLACEHOLDER_WORDS = /^(?:change[-_]?me|changeit|placeholder|redacted|dummy|sample|null|nil|none|undefined|true|false|todo|tbd|empty|default|required|optional)$/i
/** 类型名、关键字（TypeScript 类型标注、文档里的字段说明、接口文档里的示例值 "string"） */
const TYPE_WORDS = /^(?:string|number|boolean|bigint|symbol|object|any|unknown|never|void|str|int|integer|float|double|bool|bytes|text|varchar|char|uuid|date|datetime|json|jsonb|array|list|dict|map)$/i

/** 明显的占位值（任何路径都放过）：空串、xxx、****、...、changeme 一类的词、example…、your…、<…> */
function isObviousPlaceholder(v) {
  if (!v) return true
  if (/^[xX*._#-]+$/.test(v) && /x{3,}|X{3,}|\*{3,}|\.{3,}|#{3,}|-{3,}|_{3,}/.test(v)) return true // xxx、****、...
  if (/x{4,}|X{4,}|\*{4,}/.test(v)) return true // sk-xxxx、AKIAXXXX…
  if (PLACEHOLDER_WORDS.test(v)) return true
  if (/^example/i.test(v) || /^your/i.test(v)) return true
  return /^<[^<>]*>$/.test(v) // <your-token>
}

/**
 * 引用：环境变量、模板变量、配置路径，而不是值本身。
 * ${…}、$(…)、{{…}}、$大写环境变量名、%NAME%、%(name)s 不论带不带引号都算；$小写名字只在不带引号时算
 * （shell、compose 的变量替换），带引号的 "$ecret2024" 是字面量。带点的路径（secrets.x、config.db.password、Object.values）
 * 不带引号时都算；带引号时要以小写字母开头才算，大写开头的 "Pass.Word1" 是字面量。
 */
function isReference(v, quoted) {
  if ((quoted ? /^[a-z_]/ : /^[A-Za-z_]/).test(v) && /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/.test(v)) return true // secrets.pg_owner_password
  if (/^(?:process\.env|secrets\.|env\.|import\.meta)/.test(v)) return true // process.env["X"]
  if (/^\$[{(]/.test(v)) return true // ${X}、${{ secrets.X }}、$(cmd)
  if (/^\$[A-Z_][A-Z0-9_]*$/.test(v)) return true // $DB_PASSWORD
  if (!quoted && /^\$[A-Za-z_][A-Za-z0-9_]*$/.test(v)) return true // 不带引号的 $name
  if (/^\{\{/.test(v)) return true // {{ vault_password }}
  return /^%[A-Za-z_][A-Za-z0-9_]*%$/.test(v) || /^%\([A-Za-z_]\w*\)[sdr]$/.test(v) || /^%[sd]$/.test(v) // %DB_PASSWORD%、%(password)s、%s
}

/** 说明文字：值里有中文等非 ASCII 文字，却没有一个 ASCII 字母或数字（password=口令、token: '令牌'）。"密码Abc12345" 不算 */
const isProse = (v) => [...v].some((c) => c.codePointAt(0) > 0x7f) && !/[A-Za-z0-9]/.test(v)

// ---- 下面几类只在测试路径里算占位（测试数据、夹具里故意写的假值）；高熵规则、连接串、Bearer 规则的宽松判断也用它们

/** 值本身就是“口令”“令牌”这类字样 */
const SECRET_WORD_VALUE = /^(?:pass(?:word|wd)?|pwd|secret|token|api[-_]?key|access[-_]?key|secret[-_]?key|private[-_]?key|credentials?)$/i
/** 值是一个密钥的名字（密钥库里的键、环境变量名）：pg_edge_password、DB_PASSWORD、session-secret */
const SECRET_NAME_VALUE = /^[A-Za-z0-9]+(?:[_.-][A-Za-z0-9]+)*[_.-](?:password|passwd|pass|pwd|secret|token|key|apikey)$/i
const isSecretName = (v) => SECRET_NAME_VALUE.test(v) && (v === v.toLowerCase() || v === v.toUpperCase())
/** 标记词：SECRET-DETAIL-3344、fake-token-1、p0-明文口令 这类故意做成“像密钥”的测试值 */
const TEST_MARKER = /(?:^|[^a-z])(?:secret|password|passwd|token|fake|dummy|mock|example|sample|test)(?:[^a-z]|$)|口令|密码|密钥|令牌|测试|示例|样例|假/i
/** 测试路径里，名字明确的赋值短于这个长度的值算占位（'p0'、'pw'） */
const TEST_NAMED_MIN = 6

/** 测试路径里额外算占位的值：以 test 开头、带标记词、纯小写单词、太短、同一字符连写 5 次以上、口令字样、密钥的名字 */
function isTestPlaceholder(v) {
  if (v.length < TEST_NAMED_MIN || /(.)\1{4,}/.test(v)) return true
  if (SECRET_WORD_VALUE.test(v) || isSecretName(v)) return true
  return /^test/i.test(v) || TEST_MARKER.test(v) || /^[a-z]+(?:[-_][a-z]+)*$/.test(v)
}

/** 宽松的占位判断：高熵规则、连接串口令、Bearer 令牌用（这几条规则自己就要求值够长、够乱） */
function isPlaceholder(v, ctx) {
  if (isObviousPlaceholder(v)) return true
  if (/(.)\1{4,}/.test(v) || SECRET_WORD_VALUE.test(v) || isSecretName(v)) return true // yyyyyyyy、口令字样、密钥的名字
  // 以 test 开头的值只在测试路径里算占位（决定 2）；测试路径里带标记词的、纯小写单词的（锁令牌 dead-holder 之类）也算
  return Boolean(ctx?.testPath) && (/^test/i.test(v) || TEST_MARKER.test(v) || /^[a-z]+(?:[-_][a-z]+)*$/.test(v))
}

// ---------------------------------------------------------------- 名字明确的口令、密钥赋值

/** 键名拆成小写的词：DB_PASSWORD → [db, password]，apiKey → [api, key]，PGPASSWORD → [pgpassword] */
const keyWords = (key) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase())

/** 键名以口令、密钥类的词结尾（password、passwd、pass、secret、token、api_key、access_key……） */
function namedSecretKey(key) {
  const w = keyWords(key)
  const last = w[w.length - 1] ?? ''
  const prev = w[w.length - 2] ?? ''
  if (prev === 'existing' || prev === 'from') return false // existingSecret（Helm）、from_secret（Drone CI）：值是密钥对象的名字，走高熵规则
  if (['pass', 'pwd', 'passphrase', 'credential', 'credentials', 'apikey', 'accesskey', 'secretkey', 'privatekey'].includes(last)) return true
  if (/(?:password|passwd|secret|token)$/.test(last)) return true
  return last === 'key' && ['api', 'access', 'secret', 'private', 'signing', 'encryption', 'master', 'client'].includes(prev)
}

/** 赋值的位置：KEY = 、KEY: 、"KEY": 、export KEY= 、--key= 、$key = 、KEY := （不认 ==、::、://） */
const ASSIGN_RE = /(?<![A-Za-z0-9_])(?:export\s+)?(["']?)([A-Za-z_][A-Za-z0-9_-]*)\1\s*(?::=|=(?!=)|:(?![:/]))[ \t]*/g

/** 从 s 的第 i 个字符读一个值：引号里的整段，或者不带引号的一个词；end 是值（连同收尾的引号）后面的位置 */
function readValue(s, i) {
  const q = s[i]
  if (q === '"' || q === "'" || q === '`') {
    let out = ''
    let j = i + 1
    while (j < s.length && s[j] !== q) {
      if (s[j] === '\\' && j + 1 < s.length) {
        out += s[j + 1]
        j += 2
      } else out += s[j++]
    }
    return { value: out, quoted: true, end: j + 1 }
  }
  const value = /^[^\s,;)}\]`'"]*/.exec(s.slice(i, i + 512))[0]
  return { value, quoted: false, end: i + value.length }
}

/** 不带引号时 YAML、INI 的特殊写法：布尔值与空值（yes、no、on、off、~）、块标量的开头（| >-，值在下面几行）、别名（*name） */
const YAML_SCALAR = /^(?:yes|no|on|off|enabled?|disabled?|~|[|>][-+]?[0-9]?|\*[A-Za-z0-9_][\w.-]*)$/i

/**
 * 名字明确的赋值里，这个值放不放过。不看长度和熵（admin、12345、password 也报），只放过：
 * 明显的占位值、引用、类型名、说明文字；不带引号时的注释、路径、对象与数组、函数调用、YAML 的特殊写法与标签；
 * 测试路径里的假值（isTestPlaceholder）。带引号的值可以有空白和非 ASCII 字符，照样报。
 */
function namedValueExempt(value, quoted, spaced, rest, ctx) {
  if (isObviousPlaceholder(value) || isReference(value, quoted) || TYPE_WORDS.test(value) || isProse(value)) return true
  if (!quoted) {
    if (spaced && value.startsWith('#')) return true // 值是空的，后面是注释：password: # 部署时填写
    if (/^[/{[]/.test(value)) return true // 路径或正则、YAML 的流式对象与数组
    if (value.includes('(')) return true // 函数调用：generate(32)
    if (YAML_SCALAR.test(value)) return true
    if (/^![A-Za-z][\w.:/-]*$/.test(value) && /^[ \t]+[^\s#]/.test(rest)) return true // YAML 标签：!vault |、!Ref Name、!secret db_pw
  }
  return Boolean(ctx.testPath) && isTestPlaceholder(value)
}

function namedAssignment(text, ctx) {
  ASSIGN_RE.lastIndex = 0
  for (let m = ASSIGN_RE.exec(text); m; m = ASSIGN_RE.exec(text)) {
    if (!namedSecretKey(m[2])) continue
    const { value, quoted, end } = readValue(text, m.index + m[0].length)
    if (!quoted && ctx.code) continue // 源代码里不带引号的是变量或表达式
    if (namedValueExempt(value, quoted, /[ \t]$/.test(m[0]), text.slice(end), ctx)) continue
    return value
  }
  return null
}

/** 其余名字像密钥的赋值：沿用高熵规则 */
const LOOSE_RE = /(?:pass(?:word|wd)?|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|credential)[A-Za-z0-9_]*["']?\s*[:=]\s*(["'`]?)([A-Za-z0-9+/=_\-.~!@#$%^&*]{12,})["'`]?/gi
function looseAssignment(text, ctx) {
  LOOSE_RE.lastIndex = 0
  for (let m = LOOSE_RE.exec(text); m; m = LOOSE_RE.exec(text)) {
    const value = m[2]
    if (!m[1] && value.startsWith('/')) continue // 路径或正则字面量
    if (isPlaceholder(value, ctx) || isReference(value, Boolean(m[1]))) continue
    if (entropy(value) < 3.5) continue
    if (!/[0-9]/.test(value) && !/[A-Z]/.test(value)) continue // 纯小写单词多半是说明文字
    return value
  }
  return null
}

// ---------------------------------------------------------------- 规则

/** 按正则逐个找，第一个通过 check 的匹配算数；group 指定要打码输出的那一段 */
const byRegex = (re, group = 0, check = () => true) => (text, ctx) => {
  re.lastIndex = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const value = m[group] ?? ''
    if (check(value, ctx)) return value
  }
  return null
}
const notPlaceholder = (v, ctx) => !isPlaceholder(v, ctx) && !isReference(v, false)
/** Bearer 后面像令牌：不是占位或引用，带数字，或大小写混合且熵够高（排除 “Bearer token” 这类说明文字） */
const bearerLooksReal = (v, ctx) => notPlaceholder(v, ctx) && (/[0-9]/.test(v) || (/[a-z]/.test(v) && /[A-Z]/.test(v) && entropy(v) >= 3.5))

const RULES = [
  { id: 'private-key', find: byRegex(/-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g) },
  { id: 'aws-access-key', find: byRegex(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g) },
  { id: 'github-token', find: byRegex(/\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/g) },
  { id: 'slack-token', find: byRegex(/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g) },
  { id: 'stripe-live-key', find: byRegex(/\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g) },
  { id: 'anthropic-key', find: byRegex(/\bsk-ant-[A-Za-z0-9_-]{20,}\b/g) },
  { id: 'openai-key', find: byRegex(/\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g) },
  { id: 'google-api-key', find: byRegex(/\bAIza[0-9A-Za-z_-]{35}\b/g) },
  { id: 'jwt', find: byRegex(/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g) },
  // 连接串里带口令：scheme://user:password@host
  { id: 'url-with-password', find: byRegex(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"`]+:([^\s/@'"`]{6,})@[^\s/'"`]+/gi, 1, notPlaceholder) },
  // 请求头里的 Bearer 令牌：Authorization: Bearer <令牌>
  { id: 'bearer-token', find: byRegex(/\bBearer[ \t]+([A-Za-z0-9._~+/-]{16,}=*)/gi, 1, bearerLooksReal) },
  // 名字像密钥的赋值：名字明确的即使熵低也报，其余要高熵
  { id: 'assigned-secret', find: (text, ctx) => namedAssignment(text, ctx) ?? looseAssignment(text, ctx) },
]

/** 一行里要扫的块：短行就是整行；长行切成相互重叠的块，块的边界尽量落在分隔符上，免得把一个词切成两半 */
function chunksOf(line) {
  if (line.length <= CHUNK) return [line]
  const isWord = (ch) => /[A-Za-z0-9_]/.test(ch)
  const out = []
  for (let s = 0; s < line.length; s += CHUNK - CHUNK_OVERLAP) {
    let a = s
    if (a > 0) for (let k = a; k < Math.min(s + 256, line.length); k++) if (!isWord(line[k])) { a = k; break }
    let b = Math.min(s + CHUNK, line.length)
    if (b < line.length) for (let k = b; k > Math.max(b - 256, a); k--) if (!isWord(line[k - 1])) { b = k; break }
    out.push(line.slice(a, b))
    if (s + CHUNK >= line.length) break
  }
  return out
}

/** .env 类文件的一行：注释、空行、空值不算；其余任何非空的值都算。返回值本身（用来打码）或 null */
function envValue(line) {
  const t = line.trim()
  if (!t || t.startsWith('#')) return null
  const m = /^(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=\s*(.*)$/.exec(t)
  if (!m) return t // 不是 KEY=VALUE 的内容（多行值的续行等）也算
  let v = m[1].trim()
  const q = v[0]
  if (q === '"' || q === "'") {
    const end = v.indexOf(q, 1)
    v = end > 0 ? v.slice(1, end) : v.slice(1)
  } else v = v.replace(/\s+#.*$/, '')
  return v.trim() ? v.trim() : null
}

/**
 * 扫一段文本。file 是相对路径，用来判断文件类别（源代码、测试路径、.env）。
 * 返回 [{file, line, rule, match}]，每行至多一条，match 是打了码的值。
 */
export function scanText(text, file = '') {
  const ctx = { code: isCodeFile(file), testPath: isTestPath(file), env: isEnvFile(file) }
  const findings = []
  String(text)
    .split('\n')
    .forEach((raw, idx) => {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
      if (line.includes('secret-scan:allow')) return
      let hit = null
      for (const chunk of chunksOf(line)) {
        for (const rule of RULES) {
          const value = rule.find(chunk, ctx)
          if (value !== null) {
            hit = { rule: rule.id, value }
            break
          }
        }
        if (hit) break
      }
      if (!hit && ctx.env) {
        const value = envValue(line)
        if (value !== null) hit = { rule: 'env-file-value', value }
      }
      if (hit) findings.push({ file, line: idx + 1, rule: hit.rule, match: mask(hit.value) })
    })
  return findings
}

// ---------------------------------------------------------------- 文件

const SKIP_NAMES = new Set(['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lockb'])
const SKIP_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz', '.tar', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.mov', '.wasm', '.docx', '.xlsx', '.pptx'])

function listFiles(dir, viaGit) {
  if (viaGit) {
    const run = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    const tracked = run(['ls-files', '-z'])
    if (tracked.status !== 0) return null
    const untracked = run(['ls-files', '-z', '--others', '--exclude-standard'])
    return [...new Set(`${tracked.stdout}\0${untracked.stdout ?? ''}`.split('\0').filter(Boolean))]
  }
  const out = []
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) out.push(path.relative(dir, p))
    }
  }
  walk(dir)
  return out
}

/** 读不了内容的文件（二进制、超大）：是密钥类文件就按文件名报 */
const byName = (rel, why) => (isSecretPath(rel) ? [{ file: rel, line: 0, rule: 'secret-file', match: `密钥类文件（${why}，按文件名判断）` }] : [])

export function scan(dir, { viaGit = false, allow = [] } = {}) {
  const files = listFiles(dir, viaGit)
  if (files === null) throw new Error(`${dir} 不是 Git 仓库；用 --dir 指定要扫的目录`)
  const findings = []
  let scanned = 0
  for (const rel of files) {
    const base = path.basename(rel)
    if (SKIP_NAMES.has(base) || SKIP_EXT.has(path.extname(base).toLowerCase())) continue
    if (allow.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`))) continue
    const abs = path.join(dir, rel)
    let stat
    try {
      stat = fs.statSync(abs)
    } catch {
      continue // 工作区里已删除的文件
    }
    if (!stat.isFile()) continue
    scanned++
    if (stat.size > MAX_FILE_BYTES) {
      findings.push(...byName(rel, '超过 2MB'))
      continue
    }
    const buf = fs.readFileSync(abs)
    if (buf.includes(0)) {
      findings.push(...byName(rel, '二进制'))
      continue
    }
    findings.push(...scanText(buf.toString('utf8'), rel))
  }
  return { ok: findings.length === 0, scanned, findings }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const i = args.indexOf('--dir')
  const dir = path.resolve(i >= 0 ? (args[i + 1] ?? '') : path.join(HERE, '..', '..'))
  if (!fs.existsSync(dir)) {
    process.stderr.write(`目录不存在：${dir}\n`)
    process.exit(2)
  }
  let allow = []
  try {
    allow = JSON.parse(fs.readFileSync(path.join(HERE, 'secret-scan.allow.json'), 'utf8')).paths ?? []
  } catch {}
  let result
  try {
    result = scan(dir, { viaGit: i < 0, allow: i < 0 ? allow : [] })
  } catch (e) {
    process.stderr.write(`${e.message}\n`)
    process.exit(2)
  }
  if (args.includes('--json')) process.stdout.write(`${JSON.stringify(result)}\n`)
  else {
    process.stdout.write(`密钥扫描：扫了 ${result.scanned} 个文件，${result.findings.length} 处疑似密钥\n`)
    for (const f of result.findings) process.stdout.write(`  ✗ ${f.file}${f.line ? `:${f.line}` : ''}  ${f.rule}  ${f.match}\n`)
  }
  process.exit(result.ok ? 0 : 5)
}
