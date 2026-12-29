// A5-17 / R-046: finance sees merchants' refund requests for unused wallet balance and decides them.
// Approving books the REFUND ledger entry (0151 trigger) and moves no money: finance transfers it outside the platform and
// then records the bank or channel reference, which marks the request PAID. A transfer that fails or comes back is undone
// by the existing second-person ledger reversal, which puts the money back and marks the request FAILED.

import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff } from './ops-api-http'
import { appendOpsAudit, OPS_BANK_TOPUP_ROLES, type OpsDb, type OpsWriteContext, OpsWriteError, textField, uuidField } from './ops-finance-write'
import { submitWalletAdjustment } from './ops-wallet-writes'

// Audit rows under the tenant carry fixed words only; what staff wrote goes to a row without a tenant.
const APPROVE_NOTE = '运营台钱包：批准余额退款申请'
const REFUSE_NOTE = '运营台钱包：拒绝余额退款申请'
const PAID_NOTE = '运营台钱包：记录余额退款已汇出'

type Tx = Parameters<Parameters<OpsDb['asPlatform']>[1]>[0]

const ROUTES = ['ORIGINAL_PAYMENT', 'ORIGINAL_BANK_ACCOUNT', 'SAME_NAME_BANK_ACCOUNT'] as const

const factorOf = (currency: string) => (currency === 'VND' ? 1_000_000n : 10_000n)
const hex = (id: string) => id.replaceAll('-', '')

function uuidFromRef(ref: unknown): string {
  const text = typeof ref === 'string' && /^[0-9a-f]{32}$/.test(ref) ? ref : ''
  return uuidField(text.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'), 'not_found')
}

function minorField(value: unknown): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,14})$/.test(value)) throw new OpsWriteError('invalid_input')
  return BigInt(value)
}

/**
 * What can be paid back now: the smaller of the unfrozen balance and the top-ups not yet refunded, so compensation and
 * referral credit are spent first and never paid out (decision 88). Sandbox credit was never paid for. The same sum as the
 * merchant's refund page, without taking off the requests still waiting.
 */
async function refundableMicros(tx: Tx, tenantId: string): Promise<bigint> {
  const res = await tx.query<{ available: string; paid: string; sandbox: string }>(
    `SELECT b.available_micros::text AS available,
            COALESCE(sum(l.amount_micros) FILTER (WHERE l.kind = 'REFUND' OR (l.kind = 'TOPUP' AND NOT s.sandbox)), 0)::text AS paid,
            COALESCE(sum(l.amount_micros) FILTER (WHERE s.sandbox), 0)::text AS sandbox
       FROM balance_gate b
       LEFT JOIN wallet_ledger l ON l.tenant_id = b.tenant_id AND l.kind IN ('TOPUP', 'REFUND', 'USAGE')
             AND NOT EXISTS (SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_entry_id = l.id)
       LEFT JOIN LATERAL (
         SELECT EXISTS (SELECT 1 FROM topup t WHERE t.tenant_id = l.tenant_id AND t.id = l.topup_id AND t.provider IN ('sandbox', 'airwallex_sandbox'))
             OR EXISTS (SELECT 1 FROM usage_charge u WHERE u.tenant_id = l.tenant_id AND u.id = l.usage_charge_id AND u.task_key = 'sandbox.test_charge')
             AS sandbox
       ) s ON true
      WHERE b.tenant_id = $1::uuid
      GROUP BY b.available_micros`,
    [tenantId],
  )
  const row = res.rows[0]
  if (!row) return 0n
  const available = BigInt(row.available) - BigInt(row.sandbox)
  const paid = BigInt(row.paid)
  const least = available < paid ? available : paid
  return least > 0n ? least : 0n
}

interface Row {
  id: string
  tenant_id: string
  name: string
  legal_name: string
  currency: string
  status: string
  requested_micros: string
  reason: string | null
  requested_by: string | null
  created_at: Date | string
  decided_by: string | null
  decided_at: Date | string | null
  decision_note: string | null
  approved_micros: string | null
  fee_minor: string | null
  payout_minor: string | null
  route: string | null
  reference: string | null
  paid_at: Date | string | null
  reversal_pending: boolean
}

interface TopupRow {
  id: string
  method: string
  amount_minor: string
  fee_minor: string
  bank_reference: string | null
  credited_at: Date | string
}

const iso = (value: Date | string | null) => (value ? new Date(value).toISOString() : null)

export async function listRefundRequests(): Promise<Response> {
  try {
    const reason = '运营台读取余额退款申请'
    const auth = await requireOpsApiStaff(reason)
    if (auth instanceof Response) return auth
    if (auth.qaTenantIds) return opsJsonFailure('forbidden')
    const canWrite = OPS_BANK_TOPUP_ROLES.has(auth.staff.staffRole)
    const requests = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason }, async (tx) => {
      // every request still waiting for a decision or a transfer, then the latest finished ones
      const found = await tx.query<Row>(
        `SELECT f.id::text AS id, f.tenant_id::text AS tenant_id,
                COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS name,
                COALESCE(NULLIF(btrim(t.legal_name), ''), t.display_name_zh) AS legal_name,
                f.currency, f.status, f.requested_micros::text AS requested_micros, f.reason,
                COALESCE(NULLIF(btrim(asker.display_name), ''), asker.email) AS requested_by, f.created_at,
                COALESCE(NULLIF(btrim(decider.display_name), ''), decider.email) AS decided_by, f.decided_at, f.decision_note,
                f.approved_micros::text AS approved_micros, f.fee_minor::text AS fee_minor, f.payout_minor::text AS payout_minor,
                f.route, COALESCE(f.bank_reference, f.provider_refund_id) AS reference, f.paid_at,
                EXISTS (SELECT 1 FROM wallet_ledger l
                          JOIN staff_action a ON a.tenant_id = l.tenant_id AND a.params->>'originalEntryId' = l.id::text
                         WHERE l.tenant_id = f.tenant_id AND l.refund_request_id = f.id
                           AND a.action_type = 'LEDGER_REVERSAL' AND a.status = 'PENDING_REVIEW') AS reversal_pending
           FROM refund_request f
           JOIN tenant t ON t.id = f.tenant_id
           LEFT JOIN user_account asker ON asker.id = f.requested_by
           LEFT JOIN user_account decider ON decider.id = f.decided_by
          ORDER BY (f.status IN ('REQUESTED', 'APPROVED')) DESC, f.created_at DESC
          LIMIT 200`,
      )
      const items = []
      for (const r of found.rows) {
        const waiting = r.status === 'REQUESTED'
        const topups =
          waiting && canWrite
            ? (
                await tx.query<TopupRow>(
                  `SELECT id::text AS id, method, amount_minor::text AS amount_minor, fee_minor::text AS fee_minor, bank_reference, credited_at
                     FROM topup
                    WHERE tenant_id = $1::uuid AND currency = $2 AND status = 'CREDITED'
                      AND (provider IS NULL OR provider NOT IN ('sandbox', 'airwallex_sandbox'))
                    ORDER BY credited_at DESC
                    LIMIT 20`,
                  [r.tenant_id, r.currency],
                )
              ).rows
            : []
        items.push({
          // no 36-character ids on the page
          refundRef: hex(r.id),
          tenantId: r.tenant_id,
          tenantName: r.name,
          tenantLegalName: r.legal_name,
          currency: r.currency,
          status: r.status,
          requestedMicros: r.requested_micros,
          refundableMicros: waiting ? String(await refundableMicros(tx, r.tenant_id)) : null,
          reason: r.reason,
          requestedBy: r.requested_by,
          createdAt: iso(r.created_at),
          decidedBy: r.decided_by,
          decidedAt: iso(r.decided_at),
          decisionNote: r.decision_note,
          approvedMicros: r.approved_micros,
          feeMinor: r.fee_minor,
          payoutMinor: r.payout_minor,
          route: r.route,
          reference: r.reference,
          paidAt: iso(r.paid_at),
          reversalPending: r.reversal_pending,
          topups: topups.map((t) => ({
            topupRef: hex(t.id),
            method: t.method,
            amountMinor: t.amount_minor,
            feeMinor: t.fee_minor,
            bankReference: t.bank_reference,
            creditedAt: iso(t.credited_at),
          })),
        })
      }
      return items
    })
    return opsJsonOk({ canWrite, requests })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

async function lockRequest(tx: Tx, refundId: string, tenantId: string) {
  const found = await tx.query<{
    tenant_id: string
    status: string
    currency: string
    requested_micros: string
    decision_note: string | null
    approved_micros: string | null
    fee_minor: string | null
    route: string | null
    topup_id: string | null
    reference: string | null
  }>(
    `SELECT tenant_id::text, status, currency, requested_micros::text, decision_note, approved_micros::text, fee_minor::text, route,
            topup_id::text, COALESCE(bank_reference, provider_refund_id) AS reference
       FROM refund_request WHERE id = $1::uuid FOR UPDATE`,
    [refundId],
  )
  const row = found.rows[0]
  // the merchant named on the page must be the one the request belongs to
  if (!row || row.tenant_id !== tenantId) throw new OpsWriteError('not_found')
  return row
}

/** R-044: a money write carries an effective staff action, and the staff member's own words go to the platform audit. */
async function recordStaffAction(
  tx: Tx,
  input: {
    readonly staffId: string
    readonly tenantId: string
    readonly refundId: string
    readonly key: string
    readonly note: string
    readonly reason: string
    readonly params: Readonly<Record<string, unknown>>
    readonly action: string
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, params, reason, idempotency_key)
     VALUES ($1::uuid, $2::uuid, 'REFUND_REQUEST_DECISION', 'refund_request', $3, $4::jsonb, $5, $6)`,
    [input.staffId, input.tenantId, input.refundId, JSON.stringify(input.params), input.note, input.key],
  )
  await appendOpsAudit(tx, {
    tenantId: null,
    staffId: input.staffId,
    action: input.action,
    targetType: 'refund_request',
    targetId: input.refundId,
    reason: input.reason,
    metadata: { note: input.reason, tenantId: input.tenantId },
  })
}

/** Approve (books the wallet deduction, once) or refuse (books nothing) a request that is still waiting. */
export async function decideRefundRequest({ db, staff, body }: OpsWriteContext, refundRef: string) {
  const refundId = uuidFromRef(refundRef)
  const tenantId = uuidField(body.tenantId)
  const reason = textField(body.reason)
  if (body.decision !== 'APPROVE' && body.decision !== 'REFUSE') throw new OpsWriteError('invalid_input')
  const approve = body.decision === 'APPROVE'
  const merchantNote = approve ? null : textField(body.merchantNote, 4, 500)
  const amountMinor = approve ? minorField(body.amountMinor) : 0n
  const feeMinor = approve ? minorField(body.feeMinor) : 0n
  const route = ROUTES.find((r) => r === body.route)
  const topupId = approve && body.topupRef ? uuidFromRef(body.topupRef) : null
  if (approve && (!route || amountMinor <= feeMinor)) throw new OpsWriteError('invalid_input')

  return db.asPlatform({ staffId: staff.staffId, reason: approve ? APPROVE_NOTE : REFUSE_NOTE }, async (tx) => {
    const row = await lockRequest(tx, refundId, tenantId)
    const factor = factorOf(row.currency)
    const approvedMicros = amountMinor * factor
    if (row.status !== 'REQUESTED') {
      const same = approve
        ? row.approved_micros === String(approvedMicros) && row.fee_minor === String(feeMinor) && row.route === route && row.topup_id === topupId
        : row.status === 'REJECTED' && row.decision_note === merchantNote
      if (same) return { body: { status: row.status, deduplicated: true } }
      throw new OpsWriteError('conflict')
    }

    if (approve) {
      // the same lock the database guard takes: two approvals of one wallet go one after the other
      await tx.query('SELECT 1 FROM balance_gate WHERE tenant_id = $1::uuid FOR UPDATE', [tenantId])
      if (approvedMicros > BigInt(row.requested_micros)) throw new OpsWriteError('conflict', 'OVER_REQUESTED')
      if (approvedMicros > (await refundableMicros(tx, tenantId))) throw new OpsWriteError('conflict', 'OVER_REFUNDABLE')
      const topup = topupId
        ? (
            await tx.query<{ method: string; amount_minor: string; fee_minor: string }>(
              `SELECT method, amount_minor::text, fee_minor::text FROM topup
                WHERE id = $1::uuid AND tenant_id = $2::uuid AND status = 'CREDITED'`,
              [topupId, tenantId],
            )
          ).rows[0]
        : undefined
      if (topupId && !topup) throw new OpsWriteError('not_found')
      if (route === 'ORIGINAL_PAYMENT' && topup?.method !== 'ONLINE') throw new OpsWriteError('conflict', 'ROUTE_NEEDS_ONLINE_TOPUP')
      // the channel cannot send back more than the payment still holds; a failed (reversed) refund no longer counts
      if (route === 'ORIGINAL_PAYMENT' && topup) {
        const used = await tx.query<{ micros: string }>(
          `SELECT COALESCE(sum(approved_micros), 0)::text AS micros FROM refund_request
            WHERE tenant_id = $1::uuid AND topup_id = $2::uuid AND status IN ('APPROVED', 'PAID')`,
          [tenantId, topupId],
        )
        if (approvedMicros + BigInt(used.rows[0]?.micros ?? '0') > BigInt(topup.amount_minor) * factor) {
          throw new OpsWriteError('conflict', 'OVER_TOPUP')
        }
      }
      // decision 72: at most the fee of the top-up the money came in with
      if (feeMinor > BigInt(topup?.fee_minor ?? '0')) throw new OpsWriteError('conflict', 'FEE_OVER_TOPUP_FEE')
    }

    await recordStaffAction(tx, {
      staffId: staff.staffId,
      tenantId,
      refundId,
      key: `refund-decision:${refundId}`,
      note: approve ? APPROVE_NOTE : REFUSE_NOTE,
      reason,
      params: approve
        ? { result: 'APPROVED', approvedMicros: String(approvedMicros), feeMinor: String(feeMinor), route }
        : { result: 'REJECTED', requestedMicros: row.requested_micros },
      action: approve ? 'wallet.refund_approve' : 'wallet.refund_refuse',
    })
    if (approve) {
      await tx.query(
        `UPDATE refund_request SET status = 'APPROVED', approved_micros = $2::bigint, fee_minor = $3::bigint, payout_minor = $4::bigint,
                route = $5, topup_id = $6::uuid, decided_by = $7::uuid WHERE id = $1::uuid`,
        [refundId, String(approvedMicros), String(feeMinor), String(amountMinor - feeMinor), route, topupId, staff.staffId],
      )
    } else {
      await tx.query(`UPDATE refund_request SET status = 'REJECTED', decision_note = $2, decided_by = $3::uuid WHERE id = $1::uuid`, [
        refundId,
        merchantNote,
        staff.staffId,
      ])
    }
    const result = approve ? 'APPROVED' : 'REJECTED'
    // A6-03: told to those who manage the wallet
    await tx.query(`SELECT a6_emit($1::uuid, 'refund_request.decided', $2, $3::jsonb, ARRAY['wallet.manage'])`, [
      tenantId,
      `refund_request.decided:${refundId}`,
      JSON.stringify({ request_id: refundId, result }),
    ])
    return { body: { status: result, deduplicated: false } }
  })
}

/** Records that finance has sent an approved refund: the bank or channel reference. Books nothing. */
export async function recordRefundPaid({ db, staff, body }: OpsWriteContext, refundRef: string) {
  const refundId = uuidFromRef(refundRef)
  const tenantId = uuidField(body.tenantId)
  const reason = textField(body.reason)
  const reference = textField(body.reference, 1, 100)

  return db.asPlatform({ staffId: staff.staffId, reason: PAID_NOTE }, async (tx) => {
    const row = await lockRequest(tx, refundId, tenantId)
    if (row.status === 'PAID' && row.reference === reference) return { body: { status: 'PAID', deduplicated: true } }
    if (row.status !== 'APPROVED') throw new OpsWriteError('conflict')
    // the money is on its way back to the wallet: sending it out too would pay the merchant twice
    const returning = await tx.query(
      `SELECT 1 FROM wallet_ledger l JOIN staff_action a ON a.tenant_id = l.tenant_id AND a.params->>'originalEntryId' = l.id::text
        WHERE l.tenant_id = $1::uuid AND l.refund_request_id = $2::uuid
          AND a.action_type = 'LEDGER_REVERSAL' AND a.status = 'PENDING_REVIEW'`,
      [tenantId, refundId],
    )
    if (returning.rows.length > 0) throw new OpsWriteError('conflict', 'REVERSAL_PENDING')
    // one outgoing transfer closes one request
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('refund-reference:' || upper($1)))", [reference])
    const used = await tx.query('SELECT 1 FROM refund_request WHERE upper(btrim(COALESCE(bank_reference, provider_refund_id))) = upper($1)', [reference])
    if (used.rows.length > 0) throw new OpsWriteError('conflict', 'DUPLICATE_EXTERNAL_REFERENCE')
    await recordStaffAction(tx, {
      staffId: staff.staffId,
      tenantId,
      refundId,
      key: `refund-paid:${refundId}`,
      note: PAID_NOTE,
      reason,
      params: { result: 'PAID', reference },
      action: 'wallet.refund_paid',
    })
    const column = row.route === 'ORIGINAL_PAYMENT' ? 'provider_refund_id' : 'bank_reference'
    await tx.query(`UPDATE refund_request SET status = 'PAID', ${column} = $2 WHERE id = $1::uuid`, [refundId, reference])
    return { body: { status: 'PAID', deduplicated: false } }
  })
}

/**
 * The transfer of an approved or paid refund failed or came back: asks a second person to reverse its deduction in full,
 * through the wallet's ordinary reversal queue (same roles, same checks, same authenticator code on approval).
 */
export async function reportRefundTransferFailed(context: OpsWriteContext, refundRef: string) {
  const refundId = uuidFromRef(refundRef)
  const tenantId = uuidField(context.body.tenantId)
  const reason = textField(context.body.reason)
  const { staffId } = context.staff
  const entry = await context.db.asPlatform({ staffId, reason: '运营台读取退款扣款流水' }, async (tx) => {
    const row = await lockRequest(tx, refundId, tenantId)
    if (row.status !== 'APPROVED' && row.status !== 'PAID') throw new OpsWriteError('conflict')
    const found = await tx.query<{ id: string; currency: string; micros: string }>(
      `SELECT id::text, currency, (-amount_micros)::text AS micros FROM wallet_ledger
        WHERE tenant_id = $1::uuid AND refund_request_id = $2::uuid AND kind = 'REFUND'`,
      [tenantId, refundId],
    )
    if (!found.rows[0]) throw new OpsWriteError('conflict')
    return found.rows[0]
  })
  return submitWalletAdjustment(
    {
      ...context,
      body: {
        actionType: 'REVERSAL',
        tenantId,
        currency: entry.currency,
        amountMicros: entry.micros,
        originalEntryId: entry.id,
        reason,
        idempotencyKey: context.body.idempotencyKey,
      },
    },
    { refundEntry: true },
  )
}
