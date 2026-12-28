// A5-06: the platform's own bank account, saved by its staff. One read for every page that tells a merchant where to pay.

import type { Tx } from '@platform/db'
import type { PlatformBeneficiaryAccount } from '@/app/wallet/transfer/wallet-governance-model'

export async function readPlatformReceivingAccount(tx: Tx): Promise<PlatformBeneficiaryAccount | null> {
  const res = await tx.query<{ account_name: string; bank_name: string; account_number: string; swift_bic: string | null; currency: string }>(
    'SELECT account_name, bank_name, account_number, swift_bic, currency FROM platform_receiving_account',
  )
  const account = res.rows[0]
  if (!account) return null
  return {
    accountName: account.account_name,
    bankName: account.bank_name,
    // Shown in full: the merchant has to type it into the bank form
    accountNumberMasked: account.account_number,
    swiftBic: account.swift_bic,
    currency: account.currency,
  }
}
