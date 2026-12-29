// A4-07 人工制裁筛查（B-011：服务商未选定前走人工审核队列）：员工逐个主体手工核对名单并记录，记录只增不改，商户读不到。
// 受益人与证件资料按 R-048 读取：先提出 KYB_DOCUMENT_VIEW 申请，由另一位员工批准后才读得到。
// 通过判定要求本次提交的公司名称与每位受益人、控制人都已核对无命中；依赖人工记录时还要两人、风险等级为低或中。

import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db } from '../../../../packages/db/src/index.ts'
import { KYB_CASE_DECISION_WRITE_ROLES } from '../../../../packages/db-repositories/src/ops-kyb-case-version-repo.ts'
import { isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type Tx = Parameters<Parameters<Db['asPlatform']>[1]>[0]

/** 可选的名单配置；两份美国名单必查（运营主体含美国公司） */
export const SCREENING_LISTS = {
  OFAC_SDN: 'US OFAC SDN List',
  OFAC_CONSOLIDATED: 'US OFAC Consolidated (non-SDN) List',
  UN_CONSOLIDATED: 'UN Security Council Consolidated List',
  EU_CONSOLIDATED: 'EU Consolidated Financial Sanctions List',
  UK_SANCTIONS: 'UK Sanctions List',
} as const
export type ScreeningList = keyof typeof SCREENING_LISTS
export const REQUIRED_SCREENING_LISTS: readonly ScreeningList[] = ['OFAC_SDN', 'OFAC_CONSOLIDATED']
const SCOPE_VERSION = 'manual-2026-12'
const RESULTS = ['CLEAR', 'POTENTIAL_MATCH'] as const

export interface ScreeningRecord {
  readonly result: string
  readonly provider: string
  readonly lists: readonly ScreeningList[]
  readonly checkedOn: string
  readonly note: string
  readonly staffRef: string
  readonly recordedAtIso: string
}

export interface ScreeningSubject {
  /** 'COMPANY' 或受益人、控制人的编号 */
  readonly key: string
  readonly name: string
  readonly record: ScreeningRecord | null
}

export interface KybViewAccess {
  readonly state: 'none' | 'pending' | 'granted'
  /** 当前员工可以批准这条待批申请（不是本人提出的） */
  readonly canApprove: boolean
}

export interface KybScreeningView {
  readonly access: KybViewAccess
  /** 只有查看申请已批准时才列出 */
  readonly documents: readonly { readonly id: string; readonly docType: string; readonly createdAtIso: string }[]
  readonly caseId: string
  readonly status: string
  readonly riskLevel: string | null
  readonly subjects: readonly ScreeningSubject[]
  readonly hasOwner: boolean
  readonly manual: boolean
  /** 本轮有没了结的疑似或确认命中 */
  readonly blocked: boolean
  readonly complete: boolean
}

interface CaseRow {
  tenant_id: string
  status: string
  review_round: number
  risk_level: string | null
  legal_name: string | null
  submitted_at: Date | string | null
}

const iso = (value: Date | string) => new Date(value).toISOString()
const staffRef = (id: string | null) => (id ? `STF-${id.replace(/-/g, '').slice(-6).toUpperCase()}` : '—')

type Loaded = Omit<KybScreeningView, 'access' | 'documents'> & { readonly tenantId: string; readonly round: number }

/** 本次提交后、7 天内的最近一条查看申请 */
async function findViewAction(tx: Tx, caseId: string) {
  const { rows } = await tx.query<{ id: string; status: string; staff_id: string; tenant_id: string }>(
    `SELECT a.id::text AS id, a.status, a.staff_id::text AS staff_id, a.tenant_id::text AS tenant_id
       FROM staff_action a JOIN kyb_case k ON k.tenant_id = a.tenant_id AND a.target_ref = k.id::text
      WHERE k.id = $1::uuid AND a.action_type = 'KYB_DOCUMENT_VIEW' AND a.target_type = 'kyb_case' AND a.status <> 'REVOKED'
        AND a.requested_at >= coalesce(k.submitted_at, k.created_at) AND a.requested_at > now() - interval '7 days'
      ORDER BY (a.status = 'EFFECTIVE') DESC, a.requested_at DESC LIMIT 1`,
    [caseId],
  )
  return rows[0]
}

/** 有生效的查看申请时带上它开事务，否则照常（读不到受益人） */
export async function withViewGrant<T>(db: Db, staffId: string, caseId: string, reason: string, fn: (tx: Tx, access: KybViewAccess) => Promise<T>): Promise<T> {
  const action = await db.asPlatform({ staffId, reason }, (tx) => findViewAction(tx, caseId))
  const granted = action?.status === 'EFFECTIVE'
  const access: KybViewAccess = {
    state: granted ? 'granted' : action ? 'pending' : 'none',
    canApprove: !granted && action !== undefined && action.staff_id !== staffId,
  }
  return db.asPlatform({ staffId, reason, staffActionId: granted ? action.id : null }, (tx) => fn(tx, access))
}

export async function findKybViewGrantInDb(db: Db, input: { readonly staffId: string; readonly caseId: string }): Promise<string | null> {
  const action = await db.asPlatform({ staffId: input.staffId, reason: '运营台查找已批准的验证资料查看申请' }, (tx) => findViewAction(tx, input.caseId))
  return action?.status === 'EFFECTIVE' ? action.id : null
}

/** 商户申报的受益人与控制人数目。受益人记录只有在查看申请批准后读得到；没有批准时返回 null。 */
export async function countKybDeclaredOwnersInDb(db: Db, input: { readonly staffId: string; readonly caseId: string }): Promise<number | null> {
  return withViewGrant(db, input.staffId, input.caseId, '运营台读取企业验证申报的受益人数目', async (tx, access) => {
    if (access.state !== 'granted') return null
    const { rows } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM beneficial_owner WHERE case_id = $1::uuid', [input.caseId])
    return rows[0]?.n ?? 0
  })
}

/** 提出查看申请（request）或批准别人提出的申请（approve） */
export async function changeKybViewAccessInDb(
  db: Db,
  input: { readonly staffId: string; readonly caseId: string; readonly body: Readonly<Record<string, unknown>> },
): Promise<void> {
  const reason = '运营台申请或批准查看企业验证资料'
  const staff = await writeStaff(db, input.staffId, reason)
  const { op } = input.body
  const text = typeof input.body.reason === 'string' ? input.body.reason.trim() : ''
  if (op !== 'request' && op !== 'approve') throw new AppError('invalid_input', 'op is required')
  if (text.length < 4 || text.length > 2000) throw new AppError('invalid_input', 'reason must be 4 to 2000 characters')
  await db.asPlatform({ staffId: staff.staffId, reason }, async (tx) => {
    const found = await tx.query<CaseRow>('SELECT tenant_id::text AS tenant_id, status FROM kyb_case WHERE id = $1::uuid FOR UPDATE', [input.caseId])
    const row = found.rows[0]
    if (!row) throw new AppError('not_found', 'KYB case not found')
    if (row.status !== 'IN_REVIEW') throw new AppError('conflict', 'case is not in review')
    const action = await findViewAction(tx, input.caseId)
    if (op === 'request') {
      if (action) throw new AppError('conflict', 'a request already exists')
      await tx.query(
        `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, reason, risk_level, review_mode, status, idempotency_key)
         VALUES ($1::uuid, $2::uuid, 'KYB_DOCUMENT_VIEW', 'kyb_case', $3, $4, 'HIGH', 'SECOND_PERSON', 'PENDING_REVIEW', $5)`,
        [staff.staffId, row.tenant_id, input.caseId, text, `kyb-view:${randomUUID()}`],
      )
      return
    }
    if (action?.status !== 'PENDING_REVIEW') throw new AppError('conflict', 'no request is waiting')
    if (action.staff_id === staff.staffId) throw new AppError('forbidden', 'the requester cannot approve their own request')
    await tx.query(`UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = $2::uuid, review_note = $3 WHERE id = $1::uuid`, [
      action.id,
      staff.staffId,
      text,
    ])
  })
}

async function loadScreening(tx: Tx, caseId: string, lock = false): Promise<Loaded> {
  const found = await tx.query<CaseRow>(
    `SELECT tenant_id::text AS tenant_id, status, review_round, risk_level, legal_name, submitted_at
       FROM kyb_case WHERE id = $1::uuid ${lock ? 'FOR UPDATE' : ''}`,
    [caseId],
  )
  const row = found.rows[0]
  if (!row) throw new AppError('not_found', 'KYB case not found')
  const owners = await tx.query<{ id: string; full_name: string }>(
    'SELECT id::text AS id, full_name FROM beneficial_owner WHERE tenant_id = $1::uuid AND case_id = $2::uuid ORDER BY created_at, id',
    [row.tenant_id, caseId],
  )
  const rows = await tx.query<{
    subject_type: string
    owner_id: string | null
    screened_name: string
    provider: string
    status: string
    review_note: string | null
    requested_at: Date | string
    staff_id: string | null
    metadata: { lists?: ScreeningList[]; checkedOn?: string } | null
  }>(
    `SELECT s.subject_type, s.beneficial_owner_id::text AS owner_id, s.screened_name, s.provider, s.status, s.review_note, s.requested_at,
            a.actor_id::text AS staff_id, a.metadata
       FROM sanction_screening s
       LEFT JOIN audit_log a ON a.action = 'kyb.screening.manual' AND a.target_type = 'sanction_screening' AND a.target_id = s.id
      WHERE s.tenant_id = $1::uuid AND s.case_id = $2::uuid AND s.review_round = $3
      ORDER BY s.requested_at`,
    [row.tenant_id, caseId, row.review_round],
  )
  const submittedMs = row.submitted_at ? new Date(row.submitted_at).getTime() : 0
  const passed = (s: string) => s === 'CLEAR' || s === 'FALSE_POSITIVE'
  const subject = (key: string, name: string): ScreeningSubject => {
    const match = rows.rows.findLast(
      (s) =>
        (key === 'COMPANY' ? s.subject_type === 'COMPANY' : s.owner_id === key) &&
        // 人工记录只对本次提交的这个名称有效
        (s.provider !== 'MANUAL' || (s.screened_name === name && new Date(s.requested_at).getTime() >= submittedMs)),
    )
    return {
      key,
      name,
      record: match
        ? {
            result: match.status,
            provider: match.provider,
            lists: match.metadata?.lists ?? [],
            checkedOn: match.metadata?.checkedOn ?? '',
            note: match.review_note ?? '',
            staffRef: staffRef(match.staff_id),
            recordedAtIso: iso(match.requested_at),
          }
        : null,
    }
  }
  const subjects = [subject('COMPANY', row.legal_name ?? ''), ...owners.rows.map((o) => subject(o.id, o.full_name))]
  return {
    caseId,
    tenantId: row.tenant_id,
    round: Number(row.review_round),
    status: row.status,
    riskLevel: row.risk_level,
    subjects,
    hasOwner: owners.rows.length > 0,
    manual: rows.rows.some((s) => s.provider === 'MANUAL'),
    blocked: rows.rows.some((s) => !passed(s.status)),
    complete: subjects.every((s) => s.record !== null && passed(s.record.result)),
  }
}

export async function writeStaff(db: Db, staffId: string, reason: string) {
  return verifyOpsPlatformStaffInDb(db, { staffId, reason, allowedRoles: KYB_CASE_DECISION_WRITE_ROLES })
}

async function audit(tx: Tx, staffId: string, action: string, targetType: string, targetId: string, metadata: Record<string, unknown>) {
  // 不挂租户：风控结论商户看不到
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES (NULL, 'STAFF', $1::uuid, $2, $3, $4::uuid, $5::jsonb)`,
    [staffId, action, targetType, targetId, JSON.stringify(metadata)],
  )
}

/**
 * 核对页读取：含受益人姓名，只给能作判定的员工。还没有人工记录时，员工点开始核对（open）才返回内容；返回内容时留痕。
 */
export async function readKybScreeningInDb(
  db: Db,
  input: { readonly staffId: string; readonly caseId: string; readonly open: boolean },
): Promise<KybScreeningView | null> {
  const reason = '运营台读取企业验证制裁筛查主体与记录'
  const staff = await writeStaff(db, input.staffId, reason)
  return withViewGrant(db, staff.staffId, input.caseId, reason, async (tx, access) => {
    const { tenantId, round: _round, ...view } = await loadScreening(tx, input.caseId)
    if (!view.manual && access.state === 'none' && !input.open) return null
    // 没有批准的查看申请：受益人读不到，页面只给申请入口
    if (access.state !== 'granted') return { ...view, access, documents: [], subjects: [], hasOwner: false, complete: false }
    const documents = await tx.query<{ id: string; docType: string; created_at: Date | string }>(
      `SELECT id::text AS id, doc_type AS "docType", created_at FROM kyb_document
        WHERE tenant_id = $1::uuid AND case_id = $2::uuid AND purged_at IS NULL ORDER BY created_at, id`,
      [tenantId, input.caseId],
    )
    await audit(tx, staff.staffId, 'kyb.screening.read', 'kyb_case', input.caseId, { tenantId })
    return { ...view, access, documents: documents.rows.map(({ created_at, ...doc }) => ({ ...doc, createdAtIso: iso(created_at) })) }
  })
}

export async function recordManualScreeningInDb(
  db: Db,
  input: { readonly staffId: string; readonly caseId: string; readonly body: Readonly<Record<string, unknown>> },
): Promise<void> {
  const reason = '运营台记录人工制裁筛查结果'
  const staff = await writeStaff(db, input.staffId, reason)
  const { subject, lists, checkedOn, note, result } = input.body
  if (typeof subject !== 'string' || (subject !== 'COMPANY' && !isValidOpsUuid(subject))) throw new AppError('invalid_input', 'subject is required')
  const picked = Array.isArray(lists) ? [...new Set(lists)] : []
  if (picked.some((l) => typeof l !== 'string' || !Object.hasOwn(SCREENING_LISTS, l))) throw new AppError('invalid_input', 'unknown list')
  if (REQUIRED_SCREENING_LISTS.some((l) => !picked.includes(l))) throw new AppError('invalid_input', 'both US OFAC lists must be checked')
  // 允许员工所在时区比 UTC 早一天
  const latest = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  if (typeof checkedOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(checkedOn) || Number.isNaN(Date.parse(checkedOn)) || checkedOn > latest) {
    throw new AppError('invalid_input', 'checkedOn is required')
  }
  const text = typeof note === 'string' ? note.trim() : ''
  if (text.length < 4 || text.length > 2000) throw new AppError('invalid_input', 'note must be 4 to 2000 characters')
  if (!RESULTS.includes(result as (typeof RESULTS)[number])) throw new AppError('invalid_input', 'result is required')

  await withViewGrant(db, staff.staffId, input.caseId, reason, async (tx, access) => {
    if (access.state !== 'granted') throw new AppError('precondition_failed', 'an approved view request is required')
    const view = await loadScreening(tx, input.caseId, true)
    if (view.status !== 'IN_REVIEW') throw new AppError('conflict', 'case is not in review')
    const target = view.subjects.find((s) => s.key === subject)
    if (!target?.name) throw new AppError('not_found', 'screening subject not found')
    if (target.record) throw new AppError('conflict', 'this subject already has a record')
    const id = randomUUID()
    await tx.query(
      `INSERT INTO sanction_screening (id, tenant_id, case_id, review_round, subject_type, beneficial_owner_id, screened_name,
                                       provider, scope_version, idempotency_key, status, completed_at, review_note)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::uuid, $7, 'MANUAL', $8, $9, $10, now(), $11)`,
      [
        id,
        view.tenantId,
        input.caseId,
        view.round,
        subject === 'COMPANY' ? 'COMPANY' : 'PERSON',
        subject === 'COMPANY' ? null : subject,
        target.name,
        SCOPE_VERSION,
        `kyb-manual:${id}`,
        result,
        text,
      ],
    )
    await audit(tx, staff.staffId, 'kyb.screening.manual', 'sanction_screening', id, {
      tenantId: view.tenantId,
      caseId: input.caseId,
      subjectType: subject === 'COMPANY' ? 'COMPANY' : 'PERSON',
      lists: picked,
      checkedOn,
      result,
    })
  })
}

/** 通过判定（提交与第二人确认各查一次）。数据库守卫不变，这里只会更严 */
export async function assertKybApprovalAllowed(
  db: Db,
  input: { readonly staffId: string; readonly caseId: string; readonly riskLevel: unknown; readonly reviewMode: string },
): Promise<void> {
  const reason = '运营台核对企业验证通过条件'
  const staff = await writeStaff(db, input.staffId, reason)
  const view = await withViewGrant(db, staff.staffId, input.caseId, reason, (tx) => loadScreening(tx, input.caseId))
  if (view.blocked) throw new AppError('precondition_failed', 'a possible sanctions match is unresolved')
  if (!view.complete) throw new AppError('precondition_failed', 'every company and owner needs a clear screening record')
  if (!view.manual) return
  if (!view.hasOwner) throw new AppError('precondition_failed', 'a beneficial owner or controller must be on file')
  if (input.reviewMode !== 'SECOND_PERSON') throw new AppError('precondition_failed', 'manual screening needs a second staff member')
  const level = input.riskLevel ?? view.riskLevel
  if (view.riskLevel === 'HIGH' || (level !== 'LOW' && level !== 'MEDIUM')) {
    throw new AppError('precondition_failed', 'approval needs a LOW or MEDIUM risk level; HIGH needs a screening provider')
  }
}
