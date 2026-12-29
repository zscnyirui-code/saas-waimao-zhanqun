// Server side of /finance/disputes and /quotes/reconcile-dispute: the reads and writes the two workbenches ask for.
// Every query runs as the signed-in member (RLS). Nothing here talks to a payment provider: refunds and dispute
// evidence are recorded and wait for it.

import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { z } from 'zod'
import { toShortFinanceRef } from '@/app/finance/disputes/dispute-bankslip-model'
import { formatMinorMoney } from '@/app/quotes/editor/[quoteId]/quote-editor-model'
import { normalizeMemoToken, type ReconcileDisputeSnapshotInput, toShortEntityRef } from '@/app/quotes/reconcile-dispute/reconcile-dispute-model'
import { shownPaymentLabel } from '@/lib/payment-label'
import {
  assertTenantPermission,
  createMerchantPaymentRequestRefund,
  type DisputeChecklistItemView,
  hasExternalPspGatewayCredentials,
  reviewMerchantBankSlip,
  updateMerchantPaymentRequestDispute,
} from './payment-request-detail-api'
import { renderTextPdf } from './quote-pdf'
import { verifyRefundStepUp } from './refund-step-up'
import type { AdminSession } from './session'
import { fireAndForgetTenantWebhookEvent } from './tenant-webhooks'

const MINOR = z.string().regex(/^[1-9][0-9]{0,18}$/)
const CURRENCY = z.string().regex(/^[A-Z]{3}$/)
const text = (max: number) => z.string().trim().min(1).max(max)

export const writeOffSchema = z.strictObject({ slipRef: text(40), amountMinor: MINOR, currency: CURRENCY, note: text(1000) })
export const financeRefundSchema = z.strictObject({ paymentRef: text(40), amountMinor: MINOR, currency: CURRENCY, reason: text(500) })
export const requestRefundSchema = z.strictObject({
  mode: z.enum(['FULL', 'PARTIAL']),
  amountMinor: MINOR,
  currency: CURRENCY,
  reason: text(500),
  stepUpCode: z.string().max(12).optional(),
})
export const reconcileSchema = z.strictObject({
  slipId: z.uuid(),
  verifiedAmountMinor: MINOR,
  currency: CURRENCY,
  paymentMemo: text(140),
  note: text(1000),
})
export const queueEvidenceSchema = z.strictObject({ caseRef: text(40), deliveryProofRef: text(200), evidenceSummary: text(500) })

const EVIDENCE_ITEMS = { CONTRACT_INVOICE: 'PROFORMA_INVOICE', COMMUNICATION_LOG: 'COMMUNICATION', LOGISTICS_PROOF: 'DELIVERY_PROOF' } as const
export const caseEvidenceSchema = z.strictObject({
  checklist: z
    .array(
      z.strictObject({
        kind: z.enum(['CONTRACT_INVOICE', 'COMMUNICATION_LOG', 'LOGISTICS_PROOF']),
        ready: z.boolean(),
        referenceNote: z.string().trim().max(200),
      }),
    )
    .max(3)
    .refine((list) => list.some((entry) => entry.ready)),
  statement: z.string().trim().max(500),
})

function asMember<T>(db: Db, session: AdminSession, permission: string, run: (tx: Tx) => Promise<T>): Promise<T> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await assertTenantPermission(tx, permission, 'write')
    return run(tx)
  })
}

/** Payment requests with the quote number and buyer name the lists show. */
const REQUEST_JOINS = `
  LEFT JOIN quote q ON q.tenant_id = pr.tenant_id AND q.id = pr.quote_id
  LEFT JOIN inquiry inq ON inq.tenant_id = pr.tenant_id AND inq.id = q.inquiry_id
  LEFT JOIN contact ct ON ct.tenant_id = pr.tenant_id AND ct.id = coalesce(q.contact_id, inq.contact_id)`
const BUYER = `coalesce(inq.buyer_name, ct.name, '')`

interface SlipRow {
  id: string
  payment_request_id: string
  status: 'SUBMITTED' | 'ACCEPTED'
  currency: string
  amount_minor: string
  expected_minor: string
  payer_reference: string | null
  transfer_reference: string | null
  review_note: string | null
  created_at: Date
  quote_number: string | null
  buyer: string
}

/** Slips still waiting on an unpaid request, and the ones already accepted. */
async function querySlips(tx: Tx): Promise<SlipRow[]> {
  const res = await tx.query<SlipRow>(
    `SELECT c.id, c.payment_request_id, c.status, c.currency, c.amount_minor::text AS amount_minor,
            pr.amount_minor::text AS expected_minor, c.payer_reference, pr.transfer_reference, c.review_note, c.created_at,
            q.number AS quote_number, ${BUYER} AS buyer
       FROM bank_transfer_claim c
       JOIN payment_request pr ON pr.tenant_id = c.tenant_id AND pr.id = c.payment_request_id ${REQUEST_JOINS}
      WHERE c.tenant_id = app_tenant_id()
        AND (c.status = 'ACCEPTED' OR (c.status = 'SUBMITTED' AND pr.status = 'PENDING'))
      ORDER BY (c.status = 'SUBMITTED') DESC, c.created_at DESC
      LIMIT 100`,
  )
  return res.rows
}

export async function listFinanceBankSlips(db: Db, session: AdminSession) {
  const rows = await asMember(db, session, 'payment.reconcile', querySlips)
  return {
    items: rows.map((row) => ({
      id: row.id,
      orderRef: toShortFinanceRef(row.payment_request_id, 'ORD'),
      payerName: row.buyer,
      bankReference: row.payer_reference ?? undefined,
      slipAmountMinor: row.amount_minor,
      slipCurrency: row.currency,
      // There is no bank feed: the comparison is against the amount due on the payment request.
      ledgerTxnId: null,
      ledgerAmountMinor: row.expected_minor,
      ledgerCurrency: row.currency,
      channelMode: 'BANK_TRANSFER' as const,
      status: row.status === 'ACCEPTED' ? ('RECONCILED' as const) : ('PENDING_MATCH' as const),
      submittedAt: row.created_at.toISOString(),
      writeOffNote: row.review_note,
    })),
  }
}

/** Tells the merchant's own system once the slip has settled the payment; the same event mark-offline sends. */
function announcePaymentReceived(db: Db, session: AdminSession, { paymentRequest }: Awaited<ReturnType<typeof reviewMerchantBankSlip>>) {
  if (paymentRequest.status !== 'SUCCEEDED') return
  fireAndForgetTenantWebhookEvent({
    db,
    session,
    eventType: 'payment.received',
    payload: {
      source: 'OFFLINE_RECONCILED',
      paymentRequestId: paymentRequest.id,
      currency: paymentRequest.currency,
      amountMinor: paymentRequest.amountMinor,
      status: paymentRequest.status,
    },
  })
}

export async function writeOffFinanceBankSlip(db: Db, session: AdminSession, input: z.infer<typeof writeOffSchema>) {
  const rows = await asMember(db, session, 'payment.reconcile', async (tx) => {
    const res = await tx.query<{ id: string; payment_request_id: string }>(
      'SELECT id, payment_request_id FROM bank_transfer_claim WHERE tenant_id = app_tenant_id()',
    )
    return res.rows
  })
  const slip = rows.find((row) => toShortFinanceRef(row.id, 'SLP') === input.slipRef)
  if (!slip) throw new AppError('not_found', 'bank slip not found')
  const result = await reviewMerchantBankSlip(
    db,
    session,
    slip.payment_request_id,
    slip.id,
    { status: 'ACCEPTED', reviewNote: input.note },
    (request, claim) => {
      const amounts = [claim.amount_minor, request.amount_minor]
      if (request.status !== 'PENDING' || input.currency !== claim.currency || amounts.some((amount) => amount !== input.amountMinor)) {
        throw new AppError('conflict', 'slip does not match the amount due')
      }
    },
  )
  announcePaymentReceived(db, session, result)
  return { receiptRef: toShortFinanceRef(slip.id, 'RCP'), reconciledAt: result.bankSlip?.reviewedAtIso }
}

export async function reconcileSlip(db: Db, session: AdminSession, requestId: string, input: z.infer<typeof reconcileSchema>) {
  const result = await reviewMerchantBankSlip(db, session, requestId, input.slipId, { status: 'ACCEPTED', reviewNote: input.note }, (request, claim) => {
    const amounts = [claim.amount_minor, request.amount_minor]
    const expected = normalizeMemoToken(request.transfer_reference ?? '')
    const memos = [input.paymentMemo, claim.payer_reference ?? '']
    if (
      request.status !== 'PENDING' ||
      input.currency !== claim.currency ||
      amounts.some((amount) => amount !== input.verifiedAmountMinor) ||
      !expected ||
      memos.some((memo) => normalizeMemoToken(memo) !== expected)
    ) {
      throw new AppError('conflict', 'slip amount or memo does not match the payment request')
    }
  })
  announcePaymentReceived(db, session, result)
  return { receiptNo: toShortEntityRef(input.slipId, 'RCN'), reconciledAtIso: result.bankSlip?.reviewedAtIso }
}

interface RefundableRow {
  id: string
  label: string
  currency: string
  amount_minor: string
  refunded_minor: string
  pending_minor: string
  pending_refund_id: string | null
  provider: string
  paid_at: Date
  quote_number: string | null
  buyer: string
}

const REFUNDABLE_LIST_LIMIT = 100

/**
 * Captured provider payments, the only ones that have an original route to refund through. The list is the newest
 * hundred; a single payment is looked up by id, however old it is.
 */
async function queryRefundable(tx: Tx, requestId: string | null = null): Promise<RefundableRow[]> {
  const res = await tx.query<RefundableRow>(
    `SELECT pr.id, pr.label, pr.currency, pr.amount_minor::text AS amount_minor, pr.provider, pr.paid_at,
            q.number AS quote_number, ${BUYER} AS buyer,
            (SELECT coalesce(sum(r.amount_minor), 0)::text FROM refund r
              WHERE r.tenant_id = pr.tenant_id AND r.payment_request_id = pr.id AND r.status = 'SUCCEEDED') AS refunded_minor,
            (SELECT coalesce(sum(r.amount_minor), 0)::text FROM refund r
              WHERE r.tenant_id = pr.tenant_id AND r.payment_request_id = pr.id AND r.status = 'PENDING') AS pending_minor,
            (SELECT r.id FROM refund r
              WHERE r.tenant_id = pr.tenant_id AND r.payment_request_id = pr.id AND r.status = 'PENDING'
              ORDER BY r.created_at DESC LIMIT 1) AS pending_refund_id
       FROM payment_request pr ${REQUEST_JOINS}
      WHERE pr.tenant_id = app_tenant_id() AND pr.method = 'PSP' AND pr.status = 'SUCCEEDED'
        AND ($1::uuid IS NULL OR pr.id = $1::uuid)
      ORDER BY pr.paid_at DESC
      LIMIT $2`,
    [requestId, REFUNDABLE_LIST_LIMIT + 1],
  )
  return res.rows
}

export async function listFinanceRefunds(db: Db, session: AdminSession) {
  const rows = await asMember(db, session, 'refund.create', queryRefundable)
  return {
    hasMore: rows.length > REFUNDABLE_LIST_LIMIT,
    items: rows.slice(0, REFUNDABLE_LIST_LIMIT).map((row) => ({
      id: row.id,
      orderTitle: [row.quote_number, shownPaymentLabel(row.label, 'en')].filter(Boolean).join(' · '),
      buyerLabel: row.buyer,
      currency: row.currency,
      capturedMinor: row.amount_minor,
      alreadyRefundedMinor: row.refunded_minor,
      pendingRefundMinor: row.pending_minor,
      status: row.pending_refund_id ? ('awaiting_issuer_receipt' as const) : ('refundable' as const),
      activeRefundRef: row.pending_refund_id,
      updatedAt: row.paid_at.toISOString(),
    })),
  }
}

/**
 * Role, ownership and every conflict come before the code is asked for, so nobody types a code for a refund that
 * cannot happen. The service checks the money again under its row lock.
 */
async function recordRefund(
  db: Db,
  session: AdminSession,
  match: (requestId: string) => boolean,
  input: { amountMinor: string; currency: string; reason: string },
  stepUpCode: string | null | undefined,
) {
  const requestId = await asMember(db, session, 'refund.create', async (tx) => {
    const all = await tx.query<{ id: string }>('SELECT id FROM payment_request WHERE tenant_id = app_tenant_id()')
    const id = all.rows.find((row) => match(row.id))?.id
    if (!id) throw new AppError('not_found', 'payment request not found')
    const [target] = await queryRefundable(tx, id)
    if (!target || target.currency !== input.currency) throw new AppError('conflict', 'payment cannot be refunded')
    if (BigInt(target.refunded_minor) + BigInt(target.pending_minor) + BigInt(input.amountMinor) > BigInt(target.amount_minor)) {
      throw new AppError('conflict', 'refund amount exceeds remaining refundable balance')
    }
    const repeat = await tx.query(
      `SELECT 1 FROM refund
        WHERE tenant_id = app_tenant_id() AND payment_request_id = $1::uuid AND status = 'PENDING' AND amount_minor = $2::bigint AND reason = $3`,
      [id, input.amountMinor, input.reason],
    )
    if (repeat.rows.length > 0) throw new AppError('conflict', 'an identical refund is already awaiting the payment provider')
    return id
  })
  const result = await createMerchantPaymentRequestRefund(
    db,
    session,
    requestId,
    stepUpCode,
    { amountMinor: input.amountMinor, currency: input.currency, reason: input.reason },
    verifyRefundStepUp,
  )
  if (!result.refund) throw new Error('recorded refund cannot be read back')
  return { ...result, refund: result.refund }
}

export async function createFinanceRefund(db: Db, session: AdminSession, input: z.infer<typeof financeRefundSchema>, stepUpCode: string | null) {
  const result = await recordRefund(db, session, (id) => toShortFinanceRef(id, 'ORD') === input.paymentRef, input, stepUpCode)
  return {
    refundRef: toShortFinanceRef(result.refund.id, 'RFD'),
    status: 'awaiting_issuer_receipt' as const,
    requestedAt: result.refund.submittedAtIso,
    pspGatewayConnected: result.pspGatewayConnected,
  }
}

export async function createRequestRefund(
  db: Db,
  session: AdminSession,
  requestId: string,
  input: z.infer<typeof requestRefundSchema>,
  stepUpCode: string | null,
) {
  const result = await recordRefund(db, session, (id) => id === requestId.toLowerCase(), input, stepUpCode ?? input.stepUpCode)
  return { ...result, confirmationNo: toShortEntityRef(result.refund.id, 'RF'), processedAtIso: result.refund.submittedAtIso }
}

/** Who may look at the reconciliation page and its documents; only owners and finance may write. */
async function readerRole(tx: Tx): Promise<'owner' | 'finance' | 'sales'> {
  const res = await tx.query<{ role: string | null }>(
    `SELECT app_member_role(app_tenant_id(), app_user_id()) AS role FROM tenant
      WHERE id = app_tenant_id() AND status IN ('ONBOARDING', 'ACTIVE')`,
  )
  const role = res.rows[0]?.role
  if (role !== 'OWNER' && role !== 'FINANCE' && role !== 'SALES') throw new AppError('forbidden', 'finance records are not visible to this role')
  return role.toLowerCase() as 'owner' | 'finance' | 'sales'
}

export function readReconcileSnapshot(db: Db, session: AdminSession): Promise<ReconcileDisputeSnapshotInput> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const actorRole = await readerRole(tx)
    const slips = await querySlips(tx)
    const orders = await queryRefundable(tx)
    const disputes = await tx.query<{
      id: string
      status: 'OPEN' | 'SUBMITTED'
      currency: string
      amount_minor: string
      reason_code: string | null
      evidence_due_at: Date | null
      evidence_checklist: DisputeChecklistItemView[]
      quote_number: string | null
      buyer: string
    }>(
      `SELECT d.id, d.status, d.currency, d.amount_minor::text AS amount_minor, d.reason_code, d.evidence_due_at, d.evidence_checklist,
              q.number AS quote_number, ${BUYER} AS buyer
         FROM dispute d
         JOIN payment_request pr ON pr.tenant_id = d.tenant_id AND pr.id = d.payment_request_id ${REQUEST_JOINS}
        WHERE d.tenant_id = app_tenant_id() AND d.status IN ('OPEN', 'SUBMITTED')
        ORDER BY (d.status = 'OPEN') DESC, d.evidence_due_at ASC NULLS LAST
        LIMIT 50`,
    )
    return {
      actorRole,
      onlineGatewayConnected: hasExternalPspGatewayCredentials(),
      referenceNowIso: new Date().toISOString(),
      refundableOrdersHasMore: orders.length > REFUNDABLE_LIST_LIMIT,
      bankSlips: slips.map((row) => ({
        id: row.id,
        paymentRequestId: row.payment_request_id,
        quoteNumber: row.quote_number ?? '',
        payerName: row.buyer,
        currency: row.currency,
        expectedAmountMinor: row.expected_minor,
        slipAmountMinor: row.amount_minor,
        expectedMemo: row.transfer_reference ?? '',
        slipMemo: row.payer_reference ?? '',
        slipSerial: toShortEntityRef(row.id, 'SLP'),
        slipFileName: '',
        submittedAtIso: row.created_at.toISOString(),
        status: row.status === 'ACCEPTED' ? ('RECONCILED' as const) : ('PENDING_REVIEW' as const),
        reconciledReceiptNo: row.status === 'ACCEPTED' ? toShortEntityRef(row.id, 'RCN') : null,
        reconciledNote: row.review_note,
      })),
      refundableOrders: orders.slice(0, REFUNDABLE_LIST_LIMIT).map((row) => ({
        paymentRequestId: row.id,
        quoteNumber: row.quote_number ?? '',
        buyerName: row.buyer,
        currency: row.currency,
        paidAmountMinor: row.amount_minor,
        refundedAmountMinor: row.refunded_minor,
        pendingRefundMinor: row.pending_minor,
        channelLabel: row.provider,
        settledAtIso: row.paid_at.toISOString(),
      })),
      disputes: disputes.rows.map((row) => ({
        id: row.id,
        quoteNumber: row.quote_number ?? undefined,
        buyerName: row.buyer || undefined,
        currency: row.currency,
        disputedAmountMinor: row.amount_minor,
        reasonSummary: row.reason_code ?? '',
        evidenceDueAtIso: row.evidence_due_at?.toISOString() ?? '',
        checklist: row.evidence_checklist.map((entry) => ({ item: entry.item, status: entry.status, referenceNote: entry.ref })),
        submittedReceiptNo: row.status === 'SUBMITTED' ? toShortEntityRef(row.id, 'EVD') : null,
      })),
    }
  })
}

/**
 * Keeps every stored piece of evidence and adds the new ones: the case is frozen afterwards. Only an exact repeat
 * and an entry that says nothing (missing, no reference, no note) are left out.
 */
function addEvidence(stored: readonly DisputeChecklistItemView[], added: readonly DisputeChecklistItemView[]): DisputeChecklistItemView[] {
  const blank = (entry: DisputeChecklistItemView) => entry.status === 'MISSING' && !entry.ref && !entry.note
  const same = (a: DisputeChecklistItemView, b: DisputeChecklistItemView) => a.item === b.item && a.status === b.status && a.ref === b.ref && a.note === b.note
  const kept = stored.filter((old) => !(blank(old) && added.some((entry) => entry.item === old.item && !blank(entry))))
  const extra = added.filter((entry) => !kept.some((old) => same(old, entry) || (blank(entry) && old.item === entry.item)))
  return [...kept, ...extra]
}

/** Adds the given evidence and marks the case submitted, once. */
async function submitEvidence(db: Db, session: AdminSession, match: (disputeId: string) => boolean, changes: readonly DisputeChecklistItemView[]) {
  const dispute = await asMember(db, session, 'refund.create', async (tx) => {
    const res = await tx.query<{ id: string; payment_request_id: string }>('SELECT id, payment_request_id FROM dispute WHERE tenant_id = app_tenant_id()')
    return res.rows.find((row) => match(row.id))
  })
  if (!dispute) throw new AppError('not_found', 'dispute not found')
  const result = await updateMerchantPaymentRequestDispute(db, session, dispute.payment_request_id, { submit: true }, dispute.id, (stored) =>
    addEvidence(stored, changes),
  )
  return { id: dispute.id, submittedAt: result.dispute?.evidenceSubmittedAtIso }
}

const statementItem = (note: string): DisputeChecklistItemView[] => (note ? [{ item: 'OTHER', status: 'READY', note }] : [])

export async function submitQueueEvidence(db: Db, session: AdminSession, input: z.infer<typeof queueEvidenceSchema>) {
  const done = await submitEvidence(db, session, (id) => toShortFinanceRef(id, 'DSP') === input.caseRef, [
    { item: 'DELIVERY_PROOF', status: 'READY', ref: input.deliveryProofRef },
    ...statementItem(input.evidenceSummary),
  ])
  return { receiptRef: toShortFinanceRef(done.id, 'RCP'), submittedAt: done.submittedAt }
}

export async function submitCaseEvidence(db: Db, session: AdminSession, disputeId: string, input: z.infer<typeof caseEvidenceSchema>) {
  const done = await submitEvidence(db, session, (id) => id === disputeId.toLowerCase(), [
    ...input.checklist.map((entry) => ({
      item: EVIDENCE_ITEMS[entry.kind],
      status: entry.ready ? ('READY' as const) : ('MISSING' as const),
      ...(entry.referenceNote ? { ref: entry.referenceNote } : {}),
    })),
    ...statementItem(input.statement),
  ])
  return { evidenceReceiptNo: toShortEntityRef(done.id, 'EVD'), submittedAtIso: done.submittedAt }
}

const REFUND_STATE = {
  PENDING: 'PENDING - awaiting the payment provider; no money has been confirmed as returned / 待支付机构处理，尚未确认退回',
  SUCCEEDED: 'CONFIRMED by the payment provider / 支付机构已确认',
  FAILED: 'FAILED - no money was returned / 退款失败，未退回款项',
} as const

export async function renderRefundConfirmation(db: Db, session: AdminSession, confirmationNo: string) {
  const row = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await readerRole(tx)
    const all = await tx.query<{ id: string }>('SELECT id FROM refund WHERE tenant_id = app_tenant_id()')
    const id = all.rows.find((refund) => toShortEntityRef(refund.id, 'RF') === confirmationNo)?.id
    if (!id) return undefined
    const res = await tx.query<{
      amount_minor: string
      currency: string
      reason: string
      status: keyof typeof REFUND_STATE
      created_at: Date
      provider: string
      seller: string
      quote_number: string | null
      payment_request_id: string
    }>(
      `SELECT r.amount_minor::text AS amount_minor, r.currency, r.reason, r.status, r.created_at, r.provider,
              r.payment_request_id, t.legal_name AS seller, q.number AS quote_number
         FROM refund r
         JOIN tenant t ON t.id = r.tenant_id
         JOIN payment_request pr ON pr.tenant_id = r.tenant_id AND pr.id = r.payment_request_id ${REQUEST_JOINS}
        WHERE r.tenant_id = app_tenant_id() AND r.id = $1::uuid`,
      [id],
    )
    return res.rows[0]
  })
  if (!row) throw new AppError('not_found', 'refund not found')
  const bytes = renderTextPdf([
    { text: 'Refund request record / 退款申请记录', size: 18 },
    { text: `Seller / 卖方: ${row.seller}` },
    { text: `Record No. / 记录编号: ${confirmationNo}` },
    { text: `Payment / 收款: ${toShortEntityRef(row.payment_request_id, 'PAY')}${row.quote_number ? `  ${row.quote_number}` : ''}` },
    { text: `Amount / 金额: ${formatMinorMoney(BigInt(row.amount_minor), row.currency, 'en')}` },
    { text: `Requested at (UTC) / 申请时间: ${row.created_at.toISOString()}` },
    { text: `Provider / 支付机构: ${row.provider}` },
    { text: `Reason / 原因: ${row.reason}` },
    { text: `Status / 状态: ${REFUND_STATE[row.status]}`, size: 11 },
  ])
  return { fileName: `${confirmationNo}.pdf`, bytes }
}
