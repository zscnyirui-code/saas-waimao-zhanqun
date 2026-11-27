// I3 不可篡改 SHA-256 哈希链审计日志：只增不改、深度冻结防运行时篡改、自动剥离/脱敏 PII 与密钥（I3-01 ~ I3-06）。

import { createHash, randomUUID } from 'node:crypto'
import type { AuditEntry, ImmutableAuditLedger, ImmutableAuditRecord } from './types.ts'

const GENESIS_HASH = '0'.repeat(64)
const REDACTED_VALUE = '[REDACTED]'
const REDACTED_EMAIL = '[EMAIL_REDACTED]'
const REDACTED_PHONE = '[PHONE_REDACTED]'

/** 敏感字段键名匹配：命中时直接替换为脱敏标记，绝不保存明文凭据或个人联系方式（I3-06） */
const SENSITIVE_KEY_PATTERN =
  /(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|authorization|cookie|email|phone|mobile|telephone)/i

const EMAIL_IN_TEXT_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g
const INTL_PHONE_PATTERN = /\+\d{1,4}[\s.-]?(?:\(?\d{2,4}\)?[\s.-]?)?\d{3,4}[\s.-]?\d{3,4}(?:[\s.-]?\d{2,4})?/g
const STANDARD_PHONE_PATTERN = /\b(?:\(\d{3}\)\s*|\d{3}[-.])\d{3}[-.]\d{4}\b/g
const CN_MOBILE_PATTERN = /\b1[3-9]\d{9}\b/g
const BEARER_IN_TEXT_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/gi

function sanitizeString(value: string): string {
  return value
    .replace(EMAIL_IN_TEXT_PATTERN, REDACTED_EMAIL)
    .replace(INTL_PHONE_PATTERN, REDACTED_PHONE)
    .replace(STANDARD_PHONE_PATTERN, REDACTED_PHONE)
    .replace(CN_MOBILE_PATTERN, REDACTED_PHONE)
    .replace(BEARER_IN_TEXT_PATTERN, `Bearer ${REDACTED_VALUE}`)
}

function sanitizeMetadataValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return sanitizeString(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) return value.toISOString()

  if (typeof value !== 'object') return String(value)
  if (seen.has(value)) return '[CIRCULAR]'
  seen.add(value)

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeMetadataValue(item, seen))
  }

  const out: Record<string, unknown> = {}
  for (const [key, nested] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = REDACTED_VALUE
      continue
    }
    out[key] = sanitizeMetadataValue(nested, seen)
  }
  return out
}

function sanitizeMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!metadata) return {}
  const sanitized = sanitizeMetadataValue(metadata, new WeakSet<object>())
  return typeof sanitized === 'object' && sanitized !== null && !Array.isArray(sanitized) ? (sanitized as Record<string, unknown>) : {}
}

/** 深度冻结对象及其全部嵌套数组/子对象，防止运行时任何字段被篡改（I3-03） */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (!Object.isFrozen(value)) {
    Object.freeze(value)
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item)
    }
  } else {
    for (const nested of Object.values(value)) {
      deepFreeze(nested)
    }
  }
  return value
}

/** 对对象键排序生成规范化 JSON，确保同一审计载荷在任何运行时下产生一致的 SHA-256 摘要 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
}

function computeEntryHash(payload: Omit<ImmutableAuditRecord, 'entryHash'>): string {
  return createHash('sha256').update(canonicalJson(payload)).digest('hex')
}

/**
 * 创建 I3 不可篡改哈希链审计账本。
 * 每条记录关联前序记录的 SHA-256 摘要，首条以 64 个 '0' 作为创世哈希。
 */
export function createImmutableAuditLedger(opts?: { now?: () => Date }): ImmutableAuditLedger {
  const now = opts?.now ?? (() => new Date())
  const records: ImmutableAuditRecord[] = []

  return {
    async record(entry: AuditEntry): Promise<void> {
      const seq = records.length + 1
      const lastRecord = records[records.length - 1]
      const prevHash = lastRecord ? lastRecord.entryHash : GENESIS_HASH
      const safeMetadata = deepFreeze(sanitizeMetadata(entry.metadata))

      const baseRecord: Omit<ImmutableAuditRecord, 'entryHash'> = {
        seq,
        id: randomUUID(),
        tenantId: entry.tenantId,
        actorKind: entry.actor.type,
        actorId: entry.actor.id ?? entry.actor.type,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        createdAtIso: now().toISOString(),
        prevHash,
        safeMetadata,
      }

      const fullRecord = deepFreeze({
        ...baseRecord,
        entryHash: computeEntryHash(baseRecord),
      })

      records.push(fullRecord)
    },

    queryForTenant(tenantId: string): readonly ImmutableAuditRecord[] {
      return deepFreeze(records.filter((record) => record.tenantId === tenantId))
    },

    exportDailyDigest(datePrefix: string): { readonly date: string; readonly count: number; readonly tipHash: string } {
      const matched = records.filter((record) => record.createdAtIso.startsWith(datePrefix))
      const lastMatched = matched[matched.length - 1]
      return {
        date: datePrefix,
        count: matched.length,
        tipHash: lastMatched ? lastMatched.entryHash : GENESIS_HASH,
      }
    },

    verifyChainIntegrity(): { readonly intact: boolean; readonly totalRecords: number; readonly brokenAtSeq: number | null } {
      let expectedPrevHash = GENESIS_HASH
      for (let idx = 0; idx < records.length; idx += 1) {
        const record = records[idx]
        if (!record) continue
        const expectedSeq = idx + 1
        if (record.seq !== expectedSeq || record.prevHash !== expectedPrevHash) {
          return {
            intact: false,
            totalRecords: records.length,
            brokenAtSeq: record.seq,
          }
        }
        const { entryHash, ...rest } = record
        if (computeEntryHash(rest) !== entryHash) {
          return {
            intact: false,
            totalRecords: records.length,
            brokenAtSeq: record.seq,
          }
        }
        expectedPrevHash = entryHash
      }

      return {
        intact: true,
        totalRecords: records.length,
        brokenAtSeq: null,
      }
    },

    allRecordsReadonly(): readonly ImmutableAuditRecord[] {
      return Object.freeze([...records])
    },
  }
}
