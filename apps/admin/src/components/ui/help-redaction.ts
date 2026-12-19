// 提交前敏感片段自动脱敏检测、结构化高亮分段与帮助中心路由上下文映射纯函数模块。

export type RedactionKind = 'email' | 'phone' | 'credential'

const EMAIL_MASK = '[REDACTED_EMAIL]'
const PHONE_MASK = '[REDACTED_PHONE]'
const AUTH_MASK = '[REDACTED_CREDENTIAL]'

export const REDACTION_TOKENS: Readonly<Record<RedactionKind, string>> = {
  email: EMAIL_MASK,
  phone: PHONE_MASK,
  credential: AUTH_MASK,
}

export interface RedactionMatch {
  readonly kind: RedactionKind
  readonly start: number
  readonly end: number
  readonly original: string
  readonly replacement: string
}

export interface RedactionSegment {
  readonly text: string
  readonly redacted: boolean
  readonly kind?: RedactionKind
  readonly replacement?: string
}

export interface RedactionPreview {
  readonly originalText: string
  readonly redactedText: string
  readonly hasRedactions: boolean
  readonly counts: Readonly<Record<RedactionKind, number>>
  readonly matches: readonly RedactionMatch[]
  readonly segments: readonly RedactionSegment[]
}

export const HELP_CONTEXT_KEY_RE = /^(?:task|wizard|blocker):[A-Za-z][A-Za-z0-9_]*(?:[.-][A-Za-z0-9_]+)*$/

const ROUTE_CONTEXT_RULES: readonly { readonly prefix: string; readonly contextKey: string }[] = [
  { prefix: '/site/domains', contextKey: 'task:bind_domain' },
  { prefix: '/site/releases', contextKey: 'task:publish_site' },
  { prefix: '/site', contextKey: 'task:edit_site' },
  { prefix: '/editor', contextKey: 'task:edit_site' },
  { prefix: '/onboarding', contextKey: 'wizard:FACTS' },
  { prefix: '/facts', contextKey: 'wizard:FACTS' },
  { prefix: '/inquiries', contextKey: 'task:manage_inquiries' },
  { prefix: '/live-chat', contextKey: 'task:manage_inquiries' },
  { prefix: '/customers', contextKey: 'task:manage_inquiries' },
  { prefix: '/products', contextKey: 'task:manage_products' },
  { prefix: '/mobile/products', contextKey: 'task:manage_products' },
  { prefix: '/assets', contextKey: 'task:manage_products' },
  { prefix: '/marketing', contextKey: 'task:connect_social' },
  { prefix: '/automation', contextKey: 'task:connect_social' },
  { prefix: '/wallet', contextKey: 'task:connect_payments' },
  { prefix: '/quotes', contextKey: 'task:connect_payments' },
  { prefix: '/mobile/quotes', contextKey: 'task:connect_payments' },
  { prefix: '/seo', contextKey: 'task:configure_seo' },
  { prefix: '/analytics', contextKey: 'task:view_analytics' },
  { prefix: '/mobile/analytics', contextKey: 'task:view_analytics' },
  { prefix: '/settings', contextKey: 'task:account_support' },
]

/** 将后台当前路径映射为符合 GET /api/help/guides 校验规则的上下文键。 */
export function resolveHelpContextKey(currentPath: string, explicitContext?: string): string {
  const candidate = (explicitContext ?? '').trim()
  if (candidate && candidate.length <= 128 && HELP_CONTEXT_KEY_RE.test(candidate)) {
    return candidate
  }
  const cleanPath = (currentPath.split('?')[0] ?? '/').trim() || '/'
  const normalized = cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`
  for (const rule of ROUTE_CONTEXT_RULES) {
    if (normalized === rule.prefix || normalized.startsWith(`${rule.prefix}/`)) {
      return rule.contextKey
    }
  }
  return 'task:account_support'
}

interface TextSpan {
  readonly start: number
  readonly end: number
}

const UUID_SPAN_RE = /\b[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\b/gi
const ISO_DATETIME_SPAN_RE = /\b\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g

const BEARER_VALUE_RE = /(\bBearer[ \t]+)([A-Za-z0-9._~+/=-]{8,})/gi
const LABELED_CREDENTIAL_RE =
  /((?:(?<![A-Za-z0-9_-])(?:api[_-]?key|access[_-]?key|secret(?:[_-]?key)?|client[_-]?secret|(?:auth[_-]?|access[_-]?)?token|pass(?:word|wd)|pwd)|(?:密钥|令牌|口令|密码))\s*[:=：]\s*['"]?)([A-Za-z0-9._~+/=-]{6,})/gi
const URL_PASSWORD_RE = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"`]+:)([^\s/@'"`]{4,})(?=@[^\s/'"`]+)/gi
const PREFIXED_KEY_RE =
  /\b(?:(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9_-]{6,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{12,}|AIza[0-9A-Za-z_-]{16,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/g

const EMAIL_RE = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9-])/g

const INTL_PHONE_RE = /(?<![A-Za-z0-9_+])\+[1-9]\d{0,2}(?:[ \t.-]?\(?\d{1,6}\)?){2,6}(?![A-Za-z0-9_-]|\.\d)/g
const CN_MOBILE_RE = /(?<![A-Za-z0-9_.-])1[3-9]\d(?:[ \t-]?\d{4}){2}(?![A-Za-z0-9_-]|\.\d)/g
const LANDLINE_PHONE_RE = /(?<![A-Za-z0-9_.-])(?:\(0\d{1,3}\)[ \t-]?|0\d{1,3}[ \t-])\d{3,4}[ \t-]?\d{4,8}(?![A-Za-z0-9_-]|\.\d)/g
const LABELED_PHONE_RE =
  /((?:(?<![A-Za-z0-9_])(?:tel(?:ephone)?|phone|mobile|whatsapp|fax)|电话|手机(?:号|号码)?|联系电话|座机)\s*[:：]\s*)(\+?\d[\d \t().-]{5,18}\d)/gi

const PLACEHOLDER_SKIP_RE = /^\[REDACTED_(?:EMAIL|PHONE|CREDENTIAL)\]$/

function collectProtectedSpans(text: string): TextSpan[] {
  const spans: TextSpan[] = []
  for (const re of [UUID_SPAN_RE, ISO_DATETIME_SPAN_RE]) {
    re.lastIndex = 0
    for (const m of text.matchAll(re)) {
      const idx = m.index ?? -1
      if (idx >= 0 && m[0].length > 0) {
        spans.push({ start: idx, end: idx + m[0].length })
      }
    }
  }
  return spans
}

function overlapsAny(start: number, end: number, spans: readonly TextSpan[]): boolean {
  for (const span of spans) {
    if (start < span.end && end > span.start) return true
  }
  return false
}

function isValidPhoneValue(raw: string): boolean {
  const digits = raw.replace(/\D/g, '')
  return digits.length >= 7 && digits.length <= 15
}

/** 分析工单或反馈草稿中的敏感片段，输出脱敏前后文本、计数与结构化高亮分段。 */
export function analyzeHelpRedaction(text: string): RedactionPreview {
  if (!text) {
    return {
      originalText: '',
      redactedText: '',
      hasRedactions: false,
      counts: { email: 0, phone: 0, credential: 0 },
      matches: [],
      segments: [],
    }
  }

  const protectedSpans = collectProtectedSpans(text)
  const candidates: RedactionMatch[] = []

  const pushCandidate = (kind: RedactionKind, start: number, value: string) => {
    if (!value || PLACEHOLDER_SKIP_RE.test(value)) return
    const end = start + value.length
    if (overlapsAny(start, end, protectedSpans)) return
    candidates.push({
      kind,
      start,
      end,
      original: value,
      replacement: REDACTION_TOKENS[kind],
    })
  }

  // 1. 凭据与令牌（Bearer、键值口令/密钥、连接串口令、带前缀 API 密钥）
  for (const re of [BEARER_VALUE_RE, LABELED_CREDENTIAL_RE, URL_PASSWORD_RE]) {
    re.lastIndex = 0
    for (const m of text.matchAll(re)) {
      const prefix = m[1] ?? ''
      const value = m[2] ?? ''
      const idx = m.index ?? -1
      if (idx >= 0 && value) {
        pushCandidate('credential', idx + prefix.length, value)
      }
    }
  }

  PREFIXED_KEY_RE.lastIndex = 0
  for (const m of text.matchAll(PREFIXED_KEY_RE)) {
    const idx = m.index ?? -1
    if (idx >= 0 && m[0]) {
      pushCandidate('credential', idx, m[0])
    }
  }

  // 2. 电子邮箱
  EMAIL_RE.lastIndex = 0
  for (const m of text.matchAll(EMAIL_RE)) {
    const idx = m.index ?? -1
    if (idx >= 0 && m[0]) {
      pushCandidate('email', idx, m[0])
    }
  }

  // 3. 电话号码（国际号码、手机号、区号座机、带标签号码）
  for (const re of [INTL_PHONE_RE, CN_MOBILE_RE, LANDLINE_PHONE_RE]) {
    re.lastIndex = 0
    for (const m of text.matchAll(re)) {
      const idx = m.index ?? -1
      const val = m[0] ?? ''
      if (idx >= 0 && isValidPhoneValue(val)) {
        pushCandidate('phone', idx, val)
      }
    }
  }

  LABELED_PHONE_RE.lastIndex = 0
  for (const m of text.matchAll(LABELED_PHONE_RE)) {
    const prefix = m[1] ?? ''
    const val = m[2] ?? ''
    const idx = m.index ?? -1
    if (idx >= 0 && isValidPhoneValue(val)) {
      pushCandidate('phone', idx + prefix.length, val)
    }
  }

  // 按位置升序去重，同起点保留更长匹配，高优先级类别优先
  const kindOrder: Readonly<Record<RedactionKind, number>> = { credential: 0, email: 1, phone: 2 }
  candidates.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start
    if (b.end !== a.end) return b.end - a.end
    return kindOrder[a.kind] - kindOrder[b.kind]
  })

  const accepted: RedactionMatch[] = []
  let cursor = 0
  for (const item of candidates) {
    if (item.start < cursor) continue
    accepted.push(item)
    cursor = item.end
  }

  if (accepted.length === 0) {
    return {
      originalText: text,
      redactedText: text,
      hasRedactions: false,
      counts: { email: 0, phone: 0, credential: 0 },
      matches: [],
      segments: [{ text, redacted: false }],
    }
  }

  const counts: Record<RedactionKind, number> = { email: 0, phone: 0, credential: 0 }
  const segments: RedactionSegment[] = []
  let redactedOutput = ''
  let pos = 0

  for (const match of accepted) {
    if (match.start > pos) {
      const plain = text.slice(pos, match.start)
      segments.push({ text: plain, redacted: false })
      redactedOutput += plain
    }
    counts[match.kind] += 1
    segments.push({
      text: match.original,
      redacted: true,
      kind: match.kind,
      replacement: match.replacement,
    })
    redactedOutput += match.replacement
    pos = match.end
  }

  if (pos < text.length) {
    const tail = text.slice(pos)
    segments.push({ text: tail, redacted: false })
    redactedOutput += tail
  }

  return {
    originalText: text,
    redactedText: redactedOutput,
    hasRedactions: true,
    counts,
    matches: accepted,
    segments,
  }
}
