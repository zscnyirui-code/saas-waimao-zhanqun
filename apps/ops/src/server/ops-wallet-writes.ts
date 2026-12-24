// 钱包人工调账（双人复核 + 复核人本人的动态口令）与计量差异登记。
// 待复核项就是一条 SECOND_PERSON 的 staff_action；批准时在同一事务里落单据，由数据库触发器记钱包流水。

import { verifyOpsStaffTotpInDb } from '../../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { appendOpsAudit, idempotencyKeyField, type OpsWriteContext, OpsWriteError, textField, uuidField } from './ops-finance-write'

export const WALLET_ACTION_TYPES = {
  MANUAL_CREDIT: 'MANUAL_TOPUP',
  REVERSAL: 'LEDGER_REVERSAL',
  COMPENSATION_GRANT: 'CREDIT_GRANT',
  FREE_QUOTA_CAP_ADJUST: 'FREE_LIMIT_ADJUST',
} as const
type WalletAction = keyof typeof WALLET_ACTION_TYPES

export interface WalletActionParams {
  readonly actionType: WalletAction
  readonly currency: string | null
  readonly amountMinor: string | null
  readonly quotaCapUnits: string | null
  readonly externalReferenceId: string | null
  readonly originalEntryId: string | null
}

export function microsPerMinor(currency: string): bigint {
  return currency === 'VND' ? 1_000_000n : 10_000n
}

const POSITIVE_INTEGER_RE = /^[1-9]\d{0,14}$/

export async function submitWalletAdjustment({ db, staff, body }: OpsWriteContext) {
  const actionType = body.actionType as WalletAction
  if (typeof body.actionType !== 'string' || !Object.hasOwn(WALLET_ACTION_TYPES, actionType)) throw new OpsWriteError('invalid_input')
  const tenantId = uuidField(body.tenantId)
  const reason = textField(body.reason)
  const key = idempotencyKeyField(body.idempotencyKey)

  const isCap = actionType === 'FREE_QUOTA_CAP_ADJUST'
  let amountMinor: string | null = null
  let quotaCapUnits: string | null = null
  if (isCap) {
    if (typeof body.quotaCapUnits !== 'string' || !/^\d{1,15}$/.test(body.quotaCapUnits)) throw new OpsWriteError('invalid_input')
    quotaCapUnits = BigInt(body.quotaCapUnits).toString()
  } else {
    if (typeof body.amountMinor !== 'string' || !POSITIVE_INTEGER_RE.test(body.amountMinor)) throw new OpsWriteError('invalid_input')
    amountMinor = body.amountMinor
  }
  const externalReferenceId = actionType === 'MANUAL_CREDIT' ? textField(body.externalReferenceId, 1, 100) : null
  const originalEntryId = actionType === 'REVERSAL' ? uuidField(body.originalEntryId) : null

  return db.asPlatform({ staffId: staff.staffId, reason }, async (tx) => {
    const target = await tx.query<{ currency: string | null }>(
      'SELECT w.currency FROM tenant t LEFT JOIN wallet w ON w.tenant_id = t.id WHERE t.id = $1::uuid',
      [tenantId],
    )
    if (!target.rows[0]) throw new OpsWriteError('not_found')
    const walletCurrency = target.rows[0].currency
    if (!isCap && (!walletCurrency || body.currency !== walletCurrency)) throw new OpsWriteError('invalid_input')
    const params: WalletActionParams = {
      actionType,
      currency: isCap ? null : walletCurrency,
      amountMinor,
      quotaCapUnits,
      externalReferenceId,
      originalEntryId,
    }

    // 同一幂等键：同一个人发同样的内容算同一条，否则拒绝。
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`wallet-adjustment:${key}`])
    const existing = await tx.query<{ id: string; staff_id: string; tenant_id: string; params: WalletActionParams; reason: string }>(
      'SELECT id::text, staff_id::text, tenant_id::text, params, reason FROM staff_action WHERE idempotency_key = $1',
      [key],
    )
    const same = existing.rows[0]
    if (same) {
      const identical =
        same.staff_id === staff.staffId &&
        same.tenant_id === tenantId &&
        same.reason === reason &&
        (Object.keys(params) as (keyof WalletActionParams)[]).every((name) => same.params[name] === params[name])
      if (!identical) throw new OpsWriteError('conflict')
      return { status: 202, body: { status: 'PENDING_REVIEW', reviewId: same.id } }
    }

    if (externalReferenceId) {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('bank-reference:' || upper($1)))", [externalReferenceId])
      const used = await tx.query(
        `SELECT 1 FROM topup WHERE status = 'CREDITED' AND upper(btrim(bank_reference)) = upper($1)
         UNION ALL
         SELECT 1 FROM staff_action
          WHERE status = 'PENDING_REVIEW' AND action_type = 'MANUAL_TOPUP' AND upper(params->>'externalReferenceId') = upper($1)`,
        [externalReferenceId],
      )
      if (used.rows.length > 0) throw new OpsWriteError('conflict', 'DUPLICATE_EXTERNAL_REFERENCE')
    }

    if (originalEntryId) {
      const entry = await tx.query<{ kind: string; amount_micros: string; reversed: boolean }>(
        `SELECT l.kind, l.amount_micros::text,
                EXISTS (SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_entry_id = l.id) AS reversed
           FROM wallet_ledger l WHERE l.tenant_id = $1::uuid AND l.id = $2::uuid`,
        [tenantId, originalEntryId],
      )
      const original = entry.rows[0]
      if (!original) throw new OpsWriteError('not_found')
      if (!['TOPUP', 'COMPENSATION', 'USAGE'].includes(original.kind)) throw new OpsWriteError('invalid_input')
      const micros = BigInt(original.amount_micros)
      const remaining = original.reversed ? 0n : micros < 0n ? -micros : micros
      const requested = BigInt(amountMinor ?? '0') * microsPerMinor(walletCurrency ?? '')
      if (requested > remaining) throw new OpsWriteError('invalid_input', 'REVERSAL_EXCEEDS_REMAINING')
      // 数据库只接受一次正好相反的整笔冲正。
      if (requested !== remaining) throw new OpsWriteError('invalid_input', 'PARTIAL_REVERSAL_NOT_SUPPORTED')
      const pending = await tx.query(
        "SELECT 1 FROM staff_action WHERE status = 'PENDING_REVIEW' AND action_type = 'LEDGER_REVERSAL' AND params->>'originalEntryId' = $1",
        [originalEntryId],
      )
      if (pending.rows.length > 0) throw new OpsWriteError('conflict')
    }

    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, params, reason, review_mode, idempotency_key)
       VALUES ($1::uuid, $2::uuid, $3, 'wallet_adjustment', $4, $5::jsonb, $6, 'SECOND_PERSON', $7)
       RETURNING id::text`,
      [staff.staffId, tenantId, WALLET_ACTION_TYPES[actionType], originalEntryId ?? tenantId, JSON.stringify(params), reason, key],
    )
    return { status: 202, body: { status: 'PENDING_REVIEW', reviewId: inserted.rows[0]?.id } }
  })
}

export async function approveWalletAdjustment({ db, staff, body }: OpsWriteContext) {
  const reviewId = uuidField(body.reviewId, 'not_found')
  const reviewReason = textField(body.reviewReason)
  const totpCode = typeof body.totpCode === 'string' ? body.totpCode.trim() : ''
  if (!/^\d{6}$/.test(totpCode)) throw new OpsWriteError('invalid_input', 'INVALID_TOTP_FORMAT')

  const context = { staffId: staff.staffId, reason: reviewReason }
  const actionTypes = Object.values(WALLET_ACTION_TYPES)
  await db.asPlatform(context, async (tx) => {
    const found = await tx.query<{ staff_id: string; status: string }>(
      `SELECT staff_id::text, status FROM staff_action
        WHERE id = $1::uuid AND target_type = 'wallet_adjustment' AND action_type = ANY($2::text[])`,
      [reviewId, actionTypes],
    )
    const pending = found.rows[0]
    if (!pending) throw new OpsWriteError('not_found')
    if (pending.status !== 'PENDING_REVIEW') throw new OpsWriteError('conflict')
    if (pending.staff_id === staff.staffId) throw new OpsWriteError('forbidden', 'SELF_REVIEW_FORBIDDEN')
  })

  const totp = await verifyOpsStaffTotpInDb(db, { staffId: staff.staffId, code: totpCode })
  if (!totp.verified) throw new OpsWriteError('forbidden', 'TOTP_MISMATCH')

  try {
    await db.asPlatform(context, async (tx) => {
      const claimed = await tx.query<{ tenant_id: string; params: WalletActionParams; reason: string }>(
        `UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = $2::uuid, review_note = $3
          WHERE id = $1::uuid AND status = 'PENDING_REVIEW'
         RETURNING tenant_id::text, params, reason`,
        [reviewId, staff.staffId, reviewReason],
      )
      const action = claimed.rows[0]
      if (!action) throw new OpsWriteError('conflict')
      const { tenant_id: tenantId, params } = action
      await tx.query("SELECT set_config('app.staff_action_id', $1, true)", [reviewId])

      if (params.actionType === 'MANUAL_CREDIT') {
        const topup = await tx.query<{ id: string }>(
          `INSERT INTO topup (tenant_id, currency, method, amount_minor, note)
           VALUES ($1::uuid, $2, 'MANUAL', $3::bigint, $4) RETURNING id::text`,
          [tenantId, params.currency, params.amountMinor, action.reason],
        )
        await tx.query("UPDATE topup SET status = 'CREDITED', bank_reference = $2, credited_by = $3::uuid WHERE id = $1::uuid", [
          topup.rows[0]?.id,
          params.externalReferenceId,
          staff.staffId,
        ])
      } else if (params.actionType === 'COMPENSATION_GRANT') {
        await tx.query(
          `INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key)
           VALUES ($1::uuid, $2, $3::bigint, $4, $5::uuid, $6)`,
          [
            tenantId,
            params.currency,
            (BigInt(params.amountMinor ?? '0') * microsPerMinor(params.currency ?? '')).toString(),
            action.reason,
            staff.staffId,
            `staff_action:${reviewId}`,
          ],
        )
      } else if (params.actionType === 'REVERSAL') {
        const posted = await tx.query(
          `INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, reverses_entry_id, reason, staff_id, idempotency_key)
           SELECT tenant_id, currency, 'ADJUSTMENT', -amount_micros, id, $3, $4::uuid, $5
             FROM wallet_ledger WHERE tenant_id = $1::uuid AND id = $2::uuid
           RETURNING id`,
          [tenantId, params.originalEntryId, action.reason, staff.staffId, `staff_action:${reviewId}`],
        )
        if (posted.rows.length !== 1) throw new OpsWriteError('conflict')
      } else {
        await tx.query('UPDATE tenant SET free_limit_monthly_pageviews = $2::bigint WHERE id = $1::uuid', [tenantId, params.quotaCapUnits])
      }
    })
  } catch (error) {
    const pg = error as { code?: string; constraint?: string; message?: string }
    const detail = `${pg.constraint ?? ''} ${pg.message ?? ''}`
    if (detail.includes('topup_bank_reference_once')) throw new OpsWriteError('conflict', 'DUPLICATE_EXTERNAL_REFERENCE')
    if (/wallet_ledger_no_overdraft|balance_gate_balance_not_negative|balance_gate_not_overdrawn/.test(detail)) {
      throw new OpsWriteError('conflict', 'INSUFFICIENT_BALANCE')
    }
    throw error
  }
  return { body: { status: 'EFFECTIVE', reviewId } }
}

/** 只登记“有差异、暂不调账”；第一次的说明保留，不动任何钱。 */
export async function acknowledgeReconciliation({ db, staff, body }: OpsWriteContext, rawId: string) {
  const note = textField(body.note)
  const usageId = uuidField(rawId, 'not_found')
  return db.asPlatform({ staffId: staff.staffId, reason: note }, async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`reconciliation-ack:${usageId}`])
    const usage = await tx.query('SELECT 1 FROM provider_usage_daily WHERE id = $1::uuid', [usageId])
    if (usage.rows.length === 0) throw new OpsWriteError('not_found')
    const done = await tx.query(
      "SELECT 1 FROM audit_log WHERE action = 'metering.reconciliation_acknowledge' AND target_type = 'provider_usage_daily' AND target_id = $1::uuid",
      [usageId],
    )
    if (done.rows.length === 0) {
      await appendOpsAudit(tx, {
        tenantId: null,
        staffId: staff.staffId,
        action: 'metering.reconciliation_acknowledge',
        targetType: 'provider_usage_daily',
        targetId: usageId,
        reason: note,
        metadata: { note },
      })
    }
    return { body: { status: 'VARIANCE_ACKNOWLEDGED_NO_ADJUST' } }
  })
}
