// A5-06 (decision 84): a top-up is at least USD 10 or the equivalent. The forms and the server take the amount and the
// wording from here, at the reference rates of the first-fund model.
import type { WalletCurrency } from '@platform/core'
import { formatMinorBigInt, getMinimumTopupMinorBigInt } from '../app/onboarding/first-fund/first-fund-model'

export const isBelowMinimumTopup = (amountMinor: bigint, currency: WalletCurrency): boolean => amountMinor < getMinimumTopupMinorBigInt(currency)

export function minimumTopupText(currency: WalletCurrency, locale: 'zh-CN' | 'en'): string {
  const amount = formatMinorBigInt(getMinimumTopupMinorBigInt(currency), currency, locale)
  return locale === 'en' ? `The minimum top-up is ${amount} (USD 10 or the equivalent).` : `单次最低充值金额为 ${amount}（10 美元或等值）。`
}
