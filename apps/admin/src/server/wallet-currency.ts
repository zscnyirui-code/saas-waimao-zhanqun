// A5-05: what a merchant has to know before fixing the wallet currency for good: whether the platform can be paid in
// it (receiving account or online gateway) and whether use can be charged in it (published price, and a rate for non-USD).
import { WALLET_CURRENCIES, type WalletCurrency } from '@platform/core'
import type { Tx } from '@platform/db'

export interface WalletCurrencyOption {
  readonly code: WalletCurrency
  readonly receivable: boolean
  readonly priced: boolean
}

export async function readWalletCurrencyOptions(tx: Tx, options: { readonly onlineGateway?: boolean } = {}): Promise<WalletCurrencyOption[]> {
  const res = await tx.query<{ receiving: string | null; listed: boolean; rated: string[] | null }>(
    `SELECT (SELECT currency FROM platform_receiving_account) AS receiving,
            a5_price_list_in_effect(now()) IS NOT NULL AS listed,
            (SELECT array_agg(DISTINCT quote_currency) FROM fx_rate WHERE effective_date <= current_date) AS rated`,
  )
  const row = res.rows[0]
  return WALLET_CURRENCIES.map((code) => ({
    code,
    receivable: options.onlineGateway === true || row?.receiving === code,
    priced: row?.listed === true && (code === 'USD' || (row.rated ?? []).includes(code)),
  }))
}

/** The currency to offer as selected: the preferred one if it can be paid and used, else the first that can; none if none can */
export function preselectedCurrency(options: readonly WalletCurrencyOption[], preferred: WalletCurrency): WalletCurrency | null {
  const usable = options.filter((o) => o.receivable && o.priced).map((o) => o.code)
  return usable.includes(preferred) ? preferred : (usable[0] ?? null)
}
