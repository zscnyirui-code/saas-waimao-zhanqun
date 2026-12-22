// M-I6 可观测性、备份恢复演练与安全工程服务（0940_i6_drill_record.sql + 信封加密 + SSRF/CSRF/上传沙箱防护）
// 覆盖规格：docs/spec/modules/I6-可观测性-备份与安全工程.md（I6-01..I6-08、I6-10、I6-11）。

import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync, constants as zlibConstants } from 'node:zlib'
import {
  AppError,
  assertResolvedIpsPublic,
  assertStaticallyPublicUrl,
  createStructuralPdfNormalizerAdapter,
  inspectUploadContent,
  inspectUploadContentAsync,
  type PdfSandboxNormalizerAdapter,
} from '@platform/core'
import type { Db, PlatformCtx } from '@platform/db'
import { parseDocument } from 'yaml'

export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR'
export type SloBreachCode = 'BUYER_AVAILABILITY' | 'INQUIRY_INGEST' | 'PUBLISH_SUCCESS' | 'ADMIN_API_P95'
export type DrillKind = 'BACKUP_RESTORE' | 'BREACH_RESPONSE'
export type BackupDrillType = 'PITR' | 'SNAPSHOT'
export type DrillOutcome = 'PASSED' | 'FAILED'

export interface StructuredLogEntry {
  readonly id: string
  readonly timestampIso: string
  readonly level: LogLevel
  readonly tenantId: string | null
  readonly requestId: string
  readonly traceId: string
  readonly event: string
  readonly sanitizedContext: Readonly<Record<string, unknown>>
}

/** 与 node:https.request(options, callback) 同形：返回可写的请求对象，回调给出可读的响应流 */
export interface PinnedRequestLike {
  on(event: string, listener: (...args: any[]) => void): unknown
  write(chunk: string | Uint8Array): unknown
  end(chunk?: string | Uint8Array): unknown
  destroy(err?: Error): unknown
}
export interface PinnedResponseLike {
  statusCode?: number
  headers: Record<string, string | string[] | undefined>
  socket?: { remoteAddress?: string }
  on(event: string, listener: (...args: any[]) => void): unknown
  destroy(err?: Error): unknown
}
export type PinnedRequestImpl = (options: Record<string, unknown>, callback: (res: PinnedResponseLike) => void) => PinnedRequestLike

export interface PinnedFetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string | Uint8Array
  timeoutMs?: number
  maxResponseBytes?: number
  resolveIps?: (hostname: string) => Promise<readonly string[]>
  requestImpl?: PinnedRequestImpl
}

export interface PinnedFetchResult {
  status: number
  headers: Record<string, string>
  body: Uint8Array
  connectedIp: string
}

export interface ObservabilityMetricsSnapshot {
  readonly totalLogs: number
  readonly errorLogs: number
  readonly ssrfBlockedCount: number
  readonly rateLimitedCount: number
}

export interface DrillRecordSummary {
  readonly id: string
  readonly kind: DrillKind
  readonly breachIncidentId: string | null
  readonly backupType: BackupDrillType | null
  readonly outcome: DrillOutcome
  readonly dataVerified: boolean
  readonly durationSeconds: number
  readonly findings: string | null
}

export interface EnvelopeCiphertext {
  readonly keyVersion: string
  readonly wrapIvBase64: string
  readonly wrappedDekBase64: string
  readonly wrapTagBase64: string
  readonly dataIvBase64: string
  readonly ciphertextBase64: string
  readonly dataTagBase64: string
}

export interface EnvelopeCryptoVault {
  encryptField(input: { tenantId: string; fieldName: string; plaintext: string }): EnvelopeCiphertext
  decryptField(input: { tenantId: string; fieldName: string; ciphertext: EnvelopeCiphertext }): string
  addMasterKeyAndActivate(version: string, keyMaterial: string): void
  rewrapCiphertext(input: { tenantId: string; fieldName: string; ciphertext: EnvelopeCiphertext }): EnvelopeCiphertext
}

export interface SecurityAndObservabilityService {
  redactSensitivePayload(payload: unknown): unknown
  emitStructuredLog(input: {
    level: LogLevel
    tenantId: string | null
    requestId: string
    traceId: string
    event: string
    context?: Readonly<Record<string, unknown>>
  }): StructuredLogEntry
  listTenantLogs(tenantId: string): readonly StructuredLogEntry[]
  getObservabilityMetrics(): ObservabilityMetricsSnapshot
  evaluateSloObjectives(input: { buyerSiteAvailabilityBps: number; inquiryIngestSuccessBps: number; publishSuccessBps: number; adminApiP95Ms: number }): {
    allMet: boolean
    breaches: readonly SloBreachCode[]
  }
  classifyAlertRouting(alertKind: string): {
    paging: 'WAKE_ONCALL_24X7' | 'WORK_HOURS_ONLY'
    queue: 'CRITICAL_PAGER' | 'DAYTIME_OPS'
  }
  recordBackupRestoreDrill(
    ctx: PlatformCtx,
    input: {
      backupType: BackupDrillType
      recoveryPoint: Date
      startedAt: Date
      finishedAt: Date
      outcome: DrillOutcome
      dataVerified: boolean
      findings?: string
      performedBy?: string
    },
  ): Promise<{ id: string; durationSeconds: number }>
  recordBreachResponseDrill(
    ctx: PlatformCtx,
    input: {
      breachIncidentId?: string | null
      startedAt: Date
      finishedAt: Date
      outcome: DrillOutcome
      findings?: string
      performedBy?: string
    },
  ): Promise<{ id: string; durationSeconds: number }>
  listDrillRecords(ctx: PlatformCtx, kind?: DrillKind): Promise<readonly DrillRecordSummary[]>
  assertSafePublicWebhookOrFetchUrl(
    rawUrl: string,
    resolveIps?: (hostname: string) => Promise<readonly string[]>,
  ): Promise<{ normalizedUrl: string; verifiedIps: readonly string[] }>
  /** 校验后只连已校验的 IP（lookup 固定，不二次解析），不跟随重定向，响应超限或超时中止并抛 AppError */
  fetchPublicUrlPinned(rawUrl: string, init?: PinnedFetchInit): Promise<PinnedFetchResult>
  encodeHtmlOutput(raw: string): string
  verifyCsrfTokenPair(cookieToken: string, headerToken: string): boolean
  consumeTenantRateLimit(input: { tenantId: string; bucket: string; maxRequests: number; windowMs: number; nowMs?: number }): {
    allowed: boolean
    remaining: number
  }
  inspectUntrustedUploadInSandbox(input: { fileName: string; declaredMime: string; bytes: Uint8Array; maxBytes?: number }): { safe: boolean; reason?: string }
  inspectUntrustedUploadInSandboxAsync(input: {
    fileName: string
    declaredMime: string
    bytes: Uint8Array
    maxBytes?: number
  }): Promise<{ safe: boolean; reason?: string }>
  renderSecurityTxt(input: { contactEmail: string; policyUrl: string; expiresIso: string }): string
  auditIncidentRunbooksAndSupplyChain(opts?: { repoRoot?: string }): {
    compliant: boolean
    runbookCount: number
    supplyChainGates: readonly string[]
    ciWiredGates: readonly string[]
    problems: readonly string[]
    advisories: readonly string[]
  }
}

/** 读文本文件，不存在或读不了返回 null */
function readTextOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** 去掉 shell 注释并把引号内字符换成占位（`_`），反斜杠续行合并成空格；引号内的 # 不算注释，引号内的命令文本不算调用 */
function sanitizeShell(script: string): string {
  let out = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < script.length; i += 1) {
    const c = script[i] as string
    if (quote) {
      if (c === '\\' && quote === '"' && i + 1 < script.length) {
        out += '__'
        i += 1
      } else if (c === quote) {
        quote = null
        out += c
      } else out += c === '\n' ? '\n' : '_'
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      out += c
    } else if (c === '\\' && script[i + 1] === '\n') {
      out += ' '
      i += 1
    } else if (c === '\\' && i + 1 < script.length) {
      out += c + (script[i + 1] as string)
      i += 1
    } else if (c === '#' && (i === 0 || /\s/.test(script[i - 1] as string))) {
      while (i + 1 < script.length && script[i + 1] !== '\n') i += 1
    } else out += c
  }
  return out
}

const SET_PLUS_E_RE = /(?:^|[\s;&|])set\s+(?:-[a-zA-Z]+\s+)*(?:\+[a-zA-Z]*e|\+o\s+errexit)/
const SET_PIPEFAIL_RE = /(?:^|[\s;&|])set\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*o\s+pipefail\b/
const PIPE_RE = /(?<!\|)\|(?!\|)/
const FUNC_DEF_RE = /(?:\bfunction\s+[\w-]+\s*(?:\(\s*\))?|\b[\w-]+\s*\(\s*\))\s*\{/
/** 这些命令的参数只是文本，不执行 */
const NON_EXEC_COMMANDS = new Set(['echo', 'printf', 'cat', 'grep', 'sed', 'awk', 'ls', 'test', '[', 'tee', 'head', 'tail', 'wc', 'sort'])

/** 去掉 heredoc 正文（保留引出它的命令行） */
function stripHeredocs(script: string): string {
  const out: string[] = []
  let delim: string | null = null
  for (const line of script.split('\n')) {
    if (delim !== null) {
      if (line.trim() === delim) delim = null
      continue
    }
    out.push(line)
    const m = /(?<!<)<<(?!<)-?\s*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z_]\w*))/.exec(line)
    if (m) delim = (m[1] ?? m[2] ?? m[3]) as string
  }
  return out.join('\n')
}

/** 去掉函数定义体（只定义不调用，保守视为不会执行） */
function stripFunctionDefs(text: string): string {
  let s = text
  for (let guard = 0; guard < 200; guard += 1) {
    const m = FUNC_DEF_RE.exec(s)
    if (!m) break
    const open = m.index + m[0].length - 1
    let depth = 0
    let close = s.length - 1
    for (let i = open; i < s.length; i += 1) {
      if (s[i] === '{') depth += 1
      else if (s[i] === '}') {
        depth -= 1
        if (depth === 0) {
          close = i
          break
        }
      }
    }
    s = `${s.slice(0, m.index)}${s.slice(close + 1)}`
  }
  return s
}

/**
 * 把一段 shell 脚本整理成“会执行且失败会让步骤失败”的命令行：
 * 去 heredoc 正文、注释、引号内文本（--skip/--only/--config 的引号参数先去引号）、函数定义体、
 * 合并续行与行尾操作符；丢弃吞错写法（无 pipefail 的管道、|| 后接非 exit N、if/!、非末行 && 链左侧、set +e 之后）。
 */
function analyzeShell(script: string, pipefailDefault: boolean): string {
  const unquoted = stripHeredocs(script).replace(/(--(?:skip|only|config)(?:=|[ \t]+))(["'])([^"'\n]*)\2/g, '$1$3')
  const text = stripFunctionDefs(sanitizeShell(unquoted))
  const lines: string[] = []
  let acc = ''
  for (const raw of text.split('\n')) {
    const cur = (acc === '' ? raw : `${acc} ${raw}`).trim()
    if (/(?:\|\||&&|\|)$/.test(cur)) {
      acc = cur
      continue
    }
    acc = ''
    if (cur !== '') lines.push(cur)
  }
  if (acc !== '') lines.push(acc)
  let pipefail = pipefailDefault
  const kept: string[] = []
  for (let idx = 0; idx < lines.length; idx += 1) {
    let line = lines[idx] as string
    if (SET_PLUS_E_RE.test(line)) break
    if (SET_PIPEFAIL_RE.test(line)) pipefail = true
    if (/(?:^|[\s;&|])set\s+\+o\s+pipefail\b/.test(line)) pipefail = false
    if (/^(?:if|elif|while|until)\b/.test(line) || /^!(?:\s|$)/.test(line)) continue
    const orParts = line.split('||')
    if (/;\s*(?:true|:|exit\s+0)\s*;?\s*$/.test(line)) continue
    const exitsLater = () => lines.slice(idx + 1).some((l) => /\bexit\s+(?:\$\w+|\$\{\w+\}|"_+"|'_+')/.test(l))
    const failureHandled = (t: string) => {
      if (/^\s*exit\s+[1-9]\d*\s*;?\s*$/.test(t)) return true
      // `|| { echo ...; fail=1; }`：记下失败标记，脚本后面 `exit $fail` 才算不吞错
      const blk = /^\s*\{([^}]*)\}\s*$/.exec(t)
      return blk !== null && (/\bexit\s+[1-9]/.test(blk[1] as string) || (/\b\w+=[1-9]\b/.test(blk[1] as string) && exitsLater()))
    }
    if (orParts.length > 1 && !orParts.slice(1).every(failureHandled)) continue
    if (PIPE_RE.test(line) && !pipefail) continue
    if (idx < lines.length - 1 && line.includes('&&')) line = (line.split('&&').pop() as string).trim()
    if (line !== '') kept.push(line)
  }
  return kept.join('\n')
}

/** `${{ expr }}` 外壳线性剥离（先 trim 再看首尾，避免正则回溯） */
function stripExprWrapper(value: string): string {
  const t = value.trim()
  if (t.startsWith('${{') && t.endsWith('}}') && t.length >= 5) return t.slice(3, -2).trim()
  return t
}

const FALSY_LITERAL_RE = /^(?:false|0|null|'')$/i

/** if 为恒假（含 `${{ false }}`、`always() && false`、折叠块）：这一步/作业不生效 */
function isConditionFalse(value: unknown): boolean {
  if (value === undefined) return false
  if (typeof value === 'boolean') return !value
  if (value === null) return true
  if (typeof value === 'number') return value === 0
  if (typeof value !== 'string') return false
  const expr = stripExprWrapper(value)
  return expr.split('&&').some((part) => FALSY_LITERAL_RE.test(part.trim().replace(/^["']|["']$/g, '')))
}

/** continue-on-error 为 true，或是无法静态确定为 false 的表达式：失败不会让作业失败，保守判为不生效 */
function isContinueOnError(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (typeof value === 'boolean') return value
  if (typeof value !== 'string') return false
  const expr = stripExprWrapper(value).replace(/^["']|["']$/g, '')
  if (/^false$/i.test(expr)) return false
  return /^true$/i.test(expr) || value.includes('${{')
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function defaultShellOf(node: unknown): string | undefined {
  if (!isRecord(node) || !isRecord(node.defaults) || !isRecord(node.defaults.run)) return undefined
  const shell = node.defaults.run.shell
  return typeof shell === 'string' ? shell : undefined
}

/**
 * 用 YAML 解析器取出所有“生效”步骤（jobs.*.steps[*].run）的命令文本：
 * 作业级或步骤级 if 恒假、continue-on-error 为真的整个作业/步骤丢弃；解析失败视为没有任何步骤。
 */
function extractWorkflowRuns(yamlText: string): string[] {
  let doc: unknown
  try {
    // 有语法错误时仍取可恢复的部分结构（出错的 run 会变成非字符串，被忽略）；整体无法解析则视为没有步骤
    doc = parseDocument(yamlText).toJS()
  } catch {
    return []
  }
  if (!isRecord(doc) || !isRecord(doc.jobs)) return []
  const runs: string[] = []
  for (const job of Object.values(doc.jobs)) {
    if (!isRecord(job) || !Array.isArray(job.steps)) continue
    if (isConditionFalse(job.if) || isContinueOnError(job['continue-on-error'])) continue
    for (const step of job.steps) {
      if (!isRecord(step) || typeof step.run !== 'string') continue
      if (isConditionFalse(step.if) || isContinueOnError(step['continue-on-error'])) continue
      const shell = typeof step.shell === 'string' ? step.shell : (defaultShellOf(job) ?? defaultShellOf(doc))
      runs.push(analyzeShell(step.run, shell !== undefined && /^bash\b/.test(shell.trim())))
    }
  }
  return runs
}

/** 把整理后的 run 文本拆成命令段（按 && || ; | 分隔，去掉前导环境变量赋值与 then/do/else），只留真正会执行的命令 */
function commandSegments(run: string): string[] {
  const segs: string[] = []
  for (const line of run.split('\n')) {
    for (const part of line.split(/\s*(?:&&|\|\||;|\|)\s*/)) {
      const seg = part.trim().replace(/^(?:(?:then|do|else)\s+)?(?:\w+=\S*\s+)*/, '')
      const first = seg.split(/\s+/)[0] ?? ''
      if (seg !== '' && !NON_EXEC_COMMANDS.has(first)) segs.push(seg)
    }
  }
  return segs
}

/** semgrep scan/ci 调用且带 --error（发现问题时退出码非零） */
function isSemgrepScanWithError(run: string): boolean {
  return run.split('\n').some((line) => /\bsemgrep\s+(?:scan|ci)\b/.test(line) && /(?<![\w-])--error\b/.test(line))
}

/** 去掉 JS 文件里的整行 // 注释与块注释 */
function stripJsComments(text: string): string[] {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .filter((l) => !/^\s*\/\//.test(l))
}

const COMPOSE_REL = 'infra/selfhosted/docker-compose.selfhosted.yml'
const PINNED_IMAGE_RE = /@sha256:[0-9a-f]{64}$/

function listWorkflowRuns(repoRoot: string): { agentsCi: string[]; all: string[] } {
  const dir = resolve(repoRoot, '.github/workflows')
  const agentsCi = extractWorkflowRuns(readTextOrNull(resolve(dir, 'agents-ci.yml')) ?? '')
  const all: string[] = []
  if (existsSync(dir)) {
    for (const name of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
      all.push(...extractWorkflowRuns(readTextOrNull(resolve(dir, name)) ?? ''))
    }
  }
  return { agentsCi, all }
}

/** 闸门 id → pnpm accept 的 --skip/--only 里可能写的步骤名 */
const ACCEPT_GATE_ALIASES: Readonly<Record<string, readonly string[]>> = {
  'dep-audit': ['dep-audit', 'gate:audit'],
  'license-gate': ['license-gate', 'gate:license'],
  'secret-scan': ['secret-scan', 'gate:secrets'],
}

type AcceptInvocation = { skip: string[]; only: string[] | null; withAudit: boolean }

/** 解析 run 文本里每一处 `pnpm accept` 调用（必须在命令位置，echo 参数不算）的 --skip / --only（逗号分隔、可重复、支持 `=` 写法） */
function parseAcceptInvocations(runs: readonly string[]): AcceptInvocation[] {
  const result: AcceptInvocation[] = []
  for (const run of runs) {
    for (const seg of commandSegments(run)) {
      const m = /^pnpm\s+accept\b(.*)$/.exec(seg)
      if (!m) continue
      const args = m[1] as string
      const list = (flag: string): string[] | null => {
        const found = [...args.matchAll(new RegExp(`${flag}(?:=|\\s+)([^\\s]+)`, 'g'))]
        return found.length === 0 ? null : found.flatMap((f) => (f[1] as string).split(',').filter((x) => x !== ''))
      }
      result.push({ skip: list('--skip') ?? [], only: list('--only'), withAudit: /--with-audit\b/.test(args) })
    }
  }
  return result
}

const isDynamicArg = (n: string) => /[$`]/.test(n)

/** --skip / --only 的写法（全名或前缀，如 gate）是否命中该闸门的步骤名 */
function acceptNameMatchesGate(name: string, gateId: string): boolean {
  return (ACCEPT_GATE_ALIASES[gateId] ?? [gateId]).some((n) => n === name || n.startsWith(`${name}:`))
}

/** 这一处 pnpm accept 调用是否真的会跑该闸门 */
function acceptRunsGate(inv: AcceptInvocation, gateId: string): boolean {
  if (inv.only?.some(isDynamicArg)) return false
  if (gateId !== 'dep-audit' && inv.skip.some(isDynamicArg)) return false
  if (inv.skip.some((n) => acceptNameMatchesGate(n, gateId))) return false
  return inv.only === null || inv.only.some((n) => acceptNameMatchesGate(n, gateId))
}

/** run.mjs 里引用该脚本的步骤对象（同一对象字面量）是否带 required: true 且没有 required: false */
function runMjsStepRequired(runMjsLines: readonly string[], script: string): boolean {
  const text = runMjsLines.join('\n')
  for (let at = text.indexOf(script); at !== -1; at = text.indexOf(script, at + 1)) {
    let depth = 0
    let open = -1
    for (let i = at - 1; i >= 0; i -= 1) {
      const c = text[i]
      if (c === '}') depth += 1
      else if (c === '{') {
        if (depth === 0) {
          open = i
          break
        }
        depth -= 1
      }
    }
    if (open === -1) continue
    let level = 0
    let close = text.length
    for (let i = open; i < text.length; i += 1) {
      if (text[i] === '{') level += 1
      else if (text[i] === '}') {
        level -= 1
        if (level === 0) {
          close = i
          break
        }
      }
    }
    const obj = text.slice(open, close + 1)
    if (/\brequired\s*:\s*true\b/.test(obj) && !/\brequired\s*:\s*false\b/.test(obj)) return true
  }
  return false
}

const SHA256_RE = /@sha256:[0-9a-f]{64}/

/** C6：Semgrep 镜像未锁摘要、规则来源是远程或本地目录无 .yml、没有 --config 时只记提示 */
function semgrepAdvisories(agentsCiRuns: readonly string[], repoRoot: string): string[] {
  const advisories: string[] = []
  const semgrepRuns = agentsCiRuns.filter((r) => /\bsemgrep\b/i.test(r))
  if (semgrepRuns.length === 0) return advisories
  const text = semgrepRuns.join('\n')
  const image = /\bsemgrep\/semgrep\S*/.exec(text)?.[0]
  if (image !== undefined && !SHA256_RE.test(image)) advisories.push(`static-analysis：Semgrep 镜像没有锁定 @sha256 摘要：${image}`)
  const configs = [...text.matchAll(/--config(?:=|\s+)(\S+)/g)].map((m) => (m[1] as string).replace(/^["']|["']$/g, ''))
  if (configs.length === 0) advisories.push('static-analysis：semgrep 没有 --config，规则来源不明')
  for (const cfg of configs) {
    if (/^(?:p|r)\//.test(cfg) || /^https?:\/\//.test(cfg) || cfg === 'auto') {
      advisories.push(`static-analysis：Semgrep 规则来自远程（--config ${cfg}），应入库为本地规则目录`)
      continue
    }
    const abs = resolve(repoRoot, cfg)
    let hasRules = false
    try {
      hasRules = statSync(abs).isDirectory() ? readdirSync(abs).some((n) => /\.ya?ml$/.test(n)) : /\.ya?ml$/.test(abs)
    } catch {
      hasRules = false
    }
    if (!hasRules) advisories.push(`static-analysis：本地规则目录 ${cfg} 不存在或不含 .yml 规则`)
  }
  return advisories
}

/** C7：Trivy 镜像未锁摘要只记提示 */
function trivyAdvisories(allRuns: readonly string[]): string[] {
  const advisories: string[] = []
  for (const run of allRuns) {
    for (const line of run.split('\n')) {
      if (!/\btrivy\b[^\n]*\bimage\b/.test(line)) continue
      const image = /\baquasec\/trivy\S*/.exec(line)?.[0]
      if (image !== undefined && !SHA256_RE.test(image)) advisories.push(`image-scan：Trivy 镜像没有锁定 @sha256 摘要：${image}`)
    }
  }
  return advisories
}

/** AES-256-GCM 认证标签固定 16 字节；解密时显式指定并校验长度，防止截短标签降低伪造难度 */
const GCM_TAG_BYTES = 16

/** 键名规范化（小写、去掉非字母数字）后，等于或包含下列片段即视为敏感键 */
const SENSITIVE_KEY_FRAGMENTS = [
  'authorization',
  'cookie',
  'token',
  'secret',
  'password',
  'passwd',
  'passphrase',
  'apikey',
  'privatekey',
  'secretkey',
  'accesskey',
  'masterkey',
  'signingkey',
  'credential',
  'signature',
  'customername',
  'buyername',
  'fullname',
  'firstname',
  'lastname',
  'surname',
  'contactperson',
  'contactname',
  'recipientname',
  'receivername',
  'address',
  'idcard',
  'nationalid',
  'passport',
  'iban',
  'phone',
  'mobile',
  'cardnumber',
  'cardno',
  'cardnum',
  'payoutaccount',
  'bankaccount',
  'accountnumber',
  'passcode',
  'displayname',
  'realname',
  'holdername',
  'accountholder',
  'cardholder',
  'legalname',
  'consignee',
  'postcode',
  'zipcode',
  'postalcode',
  'birthday',
  'birthdate',
  'documentnumber',
] as const
const SENSITIVE_KEY_EXACT = new Set([
  'pwd',
  'pass',
  'sig',
  'auth',
  'jwt',
  'sessionid',
  'sid',
  'name',
  'addr',
  'cvv',
  'cvc',
  'otp',
  'ssn',
  'taxid',
  'buyer',
  'street',
  'city',
  'zip',
  'dob',
  'idno',
])

const CRITICAL_24X7_ALERTS = new Set(['BUYER_SITE_MASS_OUTAGE', 'INQUIRY_LOSS', 'PAYMENT_WEBHOOK_BACKLOG', 'SUSPECTED_DATA_BREACH'])

/** 邮箱：线性写法。先找 @（含全角与百分号编码），再向左右各扩展一次，不对长字母数字串回溯 */
const EMAIL_LOCAL_CHAR_RE = /[A-Za-z0-9._+-]/
const EMAIL_HOST_CHAR_RE = /[A-Za-z0-9.-]/
const EMAIL_AT_RE = /@|＠|%(?:25)*40/gi
function redactEmails(text: string): string {
  if (!/[@＠]|%(?:25)*40/i.test(text)) return text
  let out = ''
  let copied = 0
  let searchFrom = 0
  EMAIL_AT_RE.lastIndex = 0
  for (;;) {
    EMAIL_AT_RE.lastIndex = searchFrom
    const m = EMAIL_AT_RE.exec(text)
    if (!m) break
    const atStart = m.index
    const atEnd = atStart + m[0].length
    searchFrom = atEnd
    let l = atStart
    while (l > copied && EMAIL_LOCAL_CHAR_RE.test(text[l - 1] as string)) l -= 1
    let r = atEnd
    while (r < text.length && EMAIL_HOST_CHAR_RE.test(text[r] as string)) r += 1
    if (l === atStart) continue
    // 域名部分：去掉末尾的点，要求形如 label(.label)*.tld（tld 为 2 位以上字母）
    let host = text.slice(atEnd, r)
    while (host.endsWith('.') || host.endsWith('-')) host = host.slice(0, -1)
    const labels = host.split('.')
    let ok = labels.length >= 2 && labels.every((x) => /^[A-Za-z0-9-]+$/.test(x)) && /^[A-Za-z]{2,}$/.test(labels[labels.length - 1] as string)
    if (!ok) {
      // 回退：一次线性扫描，记下最后一个“2 位以上字母组成”的标签位置，取到它为止的前缀
      let lastTld = -1
      for (let i = 0; i < labels.length; i += 1) {
        const lab = labels[i] as string
        if (!/^[A-Za-z0-9-]+$/.test(lab)) break
        if (i >= 1 && /^[A-Za-z]{2,}$/.test(lab)) lastTld = i
      }
      if (lastTld >= 1) {
        host = labels.slice(0, lastTld + 1).join('.')
        ok = true
      }
    }
    if (!ok) continue
    out += `${text.slice(copied, l)}[REDACTED_EMAIL]`
    copied = atEnd + host.length
    searchFrom = copied
  }
  return out + text.slice(copied)
}
const INTL_PHONE_RE = /(?<![\d])(?:\+|00)[1-9][\d\s().-]{5,}\d/g
const CN_MOBILE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g
const UUID_PLACEHOLDER_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const CARD_CANDIDATE_RE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g
const BEARER_RE = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi
const KV_SECRET_RE =
  /(["']?)((?:secret[_-]?access[_-]?key|passphrase|token|api[_-]?key|apikey|secret|password|passwd|signature|sig)|authorization)(["']?)(\s*[=:]\s*)(["']?)(?!\[REDACTED)[^\s&"'<>,;]+/gi
const JWT_LIKE_RE = /(?<![A-Za-z0-9_-])ey[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g
const PREFIXED_SECRET_RE =
  /(?<![A-Za-z0-9])(?:(?:sk|pk|rk)_(?:live|test)_|sk-ant-|sk-proj-|whsec_|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|AKIA|ASIA|AIza)[A-Za-z0-9_-]+/g
const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g
const AUTH_LINE_RE = /(?<![A-Za-z0-9_-])((?:proxy-)?authorization)(["']?\s*[:=]\s*)[^\r\n]*/gi
const COOKIE_LINE_RE = /(?<![A-Za-z0-9_-])((?:set-)?cookie)(["']?\s*[:=]\s*)[^\r\n]*/gi
const URL_USERINFO_RE = /(?<![A-Za-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]*@/gi
const OAUTH_CODE_RE = /(?<![A-Za-z0-9_])(code=)[^\s&"'<>]+/gi

/** 单个字符串脱敏前的长度上限：既消除正则的平方级耗时，也限制日志体积 */
const MAX_REDACT_TEXT_CHARS = 8192
const TRUNCATED_MARK = '[TRUNCATED]'
/** 精确键名放行：模型用量统计，不是令牌（sessionToken 等仍遮蔽） */
const SENSITIVE_KEY_ALLOW = new Set(['inputtokens', 'outputtokens', 'maxtokens', 'tokenizer'])

function normalizeKeyForRedact(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function isSensitiveKey(key: string): boolean {
  const norm = normalizeKeyForRedact(key)
  if (SENSITIVE_KEY_ALLOW.has(norm)) return false
  if (SENSITIVE_KEY_EXACT.has(norm)) return true
  return SENSITIVE_KEY_FRAGMENTS.some((f) => norm.includes(f))
}

function digitCount(s: string): number {
  return s.replace(/\D/g, '').length
}

function hasLineOrControlChar(text: string): boolean {
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0
    if (c < 0x20 || c === 0x7f || c === 0x85 || c === 0x2028 || c === 0x2029) return true
  }
  return false
}

/** 一次调用的总预算：字符数、节点数、深度。超出的部分以 [TRUNCATED] 标记替代，预算外的原值不输出 */
const MAX_TOTAL_REDACT_CHARS = 32768
const MAX_REDACT_NODES = 2000
const MAX_REDACT_DEPTH = 24
const MAX_REDACT_KEY_CHARS = 128
interface RedactBudget {
  chars: number
  nodes: number
  exhausted: boolean
}
function newBudget(): RedactBudget {
  return { chars: MAX_TOTAL_REDACT_CHARS, nodes: MAX_REDACT_NODES, exhausted: false }
}

const FOLD_RE = /[\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A\uFF20\uFF0E\uFF0D\uFF0B\u3000]/g

function redactTextValue(input: string, budget?: RedactBudget): string {
  let limit = MAX_REDACT_TEXT_CHARS
  if (budget) {
    limit = Math.min(limit, budget.chars)
    if (limit <= 0) {
      budget.exhausted = true
      return TRUNCATED_MARK
    }
    budget.chars -= Math.min(input.length, limit)
  }
  // 先截断再折叠：折叠只扫描不超过上限的部分。全角字母数字、＠ ． － ＋ 与全角空格折成半角（NFKC 对这些字符的结果），
  // 全角中文标点保持原样，免得改写正常文本
  const fold = (t: string): string => t.replace(FOLD_RE, (c) => (c === '\u3000' ? ' ' : String.fromCharCode((c.codePointAt(0) ?? 0) - 0xfee0)))
  const raw = input.length > limit ? `${dropTrailingToken(fold(input.slice(0, limit)))}${TRUNCATED_MARK}` : fold(input)
  // 占位符用私用区字符包裹，先把输入里原有的这两个字符换掉，输入里的字面量就无法冒充占位符
  const preservedUuids: string[] = []
  const withPlaceholders = raw.replace(SLOT_CHARS_RE, '\uFFFD').replace(UUID_PLACEHOLDER_RE, (match) => {
    const idx = preservedUuids.length
    preservedUuids.push(match)
    return `${SLOT_OPEN}${idx}${SLOT_CLOSE}`
  })

  const preEmailText = withPlaceholders
    .replace(PEM_PRIVATE_KEY_RE, '[REDACTED_SECRET]')
    .replace(AUTH_LINE_RE, (_m, name: string, sep: string) => `${name}${sep}[REDACTED_SECRET]`)
    .replace(COOKIE_LINE_RE, (_m, name: string, sep: string) => `${name}${sep}[REDACTED_SECRET]`)
    .replace(URL_USERINFO_RE, (_m, scheme: string) => `${scheme}[REDACTED_SECRET]@`)
    .replace(OAUTH_CODE_RE, (_m, name: string) => `${name}[REDACTED_SECRET]`)
    .replace(BEARER_RE, (_m, scheme: string) => `${scheme} [REDACTED_SECRET]`)
    .replace(JWT_LIKE_RE, '[REDACTED_SECRET]')
    .replace(PREFIXED_SECRET_RE, '[REDACTED_SECRET]')
    .replace(KV_SECRET_RE, (_m, q1: string, name: string, q2: string, sep: string, q3: string) => `${q1}${name}${q2}${sep}${q3}[REDACTED_SECRET]`)
  const scrubbed = redactEmails(preEmailText)
    .replace(IBAN_RE, (m: string) => (ibanValid(m) ? '[REDACTED_IBAN]' : m))
    .replace(CN_ID_RE, (m: string, offset: number, whole: string) => {
      if (/^\d{15}$/.test(m) && hasReferenceLabelBefore(whole, offset)) return m
      return cnIdMatchValid(m) ? '[REDACTED_ID]' : m
    })
    .replace(INTL_PHONE_RE, (m: string, offset: number, whole: string) => {
      // 只有不分组的纯数字才可能是单号；中间有空格、点、括号分组的照电话遮
      if (/^00\d+$/.test(m) && hasReferenceLabelBefore(whole, offset)) return m
      return digitCount(m) >= 8 && digitCount(m) <= 17 ? '[REDACTED_PHONE]' : m
    })
    .replace(CN_MOBILE_RE, '[REDACTED_PHONE]')
    .replace(CARD_CANDIDATE_RE, (m: string, offset: number, whole: string) => {
      const digits = m.replace(/\D/g, '')
      // 卡号不以 0 开头；以 0 开头且前面是订单类标签的纯数字，按单号保留
      if (digits.startsWith('0') && /^\d+$/.test(m) && hasReferenceLabelBefore(whole, offset)) return m
      return containsCardNumber(m) ? '[REDACTED_CARD]' : m
    })

  return scrubbed.replace(SLOT_RESTORE_RE, (_, idxStr: string) => preservedUuids[Number(idxStr)] ?? '')
}

/** 18 位中国居民身份证号（校验位正确才算）与 IBAN（mod 97 通过才算）：自由文本里整段遮蔽 */
const CN_ID_RE = /(?<![0-9])(?:\d{6}[ -]?\d{8}[ -]?\d{3}[\dXx]|\d{6}[ -]?\d{6}[ -]?\d{3})(?![0-9A-Za-z])/g
const IBAN_RE = /(?<![0-9])[A-Za-z]{2}\d{2}(?:[ -]?[A-Za-z0-9]{4}){2,7}(?:[ -]?[A-Za-z0-9]{1,3})?(?![0-9A-Za-z])/g

/** 18 位按校验位判定；15 位旧号只有出生日期（YYMMDD）合理才算 */
function cnIdMatchValid(raw: string): boolean {
  const id = raw.replace(/[ -]/g, '')
  if (id.length === 18) return cnIdValid(id)
  const month = Number(id.slice(8, 10))
  const day = Number(id.slice(10, 12))
  return month >= 1 && month <= 12 && day >= 1 && day <= 31
}

function cnIdValid(id: string): boolean {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
  let sum = 0
  for (let i = 0; i < 17; i += 1) sum += (id.charCodeAt(i) - 48) * (weights[i] as number)
  return '10X98765432'[sum % 11] === id[17]?.toUpperCase()
}

function ibanValid(raw: string): boolean {
  const iban = raw.replace(/[ -]/g, '').toUpperCase()
  if (iban.length < 15 || iban.length > 34) return false
  let rem = 0
  for (const ch of `${iban.slice(4)}${iban.slice(0, 4)}`) {
    const v = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55)
    for (const d of v) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97
  }
  return rem === 1
}

const SLOT_OPEN = '\uE000'
const SLOT_CLOSE = '\uE001'
const SLOT_CHARS_RE = /[\uE000\uE001]/g
const SLOT_RESTORE_RE = /\uE000(\d+)\uE001/g

/**
 * 截断前去掉截断点前未结束的那一段非空白串：秘密（JWT、URL 口令、键值口令）被截在中间时，
 * 剩下的前半段不再能被各条规则识别，整段丢掉，不让片段残留。
 */
function dropTrailingToken(head: string): string {
  // 往回最多退 1024 个字符，退到空白或常见分隔符为止；退不到就丢掉最后 1024 个字符（不会把整段日志丢光）
  const floor = Math.max(0, head.length - 1024)
  let i = head.length
  while (i > floor && !/[\s,;&"'<>]/.test(head[i - 1] as string)) i -= 1
  let out = head.slice(0, i)
  // 截断点前是被截开的分组卡号或电话（数字、空格、连字符、括号、加号），残段够 6 位数字也一起丢掉
  // 只往回看 64 个字符，手写循环，不用带 $ 的正则（长数字串上会平方级回溯）
  let j = out.length
  let digits = 0
  while (j > 0 && out.length - j < 64 && /[\d\s+().-]/.test(out[j - 1] as string)) {
    if (/\d/.test(out[j - 1] as string)) digits += 1
    j -= 1
  }
  if (digits >= 6) out = out.slice(0, j)
  return out
}

/** 订单、发票、运单等编号标签：其后的 00 开头数字是单号，不是国际长途号码 */
const REFERENCE_LABEL_BEFORE_RE =
  /(?:^|[^a-z])(?:order|invoice|ref|reference|po|tracking|订单号?|单号|编号|流水号|发票号|运单号)(?:\s*(?:no|number|num|id)\b)?[\s:：#.]*$/i
function hasReferenceLabelBefore(text: string, offset: number): boolean {
  return REFERENCE_LABEL_BEFORE_RE.test(text.slice(Math.max(0, offset - 32), offset))
}

/**
 * 候选里是否含卡号：整段 Luhn 通过，或按空格、连字符分组后，任意连续几组拼成 13–19 位且 Luhn 通过
 * （卡号后面紧跟有效期、CVC 或前面紧挨数量时，整段算不过，但其中的分组仍是卡号）。
 */
function containsCardNumber(candidate: string): boolean {
  const all = candidate.replace(/\D/g, '')
  if (luhnValid(all)) return true
  const groups = candidate.split(/[ -]/).filter((g) => g.length > 0)
  for (let i = 0; i < groups.length; i += 1) {
    let joined = ''
    for (let j = i; j < groups.length; j += 1) {
      joined += groups[j]
      if (joined.length > 19) break
      if (joined.length >= 13 && (i > 0 || j < groups.length - 1) && luhnValid(joined)) return true
    }
  }
  return false
}

function luhnValid(digits: string): boolean {
  let sum = 0
  let dbl = false
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48
    if (dbl) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
    dbl = !dbl
  }
  return digits.length > 0 && sum % 10 === 0
}

/** 只对当前祖先链做环检测：同一对象被多处引用时每处都独立脱敏；深度与总量受预算约束 */
function redactRecursive(value: unknown, ancestors: Set<object>, budget: RedactBudget, depth = 0): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return redactTextValue(value, budget)
  if (typeof value === 'bigint') return value.toString()
  if (typeof value !== 'object') return value

  if (ancestors.has(value)) return '[CIRCULAR]'
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString()
  }
  if (depth >= MAX_REDACT_DEPTH || budget.nodes <= 0) {
    budget.exhausted = true
    return TRUNCATED_MARK
  }
  budget.nodes -= 1
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      // [name, value] 形式的请求头对：名字敏感则值整体遮蔽
      if (value.length === 2 && typeof value[0] === 'string' && isSensitiveKey(value[0])) {
        return [redactTextValue(value[0], budget), '[REDACTED_SECRET]']
      }
      const arr: unknown[] = []
      for (let i = 0; i < value.length; i += 1) {
        if (budget.nodes <= 0 || budget.chars <= 0) {
          arr.push(TRUNCATED_MARK)
          budget.exhausted = true
          break
        }
        arr.push(redactRecursive(value[i], ancestors, budget, depth + 1))
      }
      return arr
    }
    if (value instanceof Error) {
      return { name: redactTextValue(String(value.name), budget), message: redactTextValue(String(value.message), budget) }
    }
    const out: Record<string, unknown> = {}
    let keyIndex = 0
    for (const k of Object.keys(value as Record<string, unknown>)) {
      if (budget.nodes <= 0 || budget.chars <= 0) {
        Object.defineProperty(out, '_truncated', { value: TRUNCATED_MARK, enumerable: true, writable: true, configurable: true })
        budget.exhausted = true
        break
      }
      budget.nodes -= 1
      const v = (value as Record<string, unknown>)[k]
      budget.chars -= k.length
      const longKey = k.length > MAX_REDACT_KEY_CHARS
      const safe = isSensitiveKey(k) ? '[REDACTED_SECRET]' : redactRecursive(v, ancestors, budget, depth + 1)
      // 键名本身含个人数据（邮箱、长数字串、IBAN、身份证号）或会被文本脱敏改写（密钥形）时，换成占位名
      let outKey = k
      if (longKey || /\d{7,}/.test(k) || redactTextValue(k) !== k) {
        outKey = `[key_${keyIndex}]`
        keyIndex += 1
      }
      Object.defineProperty(out, outKey, { value: safe, enumerable: true, writable: true, configurable: true })
    }
    return out
  } finally {
    ancestors.delete(value)
  }
}

function deriveKek(keyMaterial: string): Buffer {
  const trimmed = keyMaterial.trim()
  if (!trimmed) {
    throw new AppError('invalid_input', '主密钥材料不能为空')
  }
  return createHash('sha256').update(`i6-envelope-kek:${trimmed}`, 'utf8').digest()
}

function buildEnvelopeAad(tenantId: string, fieldName: string): Buffer {
  const tid = tenantId.trim()
  const fld = fieldName.trim()
  if (!tid || !fld) {
    throw new AppError('invalid_input', '信封加密必须提供非空 tenantId 与 fieldName')
  }
  return Buffer.from(`tenant:${tid}|field:${fld}`, 'utf8')
}

/** I6-05：基于 AES-256-GCM 与租户+字段 AAD 绑定的两层信封加密库（支持平滑主密钥轮换） */
export function createEnvelopeCryptoVault(initialMasterKeys: Readonly<Record<string, string>>, activeKeyVersion: string): EnvelopeCryptoVault {
  const keks = new Map<string, Buffer>()
  for (const [ver, material] of Object.entries(initialMasterKeys)) {
    keks.set(ver, deriveKek(material))
  }
  if (!keks.has(activeKeyVersion)) {
    throw new AppError('invalid_input', `初始激活主密钥版本不存在: ${activeKeyVersion}`)
  }
  let currentVersion = activeKeyVersion

  const unwrapDekOrThrow = (tenantId: string, fieldName: string, ciphertext: EnvelopeCiphertext): { dek: Buffer; aad: Buffer } => {
    const kek = keks.get(ciphertext.keyVersion)
    if (!kek) {
      throw new AppError('forbidden', `未知或已吊销的主密钥版本: ${ciphertext.keyVersion}`)
    }
    const aad = buildEnvelopeAad(tenantId, fieldName)
    try {
      const wrapTag = Buffer.from(ciphertext.wrapTagBase64, 'base64')
      if (wrapTag.length !== GCM_TAG_BYTES) throw new Error('认证标签长度必须是 16 字节')
      const wrapDecipher = createDecipheriv('aes-256-gcm', kek, Buffer.from(ciphertext.wrapIvBase64, 'base64'), { authTagLength: GCM_TAG_BYTES })
      wrapDecipher.setAAD(aad)
      wrapDecipher.setAuthTag(wrapTag)
      const dek = Buffer.concat([wrapDecipher.update(Buffer.from(ciphertext.wrappedDekBase64, 'base64')), wrapDecipher.final()])
      return { dek, aad }
    } catch {
      throw new AppError('forbidden', '信封密钥解包失败：租户或字段上下文不匹配或密文已被篡改')
    }
  }

  return {
    encryptField({ tenantId, fieldName, plaintext }) {
      const kek = keks.get(currentVersion)
      if (!kek) {
        throw new AppError('precondition_failed', '当前激活主密钥不可用')
      }
      const aad = buildEnvelopeAad(tenantId, fieldName)
      const dek = randomBytes(32)

      const dataIv = randomBytes(12)
      const dataCipher = createCipheriv('aes-256-gcm', dek, dataIv, { authTagLength: GCM_TAG_BYTES })
      dataCipher.setAAD(aad)
      const encryptedData = Buffer.concat([dataCipher.update(plaintext, 'utf8'), dataCipher.final()])
      const dataTag = dataCipher.getAuthTag()

      const wrapIv = randomBytes(12)
      const wrapCipher = createCipheriv('aes-256-gcm', kek, wrapIv, { authTagLength: GCM_TAG_BYTES })
      wrapCipher.setAAD(aad)
      const wrappedDek = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()])
      const wrapTag = wrapCipher.getAuthTag()

      return {
        keyVersion: currentVersion,
        wrapIvBase64: wrapIv.toString('base64'),
        wrappedDekBase64: wrappedDek.toString('base64'),
        wrapTagBase64: wrapTag.toString('base64'),
        dataIvBase64: dataIv.toString('base64'),
        ciphertextBase64: encryptedData.toString('base64'),
        dataTagBase64: dataTag.toString('base64'),
      }
    },

    decryptField({ tenantId, fieldName, ciphertext }) {
      const { dek, aad } = unwrapDekOrThrow(tenantId, fieldName, ciphertext)
      try {
        const dataTag = Buffer.from(ciphertext.dataTagBase64, 'base64')
        if (dataTag.length !== GCM_TAG_BYTES) throw new Error('认证标签长度必须是 16 字节')
        const dataDecipher = createDecipheriv('aes-256-gcm', dek, Buffer.from(ciphertext.dataIvBase64, 'base64'), { authTagLength: GCM_TAG_BYTES })
        dataDecipher.setAAD(aad)
        dataDecipher.setAuthTag(dataTag)
        const plainBuf = Buffer.concat([dataDecipher.update(Buffer.from(ciphertext.ciphertextBase64, 'base64')), dataDecipher.final()])
        return plainBuf.toString('utf8')
      } catch {
        throw new AppError('forbidden', '字段密文鉴权解密失败：租户或字段名不匹配')
      }
    },

    addMasterKeyAndActivate(version, keyMaterial) {
      const ver = version.trim()
      if (!ver) {
        throw new AppError('invalid_input', '主密钥版本号不能为空')
      }
      const kek = deriveKek(keyMaterial)
      const existing = keks.get(ver)
      if (existing) {
        // 已有版本不许被换材料覆盖；同材料且就是当前激活版本时按幂等处理
        if (ver === currentVersion && existing.length === kek.length && timingSafeEqual(existing, kek)) return
        throw new AppError('conflict', `主密钥版本 ${ver} 已存在，不能覆盖或重复激活；请使用新的版本号`)
      }
      keks.set(ver, kek)
      currentVersion = ver
    },

    rewrapCiphertext({ tenantId, fieldName, ciphertext }) {
      const { dek, aad } = unwrapDekOrThrow(tenantId, fieldName, ciphertext)
      const newKek = keks.get(currentVersion)
      if (!newKek) {
        throw new AppError('precondition_failed', '目标主密钥不存在')
      }

      const wrapIv = randomBytes(12)
      const wrapCipher = createCipheriv('aes-256-gcm', newKek, wrapIv, { authTagLength: GCM_TAG_BYTES })
      wrapCipher.setAAD(aad)
      const wrappedDek = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()])
      const wrapTag = wrapCipher.getAuthTag()

      return {
        keyVersion: currentVersion,
        wrapIvBase64: wrapIv.toString('base64'),
        wrappedDekBase64: wrappedDek.toString('base64'),
        wrapTagBase64: wrapTag.toString('base64'),
        dataIvBase64: ciphertext.dataIvBase64,
        ciphertextBase64: ciphertext.ciphertextBase64,
        dataTagBase64: ciphertext.dataTagBase64,
      }
    },
  }
}

const nodeInflate = (data: Uint8Array, maxOutputBytes: number): Uint8Array =>
  inflateSync(data, { maxOutputLength: maxOutputBytes, finishFlush: zlibConstants.Z_SYNC_FLUSH })

/** 创建 M-I6 可观测性、真库演练账本与安全防护基线服务 */
/** emitStructuredLog 的上下文白名单：键名区分大小写，值须是枚举型短标记、有限数值或布尔值 */
const LOG_CONTEXT_ALLOWED_KEYS = new Set(['channel', 'statusCode', 'durationMs', 'count', 'attempt', 'errorCode', 'retryable'])
const LOG_TOKEN_RE = /^[A-Za-z0-9_.:-]{1,64}$/
const LOG_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/
const LOG_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LOG_REDACTED = '[REDACTED]'
const LOG_MAX_DEPTH = 8
const LOG_MAX_NODES = 500

function logToken(value: string): string {
  return LOG_TOKEN_RE.test(value) ? redactTextValue(value) : LOG_REDACTED
}

/** 非白名单键的键名一律换成占位名：键名本身也可能是个人数据 */
function safeLogKey(index: number): string {
  return `[key_${index}]`
}

const LOG_LEVELS: ReadonlySet<string> = new Set(['DEBUG', 'INFO', 'WARN', 'ERROR'])
const LOG_STANDARD_ERROR_NAMES: ReadonlySet<string> = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'EvalError',
  'URIError',
  'AggregateError',
  'AppError',
])
const LOG_UNREADABLE = '[UNREADABLE]'
const LOG_BINARY = '[BINARY]'
const LOG_MAX_STRING_CHARS = 2048
/** 白名单键下数值的合法范围；其余白名单键（channel、errorCode、retryable）不接受数值 */
const LOG_NUMBER_RANGES: Readonly<Record<string, { min: number; max: number; integer: boolean }>> = {
  statusCode: { min: 100, max: 599, integer: true },
  durationMs: { min: 0, max: 1_000_000_000, integer: false },
  count: { min: 0, max: 1_000_000_000, integer: false },
  attempt: { min: 0, max: 1_000_000_000, integer: false },
}

interface LogBudget {
  nodes: number
  chars: number
}

function isBinaryLike(value: object): boolean {
  return value instanceof ArrayBuffer || ArrayBuffer.isView(value) || (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer)
}

/** allowedKey：当前值所在的白名单键名；非白名单为 null */
function sanitizeLogValue(value: unknown, allowedKey: string | null, ancestors: Set<object>, budget: LogBudget, depth: number): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'boolean') return allowedKey !== null ? value : LOG_REDACTED
  if (typeof value === 'number') {
    if (allowedKey === null || !Number.isFinite(value)) return LOG_REDACTED
    const range = LOG_NUMBER_RANGES[allowedKey]
    if (!range) return LOG_REDACTED
    if (value < range.min || value > range.max || (range.integer && !Number.isInteger(value))) return LOG_REDACTED
    return value
  }
  if (typeof value === 'string') {
    if (allowedKey === null) return LOG_REDACTED
    const token = logToken(value)
    if (token === LOG_REDACTED) return token
    if (token.length > budget.chars) return TRUNCATED_MARK
    budget.chars -= token.length
    return token
  }
  if (typeof value !== 'object') return LOG_REDACTED
  try {
    if (value instanceof Date) return LOG_REDACTED
    if (isBinaryLike(value)) return LOG_BINARY
    if (ancestors.has(value)) return '[CIRCULAR]'
    if (depth >= LOG_MAX_DEPTH || budget.nodes <= 0) return TRUNCATED_MARK
    budget.nodes -= 1
    ancestors.add(value)
    try {
      if (Array.isArray(value)) {
        if (allowedKey !== null) return LOG_REDACTED
        const items = value.slice(0, 100).map((v) => sanitizeLogValue(v, null, ancestors, budget, depth + 1))
        if (value.length > 100) items.push(TRUNCATED_MARK)
        return items
      }
      if (value instanceof Error) {
        const name = String(value.name)
        return { name: LOG_STANDARD_ERROR_NAMES.has(name) ? name : LOG_REDACTED, message: LOG_REDACTED }
      }
      const out: Record<string, unknown> = {}
      let index = 0
      for (const k of Object.keys(value as Record<string, unknown>)) {
        if (budget.nodes <= 0) {
          out._truncated = TRUNCATED_MARK
          break
        }
        budget.nodes -= 1
        const isAllowed = LOG_CONTEXT_ALLOWED_KEYS.has(k)
        const safeKey = isAllowed ? k : safeLogKey(index)
        if (!isAllowed) index += 1
        let sanitizedChild: unknown
        try {
          const child = (value as Record<string, unknown>)[k]
          sanitizedChild = sanitizeLogValue(child, isAllowed ? k : null, ancestors, budget, depth + 1)
        } catch {
          sanitizedChild = LOG_UNREADABLE
        }
        Object.defineProperty(out, safeKey, { value: sanitizedChild, enumerable: true, writable: true, configurable: true })
      }
      return out
    } finally {
      ancestors.delete(value)
    }
  } catch {
    return LOG_UNREADABLE
  }
}

function sanitizeLogId(value: unknown): string {
  if (typeof value !== 'string' || !LOG_ID_RE.test(value)) return '[INVALID_ID]'
  // 标准 UUID 与含字母的 16/32 位十六进制追踪号放行；只由数字和分隔符组成且数字达 7 个、或会被文本脱敏改写的，一律不接受
  if (LOG_UUID_RE.test(value) || (/^(?:[0-9a-f]{16}|[0-9a-f]{32})$/i.test(value) && /[a-f]/i.test(value))) return value
  if (/^[\d._:-]+$/.test(value) && digitCount(value) >= 7) return '[INVALID_ID]'
  return redactTextValue(value) !== value ? '[INVALID_ID]' : value
}

export function createSecurityAndObservabilityService(opts: { db: Db; pdfNormalizer?: PdfSandboxNormalizerAdapter }): SecurityAndObservabilityService {
  const { db } = opts
  const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve))
  const pdfNormalizer =
    opts.pdfNormalizer ??
    createStructuralPdfNormalizerAdapter({
      inflate: nodeInflate,
      yieldToEventLoop: yieldToLoop,
    })
  const logs: StructuredLogEntry[] = []
  const rateWindows = new Map<string, number[]>()
  let errorLogs = 0
  let ssrfBlockedCount = 0
  let rateLimitedCount = 0

  const service: SecurityAndObservabilityService = {
    redactSensitivePayload(payload) {
      return redactRecursive(payload, new Set<object>(), newBudget())
    },

    emitStructuredLog(input) {
      if (typeof input.level !== 'string' || !LOG_LEVELS.has(input.level)) {
        throw new AppError('invalid_input', 'level must be one of DEBUG, INFO, WARN, ERROR')
      }
      if (input.tenantId !== null && !(typeof input.tenantId === 'string' && LOG_UUID_RE.test(input.tenantId))) {
        throw new AppError('invalid_input', 'tenantId must be a UUID or null')
      }
      const tenantId = input.tenantId === null ? null : input.tenantId.toLowerCase()
      const sanitized = (sanitizeLogValue(input.context ?? {}, null, new Set<object>(), { nodes: LOG_MAX_NODES, chars: LOG_MAX_STRING_CHARS }, 0) ??
        {}) as Record<string, unknown>
      const entry: StructuredLogEntry = {
        id: randomUUID(),
        timestampIso: new Date().toISOString(),
        level: input.level,
        tenantId,
        requestId: sanitizeLogId(input.requestId),
        traceId: sanitizeLogId(input.traceId),
        event: logToken(String(input.event ?? '')),
        sanitizedContext: sanitized,
      }
      logs.push(entry)
      if (input.level === 'ERROR') {
        errorLogs += 1
      }
      return entry
    },

    listTenantLogs(tenantId) {
      if (!tenantId.trim()) return []
      const wanted = tenantId.toLowerCase()
      return logs.filter((entry) => entry.tenantId === wanted)
    },

    getObservabilityMetrics() {
      return {
        totalLogs: logs.length,
        errorLogs,
        ssrfBlockedCount,
        rateLimitedCount,
      }
    },

    evaluateSloObjectives(input) {
      // 任何缺失、非数字、非有限、负数或比例超过 10000 基点的输入都按违约处理（fail-closed）
      const ratioOk = (v: unknown, floor: number): boolean => typeof v === 'number' && Number.isFinite(v) && v >= floor && v <= 10_000
      const breaches: SloBreachCode[] = []
      if (!ratioOk(input?.buyerSiteAvailabilityBps, 9990)) breaches.push('BUYER_AVAILABILITY')
      if (!ratioOk(input?.inquiryIngestSuccessBps, 9995)) breaches.push('INQUIRY_INGEST')
      if (!ratioOk(input?.publishSuccessBps, 9900)) breaches.push('PUBLISH_SUCCESS')
      const p95 = input?.adminApiP95Ms
      if (!(typeof p95 === 'number' && Number.isFinite(p95) && p95 >= 0 && p95 <= 500)) breaches.push('ADMIN_API_P95')
      return {
        allMet: breaches.length === 0,
        breaches,
      }
    },

    classifyAlertRouting(alertKind) {
      const normalizedKind = String(alertKind ?? '')
        .normalize('NFKC')
        .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
        .replace(/[\s\p{Pd}_]+/gu, '_')
        .replace(/^_+|_+$/g, '')
        .toUpperCase()
      if (CRITICAL_24X7_ALERTS.has(normalizedKind)) {
        return { paging: 'WAKE_ONCALL_24X7', queue: 'CRITICAL_PAGER' }
      }
      return { paging: 'WORK_HOURS_ONLY', queue: 'DAYTIME_OPS' }
    },

    async recordBackupRestoreDrill(ctx, input) {
      if (input.outcome === 'PASSED' && !input.dataVerified) {
        throw new AppError('validation_failed', '恢复演练标记为 PASSED 前必须完成数据一致性核验（dataVerified=true）')
      }
      if (input.outcome === 'FAILED' && !input.findings?.trim()) {
        throw new AppError('validation_failed', '恢复演练失败时必须填写发现的问题与改进项（findings）')
      }
      if (input.finishedAt.getTime() > Date.now()) {
        throw new AppError('validation_failed', '演练结束时刻不能晚于当前时间')
      }

      return db.asPlatform(ctx, async (tx) => {
        const res = await tx.query<{ id: string; duration_seconds: number }>(
          `INSERT INTO drill_record (
             kind, backup_type, recovery_point, started_at, finished_at,
             outcome, data_verified, findings, performed_by
           ) VALUES (
             'BACKUP_RESTORE', $1, $2::timestamptz, $3::timestamptz, $4::timestamptz,
             $5, $6, $7, $8
           )
           RETURNING id, EXTRACT(EPOCH FROM duration)::int AS duration_seconds`,
          [
            input.backupType,
            input.recoveryPoint.toISOString(),
            input.startedAt.toISOString(),
            input.finishedAt.toISOString(),
            input.outcome,
            input.dataVerified,
            input.findings?.trim() ?? null,
            input.performedBy ?? ctx.staffId,
          ],
        )
        const row = res.rows[0]
        if (!row) {
          throw new AppError('precondition_failed', '写入恢复演练记录失败')
        }

        await tx.query(
          `INSERT INTO audit_log (actor_type, action, target_type, target_id, metadata)
           VALUES ('STAFF', 'i6.drill.backup_restore', 'drill_record', $1, $2::jsonb)`,
          [
            row.id,
            JSON.stringify({
              backupType: input.backupType,
              outcome: input.outcome,
              durationSeconds: row.duration_seconds,
            }),
          ],
        )

        return { id: row.id, durationSeconds: row.duration_seconds }
      })
    },

    async recordBreachResponseDrill(ctx, input) {
      if (input.outcome === 'FAILED' && !input.findings?.trim()) {
        throw new AppError('validation_failed', '泄露响应演练失败时必须填写 findings')
      }
      if (input.finishedAt.getTime() > Date.now()) {
        throw new AppError('validation_failed', '演练结束时刻不能晚于当前时间')
      }

      return db.asPlatform(ctx, async (tx) => {
        const res = await tx.query<{ id: string; duration_seconds: number }>(
          `INSERT INTO drill_record (
             kind, breach_incident_id, started_at, finished_at,
             outcome, data_verified, findings, performed_by
           ) VALUES (
             'BREACH_RESPONSE', $1, $2::timestamptz, $3::timestamptz,
             $4, false, $5, $6
           )
           RETURNING id, EXTRACT(EPOCH FROM duration)::int AS duration_seconds`,
          [
            input.breachIncidentId ?? null,
            input.startedAt.toISOString(),
            input.finishedAt.toISOString(),
            input.outcome,
            input.findings?.trim() ?? null,
            input.performedBy ?? ctx.staffId,
          ],
        )
        const row = res.rows[0]
        if (!row) {
          throw new AppError('precondition_failed', '写入泄露响应演练记录失败')
        }

        await tx.query(
          `INSERT INTO audit_log (actor_type, action, target_type, target_id, metadata)
           VALUES ('STAFF', 'i6.drill.breach_response', 'drill_record', $1, $2::jsonb)`,
          [
            row.id,
            JSON.stringify({
              breachIncidentId: input.breachIncidentId ?? null,
              outcome: input.outcome,
              durationSeconds: row.duration_seconds,
            }),
          ],
        )

        return { id: row.id, durationSeconds: row.duration_seconds }
      })
    },

    async listDrillRecords(ctx, kind) {
      return db.asPlatform(ctx, async (tx) => {
        const params: unknown[] = []
        const whereClause = kind ? `WHERE kind = $1` : ''
        if (kind) params.push(kind)

        const res = await tx.query<{
          id: string
          kind: DrillKind
          breach_incident_id: string | null
          backup_type: BackupDrillType | null
          outcome: DrillOutcome
          data_verified: boolean
          duration_seconds: number
          findings: string | null
        }>(
          `SELECT id, kind, breach_incident_id, backup_type, outcome, data_verified,
                  EXTRACT(EPOCH FROM duration)::int AS duration_seconds, findings
             FROM drill_record
             ${whereClause}
            ORDER BY finished_at DESC`,
          params,
        )

        return res.rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          breachIncidentId: r.breach_incident_id,
          backupType: r.backup_type,
          outcome: r.outcome,
          dataVerified: r.data_verified,
          durationSeconds: r.duration_seconds,
          findings: r.findings,
        }))
      })
    },

    async assertSafePublicWebhookOrFetchUrl(rawUrl, resolveIps) {
      const rejectSsrf = (err: unknown): never => {
        ssrfBlockedCount += 1
        throw err instanceof AppError ? err : new AppError('forbidden', 'SSRF 安全拦截：目标校验失败')
      }

      let check: ReturnType<typeof assertStaticallyPublicUrl>
      try {
        check = assertStaticallyPublicUrl(rawUrl, { protocols: ['https:'] })
      } catch (err) {
        return rejectSsrf(err)
      }
      const { url: parsed, host } = check

      let ips: readonly string[]
      if (check.literalIp) {
        ips = [check.literalIp]
      } else {
        try {
          if (resolveIps) {
            ips = await resolveIps(host)
          } else {
            const records = await lookup(host, { all: true })
            ips = records.map((r) => r.address)
          }
        } catch {
          return rejectSsrf(new AppError('forbidden', `SSRF 安全拦截：DNS 解析失败: ${host}`))
        }
      }

      try {
        assertResolvedIpsPublic(host, ips)
      } catch (err) {
        return rejectSsrf(err)
      }

      return {
        normalizedUrl: parsed.toString(),
        verifiedIps: [...ips],
      }
    },

    async fetchPublicUrlPinned(rawUrl, init = {}) {
      const timeoutMs = init.timeoutMs ?? 10_000
      const maxResponseBytes = init.maxResponseBytes ?? 5 * 1024 * 1024
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new AppError('invalid_input', 'timeoutMs 必须是正整数')
      if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes <= 0) throw new AppError('invalid_input', 'maxResponseBytes 必须是正整数')
      const { normalizedUrl, verifiedIps } = await service.assertSafePublicWebhookOrFetchUrl(rawUrl, init.resolveIps)
      const parsed = new URL(normalizedUrl)
      const requestImpl: PinnedRequestImpl = init.requestImpl ?? ((o, cb) => httpsRequest(o as never, cb as never) as unknown as PinnedRequestLike)
      const literal = parsed.hostname.startsWith('[') ? parsed.hostname.slice(1, -1) : parsed.hostname
      const canonicalIpKey = (rawIp: string): string | null => {
        const ip = rawIp.trim().toLowerCase()
        if (!ip || ip.includes('%')) return null
        const isV4 = (s: string) => /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(s)
        if (isV4(ip)) {
          return ip
            .split('.')
            .map((p) => String(Number(p)))
            .join('.')
        }
        if (!ip.includes(':')) return null
        let head = ip
        let tail4: number[] | null = null
        const lastColon = ip.lastIndexOf(':')
        const maybeV4 = ip.slice(lastColon + 1)
        if (maybeV4.includes('.')) {
          if (!isV4(maybeV4)) return null
          tail4 = maybeV4.split('.').map(Number)
          head = `${ip.slice(0, lastColon + 1)}0:0`
        }
        const halves = head.split('::')
        if (halves.length > 2) return null
        const parseGroups = (s: string): number[] | null => {
          if (s === '') return []
          const out: number[] = []
          for (const g of s.split(':')) {
            if (!/^[0-9a-f]{1,4}$/.test(g)) return null
            out.push(Number.parseInt(g, 16))
          }
          return out
        }
        const left = parseGroups(halves[0] ?? '')
        const right = halves.length === 2 ? parseGroups(halves[1] ?? '') : []
        if (!left || !right) return null
        let groups: number[]
        if (halves.length === 2) {
          const fill = 8 - left.length - right.length
          if (fill < 1) return null
          groups = [...left, ...new Array<number>(fill).fill(0), ...right]
        } else {
          groups = left
        }
        if (groups.length !== 8) return null
        const bytes = new Uint8Array(16)
        groups.forEach((g, idx) => {
          bytes[idx * 2] = g >> 8
          bytes[idx * 2 + 1] = g & 0xff
        })
        if (tail4) for (const [idx, v] of tail4.entries()) bytes[12 + idx] = v
        // 将 IPv4-mapped IPv6 (::ffff:0:0/96) 统一规约到点分 IPv4，便于与双栈 socket.remoteAddress 精确比对
        const isV4Mapped = bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff
        if (isV4Mapped) return `${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`
        return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      }
      const verifiedIpKeys = new Set(verifiedIps.map(canonicalIpKey).filter((k): k is string => k !== null))
      const literalKey = canonicalIpKey(literal)
      const isIpLiteral = literalKey !== null && verifiedIpKeys.size === 1 && verifiedIpKeys.has(literalKey)
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(init.headers ?? {})) {
        if (k.toLowerCase() !== 'host') headers[k] = v
      }
      headers.Host = parsed.host

      // 只返回已校验的地址，不再做任何 DNS 解析（防 DNS 重绑定）
      const pinnedLookup = (_host: string, optionsOrCb: unknown, maybeCb?: unknown): void => {
        const cb = (typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb) as (...a: unknown[]) => void
        const opts = typeof optionsOrCb === 'object' && optionsOrCb !== null ? (optionsOrCb as { all?: boolean }) : {}
        const list = verifiedIps.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
        if (opts.all) cb(null, list)
        else cb(null, (list[0] as { address: string }).address, (list[0] as { family: number }).family)
      }

      const options: Record<string, unknown> = {
        protocol: 'https:',
        hostname: literal,
        port: parsed.port || 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: (init.method ?? 'GET').toUpperCase(),
        headers,
        lookup: pinnedLookup,
        agent: false,
      }
      if (!isIpLiteral) options.servername = literal.replace(/\.+$/, '')

      return new Promise<PinnedFetchResult>((resolvePromise, rejectPromise) => {
        let settled = false
        let req: PinnedRequestLike | undefined
        let res: PinnedResponseLike | undefined
        const timer = setTimeout(() => fail(new AppError('external_unavailable', `固定 IP 请求超时（${timeoutMs}ms）`)), timeoutMs)
        function fail(err: AppError): void {
          if (settled) return
          settled = true
          clearTimeout(timer)
          try {
            res?.destroy()
          } catch {}
          try {
            req?.destroy()
          } catch {}
          rejectPromise(err)
        }
        const onResponse = (r: PinnedResponseLike): void => {
          if (settled || res) return
          res = r
          // 先挂载 error 监听，防止后续校验失败调 res.destroy() 时抛出未捕获的 error 事件
          r.on('error', () => fail(new AppError('external_unavailable', '固定 IP 请求响应读取失败')))
          // 响应一到就读实际连接地址并按 16 字节规范化比对；读不到或不在已校验 IP 内一律失败关闭
          const rawRemote = (r.socket?.remoteAddress ?? '').trim()
          const remoteKey = canonicalIpKey(rawRemote)
          if (!remoteKey || !verifiedIpKeys.has(remoteKey)) {
            fail(new AppError('forbidden', 'SSRF 安全拦截：实际连接地址无法确认或不在已校验 IP 内'))
            return
          }
          const remote = rawRemote.replace(/^::ffff:/i, '')
          const chunks: Uint8Array[] = []
          let received = 0
          r.on('data', (chunk: Uint8Array | string) => {
            if (settled) return
            const part = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk
            received += part.byteLength
            if (received > maxResponseBytes) {
              fail(new AppError('external_unavailable', `响应体超过上限 ${maxResponseBytes} 字节，已中止`))
              return
            }
            chunks.push(part)
          })
          r.on('aborted', () => fail(new AppError('external_unavailable', '固定 IP 请求响应被中断')))
          r.on('end', () => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            const body = new Uint8Array(received)
            let at = 0
            for (const c of chunks) {
              body.set(c, at)
              at += c.byteLength
            }
            const outHeaders: Record<string, string> = {}
            for (const [k, v] of Object.entries(r.headers)) {
              if (v !== undefined) outHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v
            }
            resolvePromise({ status: r.statusCode ?? 0, headers: outHeaders, body, connectedIp: remote })
          })
        }
        try {
          req = requestImpl(options, onResponse)
        } catch {
          fail(new AppError('external_unavailable', '固定 IP 请求发起失败'))
          return
        }
        req.on('error', () => fail(new AppError('external_unavailable', '固定 IP 请求失败')))
        req.on('timeout', () => fail(new AppError('external_unavailable', `固定 IP 请求超时（${timeoutMs}ms）`)))
        // 不跟随重定向：3xx 原样返回，由调用方对新地址重新调用本方法
        if (init.body !== undefined) req.end(init.body)
        else req.end()
      })
    },

    encodeHtmlOutput(raw) {
      return raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
    },

    verifyCsrfTokenPair(cookieToken, headerToken) {
      if (!cookieToken || !headerToken) return false
      const a = Buffer.from(cookieToken, 'utf8')
      const b = Buffer.from(headerToken, 'utf8')
      if (a.byteLength === 0 || a.byteLength !== b.byteLength) return false
      return timingSafeEqual(a, b)
    },

    consumeTenantRateLimit(input) {
      const badText = (v: unknown): boolean => typeof v !== 'string' || v.trim().length === 0 || v.length > 256
      if (badText(input?.tenantId) || badText(input?.bucket)) {
        throw new AppError('invalid_input', '限速参数非法：tenantId、bucket 必须是 1 到 256 字符的非空字符串')
      }
      if (typeof input.maxRequests !== 'number' || !Number.isSafeInteger(input.maxRequests) || input.maxRequests < 1) {
        throw new AppError('invalid_input', '限速参数非法：maxRequests 必须是正整数')
      }
      if (typeof input.windowMs !== 'number' || !Number.isFinite(input.windowMs) || input.windowMs <= 0) {
        throw new AppError('invalid_input', '限速参数非法：windowMs 必须是正数')
      }
      if (input.nowMs !== undefined && (typeof input.nowMs !== 'number' || !Number.isFinite(input.nowMs))) {
        throw new AppError('invalid_input', '限速参数非法：nowMs 必须是有限数字')
      }
      const now = input.nowMs ?? Date.now()
      const key = `${input.tenantId.trim()}\0${input.bucket.trim()}`
      const prev = rateWindows.get(key) ?? []
      const active = prev.filter((ts) => now - ts < input.windowMs)

      if (active.length >= input.maxRequests) {
        rateWindows.set(key, active)
        rateLimitedCount += 1
        return { allowed: false, remaining: 0 }
      }

      active.push(now)
      rateWindows.set(key, active)
      return {
        allowed: true,
        remaining: Math.max(0, input.maxRequests - active.length),
      }
    },

    inspectUntrustedUploadInSandbox(input) {
      const maxBytes = input.maxBytes ?? 10 * 1024 * 1024
      if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes <= 0) {
        throw new AppError('invalid_input', '上传大小上限 maxBytes 必须是有限正数')
      }
      if (input.bytes.byteLength === 0) {
        return { safe: false, reason: '上传文件内容为空' }
      }
      if (input.bytes.byteLength > maxBytes) {
        return { safe: false, reason: `文件体积超出上限 ${maxBytes} 字节` }
      }
      return inspectUploadContent({
        fileName: input.fileName,
        declaredMime: input.declaredMime,
        bytes: input.bytes,
        inflate: nodeInflate,
        pdfNormalizer,
      })
    },

    async inspectUntrustedUploadInSandboxAsync(input) {
      const maxBytes = input.maxBytes ?? 10 * 1024 * 1024
      if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes <= 0) {
        throw new AppError('invalid_input', '上传大小上限 maxBytes 必须是有限正数')
      }
      if (input.bytes.byteLength === 0) {
        return { safe: false, reason: '上传文件内容为空' }
      }
      if (input.bytes.byteLength > maxBytes) {
        return { safe: false, reason: `文件体积超出上限 ${maxBytes} 字节` }
      }
      return inspectUploadContentAsync({
        fileName: input.fileName,
        declaredMime: input.declaredMime,
        bytes: input.bytes,
        inflate: nodeInflate,
        pdfNormalizer,
        yieldToEventLoop: yieldToLoop,
      })
    },

    renderSecurityTxt(input) {
      const clean = (name: string, v: unknown): string => {
        if (typeof v !== 'string') throw new AppError('invalid_input', `security.txt 字段 ${name} 必须是字符串`)
        const t = v.trim()
        if (!t || hasLineOrControlChar(t)) {
          throw new AppError('invalid_input', `security.txt 字段 ${name} 为空或含换行、控制字符`)
        }
        return t
      }
      const email = clean('contactEmail', input.contactEmail)
      if (!/^[^\s@<>:]+@[^\s@<>:]+\.[^\s@<>:]+$/.test(email)) {
        throw new AppError('invalid_input', 'security.txt 的 contactEmail 不是合法邮箱')
      }
      const policy = clean('policyUrl', input.policyUrl)
      let policyParsed: URL
      try {
        policyParsed = new URL(policy)
      } catch {
        throw new AppError('invalid_input', 'security.txt 的 policyUrl 不是合法网址')
      }
      if (policyParsed.protocol !== 'https:' || /\s/.test(policy)) {
        throw new AppError('invalid_input', 'security.txt 的 policyUrl 必须是 https:// 网址')
      }
      const expires = clean('expiresIso', input.expiresIso)
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(expires) || Number.isNaN(Date.parse(expires))) {
        throw new AppError('invalid_input', 'security.txt 的 Expires 必须是 ISO 8601 时间')
      }
      return [`Contact: mailto:${email}`, `Expires: ${expires}`, 'Preferred-Languages: zh, en', `Policy: ${policy}`, ''].join('\n')
    },

    auditIncidentRunbooksAndSupplyChain(opts) {
      const repoRoot = opts?.repoRoot !== undefined ? resolve(opts.repoRoot) : resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')
      const runbooksDir = resolve(repoRoot, 'docs/engineering/runbooks')
      let runbookCount = 0
      if (existsSync(runbooksDir)) {
        const files = readdirSync(runbooksDir).filter((name) => /^\d{2}-.+\.md$/.test(name))
        for (const file of files) {
          const text = readFileSync(resolve(runbooksDir, file), 'utf8').trim()
          if (text.length > 0) runbookCount += 1
        }
      }

      const gateDefinitions: readonly { id: string; relPath: string }[] = [
        { id: 'dep-audit', relPath: 'tools/accept/dep-audit.mjs' },
        { id: 'license-gate', relPath: 'tools/accept/license-gate.mjs' },
        { id: 'secret-scan', relPath: 'tools/accept/secret-scan.mjs' },
      ]
      const presentGates = gateDefinitions.filter((g) => existsSync(resolve(repoRoot, g.relPath))).map((g) => g.id)

      const problems: string[] = []
      const wired: string[] = []
      const { agentsCi, all } = listWorkflowRuns(repoRoot)
      const runMjs = readTextOrNull(resolve(repoRoot, 'tools/accept/run.mjs'))
      const runLines = runMjs === null ? [] : stripJsComments(runMjs)
      const acceptInvocations = parseAcceptInvocations(agentsCi)

      const scriptOk = (id: string) => presentGates.includes(id)
      const wireAcceptGate = (id: string, script: string) => {
        if (!scriptOk(id)) return problems.push(`${id}：闸门脚本 tools/accept/${script} 不存在`)
        const stepLine = runLines.find((l) => l.includes(script))
        if (!stepLine) return problems.push(`${id}：tools/accept/run.mjs 里没有 ${script} 步骤`)
        if (!runMjsStepRequired(runLines, script)) {
          return problems.push(`${id}：tools/accept/run.mjs 里没有把 ${script} 作为必过步骤（同一步骤对象内 required: true）`)
        }
        if (id === 'dep-audit') {
          const direct = agentsCi.some((r) => commandSegments(r).some((seg) => /dep-audit\.mjs/.test(seg)))
          const viaAccept = acceptInvocations.some((inv) => inv.withAudit && acceptRunsGate(inv, id))
          if (!direct && !viaAccept) {
            return problems.push(
              `${id}：.github/workflows/agents-ci.yml 的生效 run 步骤没有调用 pnpm accept --with-audit（且未被 --skip/--only 排除）或 dep-audit.mjs`,
            )
          }
        } else if (!acceptInvocations.some((inv) => acceptRunsGate(inv, id))) {
          return problems.push(`${id}：.github/workflows/agents-ci.yml 的生效 run 步骤没有运行 pnpm accept，或被 --skip/--only 排除`)
        }
        wired.push(id)
      }
      wireAcceptGate('dep-audit', 'dep-audit.mjs')
      wireAcceptGate('license-gate', 'license-gate.mjs')
      wireAcceptGate('secret-scan', 'secret-scan.mjs')

      if (agentsCi.some(isSemgrepScanWithError)) wired.push('static-analysis')
      else problems.push('static-analysis：.github/workflows/agents-ci.yml 没有带 --error 的 semgrep scan/ci 调用（失败不会让作业失败）')

      const composeText = readTextOrNull(resolve(repoRoot, COMPOSE_REL))
      const images =
        composeText === null
          ? []
          : composeText
              .split(/\r?\n/)
              .filter((l) => !/^\s*#/.test(l))
              .map((l) => /^\s*image:\s*(\S+)/.exec(l)?.[1])
              .filter((x): x is string => x !== undefined)
              .map((x) => x.replace(/^["']|["']$/g, ''))
      const unpinned = images.filter((img) => !PINNED_IMAGE_RE.test(img))
      const trivyScansCompose = all.some((r) => /\btrivy\b[^\n]*\bimage\b/.test(r) && r.includes(COMPOSE_REL))
      let imageOk = true
      if (composeText === null || images.length === 0) {
        imageOk = false
        problems.push(`image-scan：${COMPOSE_REL} 不存在或没有 image 条目`)
      }
      for (const img of unpinned) {
        imageOk = false
        problems.push(`image-scan：镜像没有锁定 @sha256 摘要：${img}`)
      }
      if (!trivyScansCompose) {
        imageOk = false
        problems.push(`image-scan：.github/workflows/ 下没有对 ${COMPOSE_REL} 的镜像运行 trivy image 的步骤`)
      }
      if (imageOk) wired.push('image-scan')

      const advisories = [...semgrepAdvisories(agentsCi, repoRoot), ...trivyAdvisories(all)]

      return {
        compliant: runbookCount >= 5 && wired.length === 5,
        runbookCount,
        supplyChainGates: presentGates,
        ciWiredGates: wired,
        problems: runbookCount >= 5 ? problems : [`应急手册不足 5 本（当前 ${runbookCount}）`, ...problems],
        advisories,
      }
    },
  }
  return service
}
