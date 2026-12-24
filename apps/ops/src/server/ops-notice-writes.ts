// 侵权通知与官方来函的处置登记（只记录决定，不下线或恢复任何页面）。
// 表里没有反通知陈述、最终决定、核准范围等列：这些写进只增不改的 audit_log.metadata，与状态变更同一事务。

import { appendOpsAudit, idempotencyKeyField, type OpsWriteContext, OpsWriteError, textField, uuidField } from './ops-finance-write'

export const NOTICE_CATEGORIES = ['COPYRIGHT', 'TRADEMARK', 'COUNTERFEIT', 'IMPERSONATION'] as const
const DATA_SCOPES: readonly string[] = ['ACCOUNT_BASIC', 'ORDER_METADATA', 'PAYMENT_SUMMARY']

export const NOTICE_AUDIT_ACTIONS = {
  takedown: 'abuse_report.takedown',
  counter: 'abuse_report.counter_notice',
  decision: 'abuse_report.decision',
  verify: 'official_request.verify',
  disclose: 'official_request.disclose',
} as const

// 商户看得到的审计行（挂在租户名下）只带固定的步骤与结论；员工填写的文字记在不挂租户的行上。
export const NOTICE_TENANT_ACTIONS = {
  takedown: 'abuse_report.takedown_recorded',
  counter: 'abuse_report.counter_notice_recorded',
  decision: 'abuse_report.decision_recorded',
} as const

const STEP_NOTE: Readonly<Record<string, string>> = {
  takedown: '登记下线决定（未改动任何页面）',
  counter: '登记反通知',
  decision: '登记复核决定（未改动任何页面）',
}

type NoticeStep = 'INFRINGEMENT_TAKEDOWN' | 'COUNTER_NOTICE_LINKED' | 'INFRINGEMENT_DECISION_RECORDED'

async function recordNoticeStep({ db, staff, body }: OpsWriteContext, step: NoticeStep) {
  const reportId = uuidField(step === 'COUNTER_NOTICE_LINKED' ? body.originalNoticeId : body.noticeId, 'not_found')
  const summary = textField(
    step === 'INFRINGEMENT_TAKEDOWN' ? body.takedownSummary : step === 'COUNTER_NOTICE_LINKED' ? body.respondentStatementSummary : body.decisionSummary,
  )
  const reason = step === 'INFRINGEMENT_TAKEDOWN' ? textField(body.reason) : summary
  const outcome = body.outcome
  if (step === 'INFRINGEMENT_DECISION_RECORDED' && outcome !== 'uphold_takedown' && outcome !== 'restore_listing') {
    throw new OpsWriteError('invalid_input')
  }

  const stepKey = step === 'INFRINGEMENT_TAKEDOWN' ? 'takedown' : step === 'COUNTER_NOTICE_LINKED' ? 'counter' : 'decision'
  const note = STEP_NOTE[stepKey] ?? ''

  await db.asPlatform({ staffId: staff.staffId, reason: note }, async (tx) => {
    const found = await tx.query<{ tenant_id: string | null; category: string; status: string; counter_notice_at: unknown }>(
      `SELECT tenant_id::text, category, status, counter_notice_at FROM abuse_report
        WHERE id = $1::uuid AND category = ANY($2::text[]) FOR UPDATE`,
      [reportId, NOTICE_CATEGORIES],
    )
    const report = found.rows[0]
    if (!report) throw new OpsWriteError('not_found')

    if (step === 'INFRINGEMENT_TAKEDOWN') {
      if (report.status !== 'NEW' && report.status !== 'IN_REVIEW') throw new OpsWriteError('conflict')
      await tx.query("UPDATE abuse_report SET status = 'ACTIONED', assignee_id = COALESCE(assignee_id, $2::uuid), resolution_note = $3 WHERE id = $1::uuid", [
        reportId,
        staff.staffId,
        summary,
      ])
      await tx.query(
        `UPDATE ops_queue_item SET status = 'RESOLVED', resolution = $2
          WHERE queue = 'ABUSE_REPORT' AND abuse_report_id = $1::uuid AND status IN ('OPEN', 'IN_PROGRESS', 'WAITING')`,
        [reportId, summary],
      )
    } else if (step === 'COUNTER_NOTICE_LINKED') {
      // 数据库只允许版权与商标举报记反通知。
      if (report.status !== 'ACTIONED' || report.counter_notice_at !== null || !['COPYRIGHT', 'TRADEMARK'].includes(report.category)) {
        throw new OpsWriteError('conflict')
      }
      await tx.query('UPDATE abuse_report SET counter_notice_at = now() WHERE id = $1::uuid', [reportId])
    } else {
      const decided = await tx.query("SELECT 1 FROM audit_log WHERE target_type = 'abuse_report' AND target_id = $1::uuid AND action = $2", [
        reportId,
        NOTICE_AUDIT_ACTIONS.decision,
      ])
      if (report.counter_notice_at === null || decided.rows.length > 0) throw new OpsWriteError('conflict')
    }

    const target = { staffId: staff.staffId, targetType: 'abuse_report', targetId: reportId }
    const outcomeMeta = step === 'INFRINGEMENT_DECISION_RECORDED' ? { outcome } : {}
    await appendOpsAudit(tx, {
      ...target,
      tenantId: null,
      action: NOTICE_AUDIT_ACTIONS[stepKey],
      reason,
      metadata: { summary, reason, tenantId: report.tenant_id, ...outcomeMeta },
    })
    if (report.tenant_id) {
      await appendOpsAudit(tx, {
        ...target,
        tenantId: report.tenant_id,
        action: NOTICE_TENANT_ACTIONS[stepKey],
        reason: note,
        metadata: outcomeMeta,
      })
    }
  })
  return { body: { status: 'RECORDED' } }
}

async function verifyAuthorityLetter({ db, staff, body }: OpsWriteContext) {
  const letterId = uuidField(body.letterId, 'not_found')
  const note = textField(body.verificationNote)
  const { sourceAuthentic, jurisdictionValid, approvedMinimalScopes } = body
  if (typeof sourceAuthentic !== 'boolean' || typeof jurisdictionValid !== 'boolean' || !Array.isArray(approvedMinimalScopes)) {
    throw new OpsWriteError('invalid_input')
  }
  const scopes = [...new Set(approvedMinimalScopes.filter((s): s is string => typeof s === 'string' && DATA_SCOPES.includes(s)))]
  const rejection = !sourceAuthentic
    ? 'UNVERIFIED_SOURCE'
    : !jurisdictionValid
      ? 'OUT_OF_JURISDICTION'
      : scopes.length === 0 || approvedMinimalScopes.some((s) => !DATA_SCOPES.includes(s as string))
        ? 'OVERBROAD_SCOPE'
        : null

  await db.asPlatform({ staffId: staff.staffId, reason: '运营台官方来函核验' }, async (tx) => {
    const found = await tx.query<{ status: string }>('SELECT status FROM official_request WHERE id = $1::uuid FOR UPDATE', [letterId])
    const letter = found.rows[0]
    if (!letter) throw new OpsWriteError('not_found')
    const verified = await tx.query("SELECT 1 FROM audit_log WHERE target_type = 'official_request' AND target_id = $1::uuid AND action = $2", [
      letterId,
      NOTICE_AUDIT_ACTIONS.verify,
    ])
    if ((letter.status !== 'RECEIVED' && letter.status !== 'IN_REVIEW') || verified.rows.length > 0) throw new OpsWriteError('conflict')
    if (rejection) {
      await tx.query("UPDATE official_request SET status = 'DECLINED', response_summary = $2, handled_by = $3::uuid WHERE id = $1::uuid", [
        letterId,
        note,
        staff.staffId,
      ])
    } else {
      await tx.query("UPDATE official_request SET status = 'IN_REVIEW', handled_by = $2::uuid WHERE id = $1::uuid", [letterId, staff.staffId])
    }
    // 来函对商户不可见：审计行一律不挂租户。
    await appendOpsAudit(tx, {
      tenantId: null,
      staffId: staff.staffId,
      action: NOTICE_AUDIT_ACTIONS.verify,
      targetType: 'official_request',
      targetId: letterId,
      reason: note,
      metadata: { sourceAuthentic, jurisdictionValid, approvedScopes: rejection ? [] : scopes, rejectionReasonCode: rejection, note },
    })
  })
  return { body: { status: rejection ? 'REJECTED' : 'VERIFIED' } }
}

export interface DisclosureParams {
  readonly letterId: string
  readonly caseRegistrationNo: string
  readonly permittedScopes: readonly string[]
  readonly handlingSummary: string
  readonly reason: string
}

const DISCLOSURE_NOTE = '运营台受限披露：提交复核'
const DISCLOSURE_REVIEW_NOTE = '运营台受限披露：第二人批准'

async function requestDisclosure({ db, staff, body }: OpsWriteContext) {
  const letterId = uuidField(body.letterId, 'not_found')
  const caseRegistrationNo = textField(body.caseRegistrationNo, 3, 100)
  const handlingSummary = textField(body.handlingSummary)
  const reason = textField(body.reason)
  const key = idempotencyKeyField(body.idempotencyKey)
  const requested = body.permittedScopes
  if (!Array.isArray(requested) || requested.length === 0 || typeof body.confidential !== 'boolean') throw new OpsWriteError('invalid_input')

  return db.asPlatform({ staffId: staff.staffId, reason: DISCLOSURE_NOTE }, async (tx) => {
    const found = await tx.query<{ tenant_id: string | null; status: string; notification_prohibited: boolean }>(
      'SELECT tenant_id::text, status, notification_prohibited FROM official_request WHERE id = $1::uuid FOR UPDATE',
      [letterId],
    )
    const letter = found.rows[0]
    if (!letter) throw new OpsWriteError('not_found')
    const existing = await tx.query<{ id: string; staff_id: string; params: DisclosureParams }>(
      'SELECT id::text, staff_id::text, params FROM staff_action WHERE idempotency_key = $1',
      [key],
    )
    const same = existing.rows[0]
    if (same) {
      if (same.staff_id !== staff.staffId || same.params.letterId !== letterId) throw new OpsWriteError('conflict')
      return { status: 202, body: { status: 'PENDING_REVIEW', reviewId: same.id } }
    }
    const verified = await tx.query<{ scopes: string[] }>(
      "SELECT metadata->'approvedScopes' AS scopes FROM audit_log WHERE target_type = 'official_request' AND target_id = $1::uuid AND action = $2",
      [letterId, NOTICE_AUDIT_ACTIONS.verify],
    )
    const approved = verified.rows[0]?.scopes
    if (letter.status !== 'IN_REVIEW' || !approved) throw new OpsWriteError('conflict')
    if (!requested.every((s) => typeof s === 'string' && approved.includes(s))) throw new OpsWriteError('invalid_input')
    const pending = await tx.query(
      "SELECT 1 FROM staff_action WHERE status = 'PENDING_REVIEW' AND action_type = 'AUTHORITY_DISCLOSURE' AND params->>'letterId' = $1",
      [letterId],
    )
    if (pending.rows.length > 0) throw new OpsWriteError('conflict')

    const params: DisclosureParams = { letterId, caseRegistrationNo, permittedScopes: [...new Set(requested as string[])], handlingSummary, reason }
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, params, reason, risk_level, review_mode, confidential, idempotency_key)
       VALUES ($1::uuid, $2::uuid, 'AUTHORITY_DISCLOSURE', 'official_request', $3, $4::jsonb, $5, 'HIGH', 'SECOND_PERSON', $6, $7)
       RETURNING id::text`,
      // 来函要求保密时，不管表单怎么勾都按保密记。
      [staff.staffId, letter.tenant_id, letterId, JSON.stringify(params), DISCLOSURE_NOTE, letter.notification_prohibited || body.confidential, key],
    )
    return { status: 202, body: { status: 'PENDING_REVIEW', reviewId: inserted.rows[0]?.id } }
  })
}

async function reviewDisclosure({ db, staff, body }: OpsWriteContext) {
  const reviewId = uuidField(body.reviewId, 'not_found')
  const reviewReason = textField(body.reviewReason)
  await db.asPlatform({ staffId: staff.staffId, reason: DISCLOSURE_REVIEW_NOTE }, async (tx) => {
    const found = await tx.query<{ staff_id: string; status: string; confidential: boolean; params: DisclosureParams }>(
      "SELECT staff_id::text, status, confidential, params FROM staff_action WHERE id = $1::uuid AND action_type = 'AUTHORITY_DISCLOSURE' FOR UPDATE",
      [reviewId],
    )
    const action = found.rows[0]
    if (!action) throw new OpsWriteError('not_found')
    if (action.status !== 'PENDING_REVIEW') throw new OpsWriteError('conflict')
    if (action.staff_id === staff.staffId) throw new OpsWriteError('forbidden', 'SELF_REVIEW_FORBIDDEN')
    await tx.query("UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = $2::uuid, review_note = $3 WHERE id = $1::uuid", [
      reviewId,
      staff.staffId,
      DISCLOSURE_REVIEW_NOTE,
    ])
    const { letterId, caseRegistrationNo, permittedScopes, handlingSummary } = action.params
    const updated = await tx.query(
      `UPDATE official_request SET status = 'RESPONDED', response_summary = $2, handled_by = $3::uuid
        WHERE id = $1::uuid AND status = 'IN_REVIEW' RETURNING id`,
      [letterId, handlingSummary, staff.staffId],
    )
    if (updated.rows.length !== 1) throw new OpsWriteError('conflict')
    await appendOpsAudit(tx, {
      tenantId: null,
      staffId: staff.staffId,
      action: NOTICE_AUDIT_ACTIONS.disclose,
      targetType: 'official_request',
      targetId: letterId,
      reason: reviewReason,
      metadata: {
        caseRegistrationNo,
        permittedScopes,
        handlingSummary,
        reviewNote: reviewReason,
        confidential: action.confidential,
        initiatorId: action.staff_id,
      },
    })
  })
  return { body: { status: 'EFFECTIVE', reviewId } }
}

export async function mutateNoticeAuthority(context: OpsWriteContext) {
  switch (context.body.actionType) {
    case 'INFRINGEMENT_TAKEDOWN':
    case 'COUNTER_NOTICE_LINKED':
    case 'INFRINGEMENT_DECISION_RECORDED':
      return recordNoticeStep(context, context.body.actionType)
    case 'AUTHORITY_VERIFICATION':
      return verifyAuthorityLetter(context)
    case 'AUTHORITY_DISCLOSURE':
      return requestDisclosure(context)
    case 'AUTHORITY_DISCLOSURE_REVIEW':
      return reviewDisclosure(context)
    default:
      throw new OpsWriteError('invalid_input')
  }
}
