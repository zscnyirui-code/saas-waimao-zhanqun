// ADM-SEO-META-REDIRECT-API：SEO 逐页 meta 与站内 301 重定向输入校验与成环检测。
import { z } from 'zod'

export const SEO_LOCALES = ['en', 'zh-CN', 'zh-TW'] as const
export type SeoLocale = (typeof SEO_LOCALES)[number]

export const SEO_TITLE_MAX_CHARS = 60
export const SEO_DESCRIPTION_MAX_CHARS = 160
export const SEO_TITLE_TEMPLATE_MAX_CHARS = 80
export const REDIRECT_PATH_MAX_CHARS = 2000
export const REDIRECT_MAX_RULES = 500
export const MAX_REDIRECT_HOPS = 12

const DANGEROUS_PROTOCOL_RE = /^(?:javascript|data|vbscript|file|ftp|mailto|tel|blob|about):/i
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const VALID_PATHNAME_CHARS_RE = /^\/[A-Za-z0-9._~%/-]*$/
const VALID_QUERY_CHARS_RE = /^[A-Za-z0-9._~%&=-]*$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type RedirectValidationErrorCode =
  | 'EMPTY_SOURCE'
  | 'EMPTY_TARGET'
  | 'INVALID_SOURCE_PATH'
  | 'INVALID_TARGET_PATH'
  | 'ILLEGAL_PROTOCOL'
  | 'OPEN_REDIRECT'
  | 'SELF_REDIRECT'
  | 'DUPLICATE_SOURCE'
  | 'CYCLE_DETECTED'

export const ALLOWED_ROBOTS_VALUES = ['index, follow', 'noindex, follow', 'index, nofollow', 'noindex, nofollow'] as const
export type RobotsDirective = (typeof ALLOWED_ROBOTS_VALUES)[number]

function stripAsciiControlAndSpace(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code > 0x20 && code !== 0x7f) out += value[i]
  }
  return out
}

function hasAsciiControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x20 || code === 0x7f) return true
  }
  return false
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

export function normalizeSafePath(
  raw: string,
  options: { readonly allowQuery: boolean; readonly role: 'source' | 'target' | 'canonical' },
): { ok: true; path: string } | { ok: false; errorCode: RedirectValidationErrorCode } {
  const emptyCode: RedirectValidationErrorCode = options.role === 'source' ? 'EMPTY_SOURCE' : 'EMPTY_TARGET'
  const invalidCode: RedirectValidationErrorCode = options.role === 'source' ? 'INVALID_SOURCE_PATH' : 'INVALID_TARGET_PATH'

  if (typeof raw !== 'string') return { ok: false, errorCode: invalidCode }
  const trimmed = raw.trim()
  if (trimmed.length === 0) return { ok: false, errorCode: emptyCode }
  if (trimmed.length > REDIRECT_PATH_MAX_CHARS) return { ok: false, errorCode: invalidCode }

  const compact = stripAsciiControlAndSpace(trimmed)
  if (DANGEROUS_PROTOCOL_RE.test(compact)) return { ok: false, errorCode: 'ILLEGAL_PROTOCOL' }
  if (SCHEME_RE.test(compact)) return { ok: false, errorCode: 'OPEN_REDIRECT' }

  if (trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.startsWith('\\')) {
    return { ok: false, errorCode: 'OPEN_REDIRECT' }
  }
  if (!trimmed.startsWith('/') || hasAsciiControlOrSpace(trimmed) || trimmed.includes('\\') || trimmed.includes('#')) {
    return { ok: false, errorCode: invalidCode }
  }

  let pathname = trimmed
  let query = ''
  if (options.allowQuery) {
    const qIdx = trimmed.indexOf('?')
    if (qIdx >= 0) {
      pathname = trimmed.slice(0, qIdx)
      query = trimmed.slice(qIdx + 1)
      if (query.includes('?') || !VALID_QUERY_CHARS_RE.test(query)) {
        return { ok: false, errorCode: invalidCode }
      }
    }
  } else if (trimmed.includes('?')) {
    return { ok: false, errorCode: invalidCode }
  }

  const segments = pathname.split('/')
  if (segments.some((seg) => seg === '.' || seg === '..')) {
    return { ok: false, errorCode: invalidCode }
  }
  if (!VALID_PATHNAME_CHARS_RE.test(pathname)) {
    return { ok: false, errorCode: invalidCode }
  }

  let collapsed = pathname.replace(/\/{2,}/g, '/')
  if (collapsed.length > 1 && collapsed.endsWith('/')) {
    collapsed = collapsed.slice(0, -1)
  }

  return { ok: true, path: query ? `${collapsed}?${query}` : collapsed }
}

export function normalizeRedirectSourcePath(raw: string): { ok: true; path: string } | { ok: false; errorCode: RedirectValidationErrorCode } {
  return normalizeSafePath(raw, { allowQuery: false, role: 'source' })
}

export function normalizeRedirectTargetPath(raw: string): { ok: true; path: string } | { ok: false; errorCode: RedirectValidationErrorCode } {
  return normalizeSafePath(raw, { allowQuery: true, role: 'target' })
}

export function normalizeCanonicalPath(raw: string): { ok: true; path: string } | { ok: false; errorCode: RedirectValidationErrorCode } {
  return normalizeSafePath(raw, { allowQuery: false, role: 'canonical' })
}

export function detectRedirectCycleOrDuplicate(
  rules: readonly { readonly from: string; readonly to: string }[],
): { ok: true } | { ok: false; errorCode: 'SELF_REDIRECT' | 'DUPLICATE_SOURCE' | 'CYCLE_DETECTED'; path: string } {
  const edges = new Map<string, string>()

  for (const rule of rules) {
    if (rule.from === rule.to) {
      return { ok: false, errorCode: 'SELF_REDIRECT', path: rule.from }
    }
    if (edges.has(rule.from)) {
      return { ok: false, errorCode: 'DUPLICATE_SOURCE', path: rule.from }
    }
    edges.set(rule.from, rule.to)
  }

  for (const start of edges.keys()) {
    const visited = new Set<string>([start])
    let cursor = edges.get(start)
    let hops = 0
    while (cursor !== undefined) {
      hops += 1
      if (visited.has(cursor) || hops > MAX_REDIRECT_HOPS) {
        return { ok: false, errorCode: 'CYCLE_DETECTED', path: start }
      }
      visited.add(cursor)
      cursor = edges.get(cursor)
    }
  }

  return { ok: true }
}

export const seoLocaleSchema = z.enum(SEO_LOCALES)

export const pageMetaPatchSchema = z
  .strictObject({
    pageId: z.string().uuid().optional(),
    locale: seoLocaleSchema,
    title: z.string().trim().min(1).max(SEO_TITLE_MAX_CHARS),
    description: z.string().max(SEO_DESCRIPTION_MAX_CHARS).default(''),
    canonicalPath: z.string().max(REDIRECT_PATH_MAX_CHARS).optional(),
    canonical: z.string().max(REDIRECT_PATH_MAX_CHARS).optional(),
    robots: z.enum(ALLOWED_ROBOTS_VALUES).optional(),
    noindex: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    const rawCanonical = data.canonicalPath ?? data.canonical
    if (rawCanonical !== undefined && rawCanonical.trim().length > 0) {
      const check = normalizeCanonicalPath(rawCanonical)
      if (!check.ok) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: check.errorCode, path: ['canonicalPath'] })
      }
    }
  })

export type PageMetaPatchInput = {
  readonly locale: SeoLocale
  readonly title: string
  readonly description: string
  readonly canonicalPath?: string
  readonly robots?: RobotsDirective
  readonly noindex?: boolean
}

export function normalizePageMetaInput(parsed: z.infer<typeof pageMetaPatchSchema>): PageMetaPatchInput {
  const rawCanonical = parsed.canonicalPath ?? parsed.canonical
  let canonicalPath: string | undefined
  if (rawCanonical !== undefined && rawCanonical.trim().length > 0) {
    const res = normalizeCanonicalPath(rawCanonical)
    if (res.ok) canonicalPath = res.path
  }

  let noindex: boolean | undefined = parsed.noindex
  let robots: RobotsDirective | undefined = parsed.robots
  if (robots !== undefined && noindex === undefined) {
    noindex = robots.startsWith('noindex')
  } else if (noindex !== undefined && robots === undefined) {
    robots = noindex ? 'noindex, follow' : 'index, follow'
  }

  return {
    locale: parsed.locale,
    title: parsed.title.trim(),
    description: parsed.description.trim(),
    ...(canonicalPath !== undefined ? { canonicalPath } : {}),
    ...(robots !== undefined ? { robots } : {}),
    ...(noindex !== undefined ? { noindex } : {}),
  }
}

export const siteSeoSettingsPatchSchema = z
  .strictObject({
    siteId: z.string().uuid().optional(),
    locale: seoLocaleSchema,
    titleTemplate: z.string().trim().min(1).max(SEO_TITLE_TEMPLATE_MAX_CHARS),
    defaultDescription: z.string().max(SEO_DESCRIPTION_MAX_CHARS).optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.titleTemplate.includes('{{pageTitle}}') && !data.titleTemplate.includes('%s')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'MISSING_PAGE_TOKEN', path: ['titleTemplate'] })
    }
  })

export const redirectRuleInputSchema = z.strictObject({
  id: z.string().uuid().optional(),
  from: z.string().min(1).max(REDIRECT_PATH_MAX_CHARS).optional(),
  fromPath: z.string().min(1).max(REDIRECT_PATH_MAX_CHARS).optional(),
  to: z.string().min(1).max(REDIRECT_PATH_MAX_CHARS).optional(),
  toPath: z.string().min(1).max(REDIRECT_PATH_MAX_CHARS).optional(),
  statusCode: z.literal(301).optional(),
  pageId: z.string().uuid().nullable().optional(),
})

export const batchRedirectsPutSchema = z.strictObject({
  siteId: z.string().uuid().optional(),
  rules: z.array(redirectRuleInputSchema).max(REDIRECT_MAX_RULES),
})

export interface NormalizedRedirectInput {
  readonly id?: string
  readonly from: string
  readonly to: string
  readonly pageId?: string | null
}

export function normalizeSingleRedirectInput(
  raw: z.infer<typeof redirectRuleInputSchema>,
): { ok: true; rule: NormalizedRedirectInput } | { ok: false; errorCode: RedirectValidationErrorCode } {
  const rawFrom = raw.from ?? raw.fromPath ?? ''
  const rawTo = raw.to ?? raw.toPath ?? ''

  const fromRes = normalizeRedirectSourcePath(rawFrom)
  if (!fromRes.ok) return { ok: false, errorCode: fromRes.errorCode }

  const toRes = normalizeRedirectTargetPath(rawTo)
  if (!toRes.ok) return { ok: false, errorCode: toRes.errorCode }

  if (fromRes.path === toRes.path) {
    return { ok: false, errorCode: 'SELF_REDIRECT' }
  }

  return {
    ok: true,
    rule: {
      ...(raw.id ? { id: raw.id } : {}),
      from: fromRes.path,
      to: toRes.path,
      ...(raw.pageId !== undefined ? { pageId: raw.pageId } : {}),
    },
  }
}
