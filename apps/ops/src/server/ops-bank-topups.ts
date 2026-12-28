// A5-06 / 决策 103：同事对着银行流水，把商户提报的待入账转账充值入账。
// 入账只走 topup PENDING → CREDITED，钱包流水由 0151 的触发器记；同一笔只记一次，同一银行流水号只能用一次。

import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff } from './ops-api-http'
import { appendOpsAudit, OPS_BANK_TOPUP_ROLES, type OpsWriteContext, OpsWriteError, textField, uuidField } from './ops-finance-write'

// 写到租户名下的审计行只用固定文字；员工写的核对说明另记一条不挂租户的审计。
const CONFIRM_NOTE = '运营台钱包：确认银行转账到账'
const REFUSE_NOTE = '运营台钱包：拒绝银行转账充值'

/** The topup named in the address: 32 hex characters, never shown as a 36-character id */
function topupUuid(topupRef: string): string {
  const hex = /^[0-9a-f]{32}$/.test(topupRef) ? topupRef : ''
  return uuidField(hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'), 'not_found')
}

export async function listPendingBankTopups(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取待核对的银行转账充值')
    if (auth instanceof Response) return auth
    if (auth.qaTenantIds) return opsJsonFailure('forbidden')
    const rows = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取待核对的银行转账充值' }, async (tx) => {
      const res = await tx.query<{
        id: string
        tenant_id: string
        name: string
        legal_name: string
        currency: string
        amount_minor: string
        note: string | null
        remittance_code: string
        has_slip: boolean
        created_at: Date | string
      }>(
        `SELECT tp.id::text AS id,
                tp.tenant_id::text AS tenant_id,
                COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS name,
                COALESCE(NULLIF(btrim(t.legal_name), ''), t.display_name_zh) AS legal_name,
                tp.currency,
                tp.amount_minor::text AS amount_minor,
                tp.note,
                w.remittance_code,
                tp.slip_storage_key IS NOT NULL AS has_slip,
                tp.created_at
           FROM topup tp
           JOIN tenant t ON t.id = tp.tenant_id
           JOIN wallet w ON w.tenant_id = tp.tenant_id
          WHERE tp.method = 'MANUAL' AND tp.status = 'PENDING'
          ORDER BY tp.created_at
          LIMIT 200`,
      )
      // A5 online top-ups: refunds, disputes and money that could not be credited, from the last 90 days
      const alerts = await tx.query<{
        kind: string
        sandbox: boolean
        event_name: string | null
        name: string
        currency: string
        amount_minor: string | null
        topup_ref: string
        created_at: Date | string
      }>(
        `SELECT e.outcome AS kind, e.provider = 'airwallex_sandbox' AS sandbox, e.event_name,
                COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS name,
                CASE WHEN e.amount_minor IS NULL THEN tp.currency ELSE COALESCE(e.currency, tp.currency) END AS currency,
                e.amount_minor::text AS amount_minor, replace(tp.id::text, '-', '') AS topup_ref, e.created_at
           FROM payment_webhook_event e
           JOIN topup tp ON tp.tenant_id = e.tenant_id AND tp.id = e.topup_id
           JOIN tenant t ON t.id = e.tenant_id
          WHERE e.outcome IN ('REFUND', 'DISPUTE', 'MISMATCH', 'LATE_PAYMENT') AND e.created_at > now() - interval '90 days'
          ORDER BY e.created_at DESC
          LIMIT 100`,
      )
      return { topups: res.rows, alerts: alerts.rows }
    })
    return opsJsonOk({
      alerts: rows.alerts.map((a) => ({
        kind: a.kind,
        sandbox: a.sandbox,
        eventName: a.event_name,
        tenantName: a.name,
        currency: a.currency,
        amountMinor: a.amount_minor,
        topupRef: `TOP-${a.topup_ref.slice(-8).toUpperCase()}`,
        createdAt: new Date(a.created_at).toISOString(),
      })),
      canWrite: OPS_BANK_TOPUP_ROLES.has(auth.staff.staffRole),
      topups: rows.topups.map((r) => ({
        // 页面上不出现 36 位编号
        topupRef: r.id.replaceAll('-', ''),
        tenantId: r.tenant_id,
        tenantName: r.name,
        tenantLegalName: r.legal_name,
        currency: r.currency,
        amountMinor: r.amount_minor,
        note: r.note,
        remittanceCode: r.remittance_code,
        // only those who may confirm may open the file
        hasSlip: OPS_BANK_TOPUP_ROLES.has(auth.staff.staffRole) && r.has_slip,
        createdAt: new Date(r.created_at).toISOString(),
      })),
    })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

export async function confirmBankTopup({ db, staff, body }: OpsWriteContext, topupRef: string) {
  const topupId = topupUuid(topupRef)
  // 页面上确认的是哪家商户必须和单据一致
  const tenantId = uuidField(body.tenantId)
  const bankReference = textField(body.bankReference, 1, 100)
  const reason = textField(body.reason)
  if (typeof body.amountMinor !== 'string' || !/^[1-9]\d{0,14}$/.test(body.amountMinor)) throw new OpsWriteError('invalid_input')
  const amountMinor = body.amountMinor

  try {
    return await db.asPlatform({ staffId: staff.staffId, reason: CONFIRM_NOTE }, async (tx) => {
      // 与人工调账共用同一把流水号锁
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('bank-reference:' || upper($1)))", [bankReference])
      const found = await tx.query<{ tenant_id: string; status: string; amount_minor: string; bank_reference: string | null }>(
        `SELECT tenant_id::text, status, amount_minor::text, bank_reference FROM topup WHERE id = $1::uuid AND method = 'MANUAL' FOR UPDATE`,
        [topupId],
      )
      const topup = found.rows[0]
      if (!topup || topup.tenant_id !== tenantId) throw new OpsWriteError('not_found')
      if (topup.status === 'CREDITED' && topup.bank_reference === bankReference && topup.amount_minor === amountMinor) {
        return { body: { status: 'CREDITED', deduplicated: true } }
      }
      if (topup.status !== 'PENDING') throw new OpsWriteError('conflict')
      const used = await tx.query(
        `SELECT 1 FROM topup WHERE status = 'CREDITED' AND upper(btrim(bank_reference)) = upper($1)
         UNION ALL
         SELECT 1 FROM staff_action
          WHERE status = 'PENDING_REVIEW' AND action_type = 'MANUAL_TOPUP' AND upper(params->>'externalReferenceId') = upper($1)`,
        [bankReference],
      )
      if (used.rows.length > 0) throw new OpsWriteError('conflict', 'DUPLICATE_EXTERNAL_REFERENCE')
      await tx.query(
        `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, params, reason, idempotency_key)
         VALUES ($1::uuid, $2::uuid, 'MANUAL_TOPUP', 'topup', $3, $4::jsonb, $5, $6)`,
        [
          staff.staffId,
          tenantId,
          topupId,
          JSON.stringify({ amountMinor, requestedAmountMinor: topup.amount_minor, externalReferenceId: bankReference }),
          CONFIRM_NOTE,
          `topup-confirm:${topupId}`,
        ],
      )
      await appendOpsAudit(tx, {
        tenantId: null,
        staffId: staff.staffId,
        action: 'wallet.bank_topup_review',
        targetType: 'topup',
        targetId: topupId,
        reason,
        metadata: { note: reason, tenantId },
      })
      await tx.query(`UPDATE topup SET status = 'CREDITED', amount_minor = $2::bigint, bank_reference = $3, credited_by = $4::uuid WHERE id = $1::uuid`, [
        topupId,
        amountMinor,
        bankReference,
        staff.staffId,
      ])
      return { body: { status: 'CREDITED', deduplicated: false } }
    })
  } catch (error) {
    if ((error as { constraint?: string }).constraint === 'topup_bank_reference_once') {
      throw new OpsWriteError('conflict', 'DUPLICATE_EXTERNAL_REFERENCE')
    }
    throw error
  }
}

/** Refuses a waiting transfer: nothing is booked, it can never be confirmed, and the merchant reads only `merchantNote`. */
export async function refuseBankTopup({ db, staff, body }: OpsWriteContext, topupRef: string) {
  const topupId = topupUuid(topupRef)
  const tenantId = uuidField(body.tenantId)
  const reason = textField(body.reason)
  const merchantNote = textField(body.merchantNote, 4, 500)

  return db.asPlatform({ staffId: staff.staffId, reason: REFUSE_NOTE }, async (tx) => {
    // the same row lock as confirming takes: of two staff, one decides and the other is told
    const found = await tx.query<{ tenant_id: string; status: string; refusal_note: string | null }>(
      `SELECT tenant_id::text, status, refusal_note FROM topup WHERE id = $1::uuid AND method = 'MANUAL' FOR UPDATE`,
      [topupId],
    )
    const topup = found.rows[0]
    if (!topup || topup.tenant_id !== tenantId) throw new OpsWriteError('not_found')
    if (topup.status === 'FAILED' && topup.refusal_note === merchantNote) return { body: { status: 'FAILED', deduplicated: true } }
    if (topup.status !== 'PENDING') throw new OpsWriteError('conflict')
    await tx.query(`UPDATE topup SET status = 'FAILED', refusal_note = $2 WHERE id = $1::uuid`, [topupId, merchantNote])
    await appendOpsAudit(tx, {
      tenantId: null,
      staffId: staff.staffId,
      action: 'wallet.bank_topup_refuse',
      targetType: 'topup',
      targetId: topupId,
      reason,
      metadata: { note: reason, merchantNote, tenantId },
    })
    await appendOpsAudit(tx, {
      tenantId,
      staffId: staff.staffId,
      action: 'wallet.bank_topup_refuse',
      targetType: 'topup',
      targetId: topupId,
      reason: REFUSE_NOTE,
      metadata: { merchantNote },
    })
    return { body: { status: 'FAILED', deduplicated: false } }
  })
}
