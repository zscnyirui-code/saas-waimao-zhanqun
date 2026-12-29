// A5-05: what a merchant has to know before fixing the wallet currency for good: whether the platform can be paid in
// it (receiving account or online gateway) and whether use can be charged in it (published price, and a rate for non-USD).
import { WALLET_CURRENCIES, type WalletCurrency } from '@platform/core'
import type { Tx } from '@platform/db'
import type { WalletCurrencyOption } from '../lib/wallet-currency-choice'

export { preselectedCurrency, type WalletCurrencyOption } from '../lib/wallet-currency-choice'

export async function readWalletCurrencyOptions(tx: Tx, options: { readonly onlineGateway?: boolean } = {}): Promise<WalletCurrencyOption[]> {
  const res = await tx.query<{ receiving: string | null; listed: boolean; rated: string[] | null; opened: boolean }>(
    `SELECT (SELECT currency FROM platform_receiving_account) AS receiving,
            EXISTS (SELECT 1 FROM wallet WHERE tenant_id = app_tenant_id()) AS opened,
            a5_price_list_in_effect(now()) IS NOT NULL AS listed,
            (SELECT array_agg(DISTINCT quote_currency) FROM fx_rate WHERE effective_date <= current_date) AS rated`,
  )
  const row = res.rows[0]
  return WALLET_CURRENCIES.map((code) => ({
    code,
    receivable: options.onlineGateway === true || row?.receiving === code,
    priced: row?.listed === true && (code === 'USD' || (row.rated ?? []).includes(code)),
    bankBlocked: row?.opened !== true && row?.receiving !== code,
  }))
}

/**
 * For a first wallet opened by bank transfer: the currencies to offer instead, when the platform has an account in others
 * only. With no account at all this is null and the transfer is taken (the forms do not offer it).
 */
export async function payableInsteadOf(tx: Tx, currency: WalletCurrency): Promise<WalletCurrency[] | null> {
  const payable = (await readWalletCurrencyOptions(tx)).filter((o) => !o.bankBlocked).map((o) => o.code)
  return payable.length > 0 && !payable.includes(currency) ? payable : null
}
