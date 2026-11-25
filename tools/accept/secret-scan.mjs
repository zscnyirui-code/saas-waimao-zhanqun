#!/usr/bin/env node
// 密钥扫描：在进仓库的文件里找疑似密钥、口令、令牌、私钥。门禁用它拦下“提交进来的密钥”。
//   node tools/accept/secret-scan.mjs [--dir <目录>] [--json]
// 不带 --dir 时扫 Git 管着的文件（已跟踪的，加上没被忽略的新文件）；带 --dir 时扫那个目录下的全部文件。
// 确认是误报的那一行，在行尾加注释 secret-scan:allow 并写明原因。
// 输出里的密钥是打了码的。退出码：0 干净，5 发现疑似密钥，2 用法错误。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

const RULES = [
  { id: 'private-key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/ },
  { id: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/ },
  { id: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'stripe-live-key', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/ },
  { id: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { id: 'openai-key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/ },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  // 连接串里带口令：scheme://user:password@host
  { id: 'url-with-password', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"`]+:([^\s/@'"`]{6,})@[^\s/'"`]+/i, group: 1 },
  // 名字像密钥的赋值：password = "…"、API_KEY: '…'、TOKEN=…
  { id: 'assigned-secret', re: /(?:pass(?:word|wd)?|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|credential)[A-Za-z0-9_]*["']?\s*[:=]\s*["'`]?([A-Za-z0-9+/=_\-.~!@#$%^&*]{12,})["'`]?/i, group: 1, entropy: 3.5 },
]

const PLACEHOLDER = /^(?:x{4,}|\*{4,}|\.{3,}|change[-_]?me|your[-_a-z]*|example[-_a-z0-9]*|placeholder|redacted|dummy|test[-_a-z0-9]*|sample|secret|password|null|undefined|none|true|false|todo)$/i
const looksLikeReference = (v) => /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/.test(v) || /^(?:process\.env|secrets\.|env\.|import\.meta)/.test(v) || /^\$\{?[A-Za-z_]/.test(v) || /^<[^>]+>$/.test(v)

function entropy(s) {
  const freq = new Map()
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1)
  let h = 0
  for (const n of freq.values()) h -= (n / s.length) * Math.log2(n / s.length)
  return h
}
const mask = (s) => (s.length <= 8 ? '****' : `${s.slice(0, 4)}…${'*'.repeat(6)}（共 ${s.length} 个字符）`)

const SKIP_NAMES = new Set(['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lockb'])
const SKIP_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz', '.tar', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.mov', '.wasm', '.docx', '.xlsx', '.pptx'])

export function scanText(text, file) {
  const findings = []
  const lines = text.split('\n')
  lines.forEach((line, idx) => {
    if (line.includes('secret-scan:allow') || line.length > 4000) return
    for (const rule of RULES) {
      const m = rule.re.exec(line)
      if (!m) continue
      const value = rule.group ? (m[rule.group] ?? '') : m[0]
      if (rule.group) {
        if (PLACEHOLDER.test(value) || looksLikeReference(value)) continue
        if (rule.entropy && entropy(value) < rule.entropy) continue
        if (rule.id === 'assigned-secret' && !/[0-9]/.test(value) && !/[A-Z]/.test(value)) continue // 纯小写单词多半是说明文字
      }
      findings.push({ file, line: idx + 1, rule: rule.id, match: mask(value) })
      break
    }
  })
  return findings
}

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
      continue
    }
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue
    const buf = fs.readFileSync(abs)
    if (buf.includes(0)) continue // 二进制文件
    scanned++
    // .env 之类的文件：任何非空的值都算（.env.example 只应有空值和无害的默认值，照常按规则扫）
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
    for (const f of result.findings) process.stdout.write(`  ✗ ${f.file}:${f.line}  ${f.rule}  ${f.match}\n`)
  }
  process.exit(result.ok ? 0 : 5)
}
