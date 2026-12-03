// ADM-FACT 资料与事实的服务端仓库（规格 docs/engineering/adm-fact-spec.md 第 A 节）。
// 所有读写经 asMember（db.asTenant，非成员转 forbidden）；租户号、用户号只取会话；SQL 一律参数化。
// 确认只能是人、高风险要证据、已确认冻结这些硬规则在数据库触发器 fact_guard 里（0340），这里不绕开，只把拒绝映射成错误码。
import { AppError, FACT_SUBJECT_TYPES, type FactValue, formatFactValue, isoDateSchema, parseFactValue } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { type AdminSessionLike, asMember, assertUuid, type CurrentMember, canWrite, loadMember, requireAccess } from './member'

export const FACT_STATUS_LIST = ['DRAFT', 'CONFIRMED', 'EXPIRED', 'REJECTED', 'SUPERSEDED'] as const
export type FactStatusName = (typeof FACT_STATUS_LIST)[number]
export const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH'] as const
export const SUBJECT_TYPES = FACT_SUBJECT_TYPES
export const CLAIM_SCOPES = ['AS_HOLDER', 'MADE_BY_HOLDER'] as const

const KEY_RE = /^[a-z][a-z0-9_]{1,63}$/
const SCHEME_RE = /^[A-Z0-9][A-Z0-9_]{1,31}$/
const CSV_MAX = 5000

interface Scope {
  member: CurrentMember
  write: boolean
}

async function scopeOf(tx: Tx, session: AdminSessionLike, mode: 'read' | 'write'): Promise<Scope> {
  const member = await loadMember(tx, session)
  requireAccess(member, 'fact.manage', mode)
  return { member, write: canWrite(member, 'fact.manage') }
}

/** 参数构造器：每条查询一个，参数都带类型（PGlite 推不出没被引用的参数类型） */
class P {
  values: unknown[] = []
  add(v: unknown, type: string): string {
    this.values.push(v)
    return `$${this.values.length}::${type}`
  }
}

const num = (v: unknown): number => Number(v)
const toDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v))
const toDateOrNull = (v: Date | string | null | undefined): Date | null => (v === null || v === undefined ? null : toDate(v))
const dateOnly = (v: Date | string | null | undefined): string | null => {
  if (v === null || v === undefined) return null
  if (typeof v === 'string') return v.slice(0, 10)
  return `${v.getUTCFullYear()}-${String(v.getUTCMonth() + 1).padStart(2, '0')}-${String(v.getUTCDate()).padStart(2, '0')}`
}

// ---------------------------------------------------------------- 输入规整

function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw new AppError('invalid_input', `unknown ${what}`)
  return v as T
}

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

function dateOf(v: unknown, what: string): string | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || !isoDateSchema.safeParse(v).success)
    throw new AppError('invalid_input', `${what} must be YYYY-MM-DD`)
  return v
}

function factValueOf(v: unknown): FactValue {
  try {
    return parseFactValue(v)
  } catch (e) {
    throw new AppError('invalid_input', e instanceof Error ? e.message : 'invalid fact value')
  }
}

function mapDbError(e: unknown): never {
  if (e instanceof AppError) throw e
  const code = (e as { code?: unknown })?.code
  const msg = e instanceof Error ? e.message : String(e)
  if (code === '42501') throw new AppError('forbidden', msg)
  if (code === '23505' || /duplicate key|unique constraint/i.test(msg)) throw new AppError('conflict', msg)
  if (code === '23514') {
    // 触发器的业务拒绝（高风险缺证据、过期、状态不对）是前置条件没满足；表上的 CHECK 约束是入参不合法
    if (/violates check constraint/i.test(msg)) throw new AppError('invalid_input', msg)
    throw new AppError('precondition_failed', msg)
  }
  if (code === '23503' || code === '22P02' || code === '23502' || code === '22007' || code === '22008') throw new AppError('invalid_input', msg)
  throw e
}

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    mapDbError(e)
  }
}

async function audit(
  tx: Tx,
  session: AdminSessionLike,
  action: string,
  targetType: string,
  targetId: string | null,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1::uuid, 'USER', $2::uuid, $3::text, $4::text, $5::uuid, $6::jsonb)`,
    [session.tenantId, session.userId, action, targetType, targetId, JSON.stringify(metadata)],
  )
}

// ---------------------------------------------------------------- 共用的 SQL 片段

/** 主体名称：产品“中文名 · 型号”、变体“产品中文名 · 变体型号”、证书“种类 编号”，其余为空 */
const SUBJECT_NAME = `
  CASE f.subject_type
    WHEN 'PRODUCT' THEN (SELECT p.name_zh || coalesce(' · ' || p.model_no, '') FROM product p WHERE p.tenant_id = f.tenant_id AND p.id = f.subject_id)
    WHEN 'VARIANT' THEN (SELECT p.name_zh || ' · ' || v.model_no FROM product_variant v JOIN product p ON p.tenant_id = v.tenant_id AND p.id = v.product_id
                          WHERE v.tenant_id = f.tenant_id AND v.id = f.subject_id)
    WHEN 'CERTIFICATE' THEN (SELECT c.scheme_code || ' ' || c.cert_number FROM certificate c WHERE c.tenant_id = f.tenant_id AND c.id = f.subject_id)
  END`

/** 同一主体同一属性还有别的待确认或已确认事实，且值不同（B2-08） */
const HAS_CONFLICT = `
  EXISTS (SELECT 1 FROM fact o WHERE o.tenant_id = f.tenant_id AND o.id <> f.id AND o.subject_type = f.subject_type
            AND o.subject_id IS NOT DISTINCT FROM f.subject_id AND o.attribute_key = f.attribute_key
            AND o.status IN ('DRAFT','CONFIRMED') AND o.value IS DISTINCT FROM f.value)`

const LIST_COLUMNS = `f.id, f.subject_type, f.subject_id, ${SUBJECT_NAME} AS subject_name, f.attribute_key, f.value, f.unit, f.status, f.risk_level,
  f.origin, f.confidence, f.source_file_id, sf.file_name AS source_file_name, f.source_page, f.valid_until, f.confirmed_at,
  (f.status IN ('DRAFT','CONFIRMED') AND ${HAS_CONFLICT}) AS has_conflict, f.updated_at`

type Row = Record<string, unknown>

export interface FactListItem {
  id: string
  subject: { type: string; id: string | null; name: string | null }
  attributeKey: string
  value: FactValue
  unit: string | null
  status: FactStatusName
  risk: 'LOW' | 'MEDIUM' | 'HIGH'
  origin: string
  confidence: number | null
  source: { fileId: string | null; fileName: string | null; page: number | null } | null
  validUntil: string | null
  confirmedAt: Date | null
  hasConflict: boolean
  updatedAt: Date
}

function itemOf(r: Row): FactListItem {
  const hasSource = r.source_file_id !== null || r.source_page !== null
  return {
    id: r.id as string,
    subject: { type: r.subject_type as string, id: (r.subject_id as string | null) ?? null, name: (r.subject_name as string | null) ?? null },
    attributeKey: r.attribute_key as string,
    value: r.value as FactValue,
    unit: (r.unit as string | null) ?? null,
    status: r.status as FactStatusName,
    risk: r.risk_level as FactListItem['risk'],
    origin: r.origin as string,
    confidence: r.confidence === null || r.confidence === undefined ? null : Number(r.confidence),
    source: hasSource
      ? {
          fileId: (r.source_file_id as string | null) ?? null,
          fileName: (r.source_file_name as string | null) ?? null,
          page: r.source_page === null ? null : num(r.source_page),
        }
      : null,
    validUntil: dateOnly(r.valid_until as Date | string | null),
    confirmedAt: toDateOrNull(r.confirmed_at as Date | null),
    hasConflict: r.has_conflict === true,
    updatedAt: toDate(r.updated_at as Date),
  }
}

// ---------------------------------------------------------------- 1. 列表

export interface FactFilter {
  status?: string
  subjectType?: string
  subjectId?: string
  risk?: string
  q?: string
  page?: number
  pageSize?: number
}

interface ParsedFilter {
  status: FactStatusName
  subjectType: string | null
  subjectId: string | null
  risk: string | null
  q: string
}

function parseFilter(filter: FactFilter): ParsedFilter {
  if (!filter || typeof filter !== 'object') throw new AppError('invalid_input', 'filter must be an object')
  const status = filter.status === undefined || filter.status === '' ? 'DRAFT' : oneOf(filter.status, FACT_STATUS_LIST, 'status')
  const subjectType = filter.subjectType === undefined || filter.subjectType === '' ? null : oneOf(filter.subjectType, FACT_SUBJECT_TYPES, 'subjectType')
  const subjectId = filter.subjectId === undefined || filter.subjectId === '' ? null : assertUuid(filter.subjectId, 'subjectId')
  const risk = filter.risk === undefined || filter.risk === '' ? null : oneOf(filter.risk, RISK_LEVELS, 'risk')
  if (filter.q !== undefined && typeof filter.q !== 'string') throw new AppError('invalid_input', 'q must be a string')
  const q = (filter.q ?? '').trim()
  if (q.length > 100) throw new AppError('invalid_input', 'query too long')
  return { status, subjectType, subjectId, risk, q }
}

/** 除状态以外的筛选条件 */
function baseConds(f: ParsedFilter, p: P, tenantId: string): string {
  const conds = [`f.tenant_id = ${p.add(tenantId, 'uuid')}`]
  if (f.subjectType) conds.push(`f.subject_type = ${p.add(f.subjectType, 'text')}`)
  if (f.subjectId) conds.push(`f.subject_id = ${p.add(f.subjectId, 'uuid')}`)
  if (f.risk) conds.push(`f.risk_level = ${p.add(f.risk, 'text')}`)
  if (f.q) {
    const like = p.add(`%${f.q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`, 'text')
    conds.push(`(f.attribute_key ILIKE ${like} OR coalesce(${SUBJECT_NAME}, '') ILIKE ${like} OR coalesce(f.value ->> 'text', '') ILIKE ${like})`)
  }
  return conds.join(' AND ')
}

export async function listFacts(
  db: Db,
  session: AdminSessionLike,
  filter: FactFilter = {},
): Promise<{ items: FactListItem[]; total: number; page: number; pageSize: number; counts: Record<FactStatusName, number> }> {
  const f = parseFilter(filter)
  const page = filter.page ?? 1
  const pageSize = filter.pageSize ?? 20
  if (!Number.isInteger(page) || page < 1) throw new AppError('invalid_input', 'page must be >= 1')
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new AppError('invalid_input', 'pageSize must be 1..100')
  if ((page - 1) * pageSize > 2_147_483_647) throw new AppError('invalid_input', 'page is too large')
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'read')
    const cp = new P()
    const counted = await tx.query<{ status: FactStatusName; n: string | number }>(
      `SELECT f.status, count(*) AS n FROM fact f WHERE ${baseConds(f, cp, session.tenantId)} GROUP BY f.status`,
      cp.values,
    )
    const counts = Object.fromEntries(FACT_STATUS_LIST.map((s) => [s, 0])) as Record<FactStatusName, number>
    for (const r of counted.rows) counts[r.status] = num(r.n)
    const p = new P()
    const where = `${baseConds(f, p, session.tenantId)} AND f.status = ${p.add(f.status, 'text')}`
    const order =
      f.status === 'DRAFT'
        ? `array_position(ARRAY['HIGH','MEDIUM','LOW'], f.risk_level), f.confidence ASC NULLS LAST, f.created_at, f.id`
        : 'f.updated_at DESC, f.id DESC'
    const rows = await tx.query<Row>(
      `SELECT ${LIST_COLUMNS} FROM fact f LEFT JOIN source_file sf ON sf.tenant_id = f.tenant_id AND sf.id = f.source_file_id
        WHERE ${where} ORDER BY ${order} LIMIT ${p.add(pageSize, 'int')} OFFSET ${p.add((page - 1) * pageSize, 'int')}`,
      p.values,
    )
    return { items: rows.rows.map(itemOf), total: counts[f.status], page, pageSize, counts }
  })
}

// ---------------------------------------------------------------- 2. 详情

export interface FactDetail extends FactListItem {
  sourceQuote: string | null
  sourceRegion: unknown
  extractModel: string | null
  confirmedBy: { id: string; name: string | null } | null
  supersedesId: string | null
  supersededBy: string | null
  evidence: { id: string; kind: string; fileName: string | null; certificate: { id: string; label: string } | null; checkStatus: string; note: string | null }[]
  alternatives: {
    id: string
    value: FactValue
    status: string
    source: { fileId: string | null; fileName: string | null; page: number | null } | null
    confidence: number | null
  }[]
  usages: { consumerType: string | null; consumerId: string | null; jsonPointer: string }[]
  caps: { canWrite: boolean; canConfirm: boolean }
}

export async function getFact(db: Db, session: AdminSessionLike, id: string): Promise<FactDetail | null> {
  const factId = assertUuid(id, 'fact id')
  return asMember(db, session, async (tx) => {
    const scope = await scopeOf(tx, session, 'read')
    const t = session.tenantId
    const r = await tx.query<Row>(
      `SELECT ${LIST_COLUMNS}, f.source_quote, f.source_region, f.extract_model, f.confirmed_by, u.display_name AS confirmed_by_name, f.supersedes_id,
              (SELECT n.id FROM fact n WHERE n.tenant_id = f.tenant_id AND n.supersedes_id = f.id ORDER BY n.created_at DESC LIMIT 1) AS superseded_by
         FROM fact f
         LEFT JOIN source_file sf ON sf.tenant_id = f.tenant_id AND sf.id = f.source_file_id
         LEFT JOIN user_account u ON u.id = f.confirmed_by
        WHERE f.tenant_id = $1::uuid AND f.id = $2::uuid`,
      [t, factId],
    )
    const row = r.rows[0]
    if (!row) return null
    const ev = await tx.query<Row>(
      `SELECT e.id, e.kind, sf.file_name, e.certificate_id, c.scheme_code || ' ' || c.cert_number AS cert_label, e.check_status, e.note
         FROM fact_evidence e
         LEFT JOIN source_file sf ON sf.tenant_id = e.tenant_id AND sf.id = e.source_file_id
         LEFT JOIN certificate c ON c.tenant_id = e.tenant_id AND c.id = e.certificate_id
        WHERE e.tenant_id = $1::uuid AND e.fact_id = $2::uuid ORDER BY e.created_at, e.id`,
      [t, factId],
    )
    const alt = await tx.query<Row>(
      `SELECT o.id, o.value, o.status, o.source_file_id, sf.file_name AS source_file_name, o.source_page, o.confidence
         FROM fact o LEFT JOIN source_file sf ON sf.tenant_id = o.tenant_id AND sf.id = o.source_file_id
        WHERE o.tenant_id = $1::uuid AND o.id <> $2::uuid AND o.subject_type = $3::text AND o.subject_id IS NOT DISTINCT FROM $4::uuid
          AND o.attribute_key = $5::text AND o.status IN ('DRAFT','CONFIRMED')
        ORDER BY (o.status = 'CONFIRMED') DESC, o.created_at, o.id`,
      [t, factId, row.subject_type, row.subject_id, row.attribute_key],
    )
    const us = await tx.query<Row>(
      `SELECT consumer_type, consumer_id, json_pointer FROM fact_usage WHERE tenant_id = $1::uuid AND fact_id = $2::uuid
        ORDER BY consumer_type NULLS LAST, consumer_id, json_pointer LIMIT 50`,
      [t, factId],
    )
    const base = itemOf(row)
    return {
      ...base,
      sourceQuote: (row.source_quote as string | null) ?? null,
      sourceRegion: row.source_region ?? null,
      extractModel: (row.extract_model as string | null) ?? null,
      confirmedBy: row.confirmed_by ? { id: row.confirmed_by as string, name: (row.confirmed_by_name as string | null) ?? null } : null,
      supersedesId: (row.supersedes_id as string | null) ?? null,
      supersededBy: (row.superseded_by as string | null) ?? null,
      evidence: ev.rows.map((e) => ({
        id: e.id as string,
        kind: e.kind as string,
        fileName: (e.file_name as string | null) ?? null,
        certificate: e.certificate_id ? { id: e.certificate_id as string, label: (e.cert_label as string) ?? '' } : null,
        checkStatus: e.check_status as string,
        note: (e.note as string | null) ?? null,
      })),
      alternatives: alt.rows.map((a) => ({
        id: a.id as string,
        value: a.value as FactValue,
        status: a.status as string,
        source:
          a.source_file_id !== null || a.source_page !== null
            ? {
                fileId: (a.source_file_id as string | null) ?? null,
                fileName: (a.source_file_name as string | null) ?? null,
                page: a.source_page === null ? null : num(a.source_page),
              }
            : null,
        confidence: a.confidence === null || a.confidence === undefined ? null : Number(a.confidence),
      })),
      usages: us.rows.map((u) => ({
        consumerType: (u.consumer_type as string | null) ?? null,
        consumerId: (u.consumer_id as string | null) ?? null,
        jsonPointer: u.json_pointer as string,
      })),
      caps: { canWrite: scope.write, canConfirm: scope.write && base.status === 'DRAFT' },
    }
  })
}

// ---------------------------------------------------------------- 3～7. 新增、改、确认、拒绝

async function checkSubject(tx: Tx, tenantId: string, type: string, id: string | null): Promise<void> {
  const table = type === 'PRODUCT' ? 'product' : type === 'VARIANT' ? 'product_variant' : type === 'CERTIFICATE' ? 'certificate' : null
  if (!table || !id) return
  const r = await tx.query(`SELECT 1 FROM ${table} WHERE tenant_id = $1::uuid AND id = $2::uuid`, [tenantId, id])
  if (!r.rows[0]) throw new AppError('invalid_input', 'subject not found')
}

async function lockFact(tx: Tx, tenantId: string, id: string): Promise<Row> {
  const r = await tx.query<Row>(
    `SELECT id, status, subject_type, subject_id, attribute_key, value, valid_until, risk_level FROM fact WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
    [tenantId, id],
  )
  const row = r.rows[0]
  if (!row) throw new AppError('not_found', 'fact not found')
  return row
}

/** 把当前已确认的同主体同属性事实标为已替代，返回它的编号 */
async function supersedeCurrent(
  tx: Tx,
  tenantId: string,
  subjectType: string,
  subjectId: string | null,
  key: string,
  exceptId: string,
): Promise<string | null> {
  const r = await tx.query<{ id: string }>(
    `SELECT id FROM fact WHERE tenant_id = $1::uuid AND subject_type = $2::text AND subject_id IS NOT DISTINCT FROM $3::uuid AND attribute_key = $4::text
        AND status = 'CONFIRMED' AND id <> $5::uuid FOR UPDATE`,
    [tenantId, subjectType, subjectId, key, exceptId],
  )
  const old = r.rows[0]?.id ?? null
  if (old) await guard(() => tx.query(`UPDATE fact SET status = 'SUPERSEDED' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [tenantId, old]))
  return old
}

/** 在当前事务里确认一条候选事实（调用方已锁行、已核对状态） */
async function confirmInTx(tx: Tx, session: AdminSessionLike, row: Row): Promise<void> {
  const id = row.id as string
  const old = await supersedeCurrent(
    tx,
    session.tenantId,
    row.subject_type as string,
    (row.subject_id as string | null) ?? null,
    row.attribute_key as string,
    id,
  )
  await guard(() =>
    tx.query(
      `UPDATE fact SET status = 'CONFIRMED', confirmed_by = $3::uuid, confirmed_at = now(), supersedes_id = coalesce($4::uuid, supersedes_id)
        WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [session.tenantId, id, session.userId, old],
    ),
  )
  await audit(tx, session, 'fact.confirm', 'fact', id, { attributeKey: row.attribute_key, subjectType: row.subject_type, supersededId: old })
}

export interface CreateFactInput {
  subjectType: string
  subjectId?: string | null
  attributeKey: string
  value: unknown
  validUntil?: string | null
  confirm?: boolean
}

export async function createFact(db: Db, session: AdminSessionLike, input: CreateFactInput): Promise<string> {
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  const subjectType = oneOf(input.subjectType, FACT_SUBJECT_TYPES, 'subjectType')
  let subjectId: string | null = null
  if (subjectType === 'COMPANY') {
    if (input.subjectId !== undefined && input.subjectId !== null && input.subjectId !== '')
      throw new AppError('invalid_input', 'a company fact has no subjectId')
  } else {
    subjectId = assertUuid(input.subjectId, 'subjectId')
  }
  if (typeof input.attributeKey !== 'string' || !KEY_RE.test(input.attributeKey)) throw new AppError('invalid_input', 'attributeKey is not valid')
  const value = factValueOf(input.value)
  const validUntil = dateOf(input.validUntil, 'validUntil')
  if (input.confirm !== undefined && typeof input.confirm !== 'boolean') throw new AppError('invalid_input', 'confirm must be a boolean')
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    await checkSubject(tx, session.tenantId, subjectType, subjectId)
    const id = await guard(async () => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, valid_until)
         VALUES ($1::uuid, $2::text, $3::uuid, $4::text, $5::jsonb, 'OWNER_INPUT', 'DRAFT', $6::date) RETURNING id`,
        [session.tenantId, subjectType, subjectId, input.attributeKey, JSON.stringify(value), validUntil],
      )
      return r.rows[0]?.id as string
    })
    await audit(tx, session, 'fact.create', 'fact', id, { attributeKey: input.attributeKey, subjectType })
    if (input.confirm) {
      const row = await lockFact(tx, session.tenantId, id)
      await confirmInTx(tx, session, row)
    }
    return id
  })
}

async function applyDraftPatch(
  tx: Tx,
  session: AdminSessionLike,
  row: Row,
  patch: { value?: unknown; validUntil?: string | null },
  mode: 'edit' | 'confirm' = 'edit',
): Promise<void> {
  const sets: string[] = []
  const p = new P()
  let corrected: { from: unknown; to: unknown } | null = null
  let validity: { from: string | null; to: string | null } | null = null
  if (patch.value !== undefined) {
    const value = factValueOf(patch.value)
    if (JSON.stringify(value) !== JSON.stringify(row.value)) {
      sets.push(`value = ${p.add(JSON.stringify(value), 'jsonb')}`)
      corrected = { from: row.value, to: value }
    }
  }
  if (patch.validUntil !== undefined) {
    const v = dateOf(patch.validUntil, 'validUntil')
    const cur = dateOnly(row.valid_until as Date | string | null)
    if (v !== cur) {
      sets.push(`valid_until = ${p.add(v, 'date')}`)
      validity = { from: cur, to: v }
    }
  }
  if (sets.length === 0) return
  // 证据（一致性检查）是针对原值、原有效期做的：改了值或把有效期延后/清空，证据就不再成立。
  // 这种情况要拒绝原候选、重新录入并重新检查（安全预审 C2）。
  const extends_ = validity !== null && (validity.to === null || (validity.from !== null && validity.to > validity.from))
  if (corrected || extends_) {
    const ev = await tx.query(`SELECT 1 FROM fact_evidence WHERE tenant_id = $1::uuid AND fact_id = $2::uuid LIMIT 1`, [session.tenantId, row.id])
    if ((ev.rowCount ?? 0) > 0)
      throw new AppError('invalid_transition', 'a fact with evidence cannot change its value or extend its validity; reject it and add a new one')
  }
  // 已过期的候选不能靠改有效期“复活”后确认（安全预审 C1）
  if (mode === 'confirm' && validity !== null && validity.from !== null && validity.from <= todayUtc())
    throw new AppError('precondition_failed', 'an expired fact cannot be confirmed')
  await guard(() =>
    tx.query(`UPDATE fact SET ${sets.join(', ')} WHERE tenant_id = ${p.add(session.tenantId, 'uuid')} AND id = ${p.add(row.id, 'uuid')}`, p.values),
  )
  if (corrected) await audit(tx, session, 'fact.correct', 'fact', row.id as string, { attributeKey: row.attribute_key, ...corrected })
  if (validity) await audit(tx, session, 'fact.validity', 'fact', row.id as string, { attributeKey: row.attribute_key, ...validity })
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10)
}

function patchOf(patch: unknown): { value?: unknown; validUntil?: string | null } {
  if (patch === undefined || patch === null) return {}
  if (typeof patch !== 'object' || Array.isArray(patch)) throw new AppError('invalid_input', 'patch must be an object')
  const o = patch as Record<string, unknown>
  for (const k of Object.keys(o)) if (k !== 'value' && k !== 'validUntil' && o[k] !== undefined) throw new AppError('invalid_input', `unknown field ${k}`)
  // 先校验，免得进了事务才发现
  if (o.value !== undefined) factValueOf(o.value)
  if (o.validUntil !== undefined) dateOf(o.validUntil, 'validUntil')
  return { value: o.value, validUntil: o.validUntil as string | null | undefined }
}

export async function updateDraftFact(db: Db, session: AdminSessionLike, id: string, patch: { value?: unknown; validUntil?: string | null }): Promise<void> {
  const factId = assertUuid(id, 'fact id')
  const p = patchOf(patch)
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const row = await lockFact(tx, session.tenantId, factId)
    if (row.status !== 'DRAFT') throw new AppError('invalid_transition', 'only a draft fact can be edited')
    await applyDraftPatch(tx, session, row, p)
  })
}

export async function confirmFact(db: Db, session: AdminSessionLike, id: string, opts?: { value?: unknown; validUntil?: string | null }): Promise<void> {
  const factId = assertUuid(id, 'fact id')
  const p = patchOf(opts)
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const row = await lockFact(tx, session.tenantId, factId)
    if (row.status !== 'DRAFT') throw new AppError('invalid_transition', `cannot confirm a ${row.status} fact`)
    await applyDraftPatch(tx, session, row, p, 'confirm')
    await confirmInTx(tx, session, await lockFact(tx, session.tenantId, factId))
  })
}

export async function rejectFact(db: Db, session: AdminSessionLike, id: string, reason?: string | null): Promise<void> {
  const factId = assertUuid(id, 'fact id')
  const why = optText(reason, 'reason', 500)
  await asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const row = await lockFact(tx, session.tenantId, factId)
    if (row.status !== 'DRAFT') throw new AppError('invalid_transition', `cannot reject a ${row.status} fact`)
    await guard(() => tx.query(`UPDATE fact SET status = 'REJECTED' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, factId]))
    await audit(tx, session, 'fact.reject', 'fact', factId, { attributeKey: row.attribute_key, reason: why })
  })
}

export async function confirmFacts(db: Db, session: AdminSessionLike, ids: string[]): Promise<{ confirmed: string[]; failed: { id: string; code: string }[] }> {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100) throw new AppError('invalid_input', 'ids must have 1..100 items')
  const list = ids.map((x) => assertUuid(x, 'fact id'))
  if (new Set(list).size !== list.length) throw new AppError('invalid_input', 'ids must be distinct')
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const confirmed: string[] = []
    const failed: { id: string; code: string }[] = []
    for (const id of list) {
      await tx.query('SAVEPOINT confirm_one')
      try {
        const row = await lockFact(tx, session.tenantId, id)
        if (row.status !== 'DRAFT') throw new AppError('invalid_transition', `cannot confirm a ${row.status} fact`)
        // 批量不收高风险（规格 B.1），也不替商户裁决同属性互相冲突的候选（B2-08，安全预审 C3）
        if (row.risk_level === 'HIGH') throw new AppError('precondition_failed', 'high-risk facts must be confirmed one by one')
        const rival = await tx.query(
          `SELECT 1 FROM fact o WHERE o.tenant_id = $1::uuid AND o.id <> $2::uuid AND o.subject_type = $3::text
              AND o.subject_id IS NOT DISTINCT FROM $4::uuid AND o.attribute_key = $5::text AND o.status = 'DRAFT' AND o.value IS DISTINCT FROM $6::jsonb LIMIT 1`,
          [session.tenantId, id, row.subject_type, row.subject_id ?? null, row.attribute_key, JSON.stringify(row.value)],
        )
        if ((rival.rowCount ?? 0) > 0) throw new AppError('conflict', 'conflicting candidates must be resolved one by one')
        await confirmInTx(tx, session, row)
        await tx.query('RELEASE SAVEPOINT confirm_one')
        confirmed.push(id)
      } catch (e) {
        await tx.query('ROLLBACK TO SAVEPOINT confirm_one')
        let code = 'internal'
        try {
          mapDbError(e)
        } catch (m) {
          code = m instanceof AppError ? m.code : 'internal'
        }
        failed.push({ id, code })
      }
    }
    return { confirmed, failed }
  })
}

// ---------------------------------------------------------------- 8. 资料进件

export interface SourceFileItem {
  id: string
  fileName: string
  kind: string
  parseStatus: string
  pageCount: number | null
  createdAt: Date
  factCount: number
  draftCount: number
}

export async function listSourceFiles(db: Db, session: AdminSessionLike, limit = 5): Promise<SourceFileItem[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new AppError('invalid_input', 'limit must be 1..50')
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'read')
    const r = await tx.query<Row>(
      `SELECT s.id, s.file_name, s.kind, s.parse_status, s.page_count, s.created_at,
              (SELECT count(*) FROM fact f WHERE f.tenant_id = s.tenant_id AND f.source_file_id = s.id) AS fact_count,
              (SELECT count(*) FROM fact f WHERE f.tenant_id = s.tenant_id AND f.source_file_id = s.id AND f.status = 'DRAFT') AS draft_count
         FROM source_file s WHERE s.tenant_id = $1::uuid ORDER BY s.created_at DESC, s.id DESC LIMIT $2::int`,
      [session.tenantId, limit],
    )
    return r.rows.map((s) => ({
      id: s.id as string,
      fileName: s.file_name as string,
      kind: s.kind as string,
      parseStatus: s.parse_status as string,
      pageCount: s.page_count === null ? null : num(s.page_count),
      createdAt: toDate(s.created_at as Date),
      factCount: num(s.fact_count),
      draftCount: num(s.draft_count),
    }))
  })
}

// ---------------------------------------------------------------- 9. 证书

export interface CertificateItem {
  id: string
  schemeCode: string
  certNumber: string
  standard: string | null
  issuer: string | null
  holderName: string
  holderIsSelf: boolean
  claimScope: 'AS_HOLDER' | 'MADE_BY_HOLDER'
  applicableModels: string[]
  validFrom: string | null
  validUntil: string | null
  daysLeft: number | null
  factCount: number
}

export async function listCertificates(db: Db, session: AdminSessionLike): Promise<CertificateItem[]> {
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'read')
    const r = await tx.query<Row>(
      `SELECT c.*, (c.valid_until - (now() AT TIME ZONE 'UTC')::date) AS days_left,
              (SELECT count(*) FROM fact f WHERE f.tenant_id = c.tenant_id AND (f.certificate_id = c.id
                 OR EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.certificate_id = c.id))) AS fact_count
         FROM certificate c WHERE c.tenant_id = $1::uuid ORDER BY c.valid_until ASC NULLS LAST, c.scheme_code, c.cert_number`,
      [session.tenantId],
    )
    return r.rows.map((c) => ({
      id: c.id as string,
      schemeCode: c.scheme_code as string,
      certNumber: c.cert_number as string,
      standard: (c.standard as string | null) ?? null,
      issuer: (c.issuer as string | null) ?? null,
      holderName: c.holder_name as string,
      holderIsSelf: c.holder_is_self === true,
      claimScope: c.claim_scope as CertificateItem['claimScope'],
      applicableModels: (c.applicable_models as string[]) ?? [],
      validFrom: dateOnly(c.valid_from as Date | string | null),
      validUntil: dateOnly(c.valid_until as Date | string | null),
      daysLeft: c.days_left === null || c.days_left === undefined ? null : num(c.days_left),
      factCount: num(c.fact_count),
    }))
  })
}

export interface CertificateInput {
  schemeCode: string
  certNumber: string
  standard?: string | null
  issuer?: string | null
  holderName: string
  holderIsSelf?: boolean
  claimScope?: string
  applicableModels?: string[] | null
  validFrom?: string | null
  validUntil?: string | null
}

export async function createCertificate(db: Db, session: AdminSessionLike, input: CertificateInput): Promise<string> {
  if (!input || typeof input !== 'object') throw new AppError('invalid_input', 'input must be an object')
  if (typeof input.schemeCode !== 'string' || !SCHEME_RE.test(input.schemeCode)) throw new AppError('invalid_input', 'schemeCode is not valid')
  const certNumber = text(input.certNumber, 'certNumber', 1, 100)
  const standard = optText(input.standard, 'standard', 200)
  const issuer = optText(input.issuer, 'issuer', 200)
  const holderName = text(input.holderName, 'holderName', 1, 200)
  if (input.holderIsSelf !== undefined && typeof input.holderIsSelf !== 'boolean') throw new AppError('invalid_input', 'holderIsSelf must be a boolean')
  const claimScope = input.claimScope === undefined || input.claimScope === null ? 'MADE_BY_HOLDER' : oneOf(input.claimScope, CLAIM_SCOPES, 'claimScope')
  let models: string[] = []
  if (input.applicableModels !== undefined && input.applicableModels !== null) {
    if (!Array.isArray(input.applicableModels) || input.applicableModels.length > 50)
      throw new AppError('invalid_input', 'applicableModels must have at most 50 items')
    models = input.applicableModels.map((m) => text(m, 'applicable model', 1, 100))
  }
  const validFrom = dateOf(input.validFrom, 'validFrom')
  const validUntil = dateOf(input.validUntil, 'validUntil')
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const id = await guard(async () => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO certificate (tenant_id, scheme_code, cert_number, standard, issuer, holder_name, holder_is_self, claim_scope, applicable_models, valid_from, valid_until, created_by)
         VALUES ($1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text, $7::boolean, $8::text, $9::text[], $10::date, $11::date, $12::uuid) RETURNING id`,
        [
          session.tenantId,
          input.schemeCode,
          certNumber,
          standard,
          issuer,
          holderName,
          input.holderIsSelf === true,
          claimScope,
          models,
          validFrom,
          validUntil,
          session.userId,
        ],
      )
      return r.rows[0]?.id as string
    })
    await audit(tx, session, 'certificate.create', 'certificate', id, { schemeCode: input.schemeCode, certNumber })
    return id
  })
}

// ---------------------------------------------------------------- 10. 导出

/** RFC 4180 转义；以 = + - @ 制表符 回车 开头的单元格前加 '，免得被表格软件当公式执行 */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\r\n']/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export async function exportFactsCsv(db: Db, session: AdminSessionLike, filter: FactFilter = {}): Promise<string> {
  const f = parseFilter(filter)
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'read')
    const p = new P()
    const where = `${baseConds(f, p, session.tenantId)} AND f.status = ${p.add(f.status, 'text')}`
    const r = await tx.query<Row>(
      `SELECT f.id, f.subject_type, ${SUBJECT_NAME} AS subject_name, f.attribute_key, f.value, f.status, f.risk_level, f.origin,
              u.display_name AS confirmed_by_name, f.confirmed_at, f.valid_until
         FROM fact f LEFT JOIN user_account u ON u.id = f.confirmed_by
        WHERE ${where} ORDER BY f.subject_type, f.attribute_key, f.id LIMIT ${p.add(CSV_MAX, 'int')}`,
      p.values,
    )
    const head = ['id', 'subject_type', 'subject', 'attribute_key', 'value', 'status', 'risk', 'origin', 'confirmed_by', 'confirmed_at', 'valid_until']
    const lines = [head.join(',')]
    for (const x of r.rows) {
      let shown: string
      try {
        shown = formatFactValue(x.value as FactValue, 'en')
      } catch {
        shown = JSON.stringify(x.value)
      }
      const at = toDateOrNull(x.confirmed_at as Date | null)
      lines.push(
        [
          x.id,
          x.subject_type,
          x.subject_name,
          x.attribute_key,
          shown,
          x.status,
          x.risk_level,
          x.origin,
          x.confirmed_by_name,
          at?.toISOString() ?? '',
          dateOnly(x.valid_until as Date | null) ?? '',
        ]
          .map(csvCell)
          .join(','),
      )
    }
    await audit(tx, session, 'fact.export', 'fact', null, { rows: r.rows.length, status: f.status })
    return `${lines.join('\r\n')}\r\n`
  })
}

// ---------------------------------------------------------------- 11. 统计

export async function factStats(
  db: Db,
  session: AdminSessionLike,
): Promise<{ draft: number; confirmed: number; expired: number; rejected: number; expiringSoon: number; highRiskDraft: number }> {
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'read')
    const r = await tx.query<Record<string, string | number>>(
      `SELECT count(*) FILTER (WHERE status = 'DRAFT') AS draft,
              count(*) FILTER (WHERE status = 'CONFIRMED') AS confirmed,
              count(*) FILTER (WHERE status = 'EXPIRED') AS expired,
              count(*) FILTER (WHERE status = 'REJECTED') AS rejected,
              count(*) FILTER (WHERE status = 'CONFIRMED' AND valid_until IS NOT NULL AND valid_until <= (now() AT TIME ZONE 'UTC')::date + 30) AS expiring,
              count(*) FILTER (WHERE status = 'DRAFT' AND risk_level = 'HIGH') AS high_draft
         FROM fact WHERE tenant_id = $1::uuid`,
      [session.tenantId],
    )
    const x = r.rows[0] ?? {}
    return {
      draft: num(x.draft ?? 0),
      confirmed: num(x.confirmed ?? 0),
      expired: num(x.expired ?? 0),
      rejected: num(x.rejected ?? 0),
      expiringSoon: num(x.expiring ?? 0),
      highRiskDraft: num(x.high_draft ?? 0),
    }
  })
}

/** 页面用：当前成员对事实的能力 */
export async function factCapabilities(db: Db, session: AdminSessionLike): Promise<{ canWrite: boolean }> {
  return asMember(db, session, async (tx) => {
    const s = await scopeOf(tx, session, 'read')
    return { canWrite: s.write }
  })
}

/** 页面用：可作为主体的产品与证书 */
export async function listFactSubjects(
  db: Db,
  session: AdminSessionLike,
): Promise<{ products: { id: string; label: string }[]; certificates: { id: string; label: string }[] }> {
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'write')
    const p = await tx.query<{ id: string; label: string }>(
      `SELECT id, name_zh || coalesce(' · ' || model_no, '') AS label FROM product WHERE tenant_id = $1::uuid ORDER BY name_zh, id LIMIT 500`,
      [session.tenantId],
    )
    const c = await tx.query<{ id: string; label: string }>(
      `SELECT id, scheme_code || ' ' || cert_number AS label FROM certificate WHERE tenant_id = $1::uuid ORDER BY scheme_code, cert_number LIMIT 500`,
      [session.tenantId],
    )
    return { products: p.rows, certificates: c.rows }
  })
}

/** 页面用：租户行业包里的属性（通用层 + 包内全部），给新增事实的下拉；行业包不在注册表里时只给通用层 */
export async function packAttributes(
  db: Db,
  session: AdminSessionLike,
  locale: string,
): Promise<{ packCode: string | null; attributes: { key: string; label: string }[]; enumLabels: Record<string, Record<string, string>> }> {
  const { createDefaultIndustryRegistry } = await import('@platform/industry-packs')
  const registry = createDefaultIndustryRegistry()
  return asMember(db, session, async (tx) => {
    await scopeOf(tx, session, 'read')
    const r = await tx.query<{ industry_pack: string | null }>(`SELECT industry_pack FROM tenant WHERE id = $1::uuid`, [session.tenantId])
    const code = r.rows[0]?.industry_pack ?? null
    const pack = code ? registry.get(code) : undefined
    const seen = new Set<string>()
    const out: { key: string; label: string }[] = []
    const enumLabels: Record<string, Record<string, string>> = {}
    const pick = (l: unknown, fallback: string) => {
      const m = l as Record<string, string>
      return m[locale] ?? m.en ?? fallback
    }
    for (const a of [...registry.globalAttributes(), ...(pack?.attributes ?? [])]) {
      if (seen.has(a.key)) continue
      seen.add(a.key)
      out.push({ key: a.key, label: pick(a.labels, a.key) })
      if (a.enumOptions?.length) enumLabels[a.key] = Object.fromEntries(a.enumOptions.map((o) => [o.code, pick(o.labels, o.code)]))
    }
    return { packCode: pack ? code : null, attributes: out, enumLabels }
  })
}
