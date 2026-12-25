// The bank account a buyer pays into, per bank transfer request of the quote. Runs inside the buyer's transaction
// (app_public with the quote token): RLS (1231) returns only ACTIVE accounts of unpaid requests that this token sees.
import type { Tx } from '@platform/db'
import { decryptPayoutDetails, fieldKey } from './payout-details.ts'

export interface PublicBankAccountView {
  readonly holderName: string
  readonly bankName: string
  readonly bankCountry: string
  readonly swiftBic: string | null
  readonly currency: string
  readonly accountNumber: string
  readonly bankAddress: string | null
}

export async function readQuoteBankAccountsInTx(tx: Tx, tenantId: string, quoteId: string): Promise<ReadonlyMap<string, PublicBankAccountView>> {
  const rows = (
    await tx.query<{
      request_id: string
      holder_name: string
      bank_name: string
      bank_country: string
      swift_bic: string | null
      currency: string
      details_enc: Uint8Array
    }>(
      `SELECT r.id AS request_id, a.holder_name, a.bank_name, a.bank_country, a.swift_bic, a.currency, a.details_enc
         FROM public.payment_request r
         JOIN public.payout_account a ON a.tenant_id = r.tenant_id AND a.id = r.payout_account_id
        WHERE r.tenant_id = $1::uuid AND r.quote_id = $2::uuid AND r.method = 'BANK_TRANSFER' AND r.status IN ('PENDING', 'PROCESSING')`,
      [tenantId, quoteId],
    )
  ).rows
  const found = new Map<string, PublicBankAccountView>()
  const key = fieldKey()
  if (!key) return found
  for (const row of rows) {
    try {
      const { accountNumber, bankAddress } = decryptPayoutDetails(row.details_enc, key, tenantId)
      found.set(row.request_id, {
        holderName: row.holder_name,
        bankName: row.bank_name,
        bankCountry: row.bank_country.trim(),
        swiftBic: row.swift_bic,
        currency: row.currency,
        accountNumber,
        bankAddress,
      })
    } catch {
      // Written with another key: the quote still opens, without an account to pay into
    }
  }
  return found
}
