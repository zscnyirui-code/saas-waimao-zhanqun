// The workspace's own refund, dispute and invoice requests with their current status, read from the rows that exist.
import { money, toMajorString } from '@platform/core'
import type { Tx } from '@platform/db'
import { microsPerMinorUnit, type SupportedWalletCurrency, toIsoString, toShortWalletCode } from './_shared'

export interface WalletOwnRequest {
  readonly number: string
  readonly kind: 'REFUND' | 'DISPUTE' | 'INVOICE'
  readonly submittedAt: string
  /** Money the request is about; an invoice application states a scope in words instead. */
  readonly amountDisplay: string | null
  readonly detail: string | null
  readonly status: string
  /** What an approved refund came to: kept as payment fee, and transferred to the merchant. */
  readonly decided?: { readonly fee: string; readonly transfer: string }
}

const major = (minor: bigint, currency: string) => `${currency} ${toMajorString(money(Number(minor), currency as SupportedWalletCurrency))}`
const fromMicros = (micros: string, currency: string) => major(BigInt(micros) / microsPerMinorUnit(currency as SupportedWalletCurrency), currency)

export async function readWalletOwnRequestsInTx(tx: Tx, tenantId: string): Promise<WalletOwnRequest[]> {
  const refunds = await tx.query<{
    id: string
    created_at: Date | string
    currency: string
    requested_micros: string
    status: string
    decision_note: string | null
    approved_micros: string | null
    fee_minor: string | null
    payout_minor: string | null
  }>(
    `SELECT id, created_at, currency, requested_micros::text AS requested_micros, status, decision_note,
            approved_micros::text AS approved_micros, fee_minor::text AS fee_minor, payout_minor::text AS payout_minor
       FROM refund_request
      WHERE tenant_id = $1::uuid
      ORDER BY created_at DESC, id
      LIMIT 50`,
    [tenantId],
  )
  const tickets = await tx.query<{
    id: string
    created_at: Date | string
    category: string
    status: string
    context: Record<string, string | undefined>
  }>(
    `SELECT id, created_at, category, status, context
       FROM ticket
      WHERE tenant_id = $1::uuid
        AND (category = 'BILLING_DISPUTE' OR (category = 'PAYMENT' AND context->>'requestKind' = 'WALLET_INVOICE_APPLICATION'))
      ORDER BY created_at DESC, id
      LIMIT 50`,
    [tenantId],
  )

  const rows: WalletOwnRequest[] = refunds.rows.map((r) => ({
    number: toShortWalletCode(r.id, 'RFD'),
    kind: 'REFUND',
    submittedAt: toIsoString(r.created_at),
    // once decided, the amount taken from the wallet, which can be less than was asked
    amountDisplay: fromMicros(r.approved_micros ?? r.requested_micros, r.currency),
    detail: r.decision_note,
    status: r.status,
    ...(r.status === 'APPROVED' || r.status === 'PAID'
      ? { decided: { fee: major(BigInt(r.fee_minor ?? '0'), r.currency), transfer: major(BigInt(r.payout_minor ?? '0'), r.currency) } }
      : {}),
  }))
  for (const t of tickets.rows) {
    const c = t.context
    const invoice = t.category === 'PAYMENT'
    // the same numbers the receipts showed: DSP from the dispute page (it names a charge reference), TCK from a usage line
    const prefix = invoice ? 'INV-REG' : c.chargeRef ? 'DSP' : 'TCK'
    let amountDisplay: string | null = null
    if (!invoice && c.currency) {
      if (c.amountMicros && /^\d+$/.test(c.amountMicros)) amountDisplay = fromMicros(c.amountMicros, c.currency)
      else if (c.amountMinor && /^\d+$/.test(c.amountMinor)) amountDisplay = major(BigInt(c.amountMinor), c.currency)
    }
    rows.push({
      number: toShortWalletCode(t.id, prefix),
      kind: invoice ? 'INVOICE' : 'DISPUTE',
      submittedAt: toIsoString(t.created_at),
      amountDisplay,
      detail: invoice ? (c.amountRangeNote ?? null) : null,
      status: t.status,
    })
  }
  return rows.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
}
