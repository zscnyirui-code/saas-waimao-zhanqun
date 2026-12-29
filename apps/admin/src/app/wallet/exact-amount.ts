import type { EnabledAdminLocale } from '@platform/i18n'
import { parseWalletCurrency } from './transfer-slip/transfer-slip-model'
import { formatWalletLedgerAmount } from './usage-ledger/wallet-live-model'

/** The one display rule for wallet money: every stored digit, so no page rounds a balance up or away from another page */
export function formatExactMicros(micros: bigint | string, locale: EnabledAdminLocale, currency: string | null): string {
  // no wallet currency chosen yet: the figure alone
  if (currency === '') return formatWalletLedgerAmount(BigInt(micros), null, 'en', 'USD').replace('USD ', '')
  return formatWalletLedgerAmount(BigInt(micros), null, locale, parseWalletCurrency(currency))
}
