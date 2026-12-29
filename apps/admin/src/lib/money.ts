import { formatMinorMoney } from '@/app/quotes/editor/[quoteId]/quote-editor-model'

/**
 * A price on a merchant screen, from minor units: the currency code, grouped, the currency's own decimals,
 * the minus first (-USD 12,500.00). Both languages: the locked payment and approval screen tests read codes.
 */
export function merchantMoney(minor: bigint | number | string, currency: string): string {
  if (!/^-?\d+$/.test(String(minor).trim())) return `${currency} —`
  if (currency.trim()) return formatMinorMoney(BigInt(minor), currency, 'en')
  // no currency chosen: the two usual decimals and no code, never somebody else's
  return formatMinorMoney(BigInt(minor), 'USD', 'en').replace('USD ', '')
}
