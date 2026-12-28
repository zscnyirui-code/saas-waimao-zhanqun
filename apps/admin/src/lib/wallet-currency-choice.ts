// A5-05: the rules for choosing a wallet currency that cannot be changed later, shared by the server and the browser.
import { WALLET_CURRENCIES, type WalletCurrency } from '@platform/core'

export interface WalletCurrencyOption {
  readonly code: WalletCurrency
  readonly receivable: boolean
  readonly priced: boolean
}

export const isUsableCurrency = (option: WalletCurrencyOption): boolean => option.receivable && option.priced

/** The currency to offer as selected: the preferred one if it can be paid and used, else the first that can; none if none can */
export function preselectedCurrency(options: readonly WalletCurrencyOption[], preferred: WalletCurrency): WalletCurrency | null {
  const usable = options.filter(isUsableCurrency).map((o) => o.code)
  return usable.includes(preferred) ? preferred : (usable[0] ?? null)
}

/** Asked only when the wallet summary says there is no wallet; a failure leaves the form as it was */
export async function fetchUnopenedCurrencyOptions(): Promise<readonly WalletCurrencyOption[] | null> {
  try {
    const res = await fetch('/api/wallet/currency-options', { mode: 'same-origin', cache: 'no-store' })
    return res.ok ? unopenedCurrencyOptions(await res.json()) : null
  } catch {
    return null
  }
}

/** The options in an answer of that route; only a workspace that has no wallet yet has a choice to make */
export function unopenedCurrencyOptions(summary: unknown): readonly WalletCurrencyOption[] | null {
  const body = typeof summary === 'object' && summary !== null ? (summary as { walletOpened?: unknown; currencyOptions?: unknown }) : null
  if (body?.walletOpened !== false || !Array.isArray(body.currencyOptions)) return null
  return body.currencyOptions.filter(
    (o): o is WalletCurrencyOption => WALLET_CURRENCIES.includes(o?.code) && typeof o.receivable === 'boolean' && typeof o.priced === 'boolean',
  )
}
