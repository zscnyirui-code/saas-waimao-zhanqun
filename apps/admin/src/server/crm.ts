// ADM-CRM 客户与线索的服务端仓库（规格 docs/engineering/adm-crm-spec.md 第 A 节）。
// 所有读写经 asMember（db.asTenant，非成员转 forbidden）；租户号、用户号只取会话；SQL 一律参数化。
// 权限沿用询盘的三项：读 inquiry.view，写 inquiry.reply；VIEWER 隐藏联系方式，SALES 开了“只看自己”时只看与自己有关的公司。
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { type AdminSessionLike, asMember, assertUuid, type CurrentMember, canWrite, loadMember, requireAccess } from './member'

export const DEAL_STAGES = ['NEW', 'IN_PROGRESS', 'QUOTED', 'NEGOTIATING', 'WON', 'LOST'] as const
export type DealStage = (typeof DEAL_STAGES)[number]
export const TASK_STATUSES = ['OPEN', 'DONE', 'CANCELLED'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]
export const SEGMENTS = ['all', 'active', 'new', 'won', 'dormant'] as const
export type Segment = (typeof SEGMENTS)[number]

const DAY_MS = 86_400_000
const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/
const EMAIL_RE = /^[^@\s]+@[^@\s]+$/
const E164_RE = /^\+[0-9]{6,15}$/
const COUNTRY_RE = /^[A-Z]{2}$/
const LANG_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/
const CURRENCY_RE = /^[A-Z]{3}$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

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

/** 参数收集器：push 一个值，拿回它的占位符 */
class P {
  readonly values: unknown[] = []
  add(v: unknown): string {
    this.values.push(v)
    return `$${this.values.length}`
  }
}

/** 只看自己时，公司 co 可见的条件（规格 A0） */
function companyVisible(scope: Scope, p: P, alias = 'co'): string {
  if (!scope.own) return 'true'
  const me = p.add(scope.member.userId)
  const mid = p.add(scope.member.membershipId)
  return `(${alias}.created_by = ${me}
    OR EXISTS (SELECT 1 FROM contact c JOIN inquiry i ON i.tenant_id = c.tenant_id AND i.contact_id = c.id
                WHERE c.tenant_id = ${alias}.tenant_id AND c.company_id = ${alias}.id AND i.assignee_id = ${me})
    OR EXISTS (SELECT 1 FROM deal d WHERE d.tenant_id = ${alias}.tenant_id AND d.company_id = ${alias}.id AND d.owner_membership_id = ${mid}))`
}

/** 只看自己时，联系人 ct 可见的条件：有公司按公司判断，没有公司按联系人自己判断 */
function contactVisible(scope: Scope, p: P, alias = 'ct'): string {
  if (!scope.own) return 'true'
  const me = p.add(scope.member.userId)
  const mid = p.add(scope.member.membershipId)
  return `(CASE WHEN ${alias}.company_id IS NOT NULL THEN EXISTS (
      SELECT 1 FROM company co2 WHERE co2.tenant_id = ${alias}.tenant_id AND co2.id = ${alias}.company_id AND ${companyVisibleInline('co2', me, mid)})
    ELSE (${alias}.created_by = ${me}
      OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = ${alias}.tenant_id AND i.contact_id = ${alias}.id AND i.assignee_id = ${me})
      OR EXISTS (SELECT 1 FROM deal d WHERE d.tenant_id = ${alias}.tenant_id AND d.contact_id = ${alias}.id AND d.owner_membership_id = ${mid}))
    END)`
}

function companyVisibleInline(alias: string, me: string, mid: string): string {
  return `(${alias}.created_by = ${me}
    OR EXISTS (SELECT 1 FROM contact c JOIN inquiry i ON i.tenant_id = c.tenant_id AND i.contact_id = c.id
                WHERE c.tenant_id = ${alias}.tenant_id AND c.company_id = ${alias}.id AND i.assignee_id = ${me})
    OR EXISTS (SELECT 1 FROM deal d WHERE d.tenant_id = ${alias}.tenant_id AND d.company_id = ${alias}.id AND d.owner_membership_id = ${mid}))`
}

/** 商机 d 可见：挂的公司或联系人可见，或负责人是自己 */
function dealVisible(scope: Scope, p: P, alias = 'd'): string {
  if (!scope.own) return 'true'
  const me = p.add(scope.member.userId)
  const mid = p.add(scope.member.membershipId)
  // 有公司按公司判断（预审 C2：公司不可见时不能经联系人绕进来），没有公司才看联系人
  return `(${alias}.owner_membership_id = ${mid}
    OR (${alias}.company_id IS NOT NULL AND EXISTS (SELECT 1 FROM company co3 WHERE co3.tenant_id = ${alias}.tenant_id AND co3.id = ${alias}.company_id AND ${companyVisibleInline('co3', me, mid)}))
    OR (${alias}.company_id IS NULL AND ${alias}.contact_id IS NOT NULL AND EXISTS (SELECT 1 FROM contact ct3 WHERE ct3.tenant_id = ${alias}.tenant_id AND ct3.id = ${alias}.contact_id AND ${contactVisibleInline('ct3', me, mid)})))`
}

function contactVisibleInline(alias: string, me: string, mid: string): string {
  return `(CASE WHEN ${alias}.company_id IS NOT NULL THEN EXISTS (
      SELECT 1 FROM company co4 WHERE co4.tenant_id = ${alias}.tenant_id AND co4.id = ${alias}.company_id AND ${companyVisibleInline('co4', me, mid)})
    ELSE (${alias}.created_by = ${me}
      OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = ${alias}.tenant_id AND i.contact_id = ${alias}.id AND i.assignee_id = ${me})
      OR EXISTS (SELECT 1 FROM deal d WHERE d.tenant_id = ${alias}.tenant_id AND d.contact_id = ${alias}.id AND d.owner_membership_id = ${mid}))
    END)`
}

const toDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v))
const dateOnly = (v: Date | string | null): string | null => {
  if (v === null) return null
  if (typeof v === 'string') return v.slice(0, 10)
  return `${v.getUTCFullYear()}-${String(v.getUTCMonth() + 1).padStart(2, '0')}-${String(v.getUTCDate()).padStart(2, '0')}`
}

// ---------------------------------------------------------------- 输入规整

function text(v: unknown, what: string, min: number, max: number): string {
  if (typeof v !== 'string') throw new AppError('invalid_input', `${what} must be a string`)
  const s = v.trim()
  if (s.length < min || s.length > max) throw new AppError('invalid_input', `${what} must be ${min}..${max} characters`)
  return s
}

function optText(v: unknown, what: string, max: number): string | null {
  if (v === undefined || v === null) return null
  const s = text(v, what, 0, max)
  return s === '' ? null : s
}

export function normalizeTagList(tags: unknown, max = 30): string[] {
  if (!Array.isArray(tags)) throw new AppError('invalid_input', 'tags must be an array')
  const out: string[] = []
  for (const t of tags) {
    if (typeof t !== 'string') throw new AppError('invalid_input', 'tag must be a string')
    const v = t.trim()
    if (v === '') continue
    if (v.length > 40) throw new AppError('invalid_input', 'tag longer than 40 characters')
    if (!out.includes(v)) out.push(v)
  }
  if (out.length > max) throw new AppError('invalid_input', `at most ${max} tags`)
  return out
}

function domainOf(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string') throw new AppError('invalid_input', 'emailDomain must be a string')
  const d = v.trim().toLowerCase()
  if (d.length > 253 || !DOMAIN_RE.test(d)) throw new AppError('invalid_input', 'emailDomain is not a valid domain')
  return d
}

function websiteOf(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string') throw new AppError('invalid_input', 'website must be a string')
  const w = v.trim()
  if (w.length > 2048 || !/^https?:\/\/\S+$/.test(w)) throw new AppError('invalid_input', 'website must start with http:// or https://')
  return w
}

function countryOf(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string' || !COUNTRY_RE.test(v)) throw new AppError('invalid_input', 'country must be two upper-case letters')
  return v
}

function emailOf(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string') throw new AppError('invalid_input', 'email must be a string')
  const e = v.trim().toLowerCase()
  if (e.length > 320 || !EMAIL_RE.test(e)) throw new AppError('invalid_input', 'email is not valid')
  return e
}

function phoneOf(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string' || !E164_RE.test(v.trim())) throw new AppError('invalid_input', 'phone must be E.164 (+ and 6..15 digits)')
  return v.trim()
}

function languageOf(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string' || !LANG_RE.test(v)) throw new AppError('invalid_input', 'language is not a valid tag')
  return v
}

/** 唯一约束冲突转成 conflict */
function isUniqueViolation(e: unknown): boolean {
  const code = (e as { code?: unknown })?.code
  return code === '23505' || (e instanceof Error && /duplicate key|unique constraint/i.test(e.message))
}

// ---------------------------------------------------------------- 列表

export interface CompanyFilter {
  segment?: string
  q?: string
  country?: string
  tag?: string
  page?: number
  pageSize?: number
}

/** 沿用安全整数的 number 接口；超出范围的历史金额和累计金额用十进制整数字符串，便于无损序列化。 */
type MinorAmount = number | string

function readMinor(text: string): MinorAmount {
  const value = BigInt(text)
  return value >= Number.MIN_SAFE_INTEGER && value <= Number.MAX_SAFE_INTEGER ? Number(value) : text
}

export interface Money {
  currency: string
  amountMinor: MinorAmount
}

export interface CompanyListItem {
  id: string
  name: string
  country: string | null
  tags: string[]
  primaryContact: { id: string; name: string | null } | null
  inquiryCount: number
  wonAmounts: Money[]
  lastInteractionAt: Date
}

/** 每个公司的派生列：最近互动、有无成交、有无商机、询盘数 */
function baseCte(session: AdminSessionLike, scope: Scope, p: P): string {
  const tenant = p.add(session.tenantId)
  return `base AS (
    SELECT co.id, co.name, co.country, co.tags, co.created_at,
      COALESCE(GREATEST(
        (SELECT max(i.received_at) FROM inquiry i JOIN contact c ON c.tenant_id = i.tenant_id AND c.id = i.contact_id
          WHERE i.tenant_id = co.tenant_id AND c.company_id = co.id AND i.is_test = false),
        (SELECT max(a.occurred_at) FROM activity a WHERE a.tenant_id = co.tenant_id AND (
          a.company_id = co.id
          OR a.contact_id IN (SELECT c.id FROM contact c WHERE c.tenant_id = co.tenant_id AND c.company_id = co.id)
          OR a.deal_id IN (SELECT d.id FROM deal d WHERE d.tenant_id = co.tenant_id AND d.company_id = co.id)))
      ), co.created_at) AS last_at,
      EXISTS (SELECT 1 FROM deal d WHERE d.tenant_id = co.tenant_id AND d.company_id = co.id AND d.stage = 'WON') AS has_won,
      EXISTS (SELECT 1 FROM deal d WHERE d.tenant_id = co.tenant_id AND d.company_id = co.id) AS has_deal,
      (SELECT count(*) FROM inquiry i JOIN contact c ON c.tenant_id = i.tenant_id AND c.id = i.contact_id
        WHERE i.tenant_id = co.tenant_id AND c.company_id = co.id AND i.is_test = false) AS inquiry_count
    FROM company co
    WHERE co.tenant_id = ${tenant} AND ${companyVisible(scope, p)}
  )`
}

function segmentSql(seg: Segment, p: P): string {
  const now = Date.now()
  switch (seg) {
    case 'active':
      return `b.last_at >= ${p.add(new Date(now - 30 * DAY_MS).toISOString())}::timestamptz`
    case 'new':
      return `b.created_at >= ${p.add(new Date(now - 30 * DAY_MS).toISOString())}::timestamptz AND NOT b.has_deal`
    case 'won':
      return 'b.has_won'
    case 'dormant':
      return `b.last_at < ${p.add(new Date(now - 90 * DAY_MS).toISOString())}::timestamptz`
    default:
      return 'true'
  }
}

async function wonAmountsFor(tx: Tx, tenantId: string, companyIds: string[]): Promise<Map<string, Money[]>> {
  const out = new Map<string, Money[]>()
  if (companyIds.length === 0) return out
  const r = await tx.query<{ company_id: string; currency: string; total: string }>(
    `SELECT company_id, currency, sum(amount_minor)::text AS total FROM deal
      WHERE tenant_id = $1 AND company_id = ANY($2::uuid[]) AND stage = 'WON' AND amount_minor IS NOT NULL
      GROUP BY company_id, currency ORDER BY currency`,
    [tenantId, companyIds],
  )
  for (const row of r.rows) {
    const list = out.get(row.company_id) ?? []
    list.push({ currency: row.currency, amountMinor: readMinor(row.total) })
    out.set(row.company_id, list)
  }
  return out
}

export async function listCompanies(
  db: Db,
  session: AdminSessionLike,
  filter: CompanyFilter = {},
): Promise<{ items: CompanyListItem[]; total: number; page: number; pageSize: number; counts: Record<Segment, number> }> {
  const segment = (filter.segment ?? 'all') as Segment
  if (!(SEGMENTS as readonly string[]).includes(segment)) throw new AppError('invalid_input', 'unknown segment')
  const page = filter.page ?? 1
  const pageSize = filter.pageSize ?? 20
  if (!Number.isInteger(page) || page < 1) throw new AppError('invalid_input', 'page must be >= 1')
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new AppError('invalid_input', 'pageSize must be 1..100')
  const country = filter.country === undefined || filter.country === '' ? null : countryOf(filter.country)
  const q = filter.q === undefined ? '' : filter.q.trim()
  if (q.length > 100) throw new AppError('invalid_input', 'query too long')
  const tag = filter.tag === undefined || filter.tag === '' ? null : text(filter.tag, 'tag', 1, 40)

  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'read')
    // 每条查询各用一套参数：PGlite 推不出没被引用的参数类型
    const parts = (p: P) => {
      const cte = baseCte(session, scope, p)
      const conds: string[] = []
      if (country) conds.push(`b.country = ${p.add(country)}`)
      if (tag) conds.push(`${p.add(tag)} = ANY(b.tags)`)
      if (q) {
        const like = p.add(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)
        conds.push(
          `(b.name ILIKE ${like} OR EXISTS (SELECT 1 FROM contact c WHERE c.tenant_id = ${p.add(session.tenantId)} AND c.company_id = b.id AND (c.name ILIKE ${like}${scope.redact ? '' : ` OR c.email ILIKE ${like}`})))`,
        )
      }
      return { cte, filterSql: conds.length ? conds.join(' AND ') : 'true' }
    }
    // 各分段数量：受同样的关键词、国家、标签筛选与只看自己约束
    const pc0 = new P()
    const c0 = parts(pc0)
    const countParts = SEGMENTS.map((s) => `count(*) FILTER (WHERE ${segmentSql(s, pc0)}) AS "${s}"`).join(', ')
    const counted = await tx.query<Record<Segment, string | number>>(`WITH ${c0.cte} SELECT ${countParts} FROM base b WHERE ${c0.filterSql}`, pc0.values)
    const counts = Object.fromEntries(SEGMENTS.map((s) => [s, Number(counted.rows[0]?.[s] ?? 0)])) as Record<Segment, number>
    const p = new P()
    const { cte, filterSql } = parts(p)
    const segSql = segmentSql(segment, p)
    const limit = p.add(pageSize)
    const offset = p.add((page - 1) * pageSize)
    const rows = await tx.query<{ id: string; name: string; country: string | null; tags: string[]; last_at: Date | string; inquiry_count: string | number }>(
      `WITH ${cte} SELECT b.id, b.name, b.country, b.tags, b.last_at, b.inquiry_count FROM base b WHERE ${filterSql} AND ${segSql}
        ORDER BY b.last_at DESC, b.id DESC LIMIT ${limit} OFFSET ${offset}`,
      p.values,
    )
    const ids = rows.rows.map((r) => r.id)
    const won = await wonAmountsFor(tx, session.tenantId, ids)
    const primary = new Map<string, { id: string; name: string | null }>()
    if (ids.length) {
      const pc = await tx.query<{ company_id: string; id: string; name: string | null }>(
        `SELECT DISTINCT ON (company_id) company_id, id, name FROM contact WHERE tenant_id = $1 AND company_id = ANY($2::uuid[]) ORDER BY company_id, created_at, id`,
        [session.tenantId, ids],
      )
      for (const r of pc.rows) primary.set(r.company_id, { id: r.id, name: r.name })
    }
    return {
      items: rows.rows.map((r) => ({
        id: r.id,
        name: r.name,
        country: r.country,
        tags: r.tags ?? [],
        primaryContact: primary.get(r.id) ?? null,
        inquiryCount: Number(r.inquiry_count),
        wonAmounts: won.get(r.id) ?? [],
        lastInteractionAt: toDate(r.last_at),
      })),
      total: counts[segment],
      page,
      pageSize,
      counts,
    }
  })
}

// ---------------------------------------------------------------- 详情

export interface ContactView {
  id: string
  name: string | null
  email: string | null
  phone: string | null
  country: string | null
  language: string | null
  tags: string[]
}

export interface DealView {
  id: string
  title: string
  stage: DealStage
  amountMinor: MinorAmount | null
  currency: string | null
  nextFollowUpOn: string | null
  closeReason: string | null
  ownerUserId: string | null
}

export interface TaskView {
  id: string
  title: string
  status: TaskStatus
  dueAt: Date | null
  assigneeUserId: string | null
  contactId: string | null
  dealId: string | null
}

export interface TimelineItem {
  kind: string
  title: string
  at: Date
  actorId: string | null
}

export interface CompanyDetail {
  id: string
  name: string
  emailDomain: string | null
  website: string | null
  country: string | null
  tags: string[]
  source: string
  createdAt: Date
  contacts: ContactView[]
  deals: DealView[]
  tasks: TaskView[]
  timeline: TimelineItem[]
  stats: { inquiryCount: number; wonAmounts: Money[]; openDeals: number; openTasks: number }
  contactRedacted: boolean
}

async function visibleCompany(tx: Tx, session: AdminSessionLike, scope: Scope, id: string, lock = false): Promise<Record<string, unknown> | null> {
  const p = new P()
  const t = p.add(session.tenantId)
  const i = p.add(id)
  const r = await tx.query<Record<string, unknown>>(
    `SELECT co.* FROM company co WHERE co.tenant_id = ${t} AND co.id = ${i} AND ${companyVisible(scope, p)}${lock ? ' FOR UPDATE' : ''}`,
    p.values,
  )
  return r.rows[0] ?? null
}

async function visibleContact(tx: Tx, session: AdminSessionLike, scope: Scope, id: string, lock = false): Promise<Record<string, unknown> | null> {
  const p = new P()
  const t = p.add(session.tenantId)
  const i = p.add(id)
  const r = await tx.query<Record<string, unknown>>(
    `SELECT ct.* FROM contact ct WHERE ct.tenant_id = ${t} AND ct.id = ${i} AND ${contactVisible(scope, p)}${lock ? ' FOR UPDATE' : ''}`,
    p.values,
  )
  return r.rows[0] ?? null
}

async function visibleDeal(tx: Tx, session: AdminSessionLike, scope: Scope, id: string, lock = false): Promise<Record<string, unknown> | null> {
  const p = new P()
  const t = p.add(session.tenantId)
  const i = p.add(id)
  const r = await tx.query<Record<string, unknown>>(
    `SELECT d.* FROM deal d WHERE d.tenant_id = ${t} AND d.id = ${i} AND ${dealVisible(scope, p)}${lock ? ' FOR UPDATE' : ''}`,
    p.values,
  )
  return r.rows[0] ?? null
}

export async function getCompany(db: Db, session: AdminSessionLike, id: string): Promise<CompanyDetail | null> {
  const companyId = assertUuid(id)
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'read')
    const co = await visibleCompany(tx, session, scope, companyId)
    if (!co) return null
    const tid = session.tenantId
    const contacts = await tx.query<{
      id: string
      name: string | null
      email: string | null
      phone: string | null
      country: string | null
      language: string | null
      tags: string[]
    }>(`SELECT id, name, email, phone, country, language, tags FROM contact WHERE tenant_id = $1 AND company_id = $2 ORDER BY created_at, id`, [tid, companyId])
    const deals = await tx.query<{
      id: string
      title: string
      stage: DealStage
      amount_minor: string | null
      currency: string | null
      next_follow_up_on: Date | string | null
      close_reason: string | null
      owner_user_id: string | null
    }>(
      `SELECT d.id, d.title, d.stage, d.amount_minor::text AS amount_minor, d.currency, d.next_follow_up_on, d.close_reason, m.user_id AS owner_user_id
         FROM deal d LEFT JOIN membership m ON m.tenant_id = d.tenant_id AND m.id = d.owner_membership_id
        WHERE d.tenant_id = $1 AND d.company_id = $2 ORDER BY d.updated_at DESC, d.id`,
      [tid, companyId],
    )
    const tasks = await tx.query<{
      id: string
      title: string
      status: TaskStatus
      due_at: Date | string | null
      assignee_user_id: string | null
      contact_id: string | null
      deal_id: string | null
    }>(
      `SELECT t.id, t.title, t.status, t.due_at, m.user_id AS assignee_user_id, t.contact_id, t.deal_id
         FROM task t LEFT JOIN membership m ON m.tenant_id = t.tenant_id AND m.id = t.assignee_membership_id
        WHERE t.tenant_id = $1 AND (
          t.contact_id IN (SELECT id FROM contact WHERE tenant_id = $1 AND company_id = $2)
          OR t.deal_id IN (SELECT id FROM deal WHERE tenant_id = $1 AND company_id = $2))
        ORDER BY (t.status = 'OPEN') DESC, t.due_at ASC NULLS LAST, t.id`,
      [tid, companyId],
    )
    const inquiries = await tx.query<{ id: string; subject: string | null; received_at: Date | string }>(
      `SELECT i.id, i.subject, i.received_at FROM inquiry i JOIN contact c ON c.tenant_id = i.tenant_id AND c.id = i.contact_id
        WHERE i.tenant_id = $1 AND c.company_id = $2 AND i.is_test = false ORDER BY i.received_at DESC LIMIT 50`,
      [tid, companyId],
    )
    const acts = await tx.query<{ kind: string; note: string | null; occurred_at: Date | string; actor_id: string | null }>(
      `SELECT a.kind, a.note, a.occurred_at, a.actor_id FROM activity a
        WHERE a.tenant_id = $1 AND (a.company_id = $2
          OR a.contact_id IN (SELECT id FROM contact WHERE tenant_id = $1 AND company_id = $2)
          OR a.deal_id IN (SELECT id FROM deal WHERE tenant_id = $1 AND company_id = $2))
        ORDER BY a.occurred_at DESC LIMIT 50`,
      [tid, companyId],
    )
    const timeline: TimelineItem[] = [
      ...inquiries.rows.map((r) => ({ kind: 'INQUIRY', title: r.subject ?? '', at: toDate(r.received_at), actorId: null })),
      ...acts.rows.map((r) => ({ kind: r.kind, title: r.note ?? '', at: toDate(r.occurred_at), actorId: r.actor_id })),
    ]
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, 50)
    const won = (await wonAmountsFor(tx, tid, [companyId])).get(companyId) ?? []
    const inquiryCount = await tx.query<{ n: string | number }>(
      `SELECT count(*) AS n FROM inquiry i JOIN contact c ON c.tenant_id = i.tenant_id AND c.id = i.contact_id WHERE i.tenant_id = $1 AND c.company_id = $2 AND i.is_test = false`,
      [tid, companyId],
    )
    const dealViews: DealView[] = deals.rows.map((d) => ({
      id: d.id,
      title: d.title,
      stage: d.stage,
      amountMinor: d.amount_minor === null ? null : readMinor(d.amount_minor),
      currency: d.currency,
      nextFollowUpOn: dateOnly(d.next_follow_up_on),
      closeReason: d.close_reason,
      ownerUserId: d.owner_user_id,
    }))
    const taskViews: TaskView[] = tasks.rows.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      dueAt: t.due_at === null ? null : toDate(t.due_at),
      assigneeUserId: t.assignee_user_id,
      contactId: t.contact_id,
      dealId: t.deal_id,
    }))
    return {
      id: co.id as string,
      name: co.name as string,
      emailDomain: (co.email_domain as string | null) ?? null,
      website: (co.website as string | null) ?? null,
      country: (co.country as string | null) ?? null,
      tags: (co.tags as string[] | null) ?? [],
      source: co.source as string,
      createdAt: toDate(co.created_at as Date | string),
      contacts: contacts.rows.map((c) => ({ ...c, tags: c.tags ?? [], email: scope.redact ? null : c.email, phone: scope.redact ? null : c.phone })),
      deals: dealViews,
      tasks: taskViews,
      timeline,
      stats: {
        inquiryCount: Number(inquiryCount.rows[0]?.n ?? 0),
        wonAmounts: won,
        openDeals: dealViews.filter((d) => d.stage !== 'WON' && d.stage !== 'LOST').length,
        openTasks: taskViews.filter((t) => t.status === 'OPEN').length,
      },
      contactRedacted: scope.redact,
    }
  })
}

// ---------------------------------------------------------------- 公司与联系人

export interface CompanyInput {
  name: string
  emailDomain?: string | null
  website?: string | null
  country?: string | null
  tags?: string[]
}

export async function createCompany(db: Db, session: AdminSessionLike, input: CompanyInput): Promise<string> {
  const name = text(input?.name, 'name', 1, 300)
  const emailDomain = domainOf(input.emailDomain)
  const website = websiteOf(input.website)
  const country = countryOf(input.country)
  const tags = input.tags === undefined ? [] : normalizeTagList(input.tags)
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    try {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO company (tenant_id, name, email_domain, website, country, tags, source, created_by) VALUES ($1, $2, $3, $4, $5, $6::text[], 'MANUAL', $7) RETURNING id`,
        [session.tenantId, name, emailDomain, website, country, tags, session.userId],
      )
      return firstId(r.rows)
    } catch (e) {
      if (isUniqueViolation(e)) throw new AppError('conflict', 'a company with this email domain already exists')
      throw e
    }
  })
}

function firstId(rows: { id: string }[]): string {
  const id = rows[0]?.id
  if (!id) throw new AppError('internal', 'insert returned no id')
  return id
}

export async function updateCompany(db: Db, session: AdminSessionLike, id: string, patch: Partial<CompanyInput>): Promise<void> {
  const companyId = assertUuid(id)
  const sets: string[] = []
  const vals: unknown[] = []
  const set = (col: string, v: unknown, cast = '') => {
    vals.push(v)
    sets.push(`${col} = $${vals.length + 2}${cast}`)
  }
  if (patch === null || typeof patch !== 'object') throw new AppError('invalid_input', 'patch must be an object')
  if ('name' in patch && patch.name !== undefined) set('name', text(patch.name, 'name', 1, 300))
  if ('emailDomain' in patch && patch.emailDomain !== undefined) set('email_domain', domainOf(patch.emailDomain))
  if ('website' in patch && patch.website !== undefined) set('website', websiteOf(patch.website))
  if ('country' in patch && patch.country !== undefined) set('country', countryOf(patch.country))
  if ('tags' in patch && patch.tags !== undefined) set('tags', patch.tags === null ? [] : normalizeTagList(patch.tags), '::text[]')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    if (!(await visibleCompany(tx, session, scope, companyId, true))) throw new AppError('not_found', 'company not found')
    if (sets.length === 0) return
    try {
      await tx.query(`UPDATE company SET ${sets.join(', ')} WHERE tenant_id = $1 AND id = $2`, [session.tenantId, companyId, ...vals])
    } catch (e) {
      if (isUniqueViolation(e)) throw new AppError('conflict', 'a company with this email domain already exists')
      throw e
    }
  })
}

export interface ContactInput {
  companyId?: string | null
  name?: string | null
  email?: string | null
  phone?: string | null
  country?: string | null
  language?: string | null
}

export async function createContact(db: Db, session: AdminSessionLike, input: ContactInput): Promise<string> {
  const name = optText(input?.name, 'name', 200)
  const email = emailOf(input.email)
  const phone = phoneOf(input.phone)
  const country = countryOf(input.country)
  const language = languageOf(input.language)
  const companyId = input.companyId === undefined || input.companyId === null || input.companyId === '' ? null : assertUuid(input.companyId, 'companyId')
  if (name === null && email === null && phone === null) throw new AppError('invalid_input', 'name, email or phone is required')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    if (companyId && !(await visibleCompany(tx, session, scope, companyId))) throw new AppError('invalid_input', 'company not found')
    try {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO contact (tenant_id, company_id, name, email, phone, country, language, source, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, 'MANUAL', $8) RETURNING id`,
        [session.tenantId, companyId, name, email, phone, country, language, session.userId],
      )
      return firstId(r.rows)
    } catch (e) {
      if (isUniqueViolation(e)) throw new AppError('conflict', 'a contact with this email already exists')
      throw e
    }
  })
}

export async function updateContact(db: Db, session: AdminSessionLike, id: string, patch: ContactInput): Promise<void> {
  const contactId = assertUuid(id)
  if (patch === null || typeof patch !== 'object') throw new AppError('invalid_input', 'patch must be an object')
  const next: Record<string, unknown> = {}
  if (patch.name !== undefined) next.name = optText(patch.name, 'name', 200)
  if (patch.email !== undefined) next.email = emailOf(patch.email)
  if (patch.phone !== undefined) next.phone = phoneOf(patch.phone)
  if (patch.country !== undefined) next.country = countryOf(patch.country)
  if (patch.language !== undefined) next.language = languageOf(patch.language)
  if (patch.companyId !== undefined) next.company_id = patch.companyId === null || patch.companyId === '' ? null : assertUuid(patch.companyId, 'companyId')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    const cur = await visibleContact(tx, session, scope, contactId, true)
    if (!cur) throw new AppError('not_found', 'contact not found')
    if (typeof next.company_id === 'string' && !(await visibleCompany(tx, session, scope, next.company_id)))
      throw new AppError('invalid_input', 'company not found')
    const merged = { name: cur.name, email: cur.email, phone: cur.phone, ...next }
    if (merged.name == null && merged.email == null && merged.phone == null) throw new AppError('invalid_input', 'name, email or phone is required')
    const cols = Object.keys(next)
    if (cols.length === 0) return
    try {
      await tx.query(`UPDATE contact SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')} WHERE tenant_id = $1 AND id = $2`, [
        session.tenantId,
        contactId,
        ...cols.map((c) => next[c]),
      ])
    } catch (e) {
      if (isUniqueViolation(e)) throw new AppError('conflict', 'a contact with this email already exists')
      throw e
    }
  })
}

// ---------------------------------------------------------------- 商机

async function membershipOf(tx: Tx, tenantId: string, userId: string): Promise<string> {
  const r = await tx.query<{ id: string }>(`SELECT id FROM membership WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`, [tenantId, userId])
  const id = r.rows[0]?.id
  if (!id) throw new AppError('invalid_input', 'user is not an active member')
  return id
}

export interface DealInput {
  title: string
  companyId?: string | null
  contactId?: string | null
  amountMinor?: number | null
  currency?: string | null
  nextFollowUpOn?: string | null
  ownerUserId?: string | null
}

export async function createDeal(db: Db, session: AdminSessionLike, input: DealInput): Promise<string> {
  const title = text(input?.title, 'title', 1, 200)
  const amount = input.amountMinor ?? null
  const currency = input.currency ?? null
  if ((amount === null) !== (currency === null)) throw new AppError('invalid_input', 'amount and currency go together')
  if (amount !== null && (!Number.isSafeInteger(amount) || amount < 0)) throw new AppError('invalid_input', 'amountMinor must be a non-negative integer')
  if (currency !== null && (typeof currency !== 'string' || !CURRENCY_RE.test(currency)))
    throw new AppError('invalid_input', 'currency must be three upper-case letters')
  const follow = input.nextFollowUpOn ?? null
  if (follow !== null && (typeof follow !== 'string' || !DATE_RE.test(follow) || Number.isNaN(Date.parse(follow))))
    throw new AppError('invalid_input', 'nextFollowUpOn must be YYYY-MM-DD')
  const companyId = input.companyId ? assertUuid(input.companyId, 'companyId') : null
  const contactId = input.contactId ? assertUuid(input.contactId, 'contactId') : null
  const ownerUserId = input.ownerUserId ? assertUuid(input.ownerUserId, 'ownerUserId') : null
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    if (companyId && !(await visibleCompany(tx, session, scope, companyId))) throw new AppError('invalid_input', 'company not found')
    if (contactId && !(await visibleContact(tx, session, scope, contactId))) throw new AppError('invalid_input', 'contact not found')
    if (companyId && contactId) {
      // 预审 C2：联系人属于别的公司时不让挂，免得商机经联系人绕开公司的可见性
      const cc = await tx.query<{ company_id: string | null }>(`SELECT company_id FROM contact WHERE tenant_id = $1 AND id = $2`, [session.tenantId, contactId])
      const cid = cc.rows[0]?.company_id ?? null
      if (cid !== null && cid !== companyId) throw new AppError('invalid_input', 'contact belongs to another company')
    }
    const owner = ownerUserId ? await membershipOf(tx, session.tenantId, ownerUserId) : scope.member.membershipId
    const r = await tx.query<{ id: string }>(
      `INSERT INTO deal (tenant_id, title, stage, amount_minor, currency, next_follow_up_on, company_id, contact_id, owner_membership_id, created_by)
       VALUES ($1, $2, 'NEW', $3, $4, $5::date, $6, $7, $8, $9) RETURNING id`,
      [session.tenantId, title, amount, currency, follow, companyId, contactId, owner, session.userId],
    )
    return firstId(r.rows)
  })
}

export async function updateDealStage(db: Db, session: AdminSessionLike, id: string, stage: string, closeReason?: string | null): Promise<void> {
  const dealId = assertUuid(id)
  if (!(DEAL_STAGES as readonly string[]).includes(stage)) throw new AppError('invalid_input', 'unknown stage')
  const closing = stage === 'WON' || stage === 'LOST'
  const reason = closeReason === undefined || closeReason === null || closeReason.trim() === '' ? null : text(closeReason, 'closeReason', 1, 1000)
  if (!closing && reason !== null) throw new AppError('invalid_input', 'closeReason only applies to WON or LOST')
  if (stage === 'LOST' && reason === null) throw new AppError('invalid_input', 'closeReason is required when the deal is lost')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    const cur = await visibleDeal(tx, session, scope, dealId, true)
    if (!cur) throw new AppError('not_found', 'deal not found')
    if (cur.stage === stage) throw new AppError('invalid_transition', 'deal is already in this stage')
    await tx.query(`UPDATE deal SET stage = $3, close_reason = $4 WHERE tenant_id = $1 AND id = $2`, [session.tenantId, dealId, stage, reason])
    await tx.query(`INSERT INTO activity (tenant_id, kind, deal_id, note, actor_type, actor_id) VALUES ($1, 'NOTE', $2, $3, 'USER', $4)`, [
      session.tenantId,
      dealId,
      `${String(cur.stage)} → ${stage}${reason ? `: ${reason}` : ''}`,
      session.userId,
    ])
  })
}

// ---------------------------------------------------------------- 任务与备注

export interface TaskInput {
  title: string
  description?: string | null
  dueAt?: Date | string | null
  assigneeUserId?: string | null
  contactId?: string | null
  dealId?: string | null
}

export async function createTask(db: Db, session: AdminSessionLike, input: TaskInput): Promise<string> {
  const title = text(input?.title, 'title', 1, 300)
  const description = optText(input.description, 'description', 5000)
  let dueAt: string | null = null
  if (input.dueAt !== undefined && input.dueAt !== null && input.dueAt !== '') {
    const d = input.dueAt instanceof Date ? input.dueAt : new Date(input.dueAt)
    if (Number.isNaN(d.getTime())) throw new AppError('invalid_input', 'dueAt is not a valid time')
    dueAt = d.toISOString()
  }
  const contactId = input.contactId ? assertUuid(input.contactId, 'contactId') : null
  const dealId = input.dealId ? assertUuid(input.dealId, 'dealId') : null
  const assignee = input.assigneeUserId ? assertUuid(input.assigneeUserId, 'assigneeUserId') : null
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    if (contactId && !(await visibleContact(tx, session, scope, contactId))) throw new AppError('invalid_input', 'contact not found')
    if (dealId && !(await visibleDeal(tx, session, scope, dealId))) throw new AppError('invalid_input', 'deal not found')
    const membershipId = assignee ? await membershipOf(tx, session.tenantId, assignee) : scope.member.membershipId
    const r = await tx.query<{ id: string }>(
      `INSERT INTO task (tenant_id, kind, title, description, due_at, assignee_membership_id, contact_id, deal_id, created_by)
       VALUES ($1, 'TODO', $2, $3, $4::timestamptz, $5, $6, $7, $8) RETURNING id`,
      [session.tenantId, title, description, dueAt, membershipId, contactId, dealId, session.userId],
    )
    return firstId(r.rows)
  })
}

export async function setTaskStatus(db: Db, session: AdminSessionLike, id: string, status: string): Promise<void> {
  const taskId = assertUuid(id)
  if (!(TASK_STATUSES as readonly string[]).includes(status)) throw new AppError('invalid_input', 'unknown task status')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    const r = await tx.query<{ contact_id: string | null; deal_id: string | null; assignee_membership_id: string | null }>(
      `SELECT contact_id, deal_id, assignee_membership_id FROM task WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [session.tenantId, taskId],
    )
    const t = r.rows[0]
    if (!t) throw new AppError('not_found', 'task not found')
    const mine = t.assignee_membership_id === scope.member.membershipId
    const viaContact = t.contact_id !== null && (await visibleContact(tx, session, scope, t.contact_id)) !== null
    const viaDeal = t.deal_id !== null && (await visibleDeal(tx, session, scope, t.deal_id)) !== null
    if (!mine && !viaContact && !viaDeal) throw new AppError('not_found', 'task not found')
    await tx.query(`UPDATE task SET status = $3 WHERE tenant_id = $1 AND id = $2`, [session.tenantId, taskId, status])
  })
}

export async function addCompanyNote(db: Db, session: AdminSessionLike, companyId: string, note: string): Promise<string> {
  const id = assertUuid(companyId, 'companyId')
  const body = text(note, 'note', 1, 5000)
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    if (!(await visibleCompany(tx, session, scope, id))) throw new AppError('not_found', 'company not found')
    const r = await tx.query<{ id: string }>(
      `INSERT INTO activity (tenant_id, kind, company_id, note, actor_type, actor_id) VALUES ($1, 'NOTE', $2, $3, 'USER', $4) RETURNING id`,
      [session.tenantId, id, body, session.userId],
    )
    return firstId(r.rows)
  })
}

export async function listMyTasks(db: Db, session: AdminSessionLike, opts: { status?: string } = {}): Promise<TaskView[]> {
  const status = opts.status ?? 'OPEN'
  if (!(TASK_STATUSES as readonly string[]).includes(status)) throw new AppError('invalid_input', 'unknown task status')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'read')
    const r = await tx.query<{
      id: string
      title: string
      status: TaskStatus
      due_at: Date | string | null
      contact_id: string | null
      deal_id: string | null
    }>(
      `SELECT id, title, status, due_at, contact_id, deal_id FROM task WHERE tenant_id = $1 AND assignee_membership_id = $2 AND status = $3 ORDER BY due_at ASC NULLS LAST, id LIMIT 100`,
      [session.tenantId, scope.member.membershipId, status],
    )
    return r.rows.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      dueAt: t.due_at === null ? null : toDate(t.due_at),
      assigneeUserId: session.userId,
      contactId: t.contact_id,
      dealId: t.deal_id,
    }))
  })
}

/** 当前成员在客户上的能力：界面据此显示写操作入口（真正的校验在各写函数里） */
export async function crmCapabilities(db: Db, session: AdminSessionLike): Promise<{ canWrite: boolean }> {
  return asMember(db, session, async (tx) => {
    const member = await loadMember(tx, session)
    return { canWrite: canWrite(member, 'inquiry.reply') }
  })
}
