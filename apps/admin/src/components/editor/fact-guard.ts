// 编辑器区块属性 $fact 强制绑定守卫与多语解析纯函数（C3 / B2-10 / C5-03）：
// 1. 严禁在区块属性或自由文案中手填未经核实的硬编码数值（产能/年产量/员工数/交期/起订量/质保/面积/技术等级）或认证证书（ISO/CE/UL/RoHS 等）；
// 2. 严格执行 B2-10 UTC 日界：仅 status 为 confirmed/CONFIRMED 且（无期限或 utcToday < validUntil）的事实可绑定与对外渲染；
// 3. 多语种预览按语种实时解析已绑定 $fact 对应语种确认值，缺译、待确认或过期事实均给出诚实状态标记。
import { type FactValue, formatFactValue, type SiteLocale } from '@platform/core'
import enMessages from './editor-block-props-messages.en.json' with { type: 'json' }
import zhMessages from './editor-block-props-messages.zh-CN.json' with { type: 'json' }

export type AdminUiLocale = 'zh-CN' | 'en'

export type FactEffectiveStatus = 'confirmed' | 'pending' | 'rejected' | 'expired'

export type RawFactLedgerStatus = FactEffectiveStatus | 'CONFIRMED' | 'DRAFT' | 'REJECTED' | 'EXPIRED'

export type FactCategory = 'metric' | 'certificate'

export interface FactBindingRef {
  readonly $fact: string
}

export interface EditorFactLedgerEntry {
  readonly id: string
  readonly attributeKey: string
  readonly category: FactCategory
  readonly label: Readonly<Record<AdminUiLocale, string>>
  readonly status: RawFactLedgerStatus
  /** YYYY-MM-DD；null 或缺省表示长期有效。对齐 B2-10：到期当天（utcToday >= validUntil）即视为 expired */
  readonly validUntil?: string | null
  readonly factValue?: FactValue
  readonly localizedValues?: Readonly<Partial<Record<SiteLocale, string>>>
  readonly evidenceSummary?: string
}

export type BlockFieldKind = 'localized-text' | 'fact' | 'text-or-fact'

export interface EditorBlockFieldDefinition {
  readonly key: string
  readonly kind: BlockFieldKind
  readonly label: Readonly<Record<AdminUiLocale, string>>
  readonly hint?: Readonly<Record<AdminUiLocale, string>>
  readonly required?: boolean
  readonly multiline?: boolean
  readonly maxLength?: number
  readonly factCategory?: FactCategory
}

export interface EditorBlockSchema {
  readonly blockId: string
  readonly blockType: string
  readonly title: Readonly<Record<AdminUiLocale, string>>
  readonly fields: readonly EditorBlockFieldDefinition[]
}

export type LocalizedBlockPropsMap = Partial<Record<SiteLocale, Record<string, unknown>>>

export type HardcodedClaimKind = 'certificate_claim' | 'numeric_claim'

export interface DetectedHardcodedClaim {
  readonly kind: HardcodedClaimKind
  readonly matched: string
}

export interface FieldValidationResult {
  readonly valid: boolean
  readonly code: 'ok' | 'required_text' | 'max_length_exceeded' | 'hardcoded_claim_blocked' | 'fact_binding_required' | 'fact_not_bindable'
  readonly claims: readonly DetectedHardcodedClaim[]
  readonly message: string | null
}

export type ResolvedPreviewFieldState =
  | { readonly status: 'ready'; readonly text: string; readonly source: 'text' | 'fact'; readonly factId?: string }
  | { readonly status: 'missing_translation'; readonly source: 'text' | 'fact'; readonly factId?: string }
  | { readonly status: 'unconfirmed_fact'; readonly factId?: string }
  | { readonly status: 'expired_fact'; readonly factId: string }
  | { readonly status: 'claim_blocked'; readonly claims: readonly DetectedHardcodedClaim[] }

export type EditorBlockPropsMessages = typeof zhMessages

export function getEditorBlockPropsMessages(locale: AdminUiLocale): EditorBlockPropsMessages {
  return locale === 'en' ? enMessages : zhMessages
}

export function getLocalizedSiteLocaleName(siteLocale: SiteLocale, adminLocale: AdminUiLocale): string {
  const dict = getEditorBlockPropsMessages(adminLocale).locales as Record<string, string>
  return dict[siteLocale] ?? siteLocale
}

const FACT_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const isRealIsoDate = (s: unknown): s is string => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const parsed = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === s
}

export function isFactBindingRef(value: unknown): value is FactBindingRef {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== 1 || keys[0] !== '$fact') return false
  const id = (value as { $fact?: unknown }).$fact
  return typeof id === 'string' && FACT_KEY_RE.test(id)
}

export function createFactBindingRef(factId: string): FactBindingRef {
  const trimmed = factId.trim()
  if (!FACT_KEY_RE.test(trimmed)) {
    throw new Error('Invalid fact identifier')
  }
  return { $fact: UUID_RE.test(trimmed) ? trimmed.toLowerCase() : trimmed }
}

/**
 * 计算事实条目在指定 UTC 日期的生效状态（B2-10：到期当天起算 expired，失败关闭）。
 */
export function resolveFactEffectiveStatus(entry: Pick<EditorFactLedgerEntry, 'status' | 'validUntil'>, utcToday: string): FactEffectiveStatus {
  const raw = entry.status
  if (raw === 'rejected' || raw === 'REJECTED') return 'rejected'
  if (raw === 'expired' || raw === 'EXPIRED') return 'expired'
  if (raw === 'pending' || raw === 'DRAFT') return 'pending'
  if (raw !== 'confirmed' && raw !== 'CONFIRMED') return 'pending'

  if (!isRealIsoDate(utcToday)) return 'expired'
  if (entry.validUntil === undefined || entry.validUntil === null) return 'confirmed'
  if (!isRealIsoDate(entry.validUntil)) return 'expired'
  return utcToday < entry.validUntil ? 'confirmed' : 'expired'
}

export function isFactBindable(entry: Pick<EditorFactLedgerEntry, 'status' | 'validUntil'>, utcToday: string): boolean {
  return resolveFactEffectiveStatus(entry, utcToday) === 'confirmed'
}

// ---------------------------------------------------------------- 硬编码数值/证书声明确定性扫描

const CERTIFICATE_CLAIM_PATTERNS: readonly RegExp[] = [
  /\bISO\s*\d{4,5}(?:[:-]\d+)?\b/gi,
  /\bIATF\s*16949\b/gi,
  /\b(?:CE(?:\s+(?:certified|marked|approved|certificate|compliance))?|UL(?:\s+(?:Listed|Recognized|Certified)|\s*\d{3,5})?|cUL(?:us)?|ETL(?:\s+Listed)?|RoHS|REACH|FCC|FDA|UKCA|RCM|SAA|PSE|CCC|BSCI|SEDEX|SMETA|SA\s*8000|TUV|TÜV|SGS|DLC(?:\s+Premium)?|Energy\s+Star|(?:IEC|EN)\s*\d{4,6})\b/g,
  /(?:通过|获得|具备|持有)\s*[A-Za-z0-9-]{2,20}\s*(?:认证|体系认证|证书)/g,
  /(?:证书编号|认证编号|专利号)\s*[:：#]?\s*[A-Za-z0-9-]{3,}/g,
]

const NUMERIC_CLAIM_PATTERNS: readonly RegExp[] = [
  /\b\d+(?:,\d{3})*(?:\.\d+)?\s*\+?\s*(?:pcs|pieces?|units?|sets?|tons?|mt|kg|g|lbs?|sqm|sq\.?\s*m|m2|m²|ft2|kw|w|v|mah|lm|lumens?)(?:\s*\/\s*(?:month|mo|year|yr|day|week|hr|hour))?\b/gi,
  /\b\d+(?:,\d{3})*\s*\+?\s*(?:-\s*\d+\s*)?(?:years?|yrs?|months?|days?|hours?|hrs?)(?:\s+(?:of\s+)?(?:experience|warranty|guarantee|lead\s*time|delivery|manufacturing|production|history))?\b/gi,
  /\b(?:MOQ|min(?:imum)?\s+order(?:\s+quantity)?|lead\s+time|delivery\s+time|founded\s+in|established\s+in|since)\s*[:：]?\s*\d[\d,.\s-]*/gi,
  /\b\d+(?:,\d{3})*\s*\+?\s*(?:employees?|workers?|engineers?|staff|production\s+lines?|assembly\s+lines?|factories)\b/gi,
  /\b(?:IP[0-9X]{2}|IK[0-9]{2}|CRI\s*(?:>=?|≥)?\s*\d+|Ra\s*(?:>=?|≥)?\s*\d+)\b/gi,
  /\b\d+(?:\.\d+)?%/g,
  /(?:月产|年产|日产|产能|产量|起订量|最小起订量|交期|交货期|质保|保修|保固|工厂面积|厂房面积|占地|成立于|始于)\s*[:：约为达]?\s*\d[\d,.]*\s*(?:万|千|百)?\s*[件套台吨平米平方米㎡天日年个月小时人条线%]*/g,
  /\d[\d,.]*\s*\+?\s*(?:万|千)?\s*(?:件|套|台|吨|平米|平方米|㎡|条产线|条生产线|名员工|名工人|名工程师|人)(?:\s*\/\s*(?:月|年|日|天))?/g,
  /\d+\s*\+?\s*(?:年|余年|多年)(?:以上)?(?:行业|生产|制造|出口|外贸|研发|质保|保修)?(?:经验|历史|历程|品质|保障)?/g,
]

export function inspectTextForHardcodedClaims(text: string): DetectedHardcodedClaim[] {
  if (!text || text.trim().length === 0) return []
  const out: DetectedHardcodedClaim[] = []
  const seen = new Set<string>()

  const collect = (patterns: readonly RegExp[], kind: HardcodedClaimKind): void => {
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        const hit = match[0]?.trim()
        if (!hit) continue
        const dedupeKey = `${kind}:${hit.toLowerCase()}`
        if (seen.has(dedupeKey)) continue
        seen.add(dedupeKey)
        out.push({ kind, matched: hit })
      }
    }
  }

  collect(CERTIFICATE_CLAIM_PATTERNS, 'certificate_claim')
  collect(NUMERIC_CLAIM_PATTERNS, 'numeric_claim')
  return out
}

export function validateBlockFieldValue(params: {
  readonly field: EditorBlockFieldDefinition
  readonly value: unknown
  readonly factsById: ReadonlyMap<string, EditorFactLedgerEntry>
  readonly utcToday: string
  readonly adminLocale: AdminUiLocale
}): FieldValidationResult {
  const { field, value, factsById, utcToday, adminLocale } = params
  const copy = getEditorBlockPropsMessages(adminLocale).errors

  if (isFactBindingRef(value)) {
    if (field.kind === 'localized-text') {
      return {
        valid: false,
        code: 'fact_not_bindable',
        claims: [],
        message: copy.factNotBindable,
      }
    }
    const entry = factsById.get(value.$fact)
    if (!entry || !isFactBindable(entry, utcToday)) {
      return {
        valid: false,
        code: 'fact_not_bindable',
        claims: [],
        message: copy.factNotBindable,
      }
    }
    if (field.factCategory && entry.category !== field.factCategory) {
      return {
        valid: false,
        code: 'fact_not_bindable',
        claims: [],
        message: copy.factNotBindable,
      }
    }
    return { valid: true, code: 'ok', claims: [], message: null }
  }

  if (field.kind === 'fact') {
    if (typeof value === 'string' && value.trim().length > 0) {
      const detected = inspectTextForHardcodedClaims(value)
      return {
        valid: false,
        code: 'hardcoded_claim_blocked',
        claims: detected.length > 0 ? detected : [{ kind: 'numeric_claim', matched: value.trim() }],
        message: copy.hardcodedClaimBlocked,
      }
    }
    if (field.required !== false) {
      return {
        valid: false,
        code: 'fact_binding_required',
        claims: [],
        message: copy.factBindingRequired,
      }
    }
    return { valid: true, code: 'ok', claims: [], message: null }
  }

  const text = typeof value === 'string' ? value : ''
  const claims = inspectTextForHardcodedClaims(text)
  if (claims.length > 0) {
    return {
      valid: false,
      code: 'hardcoded_claim_blocked',
      claims,
      message: copy.hardcodedClaimBlocked,
    }
  }

  if (typeof field.maxLength === 'number' && text.length > field.maxLength) {
    return {
      valid: false,
      code: 'max_length_exceeded',
      claims: [],
      message: copy.maxLengthExceeded,
    }
  }

  if (field.required && text.trim().length === 0) {
    return {
      valid: false,
      code: 'required_text',
      claims: [],
      message: copy.requiredText,
    }
  }

  return { valid: true, code: 'ok', claims: [], message: null }
}

export function formatConfirmedFactForLocale(entry: EditorFactLedgerEntry, targetLocale: SiteLocale): string | null {
  const localized = entry.localizedValues?.[targetLocale]
  if (typeof localized === 'string' && localized.trim().length > 0) {
    return localized
  }
  if (entry.factValue) {
    if (entry.factValue.t !== 'text') {
      try {
        return formatFactValue(entry.factValue, targetLocale)
      } catch {
        return formatFactValue(entry.factValue, 'en')
      }
    }
    const hasLocalizedMap = entry.localizedValues !== undefined && Object.keys(entry.localizedValues).length > 0
    if (!hasLocalizedMap && (!entry.factValue.lang || entry.factValue.lang === targetLocale)) {
      return entry.factValue.text
    }
  }
  return null
}

export function resolveBlockFieldPreview(params: {
  readonly field: EditorBlockFieldDefinition
  readonly localeProps: Record<string, unknown> | undefined
  readonly targetLocale: SiteLocale
  readonly factsById: ReadonlyMap<string, EditorFactLedgerEntry>
  readonly utcToday: string
}): ResolvedPreviewFieldState {
  const { field, localeProps, targetLocale, factsById, utcToday } = params
  const raw = localeProps?.[field.key]

  if (isFactBindingRef(raw)) {
    const entry = factsById.get(raw.$fact)
    if (!entry) {
      return { status: 'unconfirmed_fact', factId: raw.$fact }
    }
    const eff = resolveFactEffectiveStatus(entry, utcToday)
    if (eff === 'expired') {
      return { status: 'expired_fact', factId: entry.id }
    }
    if (eff !== 'confirmed') {
      return { status: 'unconfirmed_fact', factId: entry.id }
    }
    const formatted = formatConfirmedFactForLocale(entry, targetLocale)
    if (formatted !== null) {
      return { status: 'ready', text: formatted, source: 'fact', factId: entry.id }
    }
    return { status: 'missing_translation', source: 'fact', factId: entry.id }
  }

  if (typeof raw === 'string') {
    if (raw.trim().length === 0) {
      return field.kind === 'fact' ? { status: 'unconfirmed_fact' } : { status: 'missing_translation', source: 'text' }
    }
    const claims = inspectTextForHardcodedClaims(raw)
    if (claims.length > 0 || field.kind === 'fact') {
      return {
        status: 'claim_blocked',
        claims: claims.length > 0 ? claims : [{ kind: 'numeric_claim', matched: raw.trim() }],
      }
    }
    return { status: 'ready', text: raw, source: 'text' }
  }

  if (field.kind === 'fact') {
    return { status: 'unconfirmed_fact' }
  }
  return { status: 'missing_translation', source: 'text' }
}
