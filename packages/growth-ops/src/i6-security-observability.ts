// M-I6 可观测性、备份恢复演练与安全工程服务（0940_i6_drill_record.sql + 信封加密 + SSRF/CSRF/上传沙箱防护）
// 覆盖规格：docs/spec/modules/I6-可观测性-备份与安全工程.md（I6-01..I6-08、I6-10、I6-11）。

import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError } from '@platform/core'
import type { Db, PlatformCtx } from '@platform/db'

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
  encodeHtmlOutput(raw: string): string
  verifyCsrfTokenPair(cookieToken: string, headerToken: string): boolean
  consumeTenantRateLimit(input: { tenantId: string; bucket: string; maxRequests: number; windowMs: number; nowMs?: number }): {
    allowed: boolean
    remaining: number
  }
  inspectUntrustedUploadInSandbox(input: { fileName: string; declaredMime: string; bytes: Uint8Array; maxBytes?: number }): { safe: boolean; reason?: string }
  renderSecurityTxt(input: { contactEmail: string; policyUrl: string; expiresIso: string }): string
  auditIncidentRunbooksAndSupplyChain(): {
    compliant: boolean
    runbookCount: number
    supplyChainGates: readonly string[]
  }
}

const SENSITIVE_KEY_NAMES = new Set([
  'authorization',
  'proxyauthorization',
  'cookie',
  'setcookie',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'secret',
  'clientsecret',
  'webhooksecret',
  'signingsecret',
  'password',
  'passwd',
  'pwd',
  'apikey',
  'xapikey',
  'privatekey',
  'masterkey',
])

const CRITICAL_24X7_ALERTS = new Set(['BUYER_SITE_MASS_OUTAGE', 'INQUIRY_LOSS', 'PAYMENT_WEBHOOK_BACKLOG', 'SUSPECTED_DATA_BREACH'])

const DANGEROUS_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.scr',
  '.ps1',
  '.vbs',
  '.js',
  '.mjs',
  '.cjs',
  '.sh',
  '.bash',
  '.jar',
  '.php',
  '.jsp',
  '.asp',
  '.aspx',
  '.html',
  '.htm',
])

const EMAIL_REDACT_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const PHONE_REDACT_RE = /\+[1-9]\d{6,14}\b/g
const UUID_PLACEHOLDER_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const CARD_CANDIDATE_RE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g

function normalizeKeyForRedact(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function redactTextValue(raw: string): string {
  const preservedUuids: string[] = []
  const withPlaceholders = raw.replace(UUID_PLACEHOLDER_RE, (match) => {
    const idx = preservedUuids.length
    preservedUuids.push(match)
    return `__UUID_SLOT_${idx}__`
  })

  const scrubbed = withPlaceholders
    .replace(EMAIL_REDACT_RE, '[REDACTED_EMAIL]')
    .replace(PHONE_REDACT_RE, '[REDACTED_PHONE]')
    .replace(CARD_CANDIDATE_RE, '[REDACTED_CARD]')

  return scrubbed.replace(/__UUID_SLOT_(\d+)__/g, (_, idxStr) => preservedUuids[Number(idxStr)] ?? '')
}

function redactRecursive(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return redactTextValue(value)
  if (typeof value !== 'object') return value

  if (seen.has(value)) return '[CIRCULAR]'
  seen.add(value)

  if (Array.isArray(value)) {
    return value.map((item) => redactRecursive(item, seen))
  }
  if (value instanceof Date) {
    return value.toISOString()
  }

  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_NAMES.has(normalizeKeyForRedact(k))) {
      out[k] = '[REDACTED_SECRET]'
    } else {
      out[k] = redactRecursive(v, seen)
    }
  }
  return out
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
      const wrapDecipher = createDecipheriv('aes-256-gcm', kek, Buffer.from(ciphertext.wrapIvBase64, 'base64'))
      wrapDecipher.setAAD(aad)
      wrapDecipher.setAuthTag(Buffer.from(ciphertext.wrapTagBase64, 'base64'))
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
      const dataCipher = createCipheriv('aes-256-gcm', dek, dataIv)
      dataCipher.setAAD(aad)
      const encryptedData = Buffer.concat([dataCipher.update(plaintext, 'utf8'), dataCipher.final()])
      const dataTag = dataCipher.getAuthTag()

      const wrapIv = randomBytes(12)
      const wrapCipher = createCipheriv('aes-256-gcm', kek, wrapIv)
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
        const dataDecipher = createDecipheriv('aes-256-gcm', dek, Buffer.from(ciphertext.dataIvBase64, 'base64'))
        dataDecipher.setAAD(aad)
        dataDecipher.setAuthTag(Buffer.from(ciphertext.dataTagBase64, 'base64'))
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
      keks.set(ver, deriveKek(keyMaterial))
      currentVersion = ver
    },

    rewrapCiphertext({ tenantId, fieldName, ciphertext }) {
      const { dek, aad } = unwrapDekOrThrow(tenantId, fieldName, ciphertext)
      const newKek = keks.get(currentVersion)
      if (!newKek) {
        throw new AppError('precondition_failed', '目标主密钥不存在')
      }

      const wrapIv = randomBytes(12)
      const wrapCipher = createCipheriv('aes-256-gcm', newKek, wrapIv)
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

function isDisallowedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true
  }
  const [a = 0, b = 0, c = 0] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true // 链路本地与云元数据 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true // 多播与保留段
  return false
}

function isDisallowedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase()
  const ver = isIP(ip)
  if (ver === 4) {
    return isDisallowedIpv4(ip)
  }
  if (ver === 6) {
    if (ip === '::' || ip === '::1') return true
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true // ULA fc00::/7
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true // fe80::/10
    if (ip.startsWith('ff')) return true // 多播
    if (ip.startsWith('2001:db8:')) return true // 文档保留段
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice('::ffff:'.length)
      if (isIP(mapped) === 4) {
        return isDisallowedIpv4(mapped)
      }
      return true
    }
    return false
  }
  return true
}

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) return false
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[i] !== prefix[i]) return false
  }
  return true
}

/** 创建 M-I6 可观测性、真库演练账本与安全防护基线服务 */
export function createSecurityAndObservabilityService(opts: { db: Db }): SecurityAndObservabilityService {
  const { db } = opts
  const logs: StructuredLogEntry[] = []
  const rateWindows = new Map<string, number[]>()
  let errorLogs = 0
  let ssrfBlockedCount = 0
  let rateLimitedCount = 0

  return {
    redactSensitivePayload(payload) {
      return redactRecursive(payload, new WeakSet<object>())
    },

    emitStructuredLog(input) {
      const sanitized = (redactRecursive(input.context ?? {}, new WeakSet<object>()) ?? {}) as Record<string, unknown>
      const entry: StructuredLogEntry = {
        id: randomUUID(),
        timestampIso: new Date().toISOString(),
        level: input.level,
        tenantId: input.tenantId,
        requestId: input.requestId,
        traceId: input.traceId,
        event: input.event,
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
      return logs.filter((entry) => entry.tenantId === tenantId)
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
      const breaches: SloBreachCode[] = []
      if (input.buyerSiteAvailabilityBps < 9990) breaches.push('BUYER_AVAILABILITY')
      if (input.inquiryIngestSuccessBps < 9995) breaches.push('INQUIRY_INGEST')
      if (input.publishSuccessBps < 9900) breaches.push('PUBLISH_SUCCESS')
      if (input.adminApiP95Ms > 500) breaches.push('ADMIN_API_P95')
      return {
        allMet: breaches.length === 0,
        breaches,
      }
    },

    classifyAlertRouting(alertKind) {
      if (CRITICAL_24X7_ALERTS.has(alertKind)) {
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
      const rejectSsrf = (reason: string): never => {
        ssrfBlockedCount += 1
        throw new AppError('forbidden', `SSRF 安全拦截：${reason}`)
      }

      let parsed: URL
      try {
        parsed = new URL(rawUrl)
      } catch {
        return rejectSsrf('URL 语法不合法')
      }

      if (parsed.protocol !== 'https:') {
        return rejectSsrf(`仅允许 https 公网协议，已拦截 ${parsed.protocol}`)
      }
      if (parsed.username || parsed.password) {
        return rejectSsrf('禁止在外部请求 URL 中携带内嵌凭据')
      }

      const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
      if (
        !host ||
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        host === 'metadata.google.internal'
      ) {
        return rejectSsrf(`禁止访问内部主机名: ${host}`)
      }

      let ips: readonly string[]
      if (isIP(host) !== 0) {
        ips = [host]
      } else {
        try {
          if (resolveIps) {
            ips = await resolveIps(host)
          } else {
            const records = await lookup(host, { all: true })
            ips = records.map((r) => r.address)
          }
        } catch {
          return rejectSsrf(`DNS 解析失败: ${host}`)
        }
      }

      if (ips.length === 0) {
        return rejectSsrf(`主机名未解析出有效公网 IP: ${host}`)
      }
      for (const ip of ips) {
        if (isDisallowedIpAddress(ip)) {
          return rejectSsrf(`目标解析结果包含内网、环回或云元数据地址: ${ip}`)
        }
      }

      return {
        normalizedUrl: parsed.toString(),
        verifiedIps: [...ips],
      }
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
      const now = input.nowMs ?? Date.now()
      const key = `${input.tenantId}\0${input.bucket}`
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
      if (input.bytes.byteLength === 0) {
        return { safe: false, reason: '上传文件内容为空' }
      }
      if (input.bytes.byteLength > maxBytes) {
        return { safe: false, reason: `文件体积超出上限 ${maxBytes} 字节` }
      }

      const lowerName = input.fileName.trim().toLowerCase()
      const dotIdx = lowerName.lastIndexOf('.')
      const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : ''
      if (DANGEROUS_EXTENSIONS.has(ext)) {
        return { safe: false, reason: `禁止上传可执行或主动脚本扩展名: ${ext}` }
      }

      // 拦截常见原生可执行文件魔数（PE MZ / ELF / Mach-O / Shebang）
      if (
        startsWithBytes(input.bytes, [0x4d, 0x5a]) ||
        startsWithBytes(input.bytes, [0x7f, 0x45, 0x4c, 0x46]) ||
        startsWithBytes(input.bytes, [0xcf, 0xfa, 0xed, 0xfe]) ||
        startsWithBytes(input.bytes, [0xfe, 0xed, 0xfa, 0xcf]) ||
        startsWithBytes(input.bytes, [0x23, 0x21])
      ) {
        return { safe: false, reason: '检测到可执行二进制或脚本文件头魔数' }
      }

      const mime = input.declaredMime.trim().toLowerCase()
      if (mime === 'image/png' && !startsWithBytes(input.bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
        return { safe: false, reason: 'PNG 文件签名魔数与声明 MIME 不一致' }
      }
      if (mime === 'application/pdf' && !startsWithBytes(input.bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
        return { safe: false, reason: 'PDF 文件头签名与声明 MIME 不一致' }
      }

      if (mime === 'image/svg+xml' || ext === '.svg') {
        const text = new TextDecoder('utf-8', { fatal: false }).decode(input.bytes)
        if (/<\s*script\b|javascript:|on[a-z]+\s*=|<\s*foreignObject\b/i.test(text)) {
          return { safe: false, reason: 'SVG 含有内嵌脚本或事件处理器，已在沙箱拦截' }
        }
      }

      return { safe: true }
    },

    renderSecurityTxt(input) {
      return [
        `Contact: mailto:${input.contactEmail.trim()}`,
        `Expires: ${input.expiresIso.trim()}`,
        'Preferred-Languages: zh, en',
        `Policy: ${input.policyUrl.trim()}`,
        '',
      ].join('\n')
    },

    auditIncidentRunbooksAndSupplyChain() {
      const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')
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

      return {
        compliant: runbookCount >= 5 && presentGates.length === 3,
        runbookCount,
        supplyChainGates: presentGates,
      }
    },
  }
}
