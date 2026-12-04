// H1-14 双向 PII 脱敏与还原：在个人信息入模前替换为唯一占位符，出模后无损还原。

import type { RedactedPayloadResult, RedactedTextResult, RedactionMap } from './types.ts'

export type PiiKind = 'email' | 'phone' | 'wechat' | 'person_name'

const KIND_TAG: Record<PiiKind, string> = {
  email: 'EMAIL',
  phone: 'PHONE',
  wechat: 'WECHAT',
  person_name: 'PERSON',
}

// 电话类的前向断言放过 JSON 转义序列（\n、\t、\r 里的字母前面是反斜杠）：页面数据序列化后多行文字里的号码也要识别（FU-C3-PUCK-D-GW 审查 C1）
const EXISTING_PLACEHOLDER_RE = /\[\[PII_(?:EMAIL|PHONE|WECHAT|PERSON)_\d+\]\]/g
const FULL_PLACEHOLDER_RE = /^\[\[PII_(?:EMAIL|PHONE|WECHAT|PERSON)_\d+\]\]$/
const EMAIL_RE = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9-])/g
const LABELED_WECHAT_RE = /((?:wechat|微信号?)(?:\s*id)?\s*[:：](?:\s|\\[nrt])*)((?:\+\d{1,3}[ \t-])?[A-Za-z0-9_-][A-Za-z0-9._+-]{2,})/gi
const INTL_PHONE_RE = /(?<!(?<!\\)[A-Za-z0-9_+])\+[1-9]\d{0,2}(?:[ \t.-]?\(?\d{1,12}\)?){1,6}(?![A-Za-z0-9_-])/g
const CN_MOBILE_RE = /(?<!(?<!\\)[A-Za-z0-9_.-])1[3-9]\d(?:[ \t-]?\d{4}){2}(?![A-Za-z0-9_.-])/g
const LOCAL_PHONE_RE = /(?<!(?<!\\)[A-Za-z0-9_.-])(?:\(0\d{1,3}\)[ \t-]?|0\d{1,3}[ \t-])\d{3,4}[ \t-]?\d{4,7}(?![A-Za-z0-9_.-])/g
const LABELED_PHONE_RE = /((?:tel(?:ephone)?|phone|mobile|cell|whatsapp|fax|电话|手机(?:号|号码)?|联系电话|座机)\s*[:：](?:\s|\\[nrt])*)(\+?\d[\d \t().-]{5,18}\d)/gi
const LABELED_PERSON_RE =
  /((?:(?<![A-Za-z0-9_])(?:contact(?:\s+(?:person|name))?|person\s+name|full\s+name|buyer\s+name|customer\s+name|first\s+name|last\s+name|attn)|(?:联系人(?:姓名)?|买家姓名|客户姓名|姓名|收件人|发件人))\s*[:：](?:\s|\\[nrt])*)([\u4e00-\u9fff]{2,6}(?:·[\u4e00-\u9fff]{2,6})?|[A-Za-z][A-Za-z.'-]*(?:[ \t]+(?:[A-Z][A-Za-z.'-]*|bin|binti|al|van|der|de|da|von|la)){0,3})/gi

const NON_VALUE_RE = /^(?:n\/a|na|none|null|nil|undefined|unknown|tbd|-+)$/i
const ISO_DATE_RE = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/

interface RedactionSession {
  readonly existingPlaceholders: Set<string>
  readonly counters: Record<PiiKind, number>
  readonly valueToPlaceholder: Map<string, string>
  readonly placeholderToOriginal: Map<string, string>
  readonly detectedKinds: Set<PiiKind>
}

function createSession(): RedactionSession {
  return {
    existingPlaceholders: new Set<string>(),
    counters: { email: 0, phone: 0, wechat: 0, person_name: 0 },
    valueToPlaceholder: new Map<string, string>(),
    placeholderToOriginal: new Map<string, string>(),
    detectedKinds: new Set<PiiKind>(),
  }
}

function collectExistingPlaceholders(value: unknown, out: Set<string>): void {
  if (typeof value === 'string') {
    EXISTING_PLACEHOLDER_RE.lastIndex = 0
    for (const match of value.matchAll(EXISTING_PLACEHOLDER_RE)) {
      out.add(match[0])
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectExistingPlaceholders(item, out)
    return
  }
  if (isPlainObject(value)) {
    for (const entry of Object.values(value)) collectExistingPlaceholders(entry, out)
  }
}

function allocatePlaceholder(session: RedactionSession, kind: PiiKind, original: string): string {
  const dedupeKey = `${kind}\u0000${original}`
  const existing = session.valueToPlaceholder.get(dedupeKey)
  if (existing !== undefined) return existing

  let candidate = ''
  do {
    session.counters[kind] += 1
    candidate = `[[PII_${KIND_TAG[kind]}_${session.counters[kind]}]]`
  } while (session.existingPlaceholders.has(candidate) || session.placeholderToOriginal.has(candidate))

  session.valueToPlaceholder.set(dedupeKey, candidate)
  session.placeholderToOriginal.set(candidate, original)
  session.detectedKinds.add(kind)
  return candidate
}

function toRedactionMap(session: RedactionSession): RedactionMap {
  return {
    placeholderToOriginal: session.placeholderToOriginal,
    count: session.placeholderToOriginal.size,
    detectedKinds: Array.from(session.detectedKinds),
  }
}

function isValidPhoneDigits(candidate: string): boolean {
  if (ISO_DATE_RE.test(candidate.trim())) return false
  const digits = candidate.replace(/\D/g, '')
  return digits.length >= 7 && digits.length <= 15
}

/** 对单段文本按固定安全顺序脱敏：邮箱 -> 微信标签 -> 电话 -> 联系人姓名标签 */
function redactStringContent(text: string, session: RedactionSession): string {
  if (text.length === 0) return text

  let current = text

  // 1. 邮箱地址
  current = current.replace(EMAIL_RE, (email) => allocatePlaceholder(session, 'email', email))

  // 2. 带微信标签的微信号（保留标签前缀，避免手机号规则抢先切分纯数字微信号）
  current = current.replace(LABELED_WECHAT_RE, (full, prefix: string, value: string) => {
    if (NON_VALUE_RE.test(value)) return full
    return `${prefix}${allocatePlaceholder(session, 'wechat', value)}`
  })

  // 3. 国际电话、国内手机号、区号座机及带电话标签的号码（严格避免误伤产品型号如 VALVE-304）
  current = current.replace(INTL_PHONE_RE, (phone) => (isValidPhoneDigits(phone) ? allocatePlaceholder(session, 'phone', phone) : phone))
  current = current.replace(CN_MOBILE_RE, (phone) => allocatePlaceholder(session, 'phone', phone))
  current = current.replace(LOCAL_PHONE_RE, (phone) => (isValidPhoneDigits(phone) ? allocatePlaceholder(session, 'phone', phone) : phone))
  current = current.replace(LABELED_PHONE_RE, (full, prefix: string, value: string) => {
    if (!isValidPhoneDigits(value)) return full
    return `${prefix}${allocatePlaceholder(session, 'phone', value)}`
  })

  // 4. 中英文联系人姓名标签（保留标签前缀）
  current = current.replace(LABELED_PERSON_RE, (full, prefix: string, value: string) => {
    if (NON_VALUE_RE.test(value)) return full
    return `${prefix}${allocatePlaceholder(session, 'person_name', value)}`
  })

  return current
}

function splitKeyParts(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.toLowerCase())
}

function classifySensitiveKey(key: string): PiiKind | null {
  const parts = splitKeyParts(key)
  if (parts.length === 0) return null
  const joined = parts.join('_')
  const last = parts[parts.length - 1] ?? ''

  if (last === 'email' || last === 'emails' || joined.endsWith('email_address') || joined.endsWith('email_addresses')) {
    return 'email'
  }
  if (
    last === 'phone' ||
    last === 'phones' ||
    last === 'mobile' ||
    last === 'tel' ||
    last === 'telephone' ||
    last === 'whatsapp' ||
    last === 'fax' ||
    joined.endsWith('phone_number') ||
    joined.endsWith('phone_numbers')
  ) {
    return 'phone'
  }
  if (last === 'wechat' || last === 'wx' || joined.endsWith('wechat_id') || joined.endsWith('wx_id')) {
    return 'wechat'
  }
  if (
    joined === 'contact' ||
    joined === 'contacts' ||
    joined.endsWith('contact_name') ||
    joined.endsWith('person_name') ||
    joined.endsWith('full_name') ||
    joined.endsWith('buyer_name') ||
    joined.endsWith('customer_name') ||
    joined.endsWith('contact_person') ||
    joined === 'first_name' ||
    joined === 'last_name'
  ) {
    return 'person_name'
  }
  return null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function redactNode(value: unknown, parentKey: string | undefined, session: RedactionSession): unknown {
  if (typeof value === 'string') {
    const textRedacted = redactStringContent(value, session)
    if (textRedacted !== value) return textRedacted

    if (parentKey !== undefined) {
      const sensitiveKind = classifySensitiveKey(parentKey)
      const trimmed = value.trim()
      if (sensitiveKind !== null && trimmed.length > 0 && !NON_VALUE_RE.test(trimmed) && !FULL_PLACEHOLDER_RE.test(trimmed)) {
        return allocatePlaceholder(session, sensitiveKind, value)
      }
    }
    return value
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactNode(item, parentKey, session))
  }

  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactNode(v, k, session)
    }
    return out
  }

  return value
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildRestoreRegex(map: RedactionMap): RegExp | null {
  if (map.placeholderToOriginal.size === 0) return null
  const placeholders = Array.from(map.placeholderToOriginal.keys()).sort((a, b) => b.length - a.length)
  return new RegExp(placeholders.map(escapeRegExp).join('|'), 'g')
}

function restoreNode(value: unknown, restoreRe: RegExp, map: RedactionMap): unknown {
  if (typeof value === 'string') {
    return value.replace(restoreRe, (placeholder) => map.placeholderToOriginal.get(placeholder) ?? placeholder)
  }
  if (Array.isArray(value)) {
    return value.map((item) => restoreNode(item, restoreRe, map))
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = restoreNode(v, restoreRe, map)
    }
    return out
  }
  return value
}

/** H1-14 文本双向脱敏：提取邮箱、电话、微信号与联系人姓名并替换为占位符 */
export function redactPiiText(text: string): RedactedTextResult {
  const session = createSession()
  collectExistingPlaceholders(text, session.existingPlaceholders)
  const sanitized = redactStringContent(text, session)
  return {
    text: sanitized,
    map: toRedactionMap(session),
  }
}

/** H1-14 载荷递归脱敏：保留所有非字符串字段（数字、布尔、null）与结构，处理文本与敏感键 */
export function redactPiiPayload<T>(payload: T): RedactedPayloadResult<T> {
  const session = createSession()
  collectExistingPlaceholders(payload, session.existingPlaceholders)
  const sanitized = redactNode(payload, undefined, session) as T
  return {
    sanitized,
    map: toRedactionMap(session),
  }
}

/** H1-14 出模文本还原：单遍扫描将占位符精确还原为原始值 */
export function restorePiiText(text: string, map: RedactionMap): string {
  const restoreRe = buildRestoreRegex(map)
  if (restoreRe === null) return text
  return text.replace(restoreRe, (placeholder) => map.placeholderToOriginal.get(placeholder) ?? placeholder)
}

/** H1-14 出模载荷还原：递归还原结构化 JSON 或嵌套载荷中的全部占位符 */
export function restorePiiPayload<T>(payload: T, map: RedactionMap): T {
  const restoreRe = buildRestoreRegex(map)
  if (restoreRe === null) return payload
  return restoreNode(payload, restoreRe, map) as T
}
