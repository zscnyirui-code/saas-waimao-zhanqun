// ADM-INQ 询盘收件箱的服务端仓库（规格 docs/engineering/adm-inq-spec.md 第 A 节）。
// 所有读写经 db.asTenant；租户号、用户号只取会话；SQL 一律参数化。权限按 @platform/core 的矩阵，状态流转按 inquiryMachine。
import { AppError, accessOf, inquiryMachine, type Member } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { type AdminSessionLike, asMember, assertUuid, type CurrentMember, canWrite, loadMember, requireAccess } from './member'

export const INQUIRY_STATUSES = inquiryMachine.states
export type InquiryStatus = (typeof INQUIRY_STATUSES)[number]
export const QUALITY_TIERS = ['HIGH_INTENT', 'NORMAL', 'SUSPICIOUS'] as const
export type QualityTier = (typeof QUALITY_TIERS)[number]
export const INQUIRY_CHANNELS = ['WEB_FORM', 'WEB_CHAT', 'EMAIL', 'WHATSAPP', 'TELEGRAM', 'ZALO', 'TRADE_SHOW', 'MANUAL'] as const

const CLOSED: readonly string[] = ['WON', 'LOST', 'SPAM']
const DEFAULT_TARGET_MINUTES = 120
const EXPORT_MAX_ROWS = 5000

export interface InquiryFilter {
  status?: string
  assignee?: string
  country?: string
  productId?: string
  quality?: string
  channel?: string
  q?: string
  page?: number
  pageSize?: number
}

export interface InquiryListItem {
  id: string
  status: InquiryStatus
  channel: string
  buyerName: string | null
  buyerCompany: string | null
  buyerEmail: string | null
  buyerPhone: string | null
  buyerCountry: string | null
  subject: string | null
  qualityTier: QualityTier | null
  tags: string[]
  assigneeId: string | null
  receivedAt: Date
  firstRepliedAt: Date | null
  waitingMinutes: number | null
  overdue: boolean
  contactRedacted: boolean
}

export interface InquiryEvent {
  id: string
  type: string
  actorType: string
  actorId: string | null
  payload: Record<string, unknown>
  createdAt: Date
}

export interface InquiryDetail extends InquiryListItem {
  message: string
  language: string | null
  translations: Record<string, { subject?: string; message?: string; summary?: string }>
  summary: string | null
  products: { id: string; name: string }[]
  referrerUrl: string | null
  landingUrl: string | null
  utm: Record<string, string>
  events: InquiryEvent[]
  allowedNextStatuses: InquiryStatus[]
}

type Row = {
  id: string
  status: InquiryStatus
  channel: string
  buyer_name: string | null
  buyer_company: string | null
  buyer_email: string | null
  buyer_phone: string | null
  buyer_country: string | null
  subject: string | null
  quality_tier: QualityTier | null
  tags: string[] | null
  assignee_id: string | null
  received_at: Date | string
  first_replied_at: Date | string | null
}

const LIST_COLUMNS = `i.id, i.status, i.channel, i.buyer_name, i.buyer_company, i.buyer_email, i.buyer_phone, i.buyer_country,
  i.subject, i.quality_tier, i.tags, i.assignee_id, i.received_at, i.first_replied_at`

/** 读权限与附带条件：own（只看自己的）、redact（隐藏联系方式） */
interface Scope {
  member: CurrentMember
  own: boolean
  redact: boolean
}

async function scopeOf(tx: Tx, session: AdminSessionLike, mode: 'read' | 'write'): Promise<Scope> {
  const member = await loadMember(tx, session)
  const view = requireAccess(member, 'inquiry.view', 'read')
  if (mode === 'write') requireAccess(member, 'inquiry.reply', 'write')
  let own = false
  if (view.conditions.includes('own_only_if_configured')) {
    const t = await tx.query<{ v: boolean }>(`SELECT sales_sees_own_inquiries_only AS v FROM tenant WHERE id = $1`, [session.tenantId])
    own = t.rows[0]?.v === true
  }
  return { member, own, redact: view.conditions.includes('redact_contact') }
}

async function targetMinutes(tx: Tx, tenantId: string): Promise<number> {
  const r = await tx.query<{ m: number }>(`SELECT first_response_target_minutes AS m FROM inquiry_setting WHERE tenant_id = $1`, [tenantId])
  return r.rows[0]?.m ?? DEFAULT_TARGET_MINUTES
}

const toDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v))

function mapRow(r: Row, scope: Scope, target: number, now: number): InquiryListItem {
  const receivedAt = toDate(r.received_at)
  const firstRepliedAt = r.first_replied_at === null ? null : toDate(r.first_replied_at)
  const waiting = firstRepliedAt === null && !CLOSED.includes(r.status) ? Math.max(0, Math.floor((now - receivedAt.getTime()) / 60_000)) : null
  return {
    id: r.id,
    status: r.status,
    channel: r.channel,
    buyerName: r.buyer_name,
    buyerCompany: r.buyer_company,
    buyerEmail: scope.redact ? null : r.buyer_email,
    buyerPhone: scope.redact ? null : r.buyer_phone,
    buyerCountry: r.buyer_country,
    subject: r.subject,
    qualityTier: r.quality_tier,
    tags: r.tags ?? [],
    assigneeId: r.assignee_id,
    receivedAt,
    firstRepliedAt,
    waitingMinutes: waiting,
    overdue: waiting !== null && waiting >= target,
    contactRedacted: scope.redact,
  }
}

interface Where {
  sql: string
  params: unknown[]
}

/** 校验并拼出筛选条件（不含分页）；非法取值抛 invalid_input */
function buildWhere(session: AdminSessionLike, scope: Scope, filter: InquiryFilter): Where {
  const params: unknown[] = [session.tenantId]
  const conds = ['i.tenant_id = $1', 'i.is_test = false']
  const add = (sql: string, v: unknown) => {
    params.push(v)
    conds.push(sql.replace('?', `$${params.length}`))
  }
  if (filter.status !== undefined && filter.status !== '') {
    if (!(INQUIRY_STATUSES as readonly string[]).includes(filter.status)) throw new AppError('invalid_input', 'unknown status')
    add('i.status = ?', filter.status)
  } else {
    conds.push(`i.status <> 'SPAM'`)
  }
  if (filter.assignee !== undefined && filter.assignee !== '') {
    if (filter.assignee === 'me') add('i.assignee_id = ?', session.userId)
    else if (filter.assignee === 'unassigned') conds.push('i.assignee_id IS NULL')
    else add('i.assignee_id = ?', assertUuid(filter.assignee, 'assignee'))
  }
  if (filter.country !== undefined && filter.country !== '') {
    if (!/^[A-Z]{2}$/.test(filter.country)) throw new AppError('invalid_input', 'country must be two upper-case letters')
    add('i.buyer_country = ?', filter.country)
  }
  if (filter.productId !== undefined && filter.productId !== '') add('? = ANY(i.product_ids)', assertUuid(filter.productId, 'productId'))
  if (filter.quality !== undefined && filter.quality !== '') {
    if (!(QUALITY_TIERS as readonly string[]).includes(filter.quality)) throw new AppError('invalid_input', 'unknown quality tier')
    add('i.quality_tier = ?', filter.quality)
  }
  if (filter.channel !== undefined && filter.channel !== '') {
    if (!(INQUIRY_CHANNELS as readonly string[]).includes(filter.channel)) throw new AppError('invalid_input', 'unknown channel')
    add('i.channel = ?', filter.channel)
  }
  if (filter.q !== undefined && filter.q.trim() !== '') {
    const q = filter.q.trim()
    if (q.length > 100) throw new AppError('invalid_input', 'query too long')
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
    params.push(like)
    const p = `$${params.length}`
    // 看不到联系方式的角色（VIEWER）不许按邮箱搜：否则能靠命中与否逐字猜出被隐藏的邮箱（预审 C1）
    conds.push(
      scope.redact
        ? `(i.buyer_name ILIKE ${p} OR i.buyer_company ILIKE ${p} OR i.subject ILIKE ${p})`
        : `(i.buyer_name ILIKE ${p} OR i.buyer_company ILIKE ${p} OR i.buyer_email ILIKE ${p} OR i.subject ILIKE ${p})`,
    )
  }
  if (scope.own) add('i.assignee_id = ?', session.userId)
  return { sql: conds.join(' AND '), params }
}

function pageOf(filter: InquiryFilter): { page: number; pageSize: number } {
  const page = filter.page ?? 1
  const pageSize = filter.pageSize ?? 20
  if (!Number.isInteger(page) || page < 1) throw new AppError('invalid_input', 'page must be >= 1')
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new AppError('invalid_input', 'pageSize must be 1..100')
  return { page, pageSize }
}

export async function listInquiries(
  db: Db,
  session: AdminSessionLike,
  filter: InquiryFilter = {},
): Promise<{ items: InquiryListItem[]; total: number; page: number; pageSize: number }> {
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'read')
    const { page, pageSize } = pageOf(filter)
    const where = buildWhere(session, scope, filter)
    const total = await tx.query<{ n: string | number }>(`SELECT count(*) AS n FROM inquiry i WHERE ${where.sql}`, where.params)
    const n = where.params.length
    const rows = await tx.query<Row>(
      `SELECT ${LIST_COLUMNS} FROM inquiry i WHERE ${where.sql} ORDER BY i.received_at DESC, i.id DESC LIMIT $${n + 1} OFFSET $${n + 2}`,
      [...where.params, pageSize, (page - 1) * pageSize],
    )
    const target = await targetMinutes(tx, session.tenantId)
    const now = Date.now()
    return { items: rows.rows.map((r) => mapRow(r, scope, target, now)), total: Number(total.rows[0]?.n ?? 0), page, pageSize }
  })
}

/** 各状态的数量（状态标签页用）：受只看自己的约束，不含测试询盘 */
export async function countInquiriesByStatus(db: Db, session: AdminSessionLike): Promise<Record<InquiryStatus, number> & { all: number }> {
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'read')
    const params: unknown[] = [session.tenantId]
    let own = ''
    if (scope.own) {
      params.push(session.userId)
      own = ' AND assignee_id = $2'
    }
    const r = await tx.query<{ status: InquiryStatus; n: string | number }>(
      `SELECT status, count(*) AS n FROM inquiry WHERE tenant_id = $1 AND is_test = false${own} GROUP BY status`,
      params,
    )
    const out = Object.fromEntries(INQUIRY_STATUSES.map((s) => [s, 0])) as Record<InquiryStatus, number>
    for (const row of r.rows) out[row.status] = Number(row.n)
    const all = INQUIRY_STATUSES.filter((s) => s !== 'SPAM').reduce((a, s) => a + out[s], 0)
    return { ...out, all }
  })
}

/** 按人工身份，从当前状态可以去哪些状态 */
export function nextStatusesFor(current: InquiryStatus): InquiryStatus[] {
  const out: InquiryStatus[] = []
  for (const t of inquiryMachine.transitions) {
    if (!t.by.includes('human')) continue
    if (t.from !== current && t.from !== '*') continue
    if (t.to === current) continue
    if (!out.includes(t.to)) out.push(t.to)
  }
  return out
}

async function loadVisibleRow(tx: Tx, session: AdminSessionLike, scope: Scope, id: string, lock = false): Promise<(Row & Record<string, unknown>) | null> {
  const params: unknown[] = [session.tenantId, id]
  let own = ''
  if (scope.own) {
    params.push(session.userId)
    own = ' AND i.assignee_id = $3'
  }
  const r = await tx.query<Row & Record<string, unknown>>(
    `SELECT ${LIST_COLUMNS}, i.message, i.language, i.translations, i.summary_zh, i.product_ids, i.referrer_url, i.landing_url, i.utm
       FROM inquiry i WHERE i.tenant_id = $1 AND i.id = $2 AND i.is_test = false${own}${lock ? ' FOR UPDATE' : ''}`,
    params,
  )
  return r.rows[0] ?? null
}

export async function getInquiry(db: Db, session: AdminSessionLike, id: string, uiLocale = 'zh-CN'): Promise<InquiryDetail | null> {
  const inquiryId = assertUuid(id)
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'read')
    const row = await loadVisibleRow(tx, session, scope, inquiryId)
    if (!row) return null
    const target = await targetMinutes(tx, session.tenantId)
    const base = mapRow(row, scope, target, Date.now())
    const translations = (row.translations ?? {}) as InquiryDetail['translations']
    const summary = translations[uiLocale]?.summary ?? (row.summary_zh as string | null) ?? null
    const productIds = (row.product_ids as string[] | null) ?? []
    const products =
      productIds.length === 0
        ? []
        : (
            await tx.query<{ id: string; name_zh: string }>(`SELECT id, name_zh FROM product WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY name_zh`, [
              session.tenantId,
              productIds,
            ])
          ).rows.map((p) => ({ id: p.id, name: p.name_zh }))
    const ev = await tx.query<{
      id: string
      type: string
      actor_type: string
      actor_id: string | null
      payload: Record<string, unknown>
      created_at: Date | string
    }>(`SELECT id, type, actor_type, actor_id, payload, created_at FROM inquiry_event WHERE tenant_id = $1 AND inquiry_id = $2 ORDER BY created_at, id`, [
      session.tenantId,
      inquiryId,
    ])
    return {
      ...base,
      message: row.message as string,
      language: (row.language as string | null) ?? null,
      translations,
      summary,
      products,
      referrerUrl: (row.referrer_url as string | null) ?? null,
      landingUrl: (row.landing_url as string | null) ?? null,
      utm: (row.utm as Record<string, string> | null) ?? {},
      events: ev.rows.map((e) => ({
        id: e.id,
        type: e.type,
        actorType: e.actor_type,
        actorId: e.actor_id,
        payload: e.payload ?? {},
        createdAt: toDate(e.created_at),
      })),
      allowedNextStatuses: canWrite(scope.member, 'inquiry.reply') ? nextStatusesFor(base.status) : [],
    }
  })
}

/** 写操作的公共前半：权限、可见、加锁 */
async function lockForWrite(tx: Tx, session: AdminSessionLike, id: string): Promise<{ scope: Scope; row: Row & Record<string, unknown> }> {
  const scope = await scopeOf(tx, session, 'write')
  const row = await loadVisibleRow(tx, session, scope, id, true)
  if (!row) throw new AppError('not_found', 'inquiry not found')
  return { scope, row }
}

async function insertEvent(tx: Tx, session: AdminSessionLike, inquiryId: string, type: string, payload: Record<string, unknown>): Promise<string> {
  const r = await tx.query<{ id: string }>(
    `INSERT INTO inquiry_event (tenant_id, inquiry_id, type, actor_type, actor_id, payload) VALUES ($1, $2, $3, 'USER', $4, $5::jsonb) RETURNING id`,
    [session.tenantId, inquiryId, type, session.userId, JSON.stringify(payload)],
  )
  const eventId = r.rows[0]?.id
  if (!eventId) throw new AppError('internal', 'event insert returned no id')
  return eventId
}

export async function changeInquiryStatus(db: Db, session: AdminSessionLike, id: string, to: string): Promise<{ status: InquiryStatus }> {
  const inquiryId = assertUuid(id)
  if (!(INQUIRY_STATUSES as readonly string[]).includes(to)) throw new AppError('invalid_input', 'unknown status')
  const target = to as InquiryStatus
  return asMember(db, session, async (tx) => {
    const { row } = await lockForWrite(tx, session, inquiryId)
    if (!nextStatusesFor(row.status).includes(target)) throw new AppError('invalid_transition', `${row.status} → ${target} not allowed`)
    await tx.query(`UPDATE inquiry SET status = $3 WHERE tenant_id = $1 AND id = $2`, [session.tenantId, inquiryId, target])
    await insertEvent(tx, session, inquiryId, 'STATUS_CHANGE', { from: row.status, to: target })
    return { status: target }
  })
}

/** 本租户在职、且有回复询盘写权限的成员（分配下拉、提到同事） */
async function assignableMembers(tx: Tx, tenantId: string): Promise<{ userId: string; displayName: string; role: string }[]> {
  const r = await tx.query<{ user_id: string; display_name: string; role: string; membership_id: string }>(
    `SELECT m.user_id, u.display_name, m.role, m.id AS membership_id FROM membership m JOIN user_account u ON u.id = m.user_id
      WHERE m.tenant_id = $1 AND m.status = 'ACTIVE' ORDER BY u.display_name, m.user_id`,
    [tenantId],
  )
  const grants = await tx.query<{ membership_id: string; permission: string }>(
    `SELECT membership_id, permission FROM role_grant WHERE tenant_id = $1 AND revoked_at IS NULL`,
    [tenantId],
  )
  return r.rows
    .filter((m) => {
      const member: Member = { role: m.role as Member['role'], grants: grants.rows.filter((g) => g.membership_id === m.membership_id).map((g) => g.permission) }
      return accessOf(member, 'inquiry.reply').level === 'write'
    })
    .map((m) => ({ userId: m.user_id, displayName: m.display_name, role: m.role }))
}

async function activeMemberIds(tx: Tx, tenantId: string): Promise<Set<string>> {
  const r = await tx.query<{ user_id: string }>(`SELECT user_id FROM membership WHERE tenant_id = $1 AND status = 'ACTIVE'`, [tenantId])
  return new Set(r.rows.map((x) => x.user_id))
}

export async function listAssignableMembers(db: Db, session: AdminSessionLike): Promise<{ userId: string; displayName: string; role: string }[]> {
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'read')
    return assignableMembers(tx, session.tenantId)
  })
}

export async function assignInquiry(db: Db, session: AdminSessionLike, id: string, assigneeUserId: string | null): Promise<{ assigneeId: string | null }> {
  const inquiryId = assertUuid(id)
  const next = assigneeUserId === null ? null : assertUuid(assigneeUserId, 'assignee')
  return asMember(db, session, async (tx) => {
    const { row } = await lockForWrite(tx, session, inquiryId)
    if (next !== null) {
      const ok = (await assignableMembers(tx, session.tenantId)).some((m) => m.userId === next)
      if (!ok) throw new AppError('invalid_input', 'assignee is not an active member who can reply')
    }
    if (row.assignee_id === next) return { assigneeId: next }
    await tx.query(`UPDATE inquiry SET assignee_id = $3 WHERE tenant_id = $1 AND id = $2`, [session.tenantId, inquiryId, next])
    await insertEvent(tx, session, inquiryId, 'ASSIGN', { from: row.assignee_id, to: next })
    return { assigneeId: next }
  })
}

export async function addInquiryNote(db: Db, session: AdminSessionLike, id: string, text: string, mentionUserIds: readonly string[] = []): Promise<string> {
  const inquiryId = assertUuid(id)
  const body = typeof text === 'string' ? text.trim() : ''
  if (body.length < 1 || body.length > 4000) throw new AppError('invalid_input', 'note must be 1..4000 characters')
  if (!Array.isArray(mentionUserIds) || mentionUserIds.length > 20) throw new AppError('invalid_input', 'at most 20 mentions')
  const mentions = [...new Set(mentionUserIds.map((m) => assertUuid(m, 'mention')))]
  return asMember(db, session, async (tx) => {
    await lockForWrite(tx, session, inquiryId)
    if (mentions.length > 0) {
      const members = await activeMemberIds(tx, session.tenantId)
      if (!mentions.every((m) => members.has(m))) throw new AppError('invalid_input', 'mention is not an active member')
    }
    return insertEvent(tx, session, inquiryId, 'NOTE', { text: body, mentions })
  })
}

export function normalizeTags(tags: readonly unknown[]): string[] {
  if (!Array.isArray(tags)) throw new AppError('invalid_input', 'tags must be an array')
  const out: string[] = []
  for (const t of tags) {
    if (typeof t !== 'string') throw new AppError('invalid_input', 'tag must be a string')
    const v = t.trim()
    if (v === '') continue
    if (v.length > 40) throw new AppError('invalid_input', 'tag longer than 40 characters')
    if (!out.includes(v)) out.push(v)
  }
  if (out.length > 20) throw new AppError('invalid_input', 'at most 20 tags')
  return out
}

export async function setInquiryTags(db: Db, session: AdminSessionLike, id: string, tags: readonly string[]): Promise<string[]> {
  const inquiryId = assertUuid(id)
  const next = normalizeTags(tags)
  return asMember(db, session, async (tx) => {
    const { row } = await lockForWrite(tx, session, inquiryId)
    const prev = row.tags ?? []
    if (prev.length === next.length && prev.every((t, i) => t === next[i])) return next
    await tx.query(`UPDATE inquiry SET tags = $3::text[] WHERE tenant_id = $1 AND id = $2`, [session.tenantId, inquiryId, next])
    await insertEvent(tx, session, inquiryId, 'TAGS_CHANGED', { added: next.filter((t) => !prev.includes(t)), removed: prev.filter((t) => !next.includes(t)) })
    return next
  })
}

const CSV_HEADER = [
  'id',
  'received_at',
  'status',
  'channel',
  'buyer_name',
  'buyer_company',
  'buyer_email',
  'buyer_phone',
  'buyer_country',
  'subject',
  'quality_tier',
  'tags',
  'assignee_id',
] as const

/** 一个 CSV 单元格：防公式注入（以 = + - @ 制表符 回车 开头的加单引号），再按 RFC 4180 转义 */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : value instanceof Date ? value.toISOString() : String(value)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  // 含分号也加引号：列表分隔符是分号的地区（德、越等）Excel 按分号切分，不加引号会切出以 = 开头的新单元格（预审 P1）
  return /[",;\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export async function exportInquiriesCsv(
  db: Db,
  session: AdminSessionLike,
  filter: InquiryFilter,
  opts: { reverified: boolean },
): Promise<{ csv: string; rows: number }> {
  if (opts?.reverified !== true) throw new AppError('precondition_failed', 're-verification required before export')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'read')
    requireAccess(scope.member, 'inquiry.export', 'write')
    const where = buildWhere(session, scope, filter)
    const rows = await tx.query<Row>(
      `SELECT ${LIST_COLUMNS} FROM inquiry i WHERE ${where.sql} ORDER BY i.received_at DESC, i.id DESC LIMIT ${EXPORT_MAX_ROWS}`,
      where.params,
    )
    const target = await targetMinutes(tx, session.tenantId)
    const now = Date.now()
    const lines = [CSV_HEADER.join(',')]
    for (const r of rows.rows) {
      const it = mapRow(r, scope, target, now)
      lines.push(
        [
          it.id,
          it.receivedAt,
          it.status,
          it.channel,
          it.buyerName,
          it.buyerCompany,
          it.buyerEmail,
          it.buyerPhone,
          it.buyerCountry,
          it.subject,
          it.qualityTier,
          it.tags.join(';'),
          it.assigneeId,
        ]
          .map(csvCell)
          .join(','),
      )
    }
    const { page: _p, pageSize: _s, ...auditFilter } = filter
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, metadata) VALUES ($1, 'USER', $2, 'inquiry.export', 'inquiry', $3::jsonb)`,
      [session.tenantId, session.userId, JSON.stringify({ rows: rows.rows.length, filter: auditFilter })],
    )
    return { csv: `${lines.join('\r\n')}\r\n`, rows: rows.rows.length }
  })
}

export async function countUnrepliedInquiries(db: Db, session: AdminSessionLike): Promise<number> {
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'read')
    const params: unknown[] = [session.tenantId]
    let own = ''
    if (scope.own) {
      params.push(session.userId)
      own = ' AND assignee_id = $2'
    }
    const r = await tx.query<{ n: string | number }>(
      `SELECT count(*) AS n FROM inquiry WHERE tenant_id = $1 AND is_test = false AND status = 'NEW'${own}`,
      params,
    )
    return Number(r.rows[0]?.n ?? 0)
  })
}

/** 当前成员在询盘上的能力，界面据此显示或隐藏按钮（真正的校验仍在各写函数里） */
export async function inquiryCapabilities(db: Db, session: AdminSessionLike): Promise<{ canReply: boolean; canExport: boolean }> {
  return asMember(db, session, async (tx) => {
    const member = await loadMember(tx, session)
    return { canReply: canWrite(member, 'inquiry.reply'), canExport: canWrite(member, 'inquiry.export') }
  })
}
