// RSC 安全纯领域模型：帮助中心指南检索、产品更新日志解析与支持工单校验/时间线/脱敏（严禁标记为客户端模块或包含硬编码色值）。
import { z } from 'zod'
import { analyzeHelpRedaction, HELP_CONTEXT_KEY_RE } from '@/components/ui/help-redaction'

export type HelpWorkbenchLocale = 'zh-CN' | 'en'

export const HELP_GUIDE_CATEGORIES = [
  'task:account_support',
  'task:edit_site',
  'task:bind_domain',
  'task:publish_site',
  'task:manage_products',
  'task:manage_inquiries',
  'task:connect_payments',
  'task:connect_social',
  'wizard:FACTS',
] as const

export type HelpGuideCategoryKey = (typeof HELP_GUIDE_CATEGORIES)[number]

export const CHANGELOG_CATEGORIES = ['all', 'feature', 'improvement', 'fix', 'security', 'release'] as const
export type ChangelogFilterCategory = (typeof CHANGELOG_CATEGORIES)[number]
export type ChangelogEntryCategory = Exclude<ChangelogFilterCategory, 'all'>

export const TICKET_CATEGORIES = ['GENERAL', 'SITE'] as const
export type SupportTicketCategory = (typeof TICKET_CATEGORIES)[number]

export const TICKET_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const
export type SupportTicketPriority = (typeof TICKET_PRIORITIES)[number]

export const TICKET_STATUSES = ['OPEN', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED'] as const
export type SupportTicketStatus = (typeof TICKET_STATUSES)[number]

export type HelpHttpErrorKind = 'login' | 'forbidden' | 'not_found' | 'conflict' | 'invalid_input' | 'unavailable'

export type TicketValidationErrorCode = 'category_invalid' | 'priority_invalid' | 'subject_required' | 'subject_too_long' | 'body_required' | 'body_too_long'

export interface HelpGuideEntry {
  readonly slug: string
  readonly title: string
  readonly bodyMd: string
  readonly publishedAt: string
  readonly categoryKey: string
}

export interface ChangelogFeedEntry {
  readonly slug: string
  readonly title: string
  readonly cleanTitle: string
  readonly bodyMd: string
  readonly publishedAt: string
  readonly version: string
  readonly category: ChangelogEntryCategory
}

export interface SupportTicketListEntry {
  readonly id: string
  readonly subject?: string
  readonly category?: SupportTicketCategory
  readonly priority?: SupportTicketPriority
  readonly status: SupportTicketStatus
  readonly firstResponseDueAt: string | null
  readonly firstRespondedAt: string | null
}

export interface TicketTimelineStep {
  readonly key: 'submitted' | 'first_response' | 'waiting_customer' | 'resolved'
  readonly state: 'completed' | 'current' | 'upcoming'
  readonly timestamp: string | null
}

const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const SLUG_RE = /^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/
const ISO_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/

function isValidStrictIsoTimestamp(val: string): boolean {
  const m = ISO_DATETIME_RE.exec(val)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[4])
  const minute = Number(m[5])
  const second = Number(m[6])
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return false
  const checkUtc = new Date(Date.UTC(year, month - 1, day))
  if (checkUtc.getUTCFullYear() !== year || checkUtc.getUTCMonth() + 1 !== month || checkUtc.getUTCDate() !== day) {
    return false
  }
  return !Number.isNaN(Date.parse(val))
}

const strictIsoDateTimeSchema = z.string().refine(isValidStrictIsoTimestamp, {
  message: 'invalid_calendar_datetime',
})

const nullableIsoDateTimeSchema = strictIsoDateTimeSchema.nullable()

const rawArticleRowSchema = z.strictObject({
  slug: z.string().min(1).max(160).regex(SLUG_RE),
  title: z
    .string()
    .min(1)
    .max(400)
    .refine((v) => v.trim().length > 0),
  bodyMd: z.string(),
  publishedAt: strictIsoDateTimeSchema,
})

const rawGuidesResponseSchema = z.strictObject({
  locale: z.enum(['zh-CN', 'en']),
  items: z.array(rawArticleRowSchema).max(100),
})

const rawChangelogResponseSchema = z.strictObject({
  locale: z.enum(['zh-CN', 'en']),
  items: z
    .array(rawArticleRowSchema)
    .max(50)
    .refine((items) => new Set(items.map((item) => item.slug)).size === items.length),
})

const rawTicketReceiptSchema = z.strictObject({
  id: z.string().regex(UUID_EXACT_RE),
  status: z.enum(TICKET_STATUSES),
})

const rawTicketProgressSchema = z.strictObject({
  status: z.enum(TICKET_STATUSES),
  firstResponseDueAt: nullableIsoDateTimeSchema,
  firstRespondedAt: nullableIsoDateTimeSchema,
})

const rawTicketListItemSchema = z.object({
  id: z.string().regex(UUID_EXACT_RE),
  subject: z.string().min(1).max(200).optional(),
  category: z.enum(TICKET_CATEGORIES).optional(),
  priority: z.enum(TICKET_PRIORITIES).optional(),
  status: z.enum(TICKET_STATUSES),
  firstResponseDueAt: nullableIsoDateTimeSchema.optional(),
  firstRespondedAt: nullableIsoDateTimeSchema.optional(),
})

const rawTicketListResponseSchema = z.object({
  items: z.array(rawTicketListItemSchema).max(100),
})

export function isValidHelpContextKey(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed.length <= 128 && HELP_CONTEXT_KEY_RE.test(trimmed)
}

export function isValidTicketUuid(value: string): boolean {
  return UUID_EXACT_RE.test(value.trim())
}

export function classifyHelpHttpError(status: number): HelpHttpErrorKind {
  if (status === 401) return 'login'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 409) return 'conflict'
  if (status === 400 || status === 413 || status === 415 || status === 422) return 'invalid_input'
  return 'unavailable'
}

/** 彻底剥离可见文案中可能夹带的原始 36 位内部 UUID，防止向用户界面泄露内部标识符。 */
export function stripInternalUuids(text: string, replacement = '[REF]'): string {
  if (!text) return ''
  return text.replace(UUID_GLOBAL_RE, replacement)
}

/** 将工单内部 UUID 转换为简短可读的参考编码（绝不包含原始 36 位 UUID）。 */
export function formatTicketReferenceCode(ticketId: string, ordinal?: number): string {
  const compact = ticketId.replace(/[^0-9a-fA-F]/g, '').toUpperCase()
  const suffix = compact.length >= 6 ? compact.slice(-6) : compact.padStart(6, '0')
  if (typeof ordinal === 'number' && Number.isInteger(ordinal) && ordinal > 0) {
    return `TKT-${String(ordinal).padStart(2, '0')}-${suffix}`
  }
  return `TKT-${suffix}`
}

/** 以固定 UTC 格式渲染经校验的 ISO 时间戳，避免不同时区环境跳变。 */
export function formatUtcDateTime(iso: string): string {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return ''
  return `${parsed.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

export function parseHelpGuidesResponse(
  raw: unknown,
  expectedLocale?: HelpWorkbenchLocale,
  categoryKey: string = 'task:account_support',
): { readonly ok: true; readonly items: readonly HelpGuideEntry[] } | { readonly ok: false } {
  const parsed = rawGuidesResponseSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  if (expectedLocale && parsed.data.locale !== expectedLocale) return { ok: false }

  const items: HelpGuideEntry[] = parsed.data.items.map((row) => ({
    slug: row.slug,
    title: stripInternalUuids(row.title),
    bodyMd: stripInternalUuids(row.bodyMd),
    publishedAt: row.publishedAt,
    categoryKey,
  }))
  return { ok: true, items }
}

export function filterHelpGuides(items: readonly HelpGuideEntry[], filter: { readonly query: string; readonly category?: string }): readonly HelpGuideEntry[] {
  const category = (filter.category ?? '').trim()
  const tokens = filter.query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0)

  return items.filter((item) => {
    if (category && category !== 'ALL' && item.categoryKey !== category) {
      return false
    }
    if (tokens.length === 0) return true
    const haystack = `${item.title}\n${item.bodyMd}\n${item.slug}`.toLowerCase()
    return tokens.every((token) => haystack.includes(token))
  })
}

const TITLE_TAG_RE = /^\s*\[([^\]]+)\]\s*/
const SEMVER_IN_TEXT_RE = /\bv?\d+\.\d+(?:\.\d+)?(?:-[A-Za-z0-9.]+)?\b/i
const SLUG_VER_RE = /\bv-(\d+)-(\d+)(?:-(\d+))?\b/i

export function deriveChangelogMeta(input: { readonly slug: string; readonly title: string; readonly bodyMd: string; readonly publishedAt: string }): {
  readonly version: string
  readonly category: ChangelogEntryCategory
  readonly cleanTitle: string
} {
  const sanitizedTitle = stripInternalUuids(input.title).trim()
  const tagMatch = TITLE_TAG_RE.exec(sanitizedTitle)
  const rawTag = (tagMatch?.[1] ?? '').trim().toLowerCase()
  const slugLower = input.slug.toLowerCase()

  let category: ChangelogEntryCategory = 'release'
  if (rawTag.includes('sec') || rawTag.includes('安全') || slugLower.startsWith('sec-') || slugLower.startsWith('security-')) {
    category = 'security'
  } else if (
    rawTag.includes('fix') ||
    rawTag.includes('bug') ||
    rawTag.includes('hotfix') ||
    rawTag.includes('修复') ||
    slugLower.startsWith('fix-') ||
    slugLower.startsWith('hotfix-')
  ) {
    category = 'fix'
  } else if (rawTag.includes('feat') || rawTag.includes('new') || rawTag.includes('新增') || slugLower.startsWith('feat-')) {
    category = 'feature'
  } else if (
    rawTag.includes('improv') ||
    rawTag.includes('perf') ||
    rawTag.includes('enhance') ||
    rawTag.includes('优化') ||
    slugLower.startsWith('improv-') ||
    slugLower.startsWith('perf-')
  ) {
    category = 'improvement'
  }

  const withoutTag = tagMatch ? sanitizedTitle.slice(tagMatch[0].length).trim() : sanitizedTitle
  const titleVerMatch = SEMVER_IN_TEXT_RE.exec(withoutTag)
  const slugVerMatch = SLUG_VER_RE.exec(input.slug)

  let version = ''
  if (titleVerMatch?.[0]) {
    const rawVer = titleVerMatch[0]
    version = rawVer.toLowerCase().startsWith('v') ? `v${rawVer.slice(1)}` : `v${rawVer}`
  } else if (slugVerMatch) {
    const patch = slugVerMatch[3] ? `.${slugVerMatch[3]}` : '.0'
    version = `v${slugVerMatch[1]}.${slugVerMatch[2]}${patch}`
  } else {
    const datePrefix = input.publishedAt.slice(0, 10).replace(/-/g, '.')
    version = `v${datePrefix}`
  }

  const strippedVerTitle = withoutTag.replace(/^\s*v?\d+\.\d+(?:\.\d+)?(?:-[A-Za-z0-9.]+)?\s*[-:：·]?\s*/i, '').trim()
  const cleanTitle = strippedVerTitle || withoutTag || sanitizedTitle

  return { version, category, cleanTitle }
}

export function parseChangelogResponse(
  raw: unknown,
  expectedLocale?: HelpWorkbenchLocale,
): { readonly ok: true; readonly items: readonly ChangelogFeedEntry[] } | { readonly ok: false } {
  const parsed = rawChangelogResponseSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  if (expectedLocale && parsed.data.locale !== expectedLocale) return { ok: false }

  const items: ChangelogFeedEntry[] = parsed.data.items.map((row) => {
    const cleanBody = stripInternalUuids(row.bodyMd)
    const cleanRawTitle = stripInternalUuids(row.title)
    const meta = deriveChangelogMeta({
      slug: row.slug,
      title: cleanRawTitle,
      bodyMd: cleanBody,
      publishedAt: row.publishedAt,
    })
    return {
      slug: row.slug,
      title: cleanRawTitle,
      cleanTitle: meta.cleanTitle,
      bodyMd: cleanBody,
      publishedAt: row.publishedAt,
      version: meta.version,
      category: meta.category,
    }
  })

  return { ok: true, items }
}

export function filterChangelogEntries(items: readonly ChangelogFeedEntry[], category: string): readonly ChangelogFeedEntry[] {
  if (!category || category === 'all') return items
  return items.filter((item) => item.category === category)
}

export function validateSupportTicketDraft(input: { readonly category: string; readonly priority: string; readonly subject: string; readonly body: string }): {
  readonly valid: boolean
  readonly errors: Partial<Record<'category' | 'priority' | 'subject' | 'body', TicketValidationErrorCode>>
} {
  const errors: Partial<Record<'category' | 'priority' | 'subject' | 'body', TicketValidationErrorCode>> = {}

  if (!TICKET_CATEGORIES.includes(input.category as SupportTicketCategory)) {
    errors.category = 'category_invalid'
  }
  if (!TICKET_PRIORITIES.includes(input.priority as SupportTicketPriority)) {
    errors.priority = 'priority_invalid'
  }

  const trimmedSubject = input.subject.trim()
  if (trimmedSubject.length === 0) {
    errors.subject = 'subject_required'
  } else if (trimmedSubject.length > 200) {
    errors.subject = 'subject_too_long'
  }

  const trimmedBody = input.body.trim()
  if (trimmedBody.length === 0) {
    errors.body = 'body_required'
  } else if (trimmedBody.length > 8000) {
    errors.body = 'body_too_long'
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  }
}

/** 构造严格符合 POST /api/support/tickets z.strictObject 的五键载荷，并在开启脱敏时自动打码敏感片段。 */
export function buildSupportTicketCreatePayload(input: {
  readonly category: SupportTicketCategory
  readonly priority: SupportTicketPriority
  readonly subject: string
  readonly body: string
  readonly idempotencyKey: string
  readonly redactSensitive?: boolean
}): {
  readonly category: SupportTicketCategory
  readonly priority: SupportTicketPriority
  readonly subject: string
  readonly body: string
  readonly idempotencyKey: string
} {
  const shouldRedact = input.redactSensitive !== false
  const trimmedSubject = input.subject.trim()
  const trimmedBody = input.body.trim()
  const finalSubject = shouldRedact ? analyzeHelpRedaction(trimmedSubject).redactedText : trimmedSubject
  const finalBody = shouldRedact ? analyzeHelpRedaction(trimmedBody).redactedText : trimmedBody

  return {
    category: input.category,
    priority: input.priority,
    subject: finalSubject,
    body: finalBody,
    idempotencyKey: input.idempotencyKey.trim(),
  }
}

export function parseSupportTicketReceipt(
  raw: unknown,
): { readonly ok: true; readonly id: string; readonly status: SupportTicketStatus } | { readonly ok: false } {
  const parsed = rawTicketReceiptSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  return { ok: true, id: parsed.data.id, status: parsed.data.status }
}

export function parseSupportTicketListResponse(
  raw: unknown,
): { readonly ok: true; readonly items: readonly SupportTicketListEntry[] } | { readonly ok: false } {
  const parsed = rawTicketListResponseSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  const items: SupportTicketListEntry[] = parsed.data.items.map((item) => ({
    id: item.id,
    subject: item.subject ? stripInternalUuids(item.subject) : undefined,
    category: item.category,
    priority: item.priority,
    status: item.status,
    firstResponseDueAt: item.firstResponseDueAt ?? null,
    firstRespondedAt: item.firstRespondedAt ?? null,
  }))
  return { ok: true, items }
}

export function parseSupportTicketProgressResponse(raw: unknown):
  | {
      readonly ok: true
      readonly status: SupportTicketStatus
      readonly firstResponseDueAt: string | null
      readonly firstRespondedAt: string | null
    }
  | { readonly ok: false } {
  const parsed = rawTicketProgressSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  return {
    ok: true,
    status: parsed.data.status,
    firstResponseDueAt: parsed.data.firstResponseDueAt,
    firstRespondedAt: parsed.data.firstRespondedAt,
  }
}

/** 将工单状态与 SLA 时间戳映射为 4 阶段处理时间线，绝不伪造未发生的响应时间。 */
export function buildTicketTimelineSteps(ticket: {
  readonly status: SupportTicketStatus
  readonly firstResponseDueAt: string | null
  readonly firstRespondedAt: string | null
}): readonly TicketTimelineStep[] {
  const { status, firstResponseDueAt, firstRespondedAt } = ticket
  const hasResponded = Boolean(firstRespondedAt) || status === 'WAITING_CUSTOMER' || status === 'RESOLVED' || status === 'CLOSED'

  if (status === 'RESOLVED' || status === 'CLOSED') {
    return [
      { key: 'submitted', state: 'completed', timestamp: null },
      { key: 'first_response', state: 'completed', timestamp: firstRespondedAt ?? firstResponseDueAt },
      { key: 'waiting_customer', state: 'completed', timestamp: null },
      { key: 'resolved', state: 'completed', timestamp: null },
    ]
  }

  if (status === 'WAITING_CUSTOMER') {
    return [
      { key: 'submitted', state: 'completed', timestamp: null },
      { key: 'first_response', state: 'completed', timestamp: firstRespondedAt ?? firstResponseDueAt },
      { key: 'waiting_customer', state: 'current', timestamp: null },
      { key: 'resolved', state: 'upcoming', timestamp: null },
    ]
  }

  if (hasResponded) {
    return [
      { key: 'submitted', state: 'completed', timestamp: null },
      { key: 'first_response', state: 'completed', timestamp: firstRespondedAt },
      { key: 'waiting_customer', state: 'current', timestamp: null },
      { key: 'resolved', state: 'upcoming', timestamp: null },
    ]
  }

  if (firstResponseDueAt) {
    return [
      { key: 'submitted', state: 'completed', timestamp: null },
      { key: 'first_response', state: 'current', timestamp: firstResponseDueAt },
      { key: 'waiting_customer', state: 'upcoming', timestamp: null },
      { key: 'resolved', state: 'upcoming', timestamp: null },
    ]
  }

  return [
    { key: 'submitted', state: 'current', timestamp: null },
    { key: 'first_response', state: 'upcoming', timestamp: null },
    { key: 'waiting_customer', state: 'upcoming', timestamp: null },
    { key: 'resolved', state: 'upcoming', timestamp: null },
  ]
}
