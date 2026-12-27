// H1-14 双向 PII 脱敏与还原：在个人信息入模前替换为唯一占位符，出模后无损还原。

import type { RedactedPayloadResult, RedactedTextResult, RedactionMap } from './types.ts'

export type PiiKind = 'email' | 'phone' | 'wechat' | 'person_name'

const KIND_TAG: Record<PiiKind, string> = {
  email: 'EMAIL',
  phone: 'PHONE',
  wechat: 'WECHAT',
  person_name: 'PERSON',
}

const EXISTING_PLACEHOLDER_RE = /\[\[PII_(?:EMAIL|PHONE|WECHAT|PERSON)_\d+\]\]/g
const FULL_PLACEHOLDER_RE = /^\[\[PII_(?:EMAIL|PHONE|WECHAT|PERSON)_\d+\]\]$/
const EMAIL_RE = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9-])/g
const LABELED_WECHAT_RE = /((?:wechat|微信号?)(?:\s*id)?\s*[:：]\s*)((?:\+\d{1,3}[ \t-])?[A-Za-z0-9_-][A-Za-z0-9._+-]{2,})/gi
// Spaces (also non-breaking), dots, hyphens, dashes and the slash that may stand between the parts of a number
const PHONE_SEP = '[ \\t\\u00a0\\u202f./\\u2010-\\u2014-]'
// "+60", "+ 60", "(+60) 12" or "0060 "; without a plus it must not start inside a part number or a figure
const INTL_PREFIX =
  '(?:\\([+＋][ \\u00a0]?[1-9]\\d{0,3}\\)[ \\u00a0]?\\d{1,12}|(?<![+＋])[+＋][ \\u00a0]?[1-9]\\d{0,14}|(?<![.,/-])00[1-9]\\d{0,3}(?=[ \\u00a0-]))'
const INTL_PHONE_RE = new RegExp(`(?<![A-Za-z0-9_])${INTL_PREFIX}(?:(?:${PHONE_SEP}\\(?|\\()\\d{1,12}(?:\\)\\d{0,12})?){0,6}(?![A-Za-z0-9_-])`, 'g')
const CN_MOBILE_RE = /(?<![A-Za-z0-9_.-])1[3-9]\d(?:[ \t-]?\d{4}){2}(?![A-Za-z0-9_-]|\.[A-Za-z0-9])/g
const LOCAL_PHONE_RE = /(?<![A-Za-z0-9_.-])(?:\(0\d{1,3}\)[ \t-]?|0\d{1,3}[ \t-])\d{3,4}[ \t-]?\d{4,7}(?![A-Za-z0-9_.-])/g
const LABELED_PHONE_RE = /((?:tel(?:ephone)?|phone|mobile|cell|whatsapp|fax|电话|手机(?:号|号码)?|联系电话|座机)\s*[:：]\s*)(\+?\d[\d \t().-]{5,18}\d)/gi
// No `\s*` may follow another directly in these: on long runs of spaces that takes quadratic time
const WA_LINK_RE = /((?:wa\.me\/|whatsapp\.com\/send\/?\?phone=))(\d{7,15})(?!\d)/gi
const BARE_WHATSAPP_RE = /(whatsapp\s*(?:(?:number|no\.?)\s*)?(?:[:：]\s*)?(?:(?:改成|改为|换成|to)\s*)?)(\+?\d[\d ().-]{5,18}\d)(?!\d)/gi
const US_PHONE_RE = /(?<![A-Za-z0-9_.-])(?:\([2-9]\d{2}\)[ \t-]?|[2-9]\d{2}-)[2-9]\d{2}-\d{4}(?![A-Za-z0-9_-]|\.\d)/g
// Without a colon only a value holding a digit or "_" is taken, so "WeChat ID support" stays as it is
const BARE_WECHAT_RE = /((?:wechat\s+id|微信号?)\s*(?:(?:改成|改为|换成|to)\s*)?)((?=[A-Za-z0-9_-]*[\d_])[A-Za-z][A-Za-z0-9_-]{5,19})(?![A-Za-z0-9_-])/gi

// Latin letters with or without accents, precomposed or written with combining marks
const LETTER = '[\\p{Script=Latin}\\p{M}]'
const NAME_CHAR = "[\\p{Script=Latin}\\p{M}.'’-]"
const CAPITAL = '(?=\\p{Lu})\\p{Script=Latin}'

// The label ignores case, the name after it does not: otherwise any lower-case sentence reads as a name
const PERSON_LABEL_RE = new RegExp(
  `(?:(?<![\\p{Script=Latin}\\p{M}0-9_])(?:contact(?:\\s+(?:person|name))?|person\\s+name|full\\s+name|buyer\\s+name|customer\\s+name|first\\s+name|last\\s+name|attn|ansprechpartner|nama|${'người\\s+liên\\s+hệ'.normalize('NFC')}|${'người\\s+liên\\s+hệ'.normalize('NFD')}|contacto|nombre)|(?:联系人(?:姓名)?|买家姓名|客户姓名|姓名|收件人|发件人))\\s*[:：]\\s*`,
  'giu',
)
const CHANGE_ZH = '改成|改为|换成|换为|变成'
// Lower-case words that follow or replace a name in a sentence without being part of one
const NOT_NAME = `(?:our|the|us|your|a|this|that|we|you|to|into|with|and|or|for|at|on|in|of|by|via|from|if|is|as|about|regarding|re|today|tomorrow|tonight|now|please|pls|directly|before|after|instead|when|who)(?!${LETTER})`
const CJK_NAME = `(?:[\\u4e00-\\u9fff]{2,6}?(?=${CHANGE_ZH}|[^\\u4e00-\\u9fff]|$)|[\\u4e00-\\u9fff]{2,6})(?:·[\\u4e00-\\u9fff]{2,6})?`
const CAPITAL_NAME = `${CAPITAL}${NAME_CHAR}*(?:[ \\t]+(?:${CAPITAL}${NAME_CHAR}*|bin|binti|al|van|der|de|da|von|la)(?!${LETTER})){0,3}`
const LOWER_NAME = `(?!${NOT_NAME})(?=\\p{Ll})\\p{Script=Latin}${NAME_CHAR}*(?:[ \\t]+(?!${NOT_NAME})\\p{Script=Latin}${NAME_CHAR}*){0,3}`
const NAME_RE = new RegExp(`${CJK_NAME}|${CAPITAL_NAME}|${LOWER_NAME}`, 'yu')
const LEAD_RE = new RegExp(`(?:${NOT_NAME}|my)[ \\t]+(?:[\\p{Ll}\\p{M}]+[ \\t]+){0,3}(?=\\p{Lu})`, 'yu')
const NAME_CHANGE_RE = new RegExp(`\\s*(?:${CHANGE_ZH})\\s*|[ \\t]+(?:to|into|with|and|or|und|oder|dan)[ \\t]+|[ \\t]*&[ \\t]*`, 'y')
// "Ann, Bob": further names in a list; a word before a colon is the next label, not a name
const LIST_SEP_RE = /[ \t]*,[ \t]*(?:(?:and|or|und|oder|dan)[ \t]+|&[ \t]*)?/y
const LISTED_NAME_RE = new RegExp(`${CAPITAL_NAME}(?!${NAME_CHAR}|[ \\t]*[:：])`, 'yu')
// "Silver alloy": one capitalised word that runs on into ordinary lower-case words
const MATERIAL_RE = /^(?:Silver|Gold|Copper|Brass|Bronze|Nickel|Tin|Zinc|Tungsten|Palladium|Platinum|Steel|Stainless|Carbon|Phosphor|Beryllium)$/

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
  // Without a plus, a leading "00" needs a whole international number behind it
  if (candidate.startsWith('00') && digits.length < 11) return false
  return digits.length >= 7 && digits.length <= 15
}

function matchAt(re: RegExp, text: string, index: number): string | undefined {
  re.lastIndex = index
  return re.exec(text)?.[0]
}

/** 联系人标签后的姓名换成占位符；“把联系人：张三改成李四”里的新旧姓名各用一个，指令本身保持可读 */
function redactLabeledNames(text: string, session: RedactionSession): string {
  let out = ''
  let done = 0
  for (const label of text.matchAll(PERSON_LABEL_RE)) {
    let start = label.index + label[0].length
    if (start < done) continue
    start += matchAt(LEAD_RE, text, start)?.length ?? 0
    let name = matchAt(NAME_RE, text, start)
    if (name === undefined || NON_VALUE_RE.test(name)) continue
    let end = start + name.length
    for (let sep = matchAt(LIST_SEP_RE, text, end); sep !== undefined; sep = matchAt(LIST_SEP_RE, text, end)) {
      const listed = matchAt(LISTED_NAME_RE, text, end + sep.length)
      if (listed === undefined || NON_VALUE_RE.test(listed)) break
      out += text.slice(done, start) + allocatePlaceholder(session, 'person_name', name)
      done = end
      start = end + sep.length
      name = listed
      end = start + name.length
    }
    const change = matchAt(NAME_CHANGE_RE, text, end)
    let next = change === undefined ? undefined : matchAt(NAME_RE, text, end + change.length)
    // After an English "to" lower-case words are a new name only if the old one was lower case too, or nothing follows
    if (next !== undefined && /^\p{Ll}/u.test(next) && /^[ \t]*[a-z&]/.test(change ?? '') && !/^\p{Ll}/u.test(name)) {
      if (!/^[ \t]*(?:[^\p{Script=Latin} \t]|$)/u.test(text.slice(end + (change ?? '').length + next.length))) next = undefined
    }
    if (next === undefined && /^contact\s*[:：]/i.test(label[0]) && MATERIAL_RE.test(name) && /^[ \t]+\p{Ll}/u.test(text.slice(end, end + 9))) continue
    out += text.slice(done, start) + allocatePlaceholder(session, 'person_name', name)
    done = end
    if (next !== undefined) {
      out += change + allocatePlaceholder(session, 'person_name', next)
      done = end + (change ?? '').length + next.length
    }
  }
  return out + text.slice(done)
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
  current = current.replace(BARE_WECHAT_RE, (_full, prefix: string, value: string) => `${prefix}${allocatePlaceholder(session, 'wechat', value)}`)

  // 3. 国际电话、国内手机号、区号座机及带电话标签的号码（严格避免误伤产品型号如 VALVE-304）
  current = current.replace(INTL_PHONE_RE, (phone) => (isValidPhoneDigits(phone) ? allocatePlaceholder(session, 'phone', phone) : phone))
  current = current.replace(CN_MOBILE_RE, (phone) => allocatePlaceholder(session, 'phone', phone))
  current = current.replace(LOCAL_PHONE_RE, (phone) => (isValidPhoneDigits(phone) ? allocatePlaceholder(session, 'phone', phone) : phone))
  current = current.replace(LABELED_PHONE_RE, (full, prefix: string, value: string) => {
    // "Cell: 18650-3000" is a battery cell, not a telephone
    if (!isValidPhoneDigits(value) || (/^cell/i.test(prefix) && /^[1-4]\d{3}0-\d{4}$/.test(value))) return full
    return `${prefix}${allocatePlaceholder(session, 'phone', value)}`
  })

  // wa.me 链接、不带冒号的 WhatsApp 号码与北美号码
  for (const re of [WA_LINK_RE, BARE_WHATSAPP_RE]) {
    current = current.replace(re, (full, prefix: string, value: string) =>
      isValidPhoneDigits(value) ? `${prefix}${allocatePlaceholder(session, 'phone', value)}` : full,
    )
  }
  current = current.replace(US_PHONE_RE, (phone) => allocatePlaceholder(session, 'phone', phone))

  // 4. 中英文联系人姓名标签（保留标签前缀）
  return redactLabeledNames(current, session)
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
