// 必签协议版本台账与重大更新重签拦截纯共享模型（客户端与服务端共用，无 'use client'）。

export type LegalDocKind = 'TERMS' | 'DPA' | 'PRIVACY' | 'AI_NOTICE' | 'ACCEPTABLE_USE'

export type PgWorkspaceLegalDocType = 'TERMS' | 'DPA' | 'PRIVACY' | 'AI_NOTICE' | 'AUP'

export const ALL_LEGAL_DOC_KINDS: readonly LegalDocKind[] = ['TERMS', 'DPA', 'PRIVACY', 'AI_NOTICE', 'ACCEPTABLE_USE']

export const ALL_PG_WORKSPACE_LEGAL_DOC_TYPES: readonly PgWorkspaceLegalDocType[] = ['TERMS', 'DPA', 'PRIVACY', 'AI_NOTICE', 'AUP']

export const DEFAULT_REQUIRED_LEGAL_DOCS: readonly LegalDocKind[] = ['TERMS', 'DPA', 'PRIVACY']

export const LEGAL_RECONSENT_COOKIE = 'admin_legal_reconsent_v'

export interface LegalDocDescriptor {
  readonly kind: LegalDocKind
  readonly version: string
  readonly titleZh: string
  readonly titleEn: string
  readonly summaryZh: string
  readonly summaryEn: string
}

export const LEGAL_DOC_CATALOG: Readonly<Record<LegalDocKind, LegalDocDescriptor>> = {
  TERMS: {
    kind: 'TERMS',
    version: 'v2.0',
    titleZh: '平台服务条款（Terms of Service）',
    titleEn: 'Terms of Service',
    summaryZh: '明确平台建站与托管边界、计费结算周期、账号停用与数据保留期规则。',
    summaryEn: 'Defines hosting boundaries, billing cycles, account suspension, and data retention terms.',
  },
  DPA: {
    kind: 'DPA',
    version: 'v2.0',
    titleZh: '数据处理协议（DPA）',
    titleEn: 'Data Processing Addendum (DPA)',
    summaryZh: '约定商户作为数据控制者、平台作为处理者在买家询盘与跨境传输中的权责与子处理方告知。',
    summaryEn: 'Sets controller/processor obligations for buyer inquiry data, cross-border transfers, and sub-processor notices.',
  },
  PRIVACY: {
    kind: 'PRIVACY',
    version: 'v2.0',
    titleZh: '平台隐私政策（Privacy Policy）',
    titleEn: 'Privacy Policy',
    summaryZh: '说明商户账户信息、审计日志及买家隐私请求（DSAR）的处理与删除时限。',
    summaryEn: 'Explains handling of merchant account data, audit logs, and buyer DSAR deletion timelines.',
  },
  AI_NOTICE: {
    kind: 'AI_NOTICE',
    version: 'v1.1',
    titleZh: 'AI 生成与事实核验告知（AI Notice）',
    titleEn: 'AI Generation & Fact Verification Notice',
    summaryZh: '声明 AI 仅基于商户已确认事实生成文案，商户对最终发布内容承担审核责任。',
    summaryEn: 'States that AI drafts rely solely on confirmed facts and merchants remain responsible for published content.',
  },
  ACCEPTABLE_USE: {
    kind: 'ACCEPTABLE_USE',
    version: 'v1.1',
    titleZh: '可接受使用规范（Acceptable Use Policy）',
    titleEn: 'Acceptable Use Policy',
    summaryZh: '禁止欺诈收款、侵权仿冒、批量垃圾站群及绕过平台安全守卫的行为。',
    summaryEn: 'Prohibits fraudulent payment requests, counterfeit listings, spam networks, and bypassing security controls.',
  },
}

const VALID_KIND_SET = new Set<string>(ALL_LEGAL_DOC_KINDS)

export function toPgLegalDocType(kind: LegalDocKind): PgWorkspaceLegalDocType {
  return kind === 'ACCEPTABLE_USE' ? 'AUP' : kind
}

export function fromPgLegalDocType(docType: string): LegalDocKind | null {
  if (docType === 'AUP') return 'ACCEPTABLE_USE'
  if (docType === 'TERMS' || docType === 'DPA' || docType === 'PRIVACY' || docType === 'AI_NOTICE') {
    return docType
  }
  return null
}

export function hasExplicitLegalHoldDocsInput(raw: string | string[] | undefined): boolean {
  const joined = Array.isArray(raw) ? raw.join(',') : (raw ?? '')
  return joined.split(',').some((part) => VALID_KIND_SET.has(part.trim().toUpperCase()))
}

export function parseLegalHoldDocs(raw: string | string[] | undefined): readonly LegalDocKind[] {
  const joined = Array.isArray(raw) ? raw.join(',') : (raw ?? '')
  const out: LegalDocKind[] = []
  const seen = new Set<LegalDocKind>()
  for (const part of joined.split(',')) {
    const token = part.trim().toUpperCase()
    if (!VALID_KIND_SET.has(token)) continue
    const kind = token as LegalDocKind
    if (seen.has(kind)) continue
    seen.add(kind)
    out.push(kind)
  }
  return out.length > 0 ? out : DEFAULT_REQUIRED_LEGAL_DOCS
}

export function sanitizeReturnPath(raw: string | string[] | undefined): string {
  const first = Array.isArray(raw) ? raw[0] : raw
  if (!first) return '/'
  const trimmed = first.trim()
  if (!trimmed.startsWith('/')) return '/'
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return '/'
  if (trimmed === '/legal-hold' || trimmed.startsWith('/legal-hold?') || trimmed.startsWith('/legal-hold/')) return '/'
  return trimmed
}

export function canSubmitLegalReconsent(requiredDocs: readonly LegalDocKind[], accepted: ReadonlySet<LegalDocKind>): boolean {
  if (requiredDocs.length === 0) return false
  return requiredDocs.every((kind) => accepted.has(kind))
}

export function formatLegalConsentCookieStamp(entries: ReadonlyArray<{ readonly kind: LegalDocKind; readonly version: string }>): string {
  const seen = new Map<LegalDocKind, string>()
  for (const entry of entries) {
    const trimmed = entry.version.trim()
    if (trimmed.length > 0) {
      seen.set(entry.kind, trimmed)
    }
  }
  const ordered: string[] = []
  for (const kind of ALL_LEGAL_DOC_KINDS) {
    const ver = seen.get(kind)
    if (ver) ordered.push(`${kind}:${ver}`)
  }
  return ordered.join(',')
}

export function buildLegalHoldHref(pendingKinds: readonly LegalDocKind[], nextPath = '/editor'): string {
  const cleanKinds = pendingKinds.length > 0 ? pendingKinds : DEFAULT_REQUIRED_LEGAL_DOCS
  const safeNext = sanitizeReturnPath(nextPath)
  const params = new URLSearchParams()
  params.set('docs', cleanKinds.join(','))
  params.set('next', safeNext)
  return `/legal-hold?${params.toString()}`
}
