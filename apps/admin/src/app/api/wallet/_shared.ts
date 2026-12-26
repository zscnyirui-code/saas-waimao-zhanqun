// A5 / ADM-WALLET-REFUND-INVOICE-API 钱包路由共享真库查询与权限/脱敏辅助（严格遵循 0151/0152/0140 行级安全与零裸 UUID 暴露）。
import { AppError } from '@platform/core'
import type { Tx } from '@platform/db'
import type { AdminSession } from '@/server/session'
import { WALLET_READ_ROLES, WALLET_WRITE_ROLES } from '@/server/wallet-roles'

export const WALLET_CURRENCIES = ['USD', 'MYR', 'SGD', 'VND', 'CNY'] as const
export type SupportedWalletCurrency = (typeof WALLET_CURRENCIES)[number]

/** Filing a charge dispute is acting on the wallet: owner and finance only (spec 00, 5.2). */
export const canDisputeCharge = (role: string): boolean => role === 'OWNER' || role === 'FINANCE'

export const canWriteWalletFinance = (role: string): boolean => WALLET_WRITE_ROLES.has(role)

export function toShortWalletCode(rawUuid: string, prefix: string): string {
  const cleanPrefix = prefix.trim().toUpperCase()
  const compact = String(rawUuid ?? '')
    .replaceAll('-', '')
    .toUpperCase()
  if (compact.length >= 8) {
    return `${cleanPrefix}-${compact.slice(0, 4)}${compact.slice(-4)}`
  }
  return `${cleanPrefix}-00000000`
}

export function toBigIntSafe(raw: string | number | bigint | null | undefined): bigint {
  if (typeof raw === 'bigint') return raw
  if (typeof raw === 'number' && Number.isFinite(raw)) return BigInt(Math.trunc(raw))
  if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) return BigInt(raw.trim())
  return 0n
}

export function toIsoString(val: Date | string | null | undefined): string {
  if (val instanceof Date) return val.toISOString()
  if (typeof val === 'string' && val.trim().length > 0) {
    const parsed = new Date(val)
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
  }
  return new Date().toISOString()
}

/** Any active member: for metered work (an AI draft, a publish) that a role without the wallet still does and is charged for */
export async function requireActiveMemberRole(tx: Tx, session: AdminSession): Promise<string> {
  const res = await tx.query<{ role: string }>(
    `SELECT m.role
       FROM membership m
       JOIN tenant t ON t.id = m.tenant_id
      WHERE m.tenant_id = $1::uuid
        AND m.user_id = $2::uuid
        AND m.status = 'ACTIVE'
        AND t.status IN ('ONBOARDING', 'ACTIVE')`,
    [session.tenantId, session.userId],
  )
  const role = res.rows[0]?.role
  if (!role) {
    throw new AppError('forbidden', 'Active tenant membership required')
  }
  return role
}

export async function requireActiveWalletMemberRole(tx: Tx, session: AdminSession, options?: { readonly requireFinanceWrite?: boolean }): Promise<string> {
  const role = await requireActiveMemberRole(tx, session)
  // Editor (an agency's role too), sales and viewer have no wallet; admin reads it but changes nothing
  if (!WALLET_READ_ROLES.has(role)) {
    throw new AppError('forbidden', 'This role has no wallet access')
  }
  if (options?.requireFinanceWrite && !WALLET_WRITE_ROLES.has(role)) {
    throw new AppError('forbidden', 'Finance or Owner role required')
  }
  return role
}

/** Opens the wallet on first use and locks its row. The currency is fixed once the wallet exists. */
export async function openOrLockWallet(tx: Tx, session: AdminSession, currency: SupportedWalletCurrency): Promise<void> {
  await tx.query('INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1::uuid, $2, $3::uuid) ON CONFLICT (tenant_id) DO NOTHING', [
    session.tenantId,
    currency,
    session.userId,
  ])
  const res = await tx.query<{ currency: string }>('SELECT currency FROM wallet WHERE tenant_id = $1::uuid FOR UPDATE', [session.tenantId])
  if (res.rows[0]?.currency !== currency) throw new AppError('conflict', `Wallet currency is locked to ${res.rows[0]?.currency}`)
}

export interface WalletFinancialSnapshot {
  readonly walletOpened: boolean
  readonly currency: SupportedWalletCurrency | null
  readonly remittanceCode: string | null
  readonly autoTopupEnabled: boolean
  readonly balanceMicros: bigint | null
  readonly heldMicros: bigint | null
  readonly availableMicros: bigint | null
  readonly monthlySpendMicros: bigint | null
  readonly nonRefundableGrantMicros: bigint | null
  readonly refundableMicros: bigint | null
  /** Sandbox credit still unspent: test top-ups minus test charges */
  readonly sandboxMicros: bigint | null
  readonly invoiceCountThisMonth: number
}

export async function readWalletFinancialSnapshotInTx(tx: Tx, tenantId: string): Promise<WalletFinancialSnapshot> {
  const walletRes = await tx.query<{
    currency: SupportedWalletCurrency
    remittance_code: string
    auto_topup_enabled: boolean
    balance_micros: string
    held_micros: string
    available_micros: string
  }>(
    `SELECT
       w.currency,
       w.remittance_code,
       w.auto_topup_enabled,
       b.balance_micros::text AS balance_micros,
       b.held_micros::text AS held_micros,
       b.available_micros::text AS available_micros
       FROM wallet w
       JOIN balance_gate b ON b.tenant_id = w.tenant_id
      WHERE w.tenant_id = $1::uuid
      LIMIT 1`,
    [tenantId],
  )

  const invCountRes = await tx.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
       FROM invoice_ref
      WHERE tenant_id = $1::uuid
        AND voided_at IS NULL
        AND issued_at >= (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`,
    [tenantId],
  )
  const invoiceCountThisMonth = invCountRes.rows[0]?.cnt ?? 0

  const wRow = walletRes.rows[0]
  if (!wRow) {
    return {
      walletOpened: false,
      currency: null,
      remittanceCode: null,
      autoTopupEnabled: false,
      balanceMicros: null,
      heldMicros: null,
      availableMicros: null,
      monthlySpendMicros: null,
      nonRefundableGrantMicros: null,
      refundableMicros: null,
      sandboxMicros: null,
      invoiceCountThisMonth,
    }
  }

  const ledgerAgg = await tx.query<{
    topped_up_micros: string
    sandbox_micros: string
    refunded_micros: string
    monthly_spend_micros: string
  }>(
    `SELECT
       COALESCE(sum(l.amount_micros) FILTER (WHERE l.kind = 'TOPUP' AND NOT s.sandbox), 0)::text AS topped_up_micros,
       COALESCE(sum(l.amount_micros) FILTER (WHERE s.sandbox), 0)::text AS sandbox_micros,
       COALESCE(-sum(l.amount_micros) FILTER (WHERE l.kind = 'REFUND'), 0)::text AS refunded_micros,
       COALESCE(-sum(l.amount_micros) FILTER (
         WHERE l.kind = 'USAGE'
           AND l.created_at >= (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
       ), 0)::text AS monthly_spend_micros
       FROM wallet_ledger l
       CROSS JOIN LATERAL (
         SELECT EXISTS (
           SELECT 1 FROM topup t WHERE t.tenant_id = l.tenant_id AND t.id = l.topup_id AND t.provider IN ('sandbox', 'airwallex_sandbox')
         ) OR EXISTS (
           SELECT 1 FROM usage_charge u WHERE u.tenant_id = l.tenant_id AND u.id = l.usage_charge_id AND u.task_key = 'sandbox.test_charge'
         ) AS sandbox
       ) s
      WHERE l.tenant_id = $1::uuid
        AND l.kind IN ('TOPUP', 'REFUND', 'USAGE')
        AND NOT EXISTS (
          SELECT 1
            FROM wallet_ledger r
           WHERE r.tenant_id = l.tenant_id
             AND r.reverses_entry_id = l.id
        )`,
    [tenantId],
  )

  const grantRes = await tx.query<{ grant_micros: string }>(
    `SELECT COALESCE(sum(amount_micros), 0)::text AS grant_micros
       FROM credit_grant
      WHERE tenant_id = $1::uuid`,
    [tenantId],
  )

  const openRefundRes = await tx.query<{ pending_refund_micros: string }>(
    `SELECT COALESCE(sum(requested_micros), 0)::text AS pending_refund_micros
       FROM refund_request
      WHERE tenant_id = $1::uuid
        AND status = 'REQUESTED'`,
    [tenantId],
  )

  const balanceMicros = toBigIntSafe(wRow.balance_micros)
  const heldMicros = toBigIntSafe(wRow.held_micros)
  const availableMicros = toBigIntSafe(wRow.available_micros)
  const monthlySpendMicros = toBigIntSafe(ledgerAgg.rows[0]?.monthly_spend_micros)
  const nonRefundableGrantMicros = toBigIntSafe(grantRes.rows[0]?.grant_micros)

  const toppedUpMicros = toBigIntSafe(ledgerAgg.rows[0]?.topped_up_micros)
  const refundedMicros = toBigIntSafe(ledgerAgg.rows[0]?.refunded_micros)
  const openRequestedMicros = toBigIntSafe(openRefundRes.rows[0]?.pending_refund_micros)
  const netTopupCeiling = toppedUpMicros - refundedMicros - openRequestedMicros
  const clampedNetTopup = netTopupCeiling > 0n ? netTopupCeiling : 0n
  // Sandbox credit was never paid for: leave it out of both sides so it cannot raise the refundable amount.
  const sandboxMicros = toBigIntSafe(ledgerAgg.rows[0]?.sandbox_micros)
  const paidAvailable = availableMicros - sandboxMicros
  const clampedAvailable = paidAvailable > 0n ? paidAvailable : 0n
  const refundableMicros = clampedAvailable < clampedNetTopup ? clampedAvailable : clampedNetTopup

  return {
    walletOpened: true,
    currency: wRow.currency,
    remittanceCode: wRow.remittance_code,
    autoTopupEnabled: wRow.auto_topup_enabled,
    balanceMicros,
    heldMicros,
    availableMicros,
    monthlySpendMicros,
    nonRefundableGrantMicros,
    refundableMicros,
    sandboxMicros,
    invoiceCountThisMonth,
  }
}

// VND is a 0-decimal currency (1 VND = 1,000,000 micros); USD/MYR/SGD/CNY are 2-decimal (1 cent = 10,000 micros).
export function microsPerMinorUnit(currency: string | null | undefined): bigint {
  return String(currency ?? '')
    .trim()
    .toUpperCase() === 'VND'
    ? 1_000_000n
    : 10_000n
}

const DISPUTE_TICKETS = `FROM ticket k WHERE k.tenant_id = u.tenant_id AND k.category = 'BILLING_DISPUTE' AND k.context->>'usageChargeId' = u.id::text`

/** 扣费行 usage_charge u 现在的结果：已冲正退回、争议处理中、已结案未冲正、已结算。各钱包页用同一口径。 */
export const USAGE_CHARGE_STATE_SQL = `CASE
  WHEN EXISTS (SELECT 1 FROM wallet_ledger l JOIN wallet_ledger r ON r.tenant_id = l.tenant_id AND r.reverses_entry_id = l.id
                WHERE l.tenant_id = u.tenant_id AND l.kind = 'USAGE' AND (l.usage_charge_id = u.id OR l.hold_id = u.hold_id)) THEN 'REFUNDED'
  WHEN EXISTS (SELECT 1 ${DISPUTE_TICKETS} AND k.status IN ('OPEN', 'WAITING_CUSTOMER')) THEN 'DISPUTED'
  WHEN EXISTS (SELECT 1 ${DISPUTE_TICKETS}) THEN 'DECLINED'
  ELSE 'SETTLED' END`

/** 运营对这笔扣费争议的最新回复 */
export const USAGE_CHARGE_REPLY_SQL = `(SELECT g.body FROM ticket k JOIN ticket_message g ON g.tenant_id = k.tenant_id AND g.ticket_id = k.id
   WHERE k.tenant_id = u.tenant_id AND k.category = 'BILLING_DISPUTE' AND k.context->>'usageChargeId' = u.id::text AND g.author_type = 'STAFF'
   ORDER BY g.created_at DESC, g.id LIMIT 1)`
