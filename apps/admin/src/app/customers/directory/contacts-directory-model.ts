// 客户名录分页检索、详情关联业务时间线、隐私二次验证回执、导入失败行公式安全 CSV 与跟进移交纯同构领域模型（无客户端指令、零副作用）。

export const DIRECTORY_ACTOR_ROLES = ['owner', 'admin', 'member', 'viewer'] as const
export type DirectoryActorRole = (typeof DIRECTORY_ACTOR_ROLES)[number]

export type PrivacyActionKind = 'export' | 'erase'
export type PrivacyFlowStep = 'confirm' | 'step_up' | 'processing' | 'receipt'

export type CrmShortRefPrefix = 'CUS' | 'INQ' | 'QUO' | 'DEA' | 'JOB' | 'RCP' | 'MBR' | 'HND' | 'TEN'

export type ContactStageKind = 'qualified' | 'proposal' | 'negotiation' | 'won' | 'archived'
export type ContactTimelineKind = 'inquiry' | 'reply' | 'quote' | 'payment' | 'note' | 'deal'

export interface ContactsDirectoryQuery {
  readonly page?: number
  readonly pageSize?: number
  readonly company?: string
  readonly country?: string
  readonly source?: string
  readonly handoffFrom?: string
  readonly category?: string
  readonly level?: string
  readonly tag?: string
}

export interface ContactGroupCount {
  readonly value: string
  readonly count: number
}

export interface ContactGroups {
  readonly countries: readonly ContactGroupCount[]
  readonly categories: readonly ContactGroupCount[]
  readonly levels: readonly ContactGroupCount[]
  readonly sources: readonly ContactGroupCount[]
}

export interface DirectoryAccessPolicy {
  readonly actorRole: DirectoryActorRole
  readonly isReadOnly: boolean
  readonly canPrivacyExport: boolean
  readonly canPrivacyErase: boolean
  readonly canHandoff: boolean
}

export interface DirectoryTeamMemberInput {
  readonly id: string
  readonly displayName: string
  readonly email?: string
  readonly role?: string
}

export interface NormalizedDirectoryTeamMember {
  readonly id: string
  readonly shortRef: string
  readonly displayName: string
  readonly email: string
  readonly role: DirectoryActorRole
}

export interface DirectoryContactInput {
  readonly id: string
  readonly company: string
  readonly contactName?: string
  readonly name?: string
  readonly email: string
  readonly phone?: string | null
  readonly country?: string
  readonly source?: string
  readonly ownerId?: string | null
  readonly ownerName?: string | null
  readonly handoffFrom?: string | null
  readonly handoffFromName?: string | null
  readonly nextFollowUpOn?: string | null
  readonly stage?: string | null
  readonly updatedAtIso?: string | null
  readonly erasurePending?: boolean
}

export interface NormalizedDirectoryContact {
  readonly id: string
  readonly shortRef: string
  readonly company: string
  readonly contactName: string
  readonly email: string
  readonly phone: string
  readonly country: string
  readonly source: string
  readonly ownerId: string | null
  readonly ownerShortRef: string | null
  readonly ownerName: string
  readonly handoffFrom: string | null
  readonly handoffFromShortRef: string | null
  readonly handoffFromName: string | null
  readonly nextFollowUpOn: string | null
  readonly stage: ContactStageKind
  readonly updatedAtIso: string | null
  readonly erasurePending: boolean
  readonly category: string
  readonly level: string
  readonly tags: readonly string[]
}

export interface NormalizedContactsPage {
  readonly items: readonly NormalizedDirectoryContact[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
  readonly totalPages: number
  readonly actorRole: DirectoryActorRole | null
  readonly readOnly: boolean
  readonly teamMembers: readonly NormalizedDirectoryTeamMember[]
  readonly activeImportJobId: string | null
  readonly groups: ContactGroups
}

export interface ContactTimelineItem {
  readonly id: string
  readonly shortRef: string
  readonly kind: ContactTimelineKind
  readonly title: string
  readonly subtitle: string
  readonly status: string
  readonly occurredAtIso: string
  readonly summary: string
}

export interface NormalizedContactDetail {
  readonly contact: NormalizedDirectoryContact
  readonly timeline: readonly ContactTimelineItem[]
  readonly inquiriesCount: number
  readonly quotesCount: number
  readonly dealsCount: number
}

export interface NormalizedImportFailureRow {
  readonly rowNumber: number
  readonly contactName: string
  readonly email: string
  readonly field: string
  readonly reason: string
}

export interface NormalizedImportFailuresPage {
  readonly jobShortRef: string
  readonly page: number
  readonly pageSize: number
  readonly total: number
  readonly totalPages: number
  readonly items: readonly NormalizedImportFailureRow[]
}

export interface NormalizedPrivacyReceipt {
  readonly receiptShortRef: string
  readonly customerShortRef: string
  readonly company: string
  readonly action: PrivacyActionKind
  readonly status: string
  readonly requestedAtIso: string
  readonly byteLength: number | null
}

export interface NormalizedHandoffReceipt {
  readonly handoffShortRef: string
  readonly contactId: string
  readonly contactShortRef: string
  readonly company: string
  readonly fromMemberId: string | null
  readonly fromMemberName: string
  readonly toMemberId: string
  readonly toMemberName: string
  readonly note: string
  readonly handedOffAtIso: string
}

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SIX_DIGIT_CODE_RE = /^[0-9]{6}$/
const FORMULA_INJECTION_PREFIX_RE = /^(?:[\t\r\n ]*[=+\-@]|[\t\r])/

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).toUpperCase().padStart(8, '0')
}

function clampPositiveInt(value: unknown, fallback: number, max = 100): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num) || num < 1) return fallback
  return Math.min(Math.floor(num), max)
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(String(value ?? ''))
}

export function toShortCrmRef(rawId: string, prefix: CrmShortRefPrefix = 'CUS'): string {
  const cleaned = String(rawId ?? '').trim()
  if (!cleaned) return `${prefix}-00000000`
  return `${prefix}-${fnv1aHex(cleaned.toLowerCase())}`
}

export function redactRawUuids(value: string, prefix: CrmShortRefPrefix = 'CUS'): string {
  if (!value) return ''
  return String(value).replace(RAW_UUID_GLOBAL_RE, (matched) => toShortCrmRef(matched, prefix))
}

export function buildDirectoryScopeKey(tenantId: string, userId: string, locale: string): string {
  return `crm-dir-${fnv1aHex(`${tenantId}:${userId}:${locale}`)}`
}

export function normalizeDirectoryRole(raw?: string | null): DirectoryActorRole {
  const normalized = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (normalized === 'owner') return 'owner'
  if (normalized === 'admin') return 'admin'
  if (normalized === 'viewer' || normalized === 'readonly' || normalized === 'read_only') return 'viewer'
  return 'member'
}

export function resolveDirectoryAccess(role: DirectoryActorRole, forbiddenByApi = false): DirectoryAccessPolicy {
  const isReadOnly = forbiddenByApi || role === 'viewer'
  return {
    actorRole: role,
    isReadOnly,
    canPrivacyExport: !forbiddenByApi,
    canPrivacyErase: !isReadOnly,
    canHandoff: !isReadOnly,
  }
}

export function isValidSixDigitCode(raw: string): boolean {
  return typeof raw === 'string' && SIX_DIGIT_CODE_RE.test(raw)
}

export const CRM_DIRECTORY_ENDPOINTS = {
  listContacts(query: ContactsDirectoryQuery = {}): string {
    const params = new URLSearchParams()
    params.set('page', String(clampPositiveInt(query.page, 1, 10_000)))
    params.set('pageSize', String(clampPositiveInt(query.pageSize, 20, 100)))
    const company = String(query.company ?? '').trim()
    const country = String(query.country ?? '').trim()
    const source = String(query.source ?? '').trim()
    const handoffFrom = String(query.handoffFrom ?? '').trim()
    if (company) params.set('company', company)
    if (country) params.set('country', country)
    if (source) params.set('source', source)
    if (handoffFrom) params.set('handoffFrom', handoffFrom)
    for (const key of ['category', 'level', 'tag'] as const) {
      const value = String(query[key] ?? '').trim()
      if (value) params.set(key, value)
    }
    return `/api/crm/contacts?${params.toString()}`
  },
  contactDetail(contactId: string): string {
    return `/api/crm/contacts/${encodeURIComponent(String(contactId).trim())}`
  },
  contactNotes(contactId: string): string {
    return `/api/crm/contacts/${encodeURIComponent(String(contactId).trim())}/notes`
  },
  privacyRequest(contactId: string): string {
    return `/api/crm/contacts/${encodeURIComponent(String(contactId).trim())}/privacy-requests`
  },
  handoffRequest(contactId: string): string {
    return `/api/crm/contacts/${encodeURIComponent(String(contactId).trim())}/handoff`
  },
  importFailures(jobId: string, page = 1, pageSize = 10): string {
    const params = new URLSearchParams()
    params.set('page', String(clampPositiveInt(page, 1, 10_000)))
    params.set('pageSize', String(clampPositiveInt(pageSize, 10, 100)))
    return `/api/crm/contacts/import/${encodeURIComponent(String(jobId).trim())}/failures?${params.toString()}`
  },
} as const

export function escapeCsvCellFormulaSafe(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return ''
  let text = redactRawUuids(String(raw), 'CUS')
  if (FORMULA_INJECTION_PREFIX_RE.test(text)) {
    text = `'${text}`
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`
  }
  return text
}

export function buildImportFailuresCsv(rows: readonly NormalizedImportFailureRow[]): string {
  const header = 'rowNumber,contactName,email,field,reason'
  const lines = rows.map((row) =>
    [
      escapeCsvCellFormulaSafe(row.rowNumber),
      escapeCsvCellFormulaSafe(row.contactName),
      escapeCsvCellFormulaSafe(row.email),
      escapeCsvCellFormulaSafe(row.field),
      escapeCsvCellFormulaSafe(row.reason),
    ].join(','),
  )
  return [header, ...lines].join('\r\n')
}

function normalizeStage(raw: unknown): ContactStageKind {
  const val = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (val === 'proposal') return 'proposal'
  if (val === 'negotiation') return 'negotiation'
  if (val === 'won') return 'won'
  if (val === 'archived') return 'archived'
  return 'qualified'
}

export function normalizeDirectoryContact(raw: unknown): NormalizedDirectoryContact | null {
  if (!isPlainRecord(raw)) return null
  const id = String(raw.id ?? '').trim()
  const company = redactRawUuids(String(raw.company ?? '').trim(), 'CUS')
  if (!id || !company) return null

  const contactName = redactRawUuids(String(raw.contactName ?? raw.name ?? '').trim() || '-', 'CUS')
  const email = redactRawUuids(String(raw.email ?? '').trim() || '-', 'CUS')
  const phone = redactRawUuids(String(raw.phone ?? '').trim(), 'CUS')
  const country = redactRawUuids(String(raw.country ?? '').trim() || '-', 'CUS')
  const source = redactRawUuids(String(raw.source ?? '').trim() || '-', 'CUS')
  const ownerId = typeof raw.ownerId === 'string' && raw.ownerId.trim() ? raw.ownerId.trim() : null
  const ownerName = redactRawUuids(String(raw.ownerName ?? '').trim(), 'MBR') || (ownerId ? toShortCrmRef(ownerId, 'MBR') : '-')
  const handoffFrom = typeof raw.handoffFrom === 'string' && raw.handoffFrom.trim() ? raw.handoffFrom.trim() : null
  const handoffFromNameRaw = typeof raw.handoffFromName === 'string' ? redactRawUuids(raw.handoffFromName.trim(), 'MBR') : ''
  const handoffFromName = handoffFromNameRaw || (handoffFrom ? toShortCrmRef(handoffFrom, 'MBR') : null)
  const nextFollowUpOn = typeof raw.nextFollowUpOn === 'string' && raw.nextFollowUpOn.trim() ? redactRawUuids(raw.nextFollowUpOn.trim(), 'CUS') : null
  const updatedAtIso = typeof raw.updatedAtIso === 'string' && raw.updatedAtIso.trim() ? raw.updatedAtIso.trim() : null

  return {
    id,
    shortRef: toShortCrmRef(id, 'CUS'),
    company,
    contactName,
    email,
    phone,
    country,
    source,
    ownerId,
    ownerShortRef: ownerId ? toShortCrmRef(ownerId, 'MBR') : null,
    ownerName,
    handoffFrom,
    handoffFromShortRef: handoffFrom ? toShortCrmRef(handoffFrom, 'MBR') : null,
    handoffFromName,
    nextFollowUpOn,
    stage: normalizeStage(raw.stage),
    updatedAtIso,
    erasurePending: Boolean(raw.erasurePending),
    category: String(raw.category ?? ''),
    level: String(raw.level ?? ''),
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
  }
}

export function normalizeDirectoryTeamMember(raw: unknown): NormalizedDirectoryTeamMember | null {
  if (!isPlainRecord(raw)) return null
  const id = String(raw.id ?? '').trim()
  if (!id) return null
  const shortRef = toShortCrmRef(id, 'MBR')
  const displayName = redactRawUuids(String(raw.displayName ?? raw.name ?? '').trim(), 'MBR') || shortRef
  const email = redactRawUuids(String(raw.email ?? '').trim(), 'MBR')
  return {
    id,
    shortRef,
    displayName,
    email,
    role: normalizeDirectoryRole(typeof raw.role === 'string' ? raw.role : 'member'),
  }
}

export function normalizeContactsPagePayload(payload: unknown): NormalizedContactsPage | null {
  if (!isPlainRecord(payload) || !Array.isArray(payload.items)) return null
  const items: NormalizedDirectoryContact[] = []
  for (const rawItem of payload.items) {
    const normalized = normalizeDirectoryContact(rawItem)
    if (!normalized) return null
    items.push(normalized)
  }

  const page = clampPositiveInt(payload.page, 1, 10_000)
  const pageSize = clampPositiveInt(payload.pageSize, Math.max(items.length, 20), 100)
  const rawTotal =
    typeof payload.total === 'number' && Number.isFinite(payload.total) && payload.total >= items.length ? Math.floor(payload.total) : items.length
  const totalPages = Math.max(1, Math.ceil(rawTotal / pageSize))
  const actorRole = typeof payload.actorRole === 'string' && payload.actorRole.trim() ? normalizeDirectoryRole(payload.actorRole) : null
  const readOnly = Boolean(payload.readOnly) || actorRole === 'viewer'

  const teamMembers: NormalizedDirectoryTeamMember[] = []
  if (Array.isArray(payload.teamMembers)) {
    for (const rawMember of payload.teamMembers) {
      const m = normalizeDirectoryTeamMember(rawMember)
      if (m) teamMembers.push(m)
    }
  }

  const activeImportJobId = typeof payload.activeImportJobId === 'string' && payload.activeImportJobId.trim() ? payload.activeImportJobId.trim() : null

  const rawGroups = isPlainRecord(payload.groups) ? payload.groups : {}
  const groupList = (raw: unknown): ContactGroupCount[] =>
    Array.isArray(raw) ? raw.filter(isPlainRecord).map((g) => ({ value: String(g.value), count: Number(g.count) })) : []

  return {
    groups: {
      countries: groupList(rawGroups.countries),
      categories: groupList(rawGroups.categories),
      levels: groupList(rawGroups.levels),
      sources: groupList(payload.sources),
    },
    items,
    page,
    pageSize,
    total: rawTotal,
    totalPages,
    actorRole,
    readOnly,
    teamMembers,
    activeImportJobId,
  }
}

export function normalizeContactDetailPayload(payload: unknown, fallbackContact?: NormalizedDirectoryContact | null): NormalizedContactDetail | null {
  if (!isPlainRecord(payload)) {
    if (!fallbackContact) return null
    return {
      contact: fallbackContact,
      timeline: [],
      inquiriesCount: 0,
      quotesCount: 0,
      dealsCount: 0,
    }
  }

  const contact = normalizeDirectoryContact(payload.contact) ?? fallbackContact ?? null
  if (!contact) return null

  const timeline: ContactTimelineItem[] = []
  let inquiriesCount = 0
  let quotesCount = 0
  let dealsCount = 0

  if (Array.isArray(payload.inquiries)) {
    for (const item of payload.inquiries) {
      if (!isPlainRecord(item)) continue
      const rawId = String(item.id ?? `inq-${inquiriesCount + 1}`).trim()
      inquiriesCount += 1
      timeline.push({
        id: rawId,
        shortRef: toShortCrmRef(rawId, 'INQ'),
        kind: 'inquiry',
        title: redactRawUuids(String(item.subject ?? item.title ?? '').trim(), 'INQ') || toShortCrmRef(rawId, 'INQ'),
        subtitle: toShortCrmRef(rawId, 'INQ'),
        status: redactRawUuids(String(item.status ?? 'open').trim(), 'INQ'),
        occurredAtIso: String(item.occurredAtIso ?? item.createdAtIso ?? '').trim(),
        summary: redactRawUuids(String(item.summary ?? '').trim(), 'INQ'),
      })
    }
  }

  if (Array.isArray(payload.quotes)) {
    for (const item of payload.quotes) {
      if (!isPlainRecord(item)) continue
      const rawId = String(item.id ?? `quo-${quotesCount + 1}`).trim()
      quotesCount += 1
      const quoteNumber = redactRawUuids(String(item.quoteNumber ?? '').trim(), 'QUO') || toShortCrmRef(rawId, 'QUO')
      const amountDisplay = redactRawUuids(String(item.amountDisplay ?? '').trim(), 'QUO')
      timeline.push({
        id: rawId,
        shortRef: toShortCrmRef(rawId, 'QUO'),
        kind: 'quote',
        title: amountDisplay ? `${quoteNumber} · ${amountDisplay}` : quoteNumber,
        subtitle: toShortCrmRef(rawId, 'QUO'),
        status: redactRawUuids(String(item.status ?? 'draft').trim(), 'QUO'),
        occurredAtIso: String(item.occurredAtIso ?? item.createdAtIso ?? '').trim(),
        summary: redactRawUuids(String(item.summary ?? '').trim(), 'QUO'),
      })
    }
  }

  if (Array.isArray(payload.deals)) {
    for (const item of payload.deals) {
      if (!isPlainRecord(item)) continue
      const rawId = String(item.id ?? `dea-${dealsCount + 1}`).trim()
      dealsCount += 1
      const title = redactRawUuids(String(item.title ?? '').trim(), 'DEA') || toShortCrmRef(rawId, 'DEA')
      const amountDisplay = redactRawUuids(String(item.amountDisplay ?? '').trim(), 'DEA')
      timeline.push({
        id: rawId,
        shortRef: toShortCrmRef(rawId, 'DEA'),
        kind: 'deal',
        title: amountDisplay ? `${title} · ${amountDisplay}` : title,
        subtitle: toShortCrmRef(rawId, 'DEA'),
        status: redactRawUuids(String(item.stage ?? item.status ?? 'open').trim(), 'DEA'),
        occurredAtIso: String(item.occurredAtIso ?? item.updatedAtIso ?? '').trim(),
        summary: redactRawUuids(String(item.summary ?? '').trim(), 'DEA'),
      })
    }
  }

  for (const [key, kind] of [
    ['replies', 'reply'],
    ['payments', 'payment'],
    ['notes', 'note'],
  ] as const) {
    const rows = payload[key]
    if (!Array.isArray(rows)) continue
    for (const item of rows) {
      if (!isPlainRecord(item)) continue
      const rawId = String(item.id ?? '').trim()
      const shortRef = toShortCrmRef(rawId, 'CUS')
      const text = (value: unknown) => redactRawUuids(String(value ?? '').trim(), 'CUS')
      timeline.push({
        id: rawId,
        shortRef,
        kind,
        title:
          kind === 'payment' ? [text(item.label), text(item.amountDisplay)].filter(Boolean).join(' · ') : text(kind === 'note' ? item.summary : item.subject),
        subtitle: kind === 'note' ? text(item.author) : shortRef,
        status: text(item.status),
        occurredAtIso: String(item.occurredAtIso ?? '').trim(),
        summary: kind === 'reply' ? text(item.summary) : '',
      })
    }
  }

  timeline.sort((a, b) => b.occurredAtIso.localeCompare(a.occurredAtIso))

  return {
    contact,
    timeline,
    inquiriesCount,
    quotesCount,
    dealsCount,
  }
}

export function normalizeImportFailuresPayload(payload: unknown, fallbackJobId = ''): NormalizedImportFailuresPage | null {
  if (!isPlainRecord(payload) || !Array.isArray(payload.items)) return null
  const rawJobId = String(payload.jobId ?? fallbackJobId).trim()
  const items: NormalizedImportFailureRow[] = []

  for (let idx = 0; idx < payload.items.length; idx += 1) {
    const raw = payload.items[idx]
    if (!isPlainRecord(raw)) continue
    const rowNumber = clampPositiveInt(raw.rowNumber, idx + 1, 1_000_000)
    const contactName = redactRawUuids(String(raw.contactName ?? raw.name ?? '').trim(), 'CUS')
    const email = redactRawUuids(String(raw.email ?? '').trim(), 'CUS')
    const field = redactRawUuids(String(raw.field ?? 'row').trim(), 'CUS')
    const reason = redactRawUuids(String(raw.reason ?? raw.message ?? '').trim(), 'CUS')
    items.push({ rowNumber, contactName, email, field, reason })
  }

  const page = clampPositiveInt(payload.page, 1, 10_000)
  const pageSize = clampPositiveInt(payload.pageSize, Math.max(items.length, 10), 100)
  const total = typeof payload.total === 'number' && Number.isFinite(payload.total) && payload.total >= items.length ? Math.floor(payload.total) : items.length
  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  return {
    jobShortRef: toShortCrmRef(rawJobId || 'batch', 'JOB'),
    page,
    pageSize,
    total,
    totalPages,
    items,
  }
}

export function normalizePrivacyReceiptPayload(payload: unknown, action: PrivacyActionKind, contact: NormalizedDirectoryContact): NormalizedPrivacyReceipt {
  const rec = isPlainRecord(payload) ? payload : {}
  const rawReceiptId = String(rec.receiptId ?? rec.auditReceiptId ?? `${contact.id}:${action}`).trim()
  const status = redactRawUuids(String(rec.status ?? (action === 'export' ? 'READY' : 'SUBMITTED')).trim(), 'RCP')
  const requestedAtIso = String(rec.requestedAtIso ?? rec.exportedAtIso ?? new Date().toISOString()).trim()
  const byteLength = typeof rec.byteLength === 'number' && Number.isFinite(rec.byteLength) && rec.byteLength >= 0 ? Math.floor(rec.byteLength) : null

  return {
    receiptShortRef: toShortCrmRef(rawReceiptId, 'RCP'),
    customerShortRef: contact.shortRef,
    company: contact.company,
    action,
    status,
    requestedAtIso: redactRawUuids(requestedAtIso, 'RCP'),
    byteLength,
  }
}

export function normalizeFiledPrivacyRequests(payload: unknown) {
  const list = isPlainRecord(payload) && Array.isArray(payload.requests) ? payload.requests : []
  return list.filter(isPlainRecord).map((row) => ({
    receiptShortRef: toShortCrmRef(String(row.receiptId ?? ''), 'RCP'),
    action: row.action === 'erase' ? ('erase' as const) : ('export' as const),
    status: redactRawUuids(String(row.status ?? ''), 'RCP'),
    requestedAtIso: redactRawUuids(String(row.requestedAtIso ?? ''), 'RCP'),
    replies: Array.isArray(row.replies) ? row.replies.map((reply) => redactRawUuids(String(reply), 'RCP')) : [],
    /** 下载接口要用工单编号；只进请求地址，不进页面 */
    downloadRequestId: typeof row.exportFileUntil === 'string' ? String(row.receiptId ?? '') : null,
    exportFileUntil: typeof row.exportFileUntil === 'string' ? row.exportFileUntil : null,
  }))
}

export function normalizeHandoffReceiptPayload(
  payload: unknown,
  contact: NormalizedDirectoryContact,
  toMemberId: string,
  assigneeName: string,
  note: string,
): NormalizedHandoffReceipt {
  const rec = isPlainRecord(payload) ? payload : {}
  const rawHandoffId = String(rec.handoffId ?? rec.receiptId ?? `${contact.id}:${toMemberId}`).trim()
  const fromMemberId = typeof rec.fromMemberId === 'string' && rec.fromMemberId.trim() ? rec.fromMemberId.trim() : contact.ownerId
  const fromMemberName =
    redactRawUuids(String(rec.fromMemberName ?? contact.ownerName).trim(), 'MBR') || (fromMemberId ? toShortCrmRef(fromMemberId, 'MBR') : '-')
  const resolvedToMemberName = redactRawUuids(String(rec.toMemberName ?? assigneeName).trim(), 'MBR') || toShortCrmRef(toMemberId, 'MBR')
  const handedOffAtIso = redactRawUuids(String(rec.handedOffAtIso ?? new Date().toISOString()).trim(), 'HND')

  return {
    handoffShortRef: toShortCrmRef(rawHandoffId, 'HND'),
    contactId: contact.id,
    contactShortRef: contact.shortRef,
    company: contact.company,
    fromMemberId,
    fromMemberName,
    toMemberId,
    toMemberName: resolvedToMemberName,
    note: redactRawUuids(String(rec.note ?? note).trim(), 'HND'),
    handedOffAtIso,
  }
}

/** A stored two-letter code as "Name (CC)" in the page language; anything else is shown as stored. */
export function formatCountryLabel(code: string, locale: string): string {
  if (!/^[A-Z]{2}$/.test(code)) return code
  const name = new Intl.DisplayNames([locale], { type: 'region' }).of(code)
  return name && name !== code ? `${name} (${code})` : code
}
