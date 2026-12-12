// ADM-QUOTE 报价单与形式发票的服务端仓库（规格 docs/engineering/adm-quote-spec.md 第 A 节）。
// 所有读写经 asMember（db.asTenant，非成员转 forbidden）；租户号、用户号只取会话；SQL 一律参数化。
// 数据库触发器（0610_e1_quote.sql）已守住状态流转、编号、冻结与批准人权限；这里先做同样的核对，再把库里的报错转成 AppError。
import { createHash, randomBytes } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { type AdminSessionLike, asMember, assertUuid, type CurrentMember, canWrite, loadMember, requireAccess } from './member'

export const QUOTE_KINDS = ['QUOTE', 'PROFORMA', 'SAMPLE'] as const
export type QuoteKind = (typeof QUOTE_KINDS)[number]
export const QUOTE_STATUSES = ['DRAFT', 'SENT', 'VIEWED', 'ACCEPTED', 'EXPIRED', 'REVISED'] as const
export type QuoteStatus = (typeof QUOTE_STATUSES)[number]
export const INCOTERMS = ['EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS', 'FOB', 'CFR', 'CIF'] as const
export const TERMS_KINDS = ['WARRANTY', 'BREACH', 'DISPUTE_RESOLUTION', 'OTHER'] as const
export const ORDER_STATUSES = ['IN_PRODUCTION', 'SHIPPED', 'COMPLETED', 'CANCELLED'] as const
export type OrderStatus = (typeof ORDER_STATUSES)[number]

const CURRENCY_RE = /^[A-Z]{3}$/
const LOCALE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/
const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/
const TRACKING_RE = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{2,63}$/
const MAX_LINES = 200

export interface Money {
  currency: string
  /** Exact minor units; return a decimal integer string when a number cannot preserve them. */
  amountMinor: number | string
}

function readAggregateMinor(total: string): Money['amountMinor'] {
  const numeric = Number(total)
  return Number.isSafeInteger(numeric) ? numeric : total
}

interface Scope {
  member: CurrentMember
  own: boolean
}

async function scopeOf(tx: Tx, session: AdminSessionLike, mode: 'read' | 'write' | 'send'): Promise<Scope> {
  const member = await loadMember(tx, session)
  // 报价没有单列“读”：能建报价的角色才看得到（矩阵里编辑、只读是 -）
  requireAccess(member, 'quote.create', 'write')
  if (mode === 'send') requireAccess(member, 'quote.send', 'write')
  let own = false
  if (member.role === 'SALES') {
    const t = await tx.query<{ v: boolean }>(`SELECT sales_sees_own_inquiries_only AS v FROM tenant WHERE id = $1::uuid`, [session.tenantId])
    own = t.rows[0]?.v === true
  }
  return { member, own }
}

/** 参数收集器：push 一个值，拿回带类型的占位符 */
class P {
  readonly values: unknown[] = []
  add(v: unknown, type?: string): string {
    this.values.push(v)
    return type ? `$${this.values.length}::${type}` : `$${this.values.length}`
  }
}

/** 只看自己：自己建的，或关联询盘分配给自己的 */
function quoteVisible(scope: Scope, p: P, alias = 'q'): string {
  if (!scope.own) return 'true'
  const me = p.add(scope.member.userId, 'uuid')
  return `(${alias}.created_by = ${me} OR EXISTS (SELECT 1 FROM inquiry vi WHERE vi.tenant_id = ${alias}.tenant_id AND vi.id = ${alias}.inquiry_id AND vi.assignee_id = ${me}))`
}

const toDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v))
const toDateOrNull = (v: Date | string | null): Date | null => (v === null ? null : toDate(v))
const num = (v: unknown): number => Number(v)
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))

// ---------------------------------------------------------------- 输入规整

function text(v: unknown, what: string, min: number, max: number): string {
  if (typeof v !== 'string') throw new AppError('invalid_input', `${what} must be a string`)
  const s = v.trim()
  if (s.length < min || s.length > max) throw new AppError('invalid_input', `${what} must be ${min}..${max} characters`)
  return s
}

/** 可选文字：没给、null、空串都当作没填 */
function optText(v: unknown, what: string, max: number): string | null {
  if (v === undefined || v === null) return null
  const s = text(v, what, 0, max)
  return s === '' ? null : s
}

function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw new AppError('invalid_input', `unknown ${what}`)
  return v as T
}

function currencyOf(v: unknown): string {
  if (typeof v !== 'string' || !CURRENCY_RE.test(v)) throw new AppError('invalid_input', 'currency must be three upper-case letters')
  return v
}

function localeOf(v: unknown): string {
  if (typeof v !== 'string' || !LOCALE_RE.test(v)) throw new AppError('invalid_input', 'locale is not a valid tag')
  return v
}

function dateOf(v: unknown, what: string): Date | null {
  if (v === undefined || v === null || v === '') return null
  const d = v instanceof Date ? v : typeof v === 'string' ? new Date(v) : null
  if (!d || Number.isNaN(d.getTime())) throw new AppError('invalid_input', `${what} is not a valid date`)
  return d
}

function incotermOf(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  return oneOf(v, INCOTERMS, 'incoterm')
}

function quantityOf(v: unknown): string {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : ''
  if (!QTY_RE.test(s) || Number(s) <= 0) throw new AppError('invalid_input', 'quantity must be a positive number with at most 3 decimals')
  return s
}

function priceOf(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw new AppError('invalid_input', 'unitPriceMinor must be a non-negative integer')
  return n
}

function pageOf(page: unknown, pageSize: unknown): { page: number; pageSize: number } {
  const p = page ?? 1
  const s = pageSize ?? 20
  if (typeof p !== 'number' || !Number.isInteger(p) || p < 1) throw new AppError('invalid_input', 'page must be >= 1')
  if (typeof s !== 'number' || !Number.isInteger(s) || s < 1 || s > 100) throw new AppError('invalid_input', 'pageSize must be 1..100')
  return { page: p, pageSize: s }
}

const hashToken = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest()
const newToken = (): string => randomBytes(32).toString('base64url')

/** 数据库的报错转成 AppError：权限 → forbidden，唯一冲突 → conflict，触发器的业务拒绝 → invalid_transition */
function mapDbError(e: unknown): never {
  if (e instanceof AppError) throw e
  const code = (e as { code?: unknown })?.code
  const msg = e instanceof Error ? e.message : String(e)
  if (code === '42501') throw new AppError('forbidden', msg)
  if (code === '23505' || /duplicate key|unique constraint/i.test(msg)) throw new AppError('conflict', msg)
  if (code === '23503' || code === '23514' || code === '22P02' || code === '23502') throw new AppError('invalid_input', msg)
  if (code === 'P0001') throw new AppError('invalid_transition', msg)
  throw e
}

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    mapDbError(e)
  }
}

// ---------------------------------------------------------------- 读：共用

interface QuoteRow {
  id: string
  kind: QuoteKind
  status: QuoteStatus
  number: string | null
  number_year: number | null
  number_seq: number | null
  revision: number
  revises_quote_id: string | null
  currency: string
  total_minor: string | number
  valid_until: Date | string | null
  created_by: string | null
}

/** 本人可见的一条报价（行锁）；看不到抛 not_found */
async function visibleQuote(tx: Tx, scope: Scope, tenantId: string, id: string, lock = true): Promise<QuoteRow> {
  const p = new P()
  const r = await tx.query<QuoteRow>(
    `SELECT q.id, q.kind, q.status, q.number, q.number_year, q.number_seq, q.revision, q.revises_quote_id, q.currency, q.total_minor, q.valid_until, q.created_by
       FROM quote q WHERE q.tenant_id = ${p.add(tenantId, 'uuid')} AND q.id = ${p.add(id, 'uuid')} AND ${quoteVisible(scope, p)}${lock ? ' FOR UPDATE OF q' : ''}`,
    p.values,
  )
  const row = r.rows[0]
  if (!row) throw new AppError('not_found', 'quote not found')
  return row
}

const BUYER_SQL = `
  COALESCE(ct.name, iq.buyer_name) AS buyer_name,
  COALESCE(co.name, iq.buyer_company) AS buyer_company`
const BUYER_JOIN = `
  LEFT JOIN contact ct ON ct.tenant_id = q.tenant_id AND ct.id = q.contact_id
  LEFT JOIN company co ON co.tenant_id = ct.tenant_id AND co.id = ct.company_id
  LEFT JOIN inquiry iq ON iq.tenant_id = q.tenant_id AND iq.id = q.inquiry_id`

const isExpired = (status: string, validUntil: Date | null): boolean =>
  (status === 'SENT' || status === 'VIEWED') && validUntil !== null && validUntil.getTime() <= Date.now()

// ---------------------------------------------------------------- 1. 列表

export interface QuoteFilter {
  kind?: string
  status?: string
  q?: string
  page?: number
  pageSize?: number
}

export interface QuoteListItem {
  id: string
  kind: QuoteKind
  number: string | null
  revision: number
  status: QuoteStatus
  expired: boolean
  buyerName: string | null
  buyerCompany: string | null
  currency: string
  totalMinor: number
  validUntil: Date | null
  sentAt: Date | null
  updatedAt: Date
  orderStatus: OrderStatus | null
}

export async function listQuotes(
  db: Db,
  session: AdminSessionLike,
  filter: QuoteFilter = {},
): Promise<{ items: QuoteListItem[]; total: number; page: number; pageSize: number; counts: Record<QuoteStatus, number> }> {
  const kind = filter.kind === undefined || filter.kind === '' ? null : oneOf(filter.kind, QUOTE_KINDS, 'kind')
  const status = filter.status === undefined || filter.status === '' ? null : oneOf(filter.status, [...QUOTE_STATUSES, 'OPEN'] as const, 'status')
  const q = filter.q === undefined ? '' : typeof filter.q === 'string' ? filter.q.trim() : ''
  if (typeof filter.q !== 'undefined' && typeof filter.q !== 'string') throw new AppError('invalid_input', 'q must be a string')
  if (q.length > 100) throw new AppError('invalid_input', 'query too long')
  const { page, pageSize } = pageOf(filter.page, filter.pageSize)

  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'read')
    const base = (p: P) => {
      const conds = [`q.tenant_id = ${p.add(session.tenantId, 'uuid')}`, quoteVisible(scope, p)]
      if (kind) conds.push(`q.kind = ${p.add(kind, 'text')}`)
      return conds
    }
    const pc = new P()
    const counted = await tx.query<{ status: QuoteStatus; n: string | number }>(
      `SELECT q.status, count(*) AS n FROM quote q WHERE ${base(pc).join(' AND ')} GROUP BY q.status`,
      pc.values,
    )
    const counts = Object.fromEntries(QUOTE_STATUSES.map((s) => [s, 0])) as Record<QuoteStatus, number>
    for (const r of counted.rows) counts[r.status] = num(r.n)

    const p = new P()
    const conds = base(p)
    if (status === 'OPEN') conds.push(`q.status IN ('SENT','VIEWED')`)
    else if (status) conds.push(`q.status = ${p.add(status, 'text')}`)
    else conds.push(`q.status <> 'REVISED'`)
    if (q) {
      const like = p.add(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, 'text')
      conds.push(`(q.number ILIKE ${like} OR ct.name ILIKE ${like} OR co.name ILIKE ${like} OR iq.buyer_name ILIKE ${like} OR iq.buyer_company ILIKE ${like})`)
    }
    const where = conds.join(' AND ')
    const totalR = await tx.query<{ n: string | number }>(`SELECT count(*) AS n FROM quote q ${BUYER_JOIN} WHERE ${where}`, p.values)
    const limit = p.add(pageSize, 'int')
    const offset = p.add((page - 1) * pageSize, 'int')
    const rows = await tx.query<{
      id: string
      kind: QuoteKind
      number: string | null
      revision: number
      status: QuoteStatus
      buyer_name: string | null
      buyer_company: string | null
      currency: string
      total_minor: string | number
      valid_until: Date | string | null
      sent_at: Date | string | null
      updated_at: Date | string
      order_status: OrderStatus | null
    }>(
      `SELECT q.id, q.kind, q.number, q.revision, q.status, ${BUYER_SQL}, q.currency, q.total_minor, q.valid_until, q.sent_at, q.updated_at,
              o.status AS order_status
         FROM quote q ${BUYER_JOIN}
         LEFT JOIN order_lite o ON o.tenant_id = q.tenant_id AND o.quote_id = q.id
        WHERE ${where}
        ORDER BY q.updated_at DESC, q.id DESC LIMIT ${limit} OFFSET ${offset}`,
      p.values,
    )
    return {
      items: rows.rows.map((r) => {
        const validUntil = toDateOrNull(r.valid_until)
        return {
          id: r.id,
          kind: r.kind,
          number: r.number,
          revision: num(r.revision),
          status: r.status,
          expired: isExpired(r.status, validUntil),
          buyerName: r.buyer_name,
          buyerCompany: r.buyer_company,
          currency: r.currency,
          totalMinor: num(r.total_minor),
          validUntil,
          sentAt: toDateOrNull(r.sent_at),
          updatedAt: toDate(r.updated_at),
          orderStatus: r.order_status,
        }
      }),
      total: num(totalR.rows[0]?.n ?? 0),
      page,
      pageSize,
      counts,
    }
  })
}

// ---------------------------------------------------------------- 2. 统计

export async function quoteStats(
  db: Db,
  session: AdminSessionLike,
): Promise<{ awaitingView: { count: number; totals: Money[] }; drafts: number; acceptedThisMonth: { count: number; totals: Money[] } }> {
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'read')
    const agg = async (cond: string) => {
      const p = new P()
      const r = await tx.query<{ currency: string; n: string | number; total: string }>(
        `SELECT q.currency, count(*) AS n, coalesce(sum(q.total_minor), 0)::text AS total FROM quote q
          WHERE q.tenant_id = ${p.add(session.tenantId, 'uuid')} AND ${quoteVisible(scope, p)} AND ${cond}
          GROUP BY q.currency ORDER BY q.currency`,
        p.values,
      )
      return {
        count: r.rows.reduce((a, x) => a + num(x.n), 0),
        totals: r.rows.map((x) => ({ currency: x.currency, amountMinor: readAggregateMinor(x.total) })),
      }
    }
    const awaitingView = await agg(`q.status = 'SENT' AND q.valid_until > now()`)
    const drafts = (await agg(`q.status = 'DRAFT'`)).count
    const acceptedThisMonth = await agg(`q.status = 'ACCEPTED' AND q.accepted_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`)
    return { awaitingView, drafts, acceptedThisMonth }
  })
}

// ---------------------------------------------------------------- 3. 详情

export interface QuoteLineView {
  id: string
  position: number
  kind: 'ITEM' | 'SHIPPING'
  productId: string | null
  description: string
  quantity: string
  unit: string | null
  unitPriceMinor: number | null
  amountMinor: number | null
}

export interface OrderView {
  id: string
  status: OrderStatus
  carrier: string | null
  trackingNumber: string | null
  shippedAt: Date | null
  completedAt: Date | null
  cancelledAt: Date | null
  cancelReason: string | null
}

export interface QuoteDetail {
  id: string
  kind: QuoteKind
  number: string | null
  revision: number
  status: QuoteStatus
  expired: boolean
  currency: string
  totalMinor: number
  locale: string
  incoterm: string | null
  incotermPlace: string | null
  paymentTerms: string | null
  leadTime: string | null
  validUntil: Date | null
  packaging: string | null
  containerLoading: string | null
  notes: string | null
  terms: string | null
  payoutAccountId: string | null
  inquiryId: string | null
  contactId: string | null
  buyerName: string | null
  buyerCompany: string | null
  sentAt: Date | null
  firstViewedAt: Date | null
  lastViewedAt: Date | null
  acceptedAt: Date | null
  createdAt: Date
  updatedAt: Date
  lines: QuoteLineView[]
  history: { id: string; revision: number; status: QuoteStatus; sentAt: Date | null }[]
  order: OrderView | null
  taxHint: 'BUYER' | 'SELLER' | null
  caps: { canEdit: boolean; canSend: boolean; canRevise: boolean; canRotateLink: boolean; canConvert: boolean }
}

/** E1-11：平台不算税费，只按贸易术语提示进口关税与税费由谁承担 */
export function taxResponsibility(incoterm: string | null): 'BUYER' | 'SELLER' | null {
  if (!incoterm) return null
  return incoterm === 'DDP' ? 'SELLER' : 'BUYER'
}

export async function getQuote(db: Db, session: AdminSessionLike, id: string): Promise<QuoteDetail | null> {
  const quoteId = assertUuid(id, 'quote id')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'read')
    const p = new P()
    const r = await tx.query<Record<string, unknown>>(
      `SELECT q.*, ${BUYER_SQL} FROM quote q ${BUYER_JOIN}
        WHERE q.tenant_id = ${p.add(session.tenantId, 'uuid')} AND q.id = ${p.add(quoteId, 'uuid')} AND ${quoteVisible(scope, p)}`,
      p.values,
    )
    const q = r.rows[0]
    if (!q) return null
    const lines = await tx.query<Record<string, unknown>>(
      `SELECT id, position, kind, product_id, description, quantity::text AS quantity, unit, unit_price_minor, amount_minor
         FROM quote_line WHERE tenant_id = $1::uuid AND quote_id = $2::uuid ORDER BY position, created_at, id`,
      [session.tenantId, quoteId],
    )
    let history: QuoteDetail['history'] = []
    if (q.number_seq !== null) {
      const hp = new P()
      // 只回传自己看得到的版本（安全预审 C3）
      const h = await tx.query<{ id: string; revision: number; status: QuoteStatus; sent_at: Date | string | null }>(
        `SELECT q.id, q.revision, q.status, q.sent_at FROM quote q
          WHERE q.tenant_id = ${hp.add(session.tenantId, 'uuid')} AND q.kind = ${hp.add(q.kind, 'text')} AND q.number_year = ${hp.add(q.number_year, 'smallint')}
            AND q.number_seq = ${hp.add(q.number_seq, 'int')} AND ${quoteVisible(scope, hp)} ORDER BY q.revision`,
        hp.values,
      )
      history = h.rows.map((x) => ({ id: x.id, revision: num(x.revision), status: x.status, sentAt: toDateOrNull(x.sent_at) }))
    }
    // 修订草稿还没有编号：从它修订的那一版往回找
    if (q.number_seq === null && q.revises_quote_id) {
      const prev = await tx.query<{ kind: string; number_year: number; number_seq: number }>(
        `SELECT kind, number_year, number_seq FROM quote WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, q.revises_quote_id],
      )
      const pv = prev.rows[0]
      if (pv) {
        const hp = new P()
        const h = await tx.query<{ id: string; revision: number; status: QuoteStatus; sent_at: Date | string | null }>(
          `SELECT q.id, q.revision, q.status, q.sent_at FROM quote q
            WHERE q.tenant_id = ${hp.add(session.tenantId, 'uuid')} AND q.kind = ${hp.add(pv.kind, 'text')} AND q.number_year = ${hp.add(pv.number_year, 'smallint')}
              AND q.number_seq = ${hp.add(pv.number_seq, 'int')} AND ${quoteVisible(scope, hp)} ORDER BY q.revision`,
          hp.values,
        )
        history = h.rows.map((x) => ({ id: x.id, revision: num(x.revision), status: x.status, sentAt: toDateOrNull(x.sent_at) }))
      }
    }
    if (history.length === 0)
      history = [{ id: quoteId, revision: num(q.revision), status: q.status as QuoteStatus, sentAt: toDateOrNull(q.sent_at as Date | null) }]
    const o = await tx.query<Record<string, unknown>>(
      `SELECT id, status, carrier, tracking_number, shipped_at, completed_at, cancelled_at, cancel_reason FROM order_lite WHERE tenant_id = $1::uuid AND quote_id = $2::uuid`,
      [session.tenantId, quoteId],
    )
    const ord = o.rows[0]
    const openRevision = await tx.query(`SELECT 1 FROM quote WHERE tenant_id = $1::uuid AND revises_quote_id = $2::uuid`, [session.tenantId, quoteId])
    const status = q.status as QuoteStatus
    const validUntil = toDateOrNull(q.valid_until as Date | null)
    const write = canWrite(scope.member, 'quote.create')
    const send = canWrite(scope.member, 'quote.send')
    return {
      id: quoteId,
      kind: q.kind as QuoteKind,
      number: (q.number as string | null) ?? null,
      revision: num(q.revision),
      status,
      expired: isExpired(status, validUntil),
      currency: q.currency as string,
      totalMinor: num(q.total_minor),
      locale: q.locale as string,
      incoterm: (q.incoterm as string | null) ?? null,
      incotermPlace: (q.incoterm_place as string | null) ?? null,
      paymentTerms: (q.payment_terms as string | null) ?? null,
      leadTime: (q.lead_time as string | null) ?? null,
      validUntil,
      packaging: (q.packaging as string | null) ?? null,
      containerLoading: (q.container_loading as string | null) ?? null,
      notes: (q.notes as string | null) ?? null,
      terms: (q.terms as string | null) ?? null,
      payoutAccountId: (q.payout_account_id as string | null) ?? null,
      inquiryId: (q.inquiry_id as string | null) ?? null,
      contactId: (q.contact_id as string | null) ?? null,
      buyerName: (q.buyer_name as string | null) ?? null,
      buyerCompany: (q.buyer_company as string | null) ?? null,
      sentAt: toDateOrNull(q.sent_at as Date | null),
      firstViewedAt: toDateOrNull(q.first_viewed_at as Date | null),
      lastViewedAt: toDateOrNull(q.last_viewed_at as Date | null),
      acceptedAt: toDateOrNull(q.accepted_at as Date | null),
      createdAt: toDate(q.created_at as Date),
      updatedAt: toDate(q.updated_at as Date),
      lines: lines.rows.map((l) => ({
        id: l.id as string,
        position: num(l.position),
        kind: l.kind as 'ITEM' | 'SHIPPING',
        productId: (l.product_id as string | null) ?? null,
        description: l.description as string,
        quantity: normQty(l.quantity as string),
        unit: (l.unit as string | null) ?? null,
        unitPriceMinor: numOrNull(l.unit_price_minor),
        amountMinor: numOrNull(l.amount_minor),
      })),
      history,
      order: ord
        ? {
            id: ord.id as string,
            status: ord.status as OrderStatus,
            carrier: (ord.carrier as string | null) ?? null,
            trackingNumber: (ord.tracking_number as string | null) ?? null,
            shippedAt: toDateOrNull(ord.shipped_at as Date | null),
            completedAt: toDateOrNull(ord.completed_at as Date | null),
            cancelledAt: toDateOrNull(ord.cancelled_at as Date | null),
            cancelReason: (ord.cancel_reason as string | null) ?? null,
          }
        : null,
      taxHint: taxResponsibility((q.incoterm as string | null) ?? null),
      caps: {
        canEdit: status === 'DRAFT' && write,
        canSend: status === 'DRAFT' && send,
        canRevise: ['SENT', 'VIEWED', 'EXPIRED'].includes(status) && write && openRevision.rows.length === 0,
        canRotateLink: ['SENT', 'VIEWED', 'ACCEPTED'].includes(status) && send,
        canConvert: status === 'ACCEPTED' && !ord && write,
      },
    }
  })
}

/** numeric 的文字去掉多余的 0：'3000.000' → '3000'，'1.500' → '1.5' */
function normQty(s: string): string {
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s
}

// ---------------------------------------------------------------- 4/5. 建与改

export interface QuoteInput {
  kind: string
  currency: string
  inquiryId?: string | null
  contactId?: string | null
  locale?: string
  incoterm?: string | null
  incotermPlace?: string | null
  paymentTerms?: string | null
  leadTime?: string | null
  validUntil?: Date | string | null
  packaging?: string | null
  containerLoading?: string | null
  notes?: string | null
  termsTemplateId?: string | null
}

/** 关联的询盘、联系人：本租户且本人可见；看不到 → invalid_input */
async function checkLinks(tx: Tx, scope: Scope, tenantId: string, inquiryId: string | null, contactId: string | null): Promise<string | null> {
  let contact = contactId
  if (inquiryId) {
    const p = new P()
    const own = scope.own ? ` AND i.assignee_id = ${p.add(scope.member.userId, 'uuid')}` : ''
    const r = await tx.query<{ contact_id: string | null }>(
      `SELECT i.contact_id FROM inquiry i WHERE i.tenant_id = ${p.add(tenantId, 'uuid')} AND i.id = ${p.add(inquiryId, 'uuid')}${own}`,
      p.values,
    )
    if (!r.rows[0]) throw new AppError('invalid_input', 'inquiry not found')
    if (!contact) contact = r.rows[0].contact_id
  }
  if (contactId) {
    const p = new P()
    const own = scope.own
      ? ` AND (c.created_by = ${p.add(scope.member.userId, 'uuid')} OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = c.tenant_id AND i.contact_id = c.id AND i.assignee_id = ${p.add(scope.member.userId, 'uuid')}))`
      : ''
    const r = await tx.query(`SELECT 1 FROM contact c WHERE c.tenant_id = ${p.add(tenantId, 'uuid')} AND c.id = ${p.add(contactId, 'uuid')}${own}`, p.values)
    if (!r.rows[0]) throw new AppError('invalid_input', 'contact not found')
  }
  return contact
}

async function checkPayout(tx: Tx, tenantId: string, kind: string, payoutAccountId: string | null): Promise<void> {
  if (!payoutAccountId) return
  if (kind !== 'PROFORMA') throw new AppError('invalid_input', 'only a proforma invoice carries a payout account')
  const r = await tx.query(`SELECT 1 FROM payout_account WHERE tenant_id = $1::uuid AND id = $2::uuid AND status = 'ACTIVE'`, [tenantId, payoutAccountId])
  if (!r.rows[0]) throw new AppError('invalid_input', 'payout account must be an active (locked) account')
}

export async function createQuote(db: Db, session: AdminSessionLike, input: QuoteInput): Promise<string> {
  const kind = oneOf(input.kind, QUOTE_KINDS, 'kind')
  const currency = currencyOf(input.currency)
  const inquiryId = input.inquiryId ? assertUuid(input.inquiryId, 'inquiryId') : null
  const contactId = input.contactId ? assertUuid(input.contactId, 'contactId') : null
  const locale = input.locale === undefined || input.locale === null || input.locale === '' ? 'en' : localeOf(input.locale)
  const incoterm = incotermOf(input.incoterm)
  const incotermPlace = optText(input.incotermPlace, 'incotermPlace', 200)
  if (incotermPlace && !incoterm) throw new AppError('invalid_input', 'incotermPlace needs an incoterm')
  const paymentTerms = optText(input.paymentTerms, 'paymentTerms', 2000)
  const leadTime = optText(input.leadTime, 'leadTime', 200)
  const validUntil = dateOf(input.validUntil, 'validUntil')
  const packaging = optText(input.packaging, 'packaging', 2000)
  const containerLoading = optText(input.containerLoading, 'containerLoading', 2000)
  const notes = optText(input.notes, 'notes', 5000)
  const templateId = input.termsTemplateId ? assertUuid(input.termsTemplateId, 'termsTemplateId') : null

  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    const contact = await checkLinks(tx, scope, session.tenantId, inquiryId, contactId)
    let terms: string | null = null
    if (templateId) {
      const t = await tx.query<{ body: string }>(`SELECT body FROM terms_template WHERE tenant_id = $1::uuid AND id = $2::uuid AND archived_at IS NULL`, [
        session.tenantId,
        templateId,
      ])
      if (!t.rows[0]) throw new AppError('invalid_input', 'terms template not found')
      terms = t.rows[0].body
    } else {
      const t = await tx.query<{ body: string }>(
        `SELECT body FROM terms_template WHERE tenant_id = $1::uuid AND locale = $2::text AND is_default AND archived_at IS NULL ORDER BY kind, title, id`,
        [session.tenantId, locale],
      )
      terms = t.rows.length ? t.rows.map((x) => x.body).join('\n\n') : null
    }
    return guard(async () => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO quote (tenant_id, kind, currency, inquiry_id, contact_id, locale, incoterm, incoterm_place, payment_terms, lead_time, valid_until,
                            packaging, container_loading, notes, terms, created_by)
         VALUES ($1::uuid, $2::text, $3::text, $4::uuid, $5::uuid, $6::text, $7::text, $8::text, $9::text, $10::text, $11::timestamptz,
                 $12::text, $13::text, $14::text, $15::text, $16::uuid)
         RETURNING id`,
        [
          session.tenantId,
          kind,
          currency,
          inquiryId,
          contact,
          locale,
          incoterm,
          incotermPlace,
          paymentTerms,
          leadTime,
          validUntil?.toISOString() ?? null,
          packaging,
          containerLoading,
          notes,
          terms,
          session.userId,
        ],
      )
      return r.rows[0]?.id as string
    })
  })
}

export type QuotePatch = Partial<Omit<QuoteInput, 'kind' | 'termsTemplateId'>> & { terms?: string | null; payoutAccountId?: string | null }

const PATCH_COLUMNS: Record<string, string> = {
  currency: 'currency',
  inquiryId: 'inquiry_id',
  contactId: 'contact_id',
  locale: 'locale',
  incoterm: 'incoterm',
  incotermPlace: 'incoterm_place',
  paymentTerms: 'payment_terms',
  leadTime: 'lead_time',
  validUntil: 'valid_until',
  packaging: 'packaging',
  containerLoading: 'container_loading',
  notes: 'notes',
  terms: 'terms',
  payoutAccountId: 'payout_account_id',
}
const PATCH_TYPES: Record<string, string> = { inquiry_id: 'uuid', contact_id: 'uuid', payout_account_id: 'uuid', valid_until: 'timestamptz' }

export async function updateQuote(db: Db, session: AdminSessionLike, id: string, patch: QuotePatch): Promise<void> {
  const quoteId = assertUuid(id, 'quote id')
  if (!patch || typeof patch !== 'object') throw new AppError('invalid_input', 'patch must be an object')
  const vals: Record<string, unknown> = {}
  const has = (k: string) => Object.hasOwn(patch, k) && (patch as Record<string, unknown>)[k] !== undefined
  const get = (k: string) => (patch as Record<string, unknown>)[k]
  for (const k of Object.keys(patch)) if (!(k in PATCH_COLUMNS) && get(k) !== undefined) throw new AppError('invalid_input', `unknown field ${k}`)
  if (has('currency')) {
    if (get('currency') === null) throw new AppError('invalid_input', 'currency cannot be cleared')
    vals.currency = currencyOf(get('currency'))
  }
  if (has('locale')) {
    if (get('locale') === null) throw new AppError('invalid_input', 'locale cannot be cleared')
    vals.locale = localeOf(get('locale'))
  }
  if (has('inquiryId')) vals.inquiryId = get('inquiryId') ? assertUuid(get('inquiryId'), 'inquiryId') : null
  if (has('contactId')) vals.contactId = get('contactId') ? assertUuid(get('contactId'), 'contactId') : null
  if (has('incoterm')) vals.incoterm = incotermOf(get('incoterm'))
  if (has('incotermPlace')) vals.incotermPlace = optText(get('incotermPlace'), 'incotermPlace', 200)
  if (has('paymentTerms')) vals.paymentTerms = optText(get('paymentTerms'), 'paymentTerms', 2000)
  if (has('leadTime')) vals.leadTime = optText(get('leadTime'), 'leadTime', 200)
  if (has('validUntil')) vals.validUntil = dateOf(get('validUntil'), 'validUntil')?.toISOString() ?? null
  if (has('packaging')) vals.packaging = optText(get('packaging'), 'packaging', 2000)
  if (has('containerLoading')) vals.containerLoading = optText(get('containerLoading'), 'containerLoading', 2000)
  if (has('notes')) vals.notes = optText(get('notes'), 'notes', 5000)
  if (has('terms')) vals.terms = optText(get('terms'), 'terms', 50000)
  if (has('payoutAccountId')) vals.payoutAccountId = get('payoutAccountId') ? assertUuid(get('payoutAccountId'), 'payoutAccountId') : null

  await asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    const q = await visibleQuote(tx, scope, session.tenantId, quoteId)
    if (q.status !== 'DRAFT') throw new AppError('invalid_transition', 'only a draft can be edited; revise a sent quote instead')
    const cur = await tx.query<{ incoterm: string | null; incoterm_place: string | null }>(
      `SELECT incoterm, incoterm_place FROM quote WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [session.tenantId, quoteId],
    )
    const incoterm = 'incoterm' in vals ? vals.incoterm : cur.rows[0]?.incoterm
    const place = 'incotermPlace' in vals ? vals.incotermPlace : cur.rows[0]?.incoterm_place
    if (place && !incoterm) throw new AppError('invalid_input', 'incotermPlace needs an incoterm')
    if ('inquiryId' in vals || 'contactId' in vals) {
      await checkLinks(tx, scope, session.tenantId, (vals.inquiryId as string | null) ?? null, (vals.contactId as string | null) ?? null)
    }
    if ('payoutAccountId' in vals) await checkPayout(tx, session.tenantId, q.kind, vals.payoutAccountId as string | null)
    // 已有带价的行时不许改币种：单价按旧币种的最小单位存，换币种不换算会让金额错位（安全预审 C1）
    if ('currency' in vals) {
      const priced = await tx.query(
        `SELECT 1 FROM quote q WHERE q.tenant_id = $1::uuid AND q.id = $2::uuid AND q.currency <> $3::text
            AND EXISTS (SELECT 1 FROM quote_line l WHERE l.tenant_id = q.tenant_id AND l.quote_id = q.id AND l.unit_price_minor IS NOT NULL)`,
        [session.tenantId, quoteId, vals.currency],
      )
      if (priced.rows[0]) throw new AppError('invalid_transition', 'remove line prices before changing the currency')
    }
    const keys = Object.keys(vals)
    if (keys.length === 0) return
    const p = new P()
    const sets = keys.map((k) => {
      const col = PATCH_COLUMNS[k] as string
      return `${col} = ${p.add(vals[k], PATCH_TYPES[col] ?? 'text')}`
    })
    await guard(() =>
      tx.query(`UPDATE quote SET ${sets.join(', ')} WHERE tenant_id = ${p.add(session.tenantId, 'uuid')} AND id = ${p.add(quoteId, 'uuid')}`, p.values),
    )
  })
}

/** 页面动作用：报价（或某一行所在报价）的币种，单价按它换算，不信表单里的币种字段（安全预审 C1） */
export async function quoteCurrency(db: Db, session: AdminSessionLike, ref: { quoteId?: string; lineId?: string }): Promise<string> {
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    let quoteId = ref.quoteId ? assertUuid(ref.quoteId, 'quote id') : null
    if (!quoteId) {
      const lineId = assertUuid(ref.lineId, 'line id')
      const l = await tx.query<{ quote_id: string }>(`SELECT quote_id FROM quote_line WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, lineId])
      if (!l.rows[0]) throw new AppError('not_found', 'line not found')
      quoteId = l.rows[0].quote_id
    }
    return (await visibleQuote(tx, scope, session.tenantId, quoteId, false)).currency
  })
}

// ---------------------------------------------------------------- 6. 行项目

export interface QuoteLineInput {
  kind?: 'ITEM' | 'SHIPPING' | string
  productId?: string | null
  description: string
  quantity: string | number
  unit?: string | null
  unitPriceMinor?: number | string | null
}

async function checkProduct(tx: Tx, tenantId: string, productId: string | null): Promise<void> {
  if (!productId) return
  const r = await tx.query(`SELECT 1 FROM product WHERE tenant_id = $1::uuid AND id = $2::uuid`, [tenantId, productId])
  if (!r.rows[0]) throw new AppError('invalid_input', 'product not found')
}

export async function addQuoteLine(db: Db, session: AdminSessionLike, quoteId: string, line: QuoteLineInput): Promise<string> {
  const qid = assertUuid(quoteId, 'quote id')
  if (!line || typeof line !== 'object') throw new AppError('invalid_input', 'line must be an object')
  const kind = line.kind === undefined || line.kind === null ? 'ITEM' : oneOf(line.kind, ['ITEM', 'SHIPPING'] as const, 'line kind')
  const productId = line.productId ? assertUuid(line.productId, 'productId') : null
  if (kind === 'SHIPPING' && productId) throw new AppError('invalid_input', 'a shipping line cannot reference a product')
  const description = text(line.description, 'description', 1, 2000)
  const quantity = quantityOf(line.quantity)
  const unit = optText(line.unit, 'unit', 30)
  const price = priceOf(line.unitPriceMinor)
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    const q = await visibleQuote(tx, scope, session.tenantId, qid)
    if (q.status !== 'DRAFT') throw new AppError('invalid_transition', 'only a draft can change lines')
    await checkProduct(tx, session.tenantId, productId)
    const m = await tx.query<{ n: string | number; mx: number | null }>(
      `SELECT count(*) AS n, max(position) AS mx FROM quote_line WHERE tenant_id = $1::uuid AND quote_id = $2::uuid`,
      [session.tenantId, qid],
    )
    const n = num(m.rows[0]?.n ?? 0)
    const mx = m.rows[0]?.mx === null || m.rows[0]?.mx === undefined ? -1 : num(m.rows[0].mx)
    if (n >= MAX_LINES) throw new AppError('invalid_input', `at most ${MAX_LINES} lines`)
    return guard(async () => {
      let position = mx + 1
      if (position >= MAX_LINES) {
        // A deletion can leave a gap. Reclaim it in the locked draft,
        // retaining the same display order before appending the new line.
        await tx.query(
          `WITH ranked AS (
             SELECT id, (row_number() OVER (ORDER BY position, created_at, id) - 1)::smallint AS new_position
               FROM quote_line WHERE tenant_id = $1::uuid AND quote_id = $2::uuid
           )
           UPDATE quote_line AS line SET position = ranked.new_position FROM ranked
            WHERE line.tenant_id = $1::uuid AND line.quote_id = $2::uuid AND line.id = ranked.id
              AND line.position <> ranked.new_position`,
          [session.tenantId, qid],
        )
        position = n
      }
      const r = await tx.query<{ id: string }>(
        `INSERT INTO quote_line (tenant_id, quote_id, position, kind, product_id, description, quantity, unit, unit_price_minor, price_source)
         VALUES ($1::uuid, $2::uuid, $3::smallint, $4::text, $5::uuid, $6::text, $7::numeric, $8::text, $9::bigint, $10::text) RETURNING id`,
        [session.tenantId, qid, position, kind, productId, description, quantity, unit, price, price === null ? null : 'MANUAL'],
      )
      return r.rows[0]?.id as string
    })
  })
}

/** 行项目所在报价：本人可见且是草稿 */
async function draftOfLine(tx: Tx, scope: Scope, tenantId: string, lineId: string): Promise<{ quoteId: string; kind: string; productId: string | null }> {
  const r = await tx.query<{ quote_id: string; kind: string; product_id: string | null }>(
    `SELECT quote_id, kind, product_id FROM quote_line WHERE tenant_id = $1::uuid AND id = $2::uuid`,
    [tenantId, lineId],
  )
  const row = r.rows[0]
  if (!row) throw new AppError('not_found', 'line not found')
  const q = await visibleQuote(tx, scope, tenantId, row.quote_id)
  if (q.status !== 'DRAFT') throw new AppError('invalid_transition', 'only a draft can change lines')
  return { quoteId: row.quote_id, kind: row.kind, productId: row.product_id }
}

export async function updateQuoteLine(db: Db, session: AdminSessionLike, lineId: string, patch: Partial<QuoteLineInput>): Promise<void> {
  const lid = assertUuid(lineId, 'line id')
  if (!patch || typeof patch !== 'object') throw new AppError('invalid_input', 'patch must be an object')
  const has = (k: keyof QuoteLineInput) => Object.hasOwn(patch, k) && patch[k] !== undefined
  const vals: Record<string, unknown> = {}
  if (has('kind')) vals.kind = oneOf(patch.kind, ['ITEM', 'SHIPPING'] as const, 'line kind')
  if (has('productId')) vals.product_id = patch.productId ? assertUuid(patch.productId, 'productId') : null
  if (has('description')) vals.description = text(patch.description, 'description', 1, 2000)
  if (has('quantity')) vals.quantity = quantityOf(patch.quantity)
  if (has('unit')) vals.unit = optText(patch.unit, 'unit', 30)
  if (has('unitPriceMinor')) {
    vals.unit_price_minor = priceOf(patch.unitPriceMinor)
    vals.price_source = vals.unit_price_minor === null ? null : 'MANUAL'
  }
  await asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    const cur = await draftOfLine(tx, scope, session.tenantId, lid)
    const kind = (vals.kind as string | undefined) ?? cur.kind
    const product = 'product_id' in vals ? (vals.product_id as string | null) : cur.productId
    if (kind === 'SHIPPING' && product) throw new AppError('invalid_input', 'a shipping line cannot reference a product')
    if ('product_id' in vals) await checkProduct(tx, session.tenantId, vals.product_id as string | null)
    const keys = Object.keys(vals)
    if (keys.length === 0) return
    const types: Record<string, string> = { product_id: 'uuid', quantity: 'numeric', unit_price_minor: 'bigint' }
    const p = new P()
    const sets = keys.map((k) => `${k} = ${p.add(vals[k], types[k] ?? 'text')}`)
    await guard(() =>
      tx.query(`UPDATE quote_line SET ${sets.join(', ')} WHERE tenant_id = ${p.add(session.tenantId, 'uuid')} AND id = ${p.add(lid, 'uuid')}`, p.values),
    )
  })
}

export async function removeQuoteLine(db: Db, session: AdminSessionLike, lineId: string): Promise<void> {
  const lid = assertUuid(lineId, 'line id')
  await asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    await draftOfLine(tx, scope, session.tenantId, lid)
    await guard(() => tx.query(`DELETE FROM quote_line WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, lid]))
  })
}

// ---------------------------------------------------------------- 7. 批准并发送

/** 发送前核对：逐条给出结果，页面的“发送前检查”也用它 */
export interface SendCheck {
  key: 'has_lines' | 'all_priced' | 'valid_until' | 'payout_account'
  ok: boolean
}

async function sendChecks(tx: Tx, tenantId: string, quoteId: string): Promise<SendCheck[]> {
  const r = await tx.query<{ n: string | number; unpriced: string | number; valid: boolean; payout_ok: boolean }>(
    `SELECT (SELECT count(*) FROM quote_line l WHERE l.tenant_id = q.tenant_id AND l.quote_id = q.id) AS n,
            (SELECT count(*) FROM quote_line l WHERE l.tenant_id = q.tenant_id AND l.quote_id = q.id AND l.unit_price_minor IS NULL) AS unpriced,
            (q.valid_until IS NOT NULL AND q.valid_until > now()) AS valid,
            (q.payout_account_id IS NULL OR EXISTS (SELECT 1 FROM payout_account pa WHERE pa.tenant_id = q.tenant_id AND pa.id = q.payout_account_id AND pa.status = 'ACTIVE' AND pa.currency = q.currency)) AS payout_ok
       FROM quote q WHERE q.tenant_id = $1::uuid AND q.id = $2::uuid`,
    [tenantId, quoteId],
  )
  const row = r.rows[0]
  if (!row) throw new AppError('not_found', 'quote not found')
  return [
    { key: 'has_lines', ok: num(row.n) > 0 },
    { key: 'all_priced', ok: num(row.n) > 0 && num(row.unpriced) === 0 },
    { key: 'valid_until', ok: row.valid === true },
    { key: 'payout_account', ok: row.payout_ok === true },
  ]
}

export async function quoteSendChecks(db: Db, session: AdminSessionLike, id: string): Promise<SendCheck[]> {
  const quoteId = assertUuid(id, 'quote id')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'read')
    await visibleQuote(tx, scope, session.tenantId, quoteId, false)
    return sendChecks(tx, session.tenantId, quoteId)
  })
}

/** 冻结的单据内容：不含买家的姓名、邮箱、电话；收款账户只放户名、开户行、币种与尾号 */
async function frozenDocument(tx: Tx, tenantId: string, quoteId: string): Promise<Record<string, unknown>> {
  const q = await tx.query<Record<string, unknown>>(
    `SELECT q.kind, q.number, q.revision, q.locale, q.currency, q.total_minor, q.incoterm, q.incoterm_place, q.payment_terms, q.lead_time, q.valid_until,
            q.packaging, q.container_loading, q.notes, q.terms, q.payout_account_id,
            t.legal_name, t.display_name_zh
       FROM quote q JOIN tenant t ON t.id = q.tenant_id WHERE q.tenant_id = $1::uuid AND q.id = $2::uuid`,
    [tenantId, quoteId],
  )
  const row = q.rows[0] as Record<string, unknown>
  const lines = await tx.query<Record<string, unknown>>(
    `SELECT position, kind, product_id, description, quantity::text AS quantity, unit, unit_price_minor, amount_minor
       FROM quote_line WHERE tenant_id = $1::uuid AND quote_id = $2::uuid ORDER BY position, created_at, id`,
    [tenantId, quoteId],
  )
  let payout: Record<string, unknown> | null = null
  if (row.payout_account_id) {
    const pa = await tx.query<Record<string, unknown>>(
      `SELECT holder_name, bank_name, bank_country, currency, account_last4 FROM payout_account WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [tenantId, row.payout_account_id],
    )
    const a = pa.rows[0]
    if (a) payout = { holderName: a.holder_name, bankName: a.bank_name, bankCountry: a.bank_country, currency: a.currency, accountLast4: a.account_last4 }
  }
  return {
    seller: { legalName: row.legal_name, displayNameZh: row.display_name_zh },
    kind: row.kind,
    number: row.number,
    revision: num(row.revision),
    locale: row.locale,
    currency: row.currency,
    totalMinor: num(row.total_minor),
    incoterm: row.incoterm,
    incotermPlace: row.incoterm_place,
    paymentTerms: row.payment_terms,
    leadTime: row.lead_time,
    validUntil: row.valid_until ? toDate(row.valid_until as Date).toISOString() : null,
    packaging: row.packaging,
    containerLoading: row.container_loading,
    notes: row.notes,
    terms: row.terms,
    taxResponsibility: taxResponsibility((row.incoterm as string | null) ?? null),
    lines: lines.rows.map((l) => ({
      position: num(l.position),
      kind: l.kind,
      productId: l.product_id,
      description: l.description,
      quantity: normQty(l.quantity as string),
      unit: l.unit,
      unitPriceMinor: numOrNull(l.unit_price_minor),
      amountMinor: numOrNull(l.amount_minor),
    })),
    payoutAccount: payout,
  }
}

export async function sendQuote(db: Db, session: AdminSessionLike, id: string): Promise<{ number: string; token: string | null }> {
  const quoteId = assertUuid(id, 'quote id')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'send')
    const q = await visibleQuote(tx, scope, session.tenantId, quoteId)
    if (q.status !== 'DRAFT') throw new AppError('invalid_transition', 'only a draft can be sent')
    const failed = (await sendChecks(tx, session.tenantId, quoteId)).filter((c) => !c.ok)
    if (failed.length) throw new AppError('precondition_failed', `send checks failed: ${failed.map((c) => c.key).join(', ')}`)
    let token: string | null = null
    await guard(async () => {
      if (q.revises_quote_id) {
        const prev = await tx.query<{ status: string }>(`SELECT status FROM quote WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`, [
          session.tenantId,
          q.revises_quote_id,
        ])
        const st = prev.rows[0]?.status
        if (st === 'SENT' || st === 'VIEWED') {
          await tx.query(`UPDATE quote SET status = 'REVISED' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, q.revises_quote_id])
        } else if (st !== 'REVISED' && st !== 'EXPIRED') {
          throw new AppError('invalid_transition', 'the previous version can no longer be revised')
        }
        await tx.query(`UPDATE quote SET status = 'SENT', approved_by = $3::uuid WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
          session.tenantId,
          quoteId,
          session.userId,
        ])
      } else {
        token = newToken()
        await tx.query(`UPDATE quote SET status = 'SENT', approved_by = $3::uuid, public_token_hash = $4::bytea WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
          session.tenantId,
          quoteId,
          session.userId,
          hashToken(token),
        ])
      }
    })
    const doc = await frozenDocument(tx, session.tenantId, quoteId)
    await guard(() =>
      tx.query(
        `INSERT INTO quote_version (tenant_id, quote_id, kind, number, revision, currency, total_minor, approved_by, document, content_sha256)
         VALUES ($1::uuid, $2::uuid, '', '', 1, 'XXX', 0, $3::uuid, $4::jsonb, $5::bytea)`,
        [session.tenantId, quoteId, session.userId, JSON.stringify(doc), Buffer.alloc(32)],
      ),
    )
    const number = doc.number as string
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'USER', $2::uuid, 'quote.send', 'quote', $3::uuid, $4::jsonb)`,
      [session.tenantId, session.userId, quoteId, JSON.stringify({ number, revision: num(q.revision) })],
    )
    const c = await tx.query<{ contact_id: string | null }>(`SELECT contact_id FROM quote WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
      session.tenantId,
      quoteId,
    ])
    const contactId = c.rows[0]?.contact_id
    if (contactId) {
      await tx.query(
        `INSERT INTO activity (tenant_id, kind, contact_id, quote_id, note, actor_type, actor_id) VALUES ($1::uuid, 'QUOTE', $2::uuid, $3::uuid, $4::text, 'USER', $5::uuid)`,
        [session.tenantId, contactId, quoteId, `${number} v${num(q.revision)}`, session.userId],
      )
    }
    return { number, token }
  })
}

// ---------------------------------------------------------------- 8. 出新版本

export async function reviseQuote(db: Db, session: AdminSessionLike, id: string): Promise<string> {
  const quoteId = assertUuid(id, 'quote id')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    const q = await visibleQuote(tx, scope, session.tenantId, quoteId)
    if (!['SENT', 'VIEWED', 'EXPIRED'].includes(q.status)) throw new AppError('invalid_transition', 'only a sent, viewed or expired quote can be revised')
    const open = await tx.query(`SELECT 1 FROM quote WHERE tenant_id = $1::uuid AND revises_quote_id = $2::uuid`, [session.tenantId, quoteId])
    if (open.rows[0]) throw new AppError('conflict', 'a revision of this quote already exists')
    return guard(async () => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO quote (tenant_id, kind, currency, inquiry_id, contact_id, locale, incoterm, incoterm_place, payment_terms, lead_time, valid_until,
                            packaging, container_loading, notes, terms, payout_account_id, revises_quote_id, created_by)
         SELECT tenant_id, kind, currency, inquiry_id, contact_id, locale, incoterm, incoterm_place, payment_terms, lead_time, valid_until,
                packaging, container_loading, notes, terms, payout_account_id, id, $3::uuid
           FROM quote WHERE tenant_id = $1::uuid AND id = $2::uuid
         RETURNING id`,
        [session.tenantId, quoteId, session.userId],
      )
      const newId = r.rows[0]?.id as string
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, position, kind, product_id, variant_id, description, quantity, unit, unit_price_minor, price_source, price_tier_id, source_refs)
         SELECT tenant_id, $3::uuid, position, kind, product_id, variant_id, description, quantity, unit, unit_price_minor, price_source, price_tier_id, source_refs
           FROM quote_line WHERE tenant_id = $1::uuid AND quote_id = $2::uuid ORDER BY position, created_at`,
        [session.tenantId, quoteId, newId],
      )
      return newId
    })
  })
}

// ---------------------------------------------------------------- 9. 换买家链接

export async function rotateQuoteLink(db: Db, session: AdminSessionLike, id: string): Promise<string> {
  const quoteId = assertUuid(id, 'quote id')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'send')
    const q = await visibleQuote(tx, scope, session.tenantId, quoteId)
    if (!['SENT', 'VIEWED', 'ACCEPTED'].includes(q.status)) throw new AppError('invalid_transition', 'only a sent quote has a buyer link')
    const token = newToken()
    await guard(() =>
      tx.query(`UPDATE quote SET public_token_hash = $3::bytea WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, quoteId, hashToken(token)]),
    )
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'USER', $2::uuid, 'quote.rotate_link', 'quote', $3::uuid, $4::jsonb)`,
      [session.tenantId, session.userId, quoteId, JSON.stringify({ number: q.number })],
    )
    return token
  })
}

// ---------------------------------------------------------------- 10. 删草稿

export async function deleteDraftQuote(db: Db, session: AdminSessionLike, id: string): Promise<void> {
  const quoteId = assertUuid(id, 'quote id')
  await asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    const q = await visibleQuote(tx, scope, session.tenantId, quoteId)
    if (q.status !== 'DRAFT') throw new AppError('invalid_transition', 'only a draft can be deleted')
    await guard(() => tx.query(`DELETE FROM quote WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, quoteId]))
  })
}

// ---------------------------------------------------------------- 11/12. 订单

export async function convertQuoteToOrder(db: Db, session: AdminSessionLike, id: string): Promise<string> {
  const quoteId = assertUuid(id, 'quote id')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    const q = await visibleQuote(tx, scope, session.tenantId, quoteId)
    if (q.status !== 'ACCEPTED') throw new AppError('invalid_transition', 'only an accepted quote can become an order')
    const ex = await tx.query(`SELECT 1 FROM order_lite WHERE tenant_id = $1::uuid AND quote_id = $2::uuid`, [session.tenantId, quoteId])
    if (ex.rows[0]) throw new AppError('conflict', 'this quote is already an order')
    return guard(async () => {
      const r = await tx.query<{ id: string }>(`INSERT INTO order_lite (tenant_id, quote_id, created_by) VALUES ($1::uuid, $2::uuid, $3::uuid) RETURNING id`, [
        session.tenantId,
        quoteId,
        session.userId,
      ])
      return r.rows[0]?.id as string
    })
  })
}

export async function updateOrderStatus(
  db: Db,
  session: AdminSessionLike,
  orderId: string,
  input: { status: string; carrier?: string | null; trackingNumber?: string | null; cancelReason?: string | null },
): Promise<void> {
  const oid = assertUuid(orderId, 'order id')
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  const status = oneOf(input.status, ['SHIPPED', 'COMPLETED', 'CANCELLED'] as const, 'order status')
  const carrier = optText(input.carrier, 'carrier', 100)
  let tracking: string | null = null
  if (status === 'SHIPPED') {
    const t = typeof input.trackingNumber === 'string' ? input.trackingNumber.trim() : ''
    if (!TRACKING_RE.test(t)) throw new AppError('invalid_input', 'tracking number is required and must be 3..64 letters, digits or ._/- ')
    tracking = t
  }
  const reason = status === 'CANCELLED' ? text(input.cancelReason, 'cancelReason', 1, 1000) : null
  await asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'write')
    const o = await tx.query<{ quote_id: string; status: OrderStatus }>(
      `SELECT quote_id, status FROM order_lite WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
      [session.tenantId, oid],
    )
    const row = o.rows[0]
    if (!row) throw new AppError('not_found', 'order not found')
    await visibleQuote(tx, scope, session.tenantId, row.quote_id, false).catch(() => {
      throw new AppError('not_found', 'order not found')
    })
    const ok = (row.status === 'IN_PRODUCTION' && (status === 'SHIPPED' || status === 'CANCELLED')) || (row.status === 'SHIPPED' && status === 'COMPLETED')
    if (!ok) throw new AppError('invalid_transition', `order cannot go from ${row.status} to ${status}`)
    await guard(() =>
      status === 'SHIPPED'
        ? tx.query(`UPDATE order_lite SET status = 'SHIPPED', carrier = $3::text, tracking_number = $4::text WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
            session.tenantId,
            oid,
            carrier,
            tracking,
          ])
        : status === 'CANCELLED'
          ? tx.query(`UPDATE order_lite SET status = 'CANCELLED', cancel_reason = $3::text WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
              session.tenantId,
              oid,
              reason,
            ])
          : tx.query(`UPDATE order_lite SET status = 'COMPLETED' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, oid]),
    )
  })
}

// ---------------------------------------------------------------- 13. 条款模板

export interface TermsTemplateView {
  id: string
  kind: (typeof TERMS_KINDS)[number]
  locale: string
  title: string
  body: string
  isDefault: boolean
}

export async function listTermsTemplates(db: Db, session: AdminSessionLike, filter: { locale?: string } = {}): Promise<TermsTemplateView[]> {
  const locale = filter.locale === undefined || filter.locale === '' ? null : localeOf(filter.locale)
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'read')
    const r = await tx.query<{ id: string; kind: TermsTemplateView['kind']; locale: string; title: string; body: string; is_default: boolean }>(
      `SELECT id, kind, locale, title, body, is_default FROM terms_template
        WHERE tenant_id = $1::uuid AND archived_at IS NULL AND ($2::text IS NULL OR locale = $2::text) ORDER BY kind, title, id`,
      [session.tenantId, locale],
    )
    return r.rows.map((x) => ({ id: x.id, kind: x.kind, locale: x.locale, title: x.title, body: x.body, isDefault: x.is_default }))
  })
}

export async function createTermsTemplate(
  db: Db,
  session: AdminSessionLike,
  input: { kind: string; locale: string; title: string; body: string; isDefault?: boolean },
): Promise<string> {
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  const kind = oneOf(input.kind, TERMS_KINDS, 'terms kind')
  const locale = localeOf(input.locale)
  const title = text(input.title, 'title', 1, 200)
  const body = text(input.body, 'body', 1, 20000)
  const isDefault = input.isDefault === true
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    return guard(async () => {
      // 同一种条款、同一种语言只有一个默认版本：已有默认时由唯一索引报 conflict（先取消旧默认再设新的）
      const r = await tx.query<{ id: string }>(
        `INSERT INTO terms_template (tenant_id, kind, locale, title, body, is_default, created_by)
         VALUES ($1::uuid, $2::text, $3::text, $4::text, $5::text, $6::boolean, $7::uuid) RETURNING id`,
        [session.tenantId, kind, locale, title, body, isDefault, session.userId],
      )
      return r.rows[0]?.id as string
    })
  })
}

export async function archiveTermsTemplate(db: Db, session: AdminSessionLike, id: string): Promise<void> {
  const tid = assertUuid(id, 'template id')
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const r = await tx.query(
      `UPDATE terms_template SET archived_at = now(), is_default = false WHERE tenant_id = $1::uuid AND id = $2::uuid AND archived_at IS NULL RETURNING id`,
      [session.tenantId, tid],
    )
    if (!r.rows[0]) throw new AppError('not_found', 'template not found')
  })
}

// ---------------------------------------------------------------- 14. 选项

export async function listQuoteOptions(
  db: Db,
  session: AdminSessionLike,
): Promise<{
  payoutAccounts: { id: string; label: string | null; bankName: string; currency: string; last4: string }[]
  products: { id: string; name: string; modelNo: string | null }[]
}> {
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'read')
    const pa = await tx.query<{ id: string; label: string | null; bank_name: string; currency: string; account_last4: string }>(
      `SELECT id, label, bank_name, currency, account_last4 FROM payout_account WHERE tenant_id = $1::uuid AND status = 'ACTIVE' ORDER BY created_at, id`,
      [session.tenantId],
    )
    const pr = await tx.query<{ id: string; name_zh: string; model_no: string | null }>(
      `SELECT id, name_zh, model_no FROM product WHERE tenant_id = $1::uuid AND status = 'ACTIVE' ORDER BY sort_order, name_zh, id LIMIT 500`,
      [session.tenantId],
    )
    return {
      payoutAccounts: pa.rows.map((x) => ({ id: x.id, label: x.label, bankName: x.bank_name, currency: x.currency, last4: x.account_last4 })),
      products: pr.rows.map((x) => ({ id: x.id, name: x.name_zh, modelNo: x.model_no })),
    }
  })
}

/** 页面用：当前成员对报价的能力 */
export async function quoteCapabilities(db: Db, session: AdminSessionLike): Promise<{ canCreate: boolean; canSend: boolean }> {
  return asMember(db, session, async (tx) => {
    const member = await loadMember(tx, session)
    return { canCreate: canWrite(member, 'quote.create'), canSend: canWrite(member, 'quote.send') }
  })
}
