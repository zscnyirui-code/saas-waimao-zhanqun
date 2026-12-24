import type { Tx } from '@platform/db'
import { microsPerMinorUnit, toBigIntSafe, toIsoString, toShortWalletCode } from './_shared'

interface WalletAutoTopupRow {
  id: string
  currency: string
  auto_topup_enabled: boolean
  auto_topup_threshold_micros: string | null
  auto_topup_amount_minor: string | null
  auto_topup_monthly_cap_minor: string | null
  has_payment_ref: boolean
  updated_at: Date | string
}

export async function readAutoTopupState(tx: Tx, tenantId: string) {
  const walletRes = await tx.query<WalletAutoTopupRow>(
    `SELECT
       id,
       currency,
       auto_topup_enabled,
       auto_topup_threshold_micros::text AS auto_topup_threshold_micros,
       auto_topup_amount_minor::text AS auto_topup_amount_minor,
       auto_topup_monthly_cap_minor::text AS auto_topup_monthly_cap_minor,
       (auto_topup_payment_ref_enc IS NOT NULL) AS has_payment_ref,
       updated_at
       FROM wallet
      WHERE tenant_id = $1::uuid
      LIMIT 1`,
    [tenantId],
  )
  const wRow = walletRes.rows[0]
  if (!wRow) {
    return {
      walletOpened: false,
      currency: null as string | null,
      enabled: false,
      triggerThresholdCents: 0,
      singleTopupCents: 0,
      monthlyCapCents: 0,
      triggerBelowMinor: '0',
      rechargeAmountMinor: '0',
      monthlyAutoCapMinor: '0',
      monthlyUsedCents: 0,
      monthAutoTopupUsedMinor: '0',
      autoTopupId: null,
      monthlyCapReached: false,
      debitChannelConnected: false,
      updatedAt: null as string | null,
    }
  }

  const factor = microsPerMinorUnit(wRow.currency)
  const usedRes = await tx.query<{ used_minor: string }>(
    `SELECT COALESCE(SUM(amount_minor), 0)::text AS used_minor
       FROM topup
      WHERE tenant_id = $1::uuid
        AND is_auto = true
        AND status = 'CREDITED'
        AND credited_at >= (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`,
    [tenantId],
  )
  const monthlyUsedMinor = toBigIntSafe(usedRes.rows[0]?.used_minor)
  const monthlyUsedCents = Number(monthlyUsedMinor)
  const triggerThresholdCents = Number(toBigIntSafe(wRow.auto_topup_threshold_micros) / factor)
  const singleTopupCents = Number(toBigIntSafe(wRow.auto_topup_amount_minor))
  const monthlyCapCents = Number(toBigIntSafe(wRow.auto_topup_monthly_cap_minor))

  return {
    walletOpened: true,
    currency: wRow.currency,
    enabled: wRow.auto_topup_enabled,
    triggerThresholdCents,
    singleTopupCents,
    monthlyCapCents,
    triggerBelowMinor: String(triggerThresholdCents),
    rechargeAmountMinor: String(singleTopupCents),
    monthlyAutoCapMinor: String(monthlyCapCents),
    monthlyUsedCents,
    monthAutoTopupUsedMinor: monthlyUsedMinor.toString(),
    autoTopupId: wRow.id ? toShortWalletCode(wRow.id, 'ATP') : null,
    monthlyCapReached: monthlyCapCents > 0 && monthlyUsedCents >= monthlyCapCents,
    debitChannelConnected: wRow.has_payment_ref,
    updatedAt: toIsoString(wRow.updated_at),
  }
}
