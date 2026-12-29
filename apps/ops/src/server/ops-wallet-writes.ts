// 钱包人工调账（双人复核 + 复核人本人的动态口令）与计量差异登记。
// 待复核项就是一条 SECOND_PERSON 的 staff_action；批准时在同一事务里落单据，由数据库触发器记钱包流水。

import { WALLET_ADJUSTMENT_ROLES } from '@platform/core'
import {
  getOpsStaffLoginLockStatusInDb,
  recordOpsStaffLoginInDb,
  verifyOpsStaffTotpInDb,
} from '../../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { appendOpsAudit, idempotencyKeyField, type OpsWriteContext, OpsWriteError, textField, uuidField } from './ops-finance-write'

export const WALLET_ACTION_TYPES = {
  MANUAL_CREDIT: 'MANUAL_TOPUP',
  REVERSAL: 'LEDGER_REVERSAL',
  COMPENSATION_GRANT: 'CREDIT_GRANT',
  FREE_QUOTA_CAP_ADJUST: 'FREE_LIMIT_ADJUST',
} as const
type WalletAction = keyof typeof WALLET_ACTION_TYPES

/** R-046: each kind of adjustment has its own roles, for asking, approving and refusing alike */
export const walletActionsFor = (role: string): WalletAction[] =>
  (Object.keys(WALLET_ACTION_TYPES) as WalletAction[]).filter((action) => (WALLET_ADJUSTMENT_ROLES[action] as readonly string[]).includes(role))
function requireActionRole(role: string, stored: string): void {
  if (!walletActionsFor(role).some((action) => WALLET_ACTION_TYPES[action] === stored)) throw new OpsWriteError('forbidden')
}

export interface WalletActionParams {
  readonly actionType: WalletAction
  readonly currency: string | null
  readonly amountMinor: string | null
  /** Instead of amountMinor, for a compensation or a reversal finer than the minor unit (the ledger stores micros) */
  readonly amountMicros?: string
  readonly quotaCapUnits: string | null
  readonly externalReferenceId: string | null
  readonly originalEntryId: string | null
  /** 员工填写的理由。放在 params 里：staff_action 的审计行挂在租户名下，只能带固定文字。 */
  readonly reason: string
}

// 写到租户名下的审计行只用这些固定文字。
const SUBMIT_NOTE = '运营台钱包调账：提交复核'
const APPROVE_NOTE = '运营台钱包调账：第二人批准'
const CLOSE_NOTE = '运营台钱包调账：撤回或驳回'
const REFUND_RETURNED = 'Refund transfer failed, amount returned / 退款转账失败，金额退回'

export function microsPerMinor(currency: string): bigint {
  return currency === 'VND' ? 1_000_000n : 10_000n
}

const POSITIVE_INTEGER_RE = /^[1-9]\d{0,14}$/
// a top-up is stored in minor units; these two post to the ledger in micros
const MICRO_ACTIONS: ReadonlySet<string> = new Set(['COMPENSATION_GRANT', 'REVERSAL'])

/** refundEntry: only the refund panel may ask to reverse a REFUND entry (a transfer that failed or came back). */
export async function submitWalletAdjustment({ db, staff, body }: OpsWriteContext, { refundEntry = false } = {}) {
  const actionType = body.actionType as WalletAction
  if (typeof body.actionType !== 'string' || !Object.hasOwn(WALLET_ACTION_TYPES, actionType)) throw new OpsWriteError('invalid_input')
  requireActionRole(staff.staffRole, WALLET_ACTION_TYPES[actionType])
  const tenantId = uuidField(body.tenantId)
  const reason = textField(body.reason)
  const key = idempotencyKeyField(body.idempotencyKey)

  const isCap = actionType === 'FREE_QUOTA_CAP_ADJUST'
  let amountMinor: string | null = null
  let quotaCapUnits: string | null = null
  let amountMicros: string | undefined
  if (isCap) {
    if (typeof body.quotaCapUnits !== 'string' || !/^\d{1,15}$/.test(body.quotaCapUnits)) throw new OpsWriteError('invalid_input')
    quotaCapUnits = BigInt(body.quotaCapUnits).toString()
  } else if (body.amountMicros !== undefined) {
    if (!MICRO_ACTIONS.has(actionType) || body.amountMinor !== undefined) throw new OpsWriteError('invalid_input')
    if (typeof body.amountMicros !== 'string' || !POSITIVE_INTEGER_RE.test(body.amountMicros)) throw new OpsWriteError('invalid_input')
    amountMicros = body.amountMicros
  } else {
    if (typeof body.amountMinor !== 'string' || !POSITIVE_INTEGER_RE.test(body.amountMinor)) throw new OpsWriteError('invalid_input')
    amountMinor = body.amountMinor
  }
  const externalReferenceId = actionType === 'MANUAL_CREDIT' ? textField(body.externalReferenceId, 1, 100) : null
  const originalEntryId = actionType === 'REVERSAL' ? uuidField(body.originalEntryId) : null

  return db.asPlatform({ staffId: staff.staffId, reason: SUBMIT_NOTE }, async (tx) => {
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
      ...(amountMicros ? { amountMicros } : {}),
      quotaCapUnits,
      externalReferenceId,
      originalEntryId,
      reason,
    }

    // 同一幂等键：同一个人发同样的内容算同一条，否则拒绝。
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`wallet-adjustment:${key}`])
    const existing = await tx.query<{ id: string; status: string; staff_id: string; tenant_id: string; params: WalletActionParams }>(
      'SELECT id::text, status, staff_id::text, tenant_id::text, params FROM staff_action WHERE idempotency_key = $1',
      [key],
    )
    const same = existing.rows[0]
    if (same) {
      const identical =
        same.status !== 'REVOKED' &&
        same.staff_id === staff.staffId &&
        same.tenant_id === tenantId &&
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
      // two requests for one entry queue here, so the second sees the first
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`wallet-reversal:${originalEntryId}`])
      const entry = await tx.query<{ kind: string; amount_micros: string; reversed: boolean }>(
        `SELECT l.kind, l.amount_micros::text,
                EXISTS (SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_entry_id = l.id) AS reversed
           FROM wallet_ledger l WHERE l.tenant_id = $1::uuid AND l.id = $2::uuid`,
        [tenantId, originalEntryId],
      )
      const original = entry.rows[0]
      if (!original) throw new OpsWriteError('not_found')
      if (original.kind === 'REFUND' && refundEntry) {
        // recording the transfer takes the same row lock, so of the two one sees the other
        const request = await tx.query<{ status: string }>(
          `SELECT f.status FROM refund_request f JOIN wallet_ledger l ON l.tenant_id = f.tenant_id AND l.refund_request_id = f.id
            WHERE l.tenant_id = $1::uuid AND l.id = $2::uuid FOR UPDATE OF f`,
          [tenantId, originalEntryId],
        )
        if (request.rows[0]?.status !== 'APPROVED' && request.rows[0]?.status !== 'PAID') throw new OpsWriteError('conflict')
      }
      if (!['TOPUP', 'COMPENSATION', 'USAGE', ...(refundEntry ? ['REFUND'] : [])].includes(original.kind)) throw new OpsWriteError('invalid_input')
      const micros = BigInt(original.amount_micros)
      const remaining = original.reversed ? 0n : micros < 0n ? -micros : micros
      const requested = amountMicros ? BigInt(amountMicros) : BigInt(amountMinor ?? '0') * microsPerMinor(walletCurrency ?? '')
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
      [staff.staffId, tenantId, WALLET_ACTION_TYPES[actionType], originalEntryId ?? tenantId, JSON.stringify(params), SUBMIT_NOTE, key],
    )
    return { status: 202, body: { status: 'PENDING_REVIEW', reviewId: inserted.rows[0]?.id } }
  })
}

/** 与员工登录共用锁定窗口：错码与重放的码计数，15 分钟内 5 次即锁；没有启用验证器的直接拒绝、不计数。 */
export async function verifyApprovalCode(db: OpsWriteContext['db'], staff: OpsWriteContext['staff'], code: string): Promise<void> {
  const failure = { staffId: staff.staffId, email: staff.email, event: 'MFA_FAILED', method: 'TOTP' } as const
  const lock = await getOpsStaffLoginLockStatusInDb(db, { staffId: staff.staffId })
  if (lock.locked) {
    await recordOpsStaffLoginInDb(db, { ...failure, failureReason: 'locked_15m' })
    throw new OpsWriteError('forbidden', 'TOTP_LOCKED')
  }
  const totp = await verifyOpsStaffTotpInDb(db, { staffId: staff.staffId, code })
  if (totp.verified) return
  if (totp.reason === 'factor_not_enrolled') throw new OpsWriteError('forbidden', 'TOTP_MISMATCH')
  const after = await recordOpsStaffLoginInDb(db, {
    ...failure,
    failureReason: totp.reason === 'replayed_code' ? 'replayed_totp_code' : 'wrong_totp_code',
  })
  throw new OpsWriteError('forbidden', after.locked ? 'TOTP_LOCKED' : 'TOTP_MISMATCH')
}

export async function approveWalletAdjustment({ db, staff, body }: OpsWriteContext) {
  const reviewId = uuidField(body.reviewId, 'not_found')
  const reviewReason = textField(body.reviewReason)
  const totpCode = typeof body.totpCode === 'string' ? body.totpCode.trim() : ''
  if (!/^\d{6}$/.test(totpCode)) throw new OpsWriteError('invalid_input', 'INVALID_TOTP_FORMAT')

  const context = { staffId: staff.staffId, reason: APPROVE_NOTE }
  const actionTypes = Object.values(WALLET_ACTION_TYPES)
  await db.asPlatform(context, async (tx) => {
    const found = await tx.query<{ staff_id: string; status: string; action_type: string }>(
      `SELECT staff_id::text, status, action_type FROM staff_action
        WHERE id = $1::uuid AND target_type = 'wallet_adjustment' AND action_type = ANY($2::text[])`,
      [reviewId, actionTypes],
    )
    const pending = found.rows[0]
    if (!pending) throw new OpsWriteError('not_found')
    requireActionRole(staff.staffRole, pending.action_type)
    if (pending.status !== 'PENDING_REVIEW') throw new OpsWriteError('conflict')
    if (pending.staff_id === staff.staffId) throw new OpsWriteError('forbidden', 'SELF_REVIEW_FORBIDDEN')
  })

  await verifyApprovalCode(db, staff, totpCode)

  let balanceAfterMinor: string | null = null
  try {
    await db.asPlatform(context, async (tx) => {
      const claimed = await tx.query<{ tenant_id: string; params: WalletActionParams }>(
        `UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = $2::uuid, review_note = $3
          WHERE id = $1::uuid AND status = 'PENDING_REVIEW'
         RETURNING tenant_id::text, params`,
        [reviewId, staff.staffId, APPROVE_NOTE],
      )
      const action = claimed.rows[0]
      if (!action) throw new OpsWriteError('conflict')
      const { tenant_id: tenantId, params } = action
      await tx.query("SELECT set_config('app.staff_action_id', $1, true)", [reviewId])
      // 复核意见是内部文字：另记一条不挂租户的审计。
      await appendOpsAudit(tx, {
        tenantId: null,
        staffId: staff.staffId,
        action: 'wallet.adjustment_review',
        targetType: 'staff_action',
        targetId: reviewId,
        reason: reviewReason,
        metadata: { note: reviewReason, tenantId },
      })

      if (params.actionType === 'MANUAL_CREDIT') {
        const topup = await tx.query<{ id: string }>(
          `INSERT INTO topup (tenant_id, currency, method, amount_minor, note)
           VALUES ($1::uuid, $2, 'MANUAL', $3::bigint, $4) RETURNING id::text`,
          [tenantId, params.currency, params.amountMinor, params.reason],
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
            params.amountMicros ?? (BigInt(params.amountMinor ?? '0') * microsPerMinor(params.currency ?? '')).toString(),
            params.reason,
            staff.staffId,
            `staff_action:${reviewId}`,
          ],
        )
      } else if (params.actionType === 'REVERSAL') {
        const original = await tx.query<{ refund_request_id: string | null }>(
          'SELECT refund_request_id::text FROM wallet_ledger WHERE tenant_id = $1::uuid AND id = $2::uuid',
          [tenantId, params.originalEntryId],
        )
        const refundId = original.rows[0]?.refund_request_id
        const posted = await tx.query(
          `INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, reverses_entry_id, reason, staff_id, idempotency_key)
           SELECT tenant_id, currency, 'ADJUSTMENT', -amount_micros, id, $3, $4::uuid, $5
             FROM wallet_ledger WHERE tenant_id = $1::uuid AND id = $2::uuid
           RETURNING id`,
          // the merchant reads the ledger reason: for a returned refund it is fixed text, not what staff wrote
          [tenantId, params.originalEntryId, refundId ? REFUND_RETURNED : params.reason, staff.staffId, `staff_action:${reviewId}`],
        )
        if (posted.rows.length !== 1) throw new OpsWriteError('conflict')
        if (refundId) {
          await tx.query(`SELECT a6_emit($1::uuid, 'refund_request.decided', $2, $3::jsonb, ARRAY['wallet.manage'])`, [
            tenantId,
            `refund_request.decided:${refundId}:failed`,
            JSON.stringify({ request_id: refundId, result: 'FAILED' }),
          ])
        }
      } else {
        await tx.query('UPDATE tenant SET free_limit_monthly_pageviews = $2::bigint WHERE id = $1::uuid', [tenantId, params.quotaCapUnits])
      }
      if (params.actionType !== 'FREE_QUOTA_CAP_ADJUST') {
        // 过账触发器锁着该租户的余额行到事务结束，最后一条流水就是刚记的这条。
        const posted = await tx.query<{ balance: string }>(
          'SELECT balance_after_micros::text AS balance FROM wallet_ledger WHERE tenant_id = $1::uuid ORDER BY seq DESC LIMIT 1',
          [tenantId],
        )
        const balance = posted.rows[0]?.balance
        if (balance) balanceAfterMinor = (BigInt(balance) / microsPerMinor(params.currency ?? '')).toString()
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
  return { body: { status: 'EFFECTIVE', reviewId, balanceAfterMinor } }
}

/** The requester withdraws, or another staff member refuses, a request that is still waiting. It can never be executed afterwards. */
export async function closeWalletAdjustment({ db, staff, body }: OpsWriteContext) {
  const reviewId = uuidField(body.reviewId, 'not_found')
  const reviewReason = textField(body.reviewReason)
  // the row's own audit sits under the tenant, so it carries fixed text; the staff member's words are kept separately
  return db.asPlatform({ staffId: staff.staffId, reason: CLOSE_NOTE }, async (tx) => {
    const found = await tx.query<{ staff_id: string; tenant_id: string; action_type: string }>(
      `SELECT staff_id::text, tenant_id::text, action_type FROM staff_action
        WHERE id = $1::uuid AND target_type = 'wallet_adjustment' AND action_type = ANY($2::text[])`,
      [reviewId, Object.values(WALLET_ACTION_TYPES)],
    )
    const request = found.rows[0]
    if (!request) throw new OpsWriteError('not_found')
    // whoever asked may always take their own request back
    if (request.staff_id !== staff.staffId) requireActionRole(staff.staffRole, request.action_type)
    const closed = await tx.query(
      `UPDATE staff_action SET status = 'REVOKED', revoked_by = $2::uuid, revoke_reason = $3
        WHERE id = $1::uuid AND status = 'PENDING_REVIEW'
       RETURNING id`,
      [reviewId, staff.staffId, CLOSE_NOTE],
    )
    if (closed.rows.length !== 1) throw new OpsWriteError('conflict')
    const decision = request.staff_id === staff.staffId ? 'withdrawn' : 'refused'
    await appendOpsAudit(tx, {
      tenantId: null,
      staffId: staff.staffId,
      action: 'wallet.adjustment_close',
      targetType: 'staff_action',
      targetId: reviewId,
      reason: reviewReason,
      metadata: { note: reviewReason, tenantId: request.tenant_id, decision },
    })
    return { body: { status: 'REVOKED', reviewId, decision } }
  })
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
