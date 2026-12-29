// A5-05: the rules for choosing a wallet currency that cannot be changed later, shared by the server and the browser.
import { WALLET_CURRENCIES, type WalletCurrency } from '@platform/core'

export interface WalletCurrencyOption {
  readonly code: WalletCurrency
  readonly receivable: boolean
  readonly priced: boolean
  /** there is no wallet yet and no bank account takes this currency, so no first transfer may be offered in it */
  readonly bankBlocked?: boolean
}

export const isUsableCurrency = (option: WalletCurrencyOption): boolean => option.receivable && option.priced

/** The currency to offer as selected: the preferred one if it can be paid and used, else the first that can; none if none can */
export function preselectedCurrency(options: readonly WalletCurrencyOption[], preferred: WalletCurrency): WalletCurrency | null {
  const usable = options.filter(isUsableCurrency).map((o) => o.code)
  return usable.includes(preferred) ? preferred : (usable[0] ?? null)
}

/** Why a first bank transfer cannot be made in this currency; `payable` are the currencies it can be made in */
export function bankRefusalText(currency: string, payable: readonly string[], locale: 'zh-CN' | 'en'): string {
  if (locale === 'en')
    return payable.length
      ? `There is no receiving account for ${currency}. A wallet can be opened by bank transfer in: ${payable.join(', ')}.`
      : 'No receiving account is set up yet, so a wallet cannot be opened by bank transfer. Contact platform support and do not send money yet.'
  return payable.length
    ? `平台暂无 ${currency} 收款账户。可通过银行转账开户的币种：${payable.join('、')}。`
    : '平台尚未设置收款账户，暂时不能通过银行转账开户。请联系平台客服，暂时不要转账。'
}

/** The sentence beside a disabled transfer button, or null when the transfer may be submitted */
export function bankBlockedReason(options: readonly WalletCurrencyOption[] | null | undefined, currency: string | null, locale: 'zh-CN' | 'en'): string | null {
  const chosen = options?.find((o) => o.code === currency)
  if (!chosen?.bankBlocked) return null
  const payable = (options ?? []).filter((o) => !o.bankBlocked).map((o) => o.code)
  return bankRefusalText(chosen.code, payable, locale)
}

/** The same sentence for a server refusal; null when the answer is another one */
export function serverBankRefusal(body: unknown, currency: string, locale: 'zh-CN' | 'en'): string | null {
  const answer = typeof body === 'object' && body !== null ? (body as { reason?: unknown; payableCurrencies?: unknown }) : null
  if (answer?.reason !== 'no_receiving_account') return null
  return bankRefusalText(currency, Array.isArray(answer.payableCurrencies) ? answer.payableCurrencies.map(String) : [], locale)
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
