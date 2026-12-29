// E1-04 / H2-06: a member who may not send a quote submits it; a member who may approves (issues it) or rejects.
// State lives in approval_request + workflow_run; trigger_info records who asked and which version of the draft they asked about.
import { AppError, money, toMajorString } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import { approveAndSendMerchantQuote } from './merchant-quotes-payments'
import type { AdminSession } from './session'

const EXPIRES_MS = 7 * 24 * 3600 * 1000
const memberCtx = ({ tenantId, userId }: AdminSession) => ({ tenantId, userId, actor: 'MEMBER' as const })

async function allowed(tx: Tx, permission: 'quote.create' | 'quote.send'): Promise<boolean> {
  const res = await tx.query<{ ok: boolean }>(`SELECT app_member_can(app_tenant_id(), $1, 'write') AS ok`, [permission])
  return res.rows[0]?.ok === true
}

async function audit(tx: Tx, action: string, approvalId: string, quoteId: string): Promise<string> {
  const res = await tx.query<{ id: string }>(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES (app_tenant_id(), 'USER', app_user_id(), $1, 'approval_request', $2::uuid, jsonb_build_object('quoteId', $3::text))
     RETURNING id::text AS id`,
    [action, approvalId, quoteId],
  )
  return res.rows[0]?.id ?? approvalId
}

/** Closes the step and run behind a decided or withdrawn request. */
async function finishRun(tx: Tx, runId: string | null, stepId: string | null, approved: boolean): Promise<void> {
  await tx.query(`UPDATE workflow_step SET status = $2, finished_at = now() WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [
    stepId,
    approved ? 'SUCCEEDED' : 'SKIPPED',
  ])
  await tx.query(`UPDATE workflow_run SET status = $2, finished_at = now() WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [
    runId,
    approved ? 'SUCCEEDED' : 'CANCELLED',
  ])
}

/**
 * The draft changed, was sent or was deleted: the pending request no longer describes it. With `sentBackBecause` the
 * submitter did not make the change, so the draft comes back to them with that reason.
 */
export async function withdrawQuoteApproval(tx: Tx, quoteId: string, sentBackBecause?: string): Promise<void> {
  const res = await tx.query<{ run_id: string | null; step_id: string | null }>(
    `UPDATE approval_request SET status = $2, decided_at = now(), decision_note = $3,
            decided_by = CASE WHEN $2 = 'REJECTED' THEN app_user_id() ELSE decided_by END
      WHERE tenant_id = app_tenant_id() AND subject_type = 'QUOTE' AND subject_id = $1::uuid AND status = 'PENDING'
      RETURNING run_id::text AS run_id, step_id::text AS step_id`,
    [quoteId, sentBackBecause ? 'REJECTED' : 'EXPIRED', sentBackBecause ?? 'WITHDRAWN'],
  )
  for (const row of res.rows) await finishRun(tx, row.run_id, row.step_id, false)
}

/** Only one decision ever wins: the status test and the change are one statement. */
async function claimRequest(
  tx: Tx,
  approvalId: string,
  row: Pick<RequestRow, 'subject_id' | 'run_id' | 'step_id'>,
  decision: 'APPROVE' | 'REJECT',
  reason: string | null,
): Promise<string> {
  const approve = decision === 'APPROVE'
  const claimed = await tx.query(
    `UPDATE approval_request SET status = $2, decided_at = now(), decided_by = app_user_id(), decision_note = $3
      WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'PENDING' AND expires_at > now() RETURNING id`,
    [approvalId, approve ? 'APPROVED' : 'REJECTED', reason],
  )
  if (!claimed.rows.length) throw new AppError('conflict', 'this request was already decided or withdrawn')
  await finishRun(tx, row.run_id, row.step_id, approve)
  return audit(tx, approve ? 'approval.approved' : 'approval.rejected', approvalId, row.subject_id)
}

/** The live request waiting on this quote, if any. */
async function waitingRequest(tx: Tx, quoteId: string) {
  return (
    await tx.query<{ id: string; subject_id: string; run_id: string | null; step_id: string | null; requested_by: string | null }>(
      `SELECT a.id::text AS id, a.subject_id::text AS subject_id, a.run_id::text AS run_id, a.step_id::text AS step_id,
              r.trigger_info->>'requestedBy' AS requested_by
         FROM approval_request a LEFT JOIN workflow_run r ON r.tenant_id = a.tenant_id AND r.id = a.run_id
        WHERE a.tenant_id = app_tenant_id() AND a.subject_type = 'QUOTE' AND a.subject_id = $1::uuid
          AND a.status = 'PENDING' AND a.expires_at > now()`,
      [quoteId],
    )
  ).rows[0]
}

/**
 * A quote is being issued directly while somebody else's request waits for it: that is an approval of the request, so
 * the sender must say which version they saw (the caller has compared it with the locked draft).
 */
export async function approveRequestOnSend(tx: Tx, quoteId: string, senderId: string, sawCurrentVersion: boolean): Promise<void> {
  const row = await waitingRequest(tx, quoteId)
  if (!row || row.requested_by === senderId) return
  if (!sawCurrentVersion) throw new AppError('conflict', 'this quote is waiting for approval: open it again before sending')
  await claimRequest(tx, row.id, row, 'APPROVE', null)
}

/** A note alone would only withdraw somebody else's waiting request, without telling its author: send it back instead. */
export async function refuseNoteOverRequest(tx: Tx, quoteId: string, memberId: string): Promise<void> {
  const row = await waitingRequest(tx, quoteId)
  if (row && row.requested_by !== memberId) {
    throw new AppError('conflict', 'this quote is waiting for approval', { reason: 'approval_waiting' })
  }
}

export interface QuoteApprovalView {
  /** The member may ask for approval: they can draft quotes and cannot send them. */
  readonly canSubmit: boolean
  readonly state: 'PENDING' | 'REJECTED' | null
  readonly reason: string | null
  /** Present only when a request is waiting and this member may approve or send it back (the author never may). */
  readonly canDecide?: true
  readonly approvalId?: string
  readonly requestedBy?: string
}

export interface QuoteToApprove {
  readonly quoteId: string
  readonly approvalId: string
  readonly requestedBy: string
  readonly currency: string
  readonly totalMinor: string
}

/** Pending requests this member can decide. With a quote id, only that one. */
async function toDecide(tx: Tx, quoteId: string | null): Promise<{ items: QuoteToApprove[]; total: number }> {
  const res = await tx.query<{
    quote_id: string
    approval_id: string
    requested_by: string | null
    currency: string
    total_minor: string | null
    total: number
  }>(
    `SELECT q.id::text AS quote_id, a.id::text AS approval_id, COALESCE(NULLIF(u.display_name, ''), u.email) AS requested_by,
            q.currency, q.total_minor::text AS total_minor, count(*) OVER ()::int AS total
       FROM approval_request a
       JOIN quote q ON q.tenant_id = a.tenant_id AND q.id = a.subject_id AND q.status = 'DRAFT'
       LEFT JOIN workflow_run r ON r.tenant_id = a.tenant_id AND r.id = a.run_id
       LEFT JOIN user_account u ON u.id::text = r.trigger_info->>'requestedBy'
      WHERE a.tenant_id = app_tenant_id() AND a.subject_type = 'QUOTE' AND a.status = 'PENDING' AND a.expires_at > now()
        AND ($1::uuid IS NULL OR q.id = $1::uuid)
        AND (r.trigger_info->>'requestedBy') IS DISTINCT FROM app_user_id()::text
        AND app_member_can(app_tenant_id(), 'quote.send', 'write')
      ORDER BY a.created_at LIMIT 20`,
    [quoteId],
  )
  const items = res.rows.map((r) => ({
    quoteId: r.quote_id,
    approvalId: r.approval_id,
    requestedBy: r.requested_by ?? '',
    currency: r.currency,
    totalMinor: r.total_minor ?? '0',
  }))
  return { items, total: res.rows[0]?.total ?? 0 }
}

/** The oldest twenty this member can decide, and how many there are in all */
export async function listQuotesToApprove(db: Db, session: AdminSession): Promise<{ items: QuoteToApprove[]; total: number }> {
  return db.asTenant({ ...memberCtx(session), readOnly: true }, (tx) => toDecide(tx, null))
}

export interface QuoteSentBack {
  readonly quoteId: string
  readonly currency: string
  readonly totalMinor: string
  readonly reason: string
}

/** Drafts this member submitted and got back, until they submit them again. At most twenty, the latest first. */
export async function listQuotesSentBack(db: Db, session: AdminSession): Promise<QuoteSentBack[]> {
  return db.asTenant({ ...memberCtx(session), readOnly: true }, async (tx) => {
    const res = await tx.query<{ quote_id: string; currency: string; total_minor: string | null; reason: string | null }>(
      `SELECT q.id::text AS quote_id, q.currency, q.total_minor::text AS total_minor, a.decision_note AS reason
         FROM quote q
         JOIN LATERAL (SELECT status, decision_note, decided_at, run_id FROM approval_request
                        WHERE tenant_id = q.tenant_id AND subject_type = 'QUOTE' AND subject_id = q.id
                        ORDER BY created_at DESC, id DESC LIMIT 1) a ON a.status = 'REJECTED'
         JOIN workflow_run r ON r.tenant_id = q.tenant_id AND r.id = a.run_id
        WHERE q.tenant_id = app_tenant_id() AND q.status = 'DRAFT' AND r.trigger_info->>'requestedBy' = app_user_id()::text
          AND app_member_can(app_tenant_id(), 'quote.create', 'write')
        ORDER BY a.decided_at DESC LIMIT 20`,
    )
    return res.rows.map((r) => ({ quoteId: r.quote_id, currency: r.currency, totalMinor: r.total_minor ?? '0', reason: r.reason ?? '' }))
  })
}

export async function readQuoteApproval(tx: Tx, quoteId: string): Promise<QuoteApprovalView> {
  const canSubmit = !(await allowed(tx, 'quote.send')) && (await allowed(tx, 'quote.create'))
  const latest = (
    await tx.query<{ status: string; live: boolean; decision_note: string | null }>(
      `SELECT status, expires_at > now() AS live, decision_note FROM approval_request
        WHERE tenant_id = app_tenant_id() AND subject_type = 'QUOTE' AND subject_id = $1::uuid
        ORDER BY created_at DESC, id DESC LIMIT 1`,
      [quoteId],
    )
  ).rows[0]
  if (latest?.status === 'PENDING' && latest.live) {
    const mine = (await toDecide(tx, quoteId)).items[0]
    return { canSubmit, state: 'PENDING', reason: null, ...(mine && { canDecide: true, approvalId: mine.approvalId, requestedBy: mine.requestedBy }) }
  }
  if (latest?.status === 'REJECTED') return { canSubmit, state: 'REJECTED', reason: latest.decision_note }
  return { canSubmit, state: null, reason: null }
}

export async function submitQuoteForApproval(db: Db, session: AdminSession, quoteId: string): Promise<{ approvalId: string }> {
  return db.asTenant(memberCtx(session), async (tx) => {
    if (!(await allowed(tx, 'quote.create'))) throw new AppError('forbidden', 'insufficient permission to submit a quote')
    // The row lock serialises a double submit and a concurrent edit.
    const quote = (
      await tx.query<{ status: string; updated_at: Date; currency: string; total_minor: string | null; unpriced: number; lines: number }>(
        `SELECT q.status, q.updated_at, q.currency, q.total_minor::text AS total_minor,
                (SELECT count(*)::int FROM quote_line l WHERE l.tenant_id = q.tenant_id AND l.quote_id = q.id AND l.unit_price_minor IS NULL) AS unpriced,
                (SELECT count(*)::int FROM quote_line l WHERE l.tenant_id = q.tenant_id AND l.quote_id = q.id) AS lines
           FROM quote q WHERE q.tenant_id = app_tenant_id() AND q.id = $1::uuid FOR UPDATE OF q`,
        [quoteId],
      )
    ).rows[0]
    if (!quote) throw new AppError('not_found', 'quote not found')
    if (await allowed(tx, 'quote.send')) throw new AppError('conflict', 'this account can send the quote itself')
    if (quote.status !== 'DRAFT') throw new AppError('conflict', 'only DRAFT quotes can be submitted')
    if (quote.lines === 0 || quote.unpriced > 0) throw new AppError('conflict', 'all quote lines must be priced before sending')

    const prior = (
      await tx.query<{ id: string; status: string; live: boolean }>(
        `SELECT id::text AS id, status, expires_at > now() AS live FROM approval_request
          WHERE tenant_id = app_tenant_id() AND subject_type = 'QUOTE' AND subject_id = $1::uuid ORDER BY created_at DESC, id DESC`,
        [quoteId],
      )
    ).rows
    const pending = prior.find((r) => r.status === 'PENDING' && r.live)
    if (pending) return { approvalId: pending.id }

    const owner = (
      await tx.query<{ user_id: string }>(
        `SELECT user_id::text AS user_id FROM membership
          WHERE tenant_id = app_tenant_id() AND role = 'OWNER' AND status = 'ACTIVE' ORDER BY created_at LIMIT 1`,
      )
    ).rows[0]
    if (!owner) throw new AppError('conflict', 'this workspace has no owner to approve the quote')

    // The H2 repository functions, run inside this transaction so the run and its request appear together.
    const h2 = createExtendedPgRepositories({ ...db, asTenant: (_ctx, work) => work(tx) } as Db)
    const { run } = await h2.startWorkflowRunInDb({
      tenantId: session.tenantId,
      workflowKey: 'E1_QUOTE_APPROVAL',
      workflowVersion: '1',
      budgetMicros: 1,
      idempotencyKey: `quote-approval:${quoteId}:${prior.length}`,
      triggerInfo: { quoteId, quoteUpdatedAt: quote.updated_at.toISOString(), requestedBy: session.userId },
    })
    const amount = toMajorString(money(quote.total_minor ?? '0', quote.currency))
    const { approvalId } = await h2.recordWorkflowStepAndApprovalInDb({
      tenantId: session.tenantId,
      runId: run.id,
      stepKey: 'approve',
      kind: 'HUMAN',
      stepStatus: 'PENDING',
      approval: {
        subjectType: 'QUOTE',
        subjectId: quoteId,
        requestedFromUserId: owner.user_id,
        channel: 'IN_APP',
        summaryZh: `报价审批：${quote.currency} ${amount}`,
        expiresAtIso: new Date(Date.now() + EXPIRES_MS).toISOString(),
      },
    })
    if (!approvalId) throw new AppError('internal', 'approval request was not created')
    await audit(tx, 'quote.submit_for_approval', approvalId, quoteId)
    return { approvalId }
  })
}

interface RequestRow {
  subject_id: string
  status: string
  live: boolean
  run_id: string | null
  step_id: string | null
  requested_by: string | null
  quote_updated_at: string | null
}

export async function decideQuoteApproval(
  db: Db,
  session: AdminSession,
  approvalId: string,
  decision: 'APPROVE' | 'REJECT',
  reason: string | null,
): Promise<{ outcome: 'ok' | 'forbidden' | 'not_found' | 'conflict'; receiptId?: string; buyerViewUrl?: string }> {
  const read = async (tx: Tx) => {
    const row = (
      await tx.query<RequestRow>(
        `SELECT a.subject_id::text AS subject_id, a.status, a.expires_at > now() AS live, a.run_id::text AS run_id, a.step_id::text AS step_id,
                r.trigger_info->>'requestedBy' AS requested_by, r.trigger_info->>'quoteUpdatedAt' AS quote_updated_at
           FROM approval_request a LEFT JOIN workflow_run r ON r.tenant_id = a.tenant_id AND r.id = a.run_id
          WHERE a.tenant_id = app_tenant_id() AND a.id = $1::uuid AND a.subject_type = 'QUOTE'`,
        [approvalId],
      )
    ).rows[0]
    if (!row) return { outcome: 'not_found' as const }
    if (row.requested_by === session.userId || !(await allowed(tx, 'quote.send'))) return { outcome: 'forbidden' as const }
    if (row.status !== 'PENDING' || !row.live) return { outcome: 'conflict' as const }
    return { outcome: 'ok' as const, row }
  }
  const found = await db.asTenant({ ...memberCtx(session), readOnly: true }, read)
  if (found.outcome !== 'ok') return found
  const { row } = found

  if (decision === 'REJECT') {
    const receiptId = await db.asTenant(memberCtx(session), async (tx) => {
      await tx.query('SELECT 1 FROM quote WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE', [row.subject_id])
      return claimRequest(tx, approvalId, row, decision, reason)
    })
    return { outcome: 'ok', receiptId }
  }

  let receiptId = ''
  const issued = await approveAndSendMerchantQuote(db, session, row.subject_id, { expectedUpdatedAt: row.quote_updated_at ?? undefined }, async (tx) => {
    receiptId = await claimRequest(tx, approvalId, row, decision, reason)
  })
  return { outcome: 'ok', receiptId, buyerViewUrl: issued.buyerViewUrl || undefined }
}
